"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const {test} = require("node:test");

require("../engine/warehouse-data.js");
require("../engine/motion.js");
require("../engine/simulation.js");

const {compareRuns, observationConfig, scoreOrders} = require("../cli/warehouse-score.cjs");
const D = WarehouseData;
const {EPS} = WarehouseMotion;
const {RollingSearch} = WarehouseCoordination;
const {World, energyDefer15A} = WarehouseSimulation;

function makeOrder(id, releaseAtS, pickupPortId, deliveryPortId) {
  return {
    id,
    releaseAtS,
    pickupPortId,
    deliveryPortId,
    pickupS: 2,
    dropoffS: 3,
    eligibleTypes: ["S", "M", "L"],
    dimensionsM: {length: 0.2, width: 0.1, height: 0.15},
    volumeM3: 0.003,
    weightKg: 1
  };
}

test("guidanceCandidates receives a future deadline (deadlineMs > now) and explores depth >= 2 in prepareGuidance", () => {
  const search = new RollingSearch({guidanceS: 20, maxGuidanceDepth: 4, guidanceWeight: 1, warmWeight: 1});
  const calls = [];
  const stepAction = (state) => state < 3
    ? [{id: `step-${state}->${state + 1}`, state: state + 1, durationS: 3, progress: 1, guide: 3}]
    : [];

  const deadlineMs = performance.now() + 250;
  const problem = {
    nowS: 0,
    horizonS: 20,
    deadlineMs,
    localGuidance: true,
    traffic: false,
    versionKey: "phase0-guidance-test",
    agents: [{id: "A1", goalKey: "G1", state: 0, readyAtS: 0}],
    stateKey: (_agent, state) => String(state),
    candidates: (_agent, state) => stepAction(state),
    guidanceCandidates: (agent, state, time, meta) => {
      const nowAtCall = performance.now();
      calls.push({id: agent.id, state, time, nowAtCall, meta});
      return stepAction(state);
    },
    wait: (_agent, state, _time, durationS) => ({id: "wait", kind: "wait", state, durationS, progress: 0}),
    lowerBound: (_agent, state) => Math.max(0, 3 - state) * 3,
    terminal: (_agent, state) => state >= 3,
    validate: () => true,
    validatePlan: () => true
  };

  const result = search.plan(problem);
  assert(calls.length >= 3, `expected guidanceCandidates to explore depth >= 2 (at least 3 calls), got ${calls.length}`);
  assert.deepEqual(calls.map(c => c.state), [0, 1, 2], "guidance rollout should advance states 0 -> 1 -> 2");
  for (const call of calls) {
    assert(call.meta && Number.isFinite(call.meta.deadlineMs), "meta.deadlineMs must be a finite timestamp");
    assert(call.meta.deadlineMs > call.nowAtCall,
      `guidanceCandidates deadlineMs (${call.meta.deadlineMs}) must be strictly in the future (> ${call.nowAtCall})`);
    assert(call.meta.deadlineMs <= deadlineMs + 1e-6, "guidanceCandidates deadlineMs must not exceed search deadlineMs");
    assert.equal(call.meta.endS, 20);
  }
  assert.equal(result.stats.forecastPaths, 1);

  // Also verify prepareGuidance directly returns a multi-step forecast (depth >= 2)
  const directCalls = [];
  const directDeadline = performance.now() + 150;
  const direct = search.prepareGuidance(
    {
      ...problem,
      guidanceCandidates: (agent, state, time, meta) => {
        directCalls.push({state, time, nowAtCall: performance.now(), meta});
        return stepAction(state);
      }
    },
    [{id: "A1", agent: problem.agents[0], state: 0, readyAtS: 0, steps: []}],
    () => 0,
    () => false,
    directDeadline
  );
  const forecast = direct.forecasts.get("A1");
  assert(forecast && forecast.length >= 2, `expected forecast length >= 2, got ${forecast?.length}`);
  assert.equal(forecast.length, 3);
  assert(directCalls.every(c => c.meta.deadlineMs === directDeadline && c.meta.deadlineMs > c.nowAtCall));

  // Integration check on real combined World: verify coordination-world passes future wall-clock deadlineMs, not sim clock
  const observedWorldDeadlines = [];
  const origPrepare = RollingSearch.prototype.prepareGuidance;
  RollingSearch.prototype.prepareGuidance = function spyPrepare(prob, paths, trafficScore, stopped, guideDeadlineMs) {
    const wrappedProb = prob.guidanceCandidates ? {
      ...prob,
      guidanceCandidates: (agent, state, time, meta) => {
        observedWorldDeadlines.push({nowAtCall: performance.now(), deadlineMs: meta?.deadlineMs, simTime: prob.nowS});
        return prob.guidanceCandidates(agent, state, time, meta);
      }
    } : prob;
    return origPrepare.call(this, wrappedProb, paths, trafficScore, stopped, guideDeadlineMs);
  };
  try {
    const w = new World({
      id: "normal",
      name: "phase0-guidance-world",
      durationS: 60,
      inputRate: 12,
      coordinationVariant: "combined",
      prefixHorizonS: 30,
      coordinationLocalGuidance: true,
      orderRecords: [makeOrder("G1", 1, "IN04", "OUT01")],
      fault: {robotId: "R45", atS: Infinity}
    });
    w.advance(10, false);
  } finally {
    RollingSearch.prototype.prepareGuidance = origPrepare;
  }
  assert(observedWorldDeadlines.length > 0, "expected real combined World to invoke guidanceCandidates");
  assert(observedWorldDeadlines.every(row => Number.isFinite(row.deadlineMs) && row.deadlineMs > row.nowAtCall),
    "real combined World must pass a future wall-clock deadlineMs to guidanceCandidates");
});

test("15A energyDefer15A isolates lastDefer, byVehicle, records, and nextId across sequential World runs", () => {
  const createCombinedWorld = (name) => new World({
    id: "normal",
    name,
    durationS: 120,
    inputRate: 12,
    coordinationVariant: "combined",
    prefixHorizonS: 30,
    orderRecords: [
      makeOrder("E1", 1, "IN04", "OUT01"),
      makeOrder("E2", 2, "IN01", "OUT02")
    ],
    fault: {robotId: "R45", atS: Infinity}
  });

  const w1 = createCombinedWorld("run-1");
  w1.advance(15, false);
  const s1 = w1.energyDefer15AStats;
  assert(s1.records.length > 0, "Run 1 must record 15A probe decisions");
  assert.equal(s1.records[0].id, "P1", "Run 1 record IDs must start at P1");
  assert(Object.keys(s1.byVehicle).length > 0, "Run 1 must populate byVehicle");
  assert(s1.defer > 0 && Object.keys(s1.lastDefer).length > 0, "Run 1 must populate lastDefer");

  const run1RecordCount = s1.records.length;
  const run1ByVehicleSnapshot = JSON.stringify(s1.byVehicle);
  const run1LastDeferSnapshot = JSON.stringify(s1.lastDefer);

  const w2 = createCombinedWorld("run-2");
  const s2Initial = w2.energyDefer15AStats;
  assert.notEqual(s2Initial, s1, "Run 2 must have its own isolated stats object");
  assert.equal(s2Initial.records.length, 0, "Run 2 must not inherit Run 1 records");
  assert.deepEqual(s2Initial.byVehicle, {}, "Run 2 must not inherit Run 1 byVehicle");
  assert.deepEqual(s2Initial.lastDefer, {}, "Run 2 must not inherit Run 1 lastDefer");
  assert.equal(s2Initial.defer, 0);

  w2.advance(15, false);
  const s2 = w2.energyDefer15AStats;
  assert.equal(s2, s2Initial);
  assert(s2.records.length > 0, "Run 2 must record its own 15A decisions");
  assert.equal(s2.records[0].id, "P1", "Run 2 nextId must restart at P1");
  assert(Object.keys(s2.byVehicle).length > 0, "Run 2 must populate its own byVehicle");
  assert(Object.keys(s2.lastDefer).length > 0, "Run 2 must populate its own lastDefer");

  // Verify Run 1 stats remained untouched after Run 2 ran
  const s1After = energyDefer15A.statsFor(w1);
  assert.equal(s1After, s1);
  assert.equal(s1After.records.length, run1RecordCount);
  assert.equal(JSON.stringify(s1After.byVehicle), run1ByVehicleSnapshot);
  assert.equal(JSON.stringify(s1After.lastDefer), run1LastDeferSnapshot);
});

test("relay enforces finite relayHubCapacity, positive relayHandoverS, direct fallback, and 100% parcel conservation", () => {
  // Constructor validation for invalid relay parameters
  for (const badCap of [-1, 1.5, NaN]) {
    assert.throws(() => new World({
      id: "normal",
      name: "bad-cap",
      durationS: 60,
      coordinationVariant: "combined",
      prefixHorizonS: 30,
      coordinationRelay: true,
      relayHubCapacity: badCap,
      orderRecords: [],
      fault: {robotId: "R45", atS: Infinity}
    }), RangeError);
  }
  for (const badHandover of [0, -2, NaN, Infinity]) {
    assert.throws(() => new World({
      id: "normal",
      name: "bad-handover",
      durationS: 60,
      coordinationVariant: "combined",
      prefixHorizonS: 30,
      coordinationRelay: true,
      relayHubCapacity: 2,
      relayHandoverS: badHandover,
      orderRecords: [],
      fault: {robotId: "R45", atS: Infinity}
    }), RangeError);
  }

  const hubCapacity = 2;
  const handoverS = 10.0;
  const orders = [
    makeOrder("REL1", 1, "IN04", "OUT01"),
    makeOrder("REL2", 1, "IN05", "OUT02"),
    makeOrder("DIR3", 1, "IN04", "OUT03"),
    makeOrder("DIR4", 1, "IN05", "OUT04")
  ];
  const w = new World({
    id: "normal",
    name: "relay-finite-buffer-handover",
    durationS: 450,
    inputRate: 12,
    coordinationVariant: "combined",
    prefixHorizonS: 40,
    coordinationRelay: true,
    relayHubCapacity: hubCapacity,
    relayHandoverS: handoverS,
    orderRecords: orders,
    fault: {robotId: "R45", atS: Infinity}
  });

  // Preserve real buffer capacity check inside compare(); only bias relayETA < directETA when buffer has space
  const origCompare = w.relay.compare.bind(w.relay);
  w.relay.compare = function forcedRelayCompare(order) {
    const res = origCompare(order);
    if (res.bufferFull) return res;
    if (res.feeder && res.receiver) return {...res, relayETA: res.directETA - 1};
    return res;
  };

  let maxObservedOccupancy = 0;
  let verifiedBlockedDuringHandover = false;
  for (let t = 1; t <= 420; t += 1) {
    w.advance(t, false);
    const occ = w.relay.hubOccupancy();
    maxObservedOccupancy = Math.max(maxObservedOccupancy, occ);
    assert(occ <= hubCapacity, `hub occupancy ${occ} exceeded capacity ${hubCapacity} at t=${w.time}`);

    // Verify zero cargo overload on all vehicles
    for (const v of w.robots) {
      assert(D.cargoFits(D.transportProfiles[v.type], v.cargo), `vehicle ${v.id} overloaded at t=${w.time}`);
    }

    // While a leg-2 parcel is waiting during its handover delay, canCarry must refuse pickup
    for (const leg2 of w.pending.get("H01-O")) {
      if (leg2.leg === 2 && leg2.status === "waiting" && w.time < leg2.releaseAtS - EPS) {
        const candidate = w.robots.find(v => v.id !== leg2.parcel.relay.firstCarrier);
        assert.equal(w.canCarry(leg2, candidate), false, "leg2 must not be carryable before depositedAtS + handoverS");
        verifiedBlockedDuringHandover = true;
      }
    }

    if (w.metrics.delivered === orders.length) break;
  }

  assert(verifiedBlockedDuringHandover, "expected to observe leg-2 blocked during positive handover delay");
  assert.equal(w.relay.metrics.compared, 4);
  assert.equal(w.relay.metrics.selected, 2, "only 2 orders should enter relay up to capacity=2");
  assert.equal(w.relay.metrics.bufferRejected, 2, "2 excess orders should be rejected back to direct delivery");
  assert.equal(w.relay.metrics.deposited, 2);
  assert.equal(w.relay.metrics.retrieved, 2);
  assert.equal(w.relay.metrics.completed, 2);
  assert(w.relay.metrics.peakHubOccupancy <= hubCapacity, "peakHubOccupancy must never exceed hubCapacity");
  assert(maxObservedOccupancy <= hubCapacity);

  // Verify relayed parcels obey handover delay and distinct carriers
  const relayed = w.orders.filter(o => o.relay);
  const direct = w.orders.filter(o => !o.relay);
  assert.equal(relayed.length, 2);
  assert.equal(direct.length, 2);
  for (const o of relayed) {
    assert.equal(o.status, "delivered");
    assert(Number.isFinite(o.relay.depositedAtS), `${o.id} missing depositedAtS`);
    assert(Number.isFinite(o.relay.leg2PickupStartS), `${o.id} missing leg2PickupStartS`);
    assert(o.relay.leg2PickupStartS >= o.relay.depositedAtS + handoverS - 1e-6,
      `${o.id} leg2PickupStartS (${o.relay.leg2PickupStartS}) < depositedAtS (${o.relay.depositedAtS}) + handoverS (${handoverS})`);
    assert.notEqual(o.relay.firstCarrier, o.carrier, `${o.id} leg2 carrier must differ from leg1 feeder`);
    assert(o.deliveredAtS >= o.relay.leg2PickupStartS, `${o.id} delivered before leg2 pickup`);
  }
  for (const o of direct) {
    assert.equal(o.status, "delivered");
    assert(Number.isFinite(o.deliveredAtS));
  }

  // 100% parcel conservation: no lost, stuck, or duplicated parcels
  assert.equal(w.metrics.released, orders.length);
  assert.equal(w.metrics.delivered, orders.length);
  for (const [portId, queue] of w.pending) {
    assert.equal(queue.length, 0, `pending queue ${portId} should be empty after all deliveries`);
  }
  for (const v of w.robots) {
    assert.equal(v.cargo.length, 0, `vehicle ${v.id} should have no leftover cargo`);
  }
});

test("CLI warehouse-score observationConfig and compareRuns allow all 7 new flags + old5SecondPenQuote while rejecting environment drift", () => {
  const epsilon = 1e-7;
  const baseConfig = {
    scenario: "normal",
    seed: 2026,
    durationS: 600,
    inputRate: 12,
    checkpoints: [300, 600],
    recordedCutoffS: 600,
    arrivalCutoffS: 600,
    epsilon
  };
  const flagsOff = {
    directTwoOrderSwap: false,
    coordinationStableStraight: false,
    coordinationKnownBlockerMemo: false,
    experimentalSinglePendingPickupEta: false,
    legalChargeHold: false,
    experimentalUrgentSlot: false,
    coordinationSafeTakeSend: false,
    old5SecondPenQuote: false
  };
  const flagsOn = {
    directTwoOrderSwap: {finalOutLimitS: 300, minSlackS: 15, budgetMs: 200},
    coordinationStableStraight: true,
    coordinationKnownBlockerMemo: true,
    experimentalSinglePendingPickupEta: true,
    legalChargeHold: true,
    experimentalUrgentSlot: true,
    coordinationSafeTakeSend: true,
    old5SecondPenQuote: true
  };

  const obsOff = observationConfig({...baseConfig, ...flagsOff});
  const obsOn = observationConfig({...baseConfig, ...flagsOn});
  assert.deepEqual(obsOff, obsOn);
  assert.deepEqual(obsOff, baseConfig);
  for (const key of Object.keys(flagsOn)) {
    assert.equal(Object.hasOwn(obsOn, key), false, `${key} must be stripped from observationConfig`);
  }

  const orders = [
    {id: "P1", releaseAtS: 10, firstPickupStartS: 40, deliveredAtS: 90},
    {id: "P2", releaseAtS: 20, firstPickupStartS: 55, deliveredAtS: 110}
  ];
  const makeRun = (label, config) => ({
    schemaVersion: 1,
    label,
    config,
    safety: {status: "passed"},
    orders,
    checkpoints: config.checkpoints.map(timeS => ({timeS, ...scoreOrders(orders, timeS, epsilon)}))
  });

  const runA = makeRun("flags-off", {...baseConfig, ...flagsOff});
  const runB = makeRun("flags-on", {...baseConfig, ...flagsOn});
  const compared = compareRuns([runA, runB]);
  assert.equal(compared.comparisons.length, 1);
  assert.deepEqual(compared.observation, baseConfig);

  // Environment differences must still throw "Benchmark conditions differ"
  const diffSeed = makeRun("diff-seed", {...baseConfig, seed: 9999, ...flagsOn});
  assert.throws(() => compareRuns([runA, diffSeed]), /Benchmark conditions differ/);

  const diffDuration = makeRun("diff-duration", {...baseConfig, durationS: 900, ...flagsOn});
  assert.throws(() => compareRuns([runA, diffDuration]), /Benchmark conditions differ/);
});

test("启动仿真.cmd defaults COPATROL_SIM_SCENE to normal and removes retired checkout", () => {
  const cmdPath = path.join(__dirname, "../启动仿真.cmd");
  const content = fs.readFileSync(cmdPath, "utf8");
  assert.match(content, /if not defined COPATROL_SIM_SCENE set "COPATROL_SIM_SCENE=normal"/i);
  assert.doesNotMatch(content, /\bcheckout\b/i, "retired checkout scene should not be referenced in 启动仿真.cmd");
});

test("web/index.html removes dead controls and stale rev3/rev6 tooltips while keeping old5Pen description", () => {
  const html = fs.readFileSync(path.join(__dirname, "../web/index.html"), "utf8");
  const viewJs = fs.readFileSync(path.join(__dirname, "../web/view.js"), "utf8");

  // Removed broken/unused controls and non-running dropdowns
  for (const removedId of [
    "openRealtimeTrial",
    "selectScoringPriority",
    "selectConstructor",
    "selectDispatch",
    "selectFaultRepair"
  ]) {
    assert.equal(html.includes(`id="${removedId}"`), false, `index.html must not contain #${removedId}`);
    assert.equal(viewJs.includes(removedId), false, `view.js must not reference removed #${removedId}`);
  }
  assert.equal(html.includes("仅保存选择，不会运行"), false, "non-running dropdown copy must be removed");
  assert.equal(viewJs.includes("candidateOptions"), false, "view.js must not contain legacy candidateOptions");

  // Tooltip descriptions: rev3 & rev6 removed, old5Pen present
  const tooltipMatch = html.match(/const descriptions=\{([\s\S]*?)\n\s*\};/);
  assert(tooltipMatch, "tooltip descriptions object must exist in web/index.html");
  const descBlock = tooltipMatch[1];
  assert.doesNotMatch(descBlock, /\brev3\s*:/, "stale rev3 description must be removed");
  assert.doesNotMatch(descBlock, /\brev6\s*:/, "stale rev6 description must be removed");
  assert.match(descBlock, /\bold5Pen\s*:\s*"[^"]+"/, "old5Pen description must be present");
});
