"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {test} = require("node:test");
const vm = require("node:vm");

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

  const deadlineMs = WarehouseBudgetClock.now() + 250;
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
      const nowAtCall = WarehouseBudgetClock.now();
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
  const directDeadline = WarehouseBudgetClock.now() + 150;
  const direct = search.prepareGuidance(
    {
      ...problem,
      guidanceCandidates: (agent, state, time, meta) => {
        directCalls.push({state, time, nowAtCall: WarehouseBudgetClock.now(), meta});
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

  // Integration check on real combined World: verify coordination-world passes future logical-clock deadlineMs, not sim clock
  const observedWorldDeadlines = [];
  const origPrepare = RollingSearch.prototype.prepareGuidance;
  RollingSearch.prototype.prepareGuidance = function spyPrepare(prob, paths, trafficScore, stopped, guideDeadlineMs) {
    const wrappedProb = prob.guidanceCandidates ? {
      ...prob,
      guidanceCandidates: (agent, state, time, meta) => {
        observedWorldDeadlines.push({nowAtCall: WarehouseBudgetClock.now(), deadlineMs: meta?.deadlineMs, simTime: prob.nowS});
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
    "real combined World must pass a future logical-clock deadlineMs to guidanceCandidates");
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

test("web/view.js schedules 0 RAF while paused, stops RAF on pause/completion, and skips collapsed <details> DOM redraws until toggled open", () => {
  const byId = new Map();
  const makeEl = (tag, id = "") => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    let idVal = "";
    let textVal = "";
    const el = {
      tagName: tag.toUpperCase(),
      parentNode: null,
      children: [],
      style: {},
      dataset: {},
      options: [],
      value: "",
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      _textWrites: 0,
      _replaceCount: 0,
      get id() { return idVal; },
      set id(v) {
        idVal = String(v);
        if (idVal) byId.set(idVal, el);
      },
      get textContent() { return textVal; },
      set textContent(v) {
        textVal = String(v);
        el._textWrites += 1;
      },
      classList: {
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
        contains(name) { return classes.has(name); }
      },
      setAttribute(k, v) { attrs.set(String(k), String(v)); },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      append(...nodes) {
        for (const node of nodes) {
          if (node && typeof node === "object") node.parentNode = el;
          el.children.push(node);
        }
      },
      replaceChildren(...nodes) {
        el._replaceCount += 1;
        el.children.length = 0;
        el.options.length = 0;
        el.append(...nodes);
      },
      add(option) {
        el.options.push(option);
        if (el.value === "") el.value = String(option.value);
      },
      closest(selector) {
        const want = selector.toUpperCase();
        for (let cur = el; cur; cur = cur.parentNode) {
          if (cur.tagName === want) return cur;
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(type, event = {}) {
        for (const fn of listeners.get(type) ?? []) fn({type, preventDefault() {}, ...event});
      },
      showModal() { el.open = true; },
      close() { el.open = false; }
    };
    if (id) el.id = id;
    return el;
  };

  // Build minimal DOM mirroring web/index.html structure, including the 3 collapsed <details> panels
  const queueDetails = makeEl("details");
  const worldLogDetails = makeEl("details");
  const fleetDetails = makeEl("details");
  for (const id of ["moving", "activeRobots", "servedRobots", "queueBreakdown", "handoffBreakdown"]) {
    queueDetails.append(makeEl("div", id));
  }
  const worldLog = makeEl("ul", "worldLog");
  worldLogDetails.append(worldLog);

  const robotTable = makeEl("table", "robotTable");
  const tbody = makeEl("tbody");
  tbody.rows = [];
  tbody.insertRow = () => {
    const row = makeEl("tr");
    row.cells = [];
    row.insertCell = () => {
      const td = makeEl("td");
      row.cells.push(td);
      row.append(td);
      return td;
    };
    tbody.rows.push(row);
    tbody.append(row);
    return row;
  };
  robotTable.tBodies = [tbody];
  robotTable.append(tbody);
  fleetDetails.append(robotTable);

  for (const [tag, id] of [
    ["g", "ground"], ["g", "bayLayer"], ["g", "route"], ["line", "hook"], ["g", "markers"],
    ["div", "legend"], ["dl", "vehicleDetail"], ["ul", "robotLog"],
    ["select", "scenario"], ["select", "inputRate"], ["select", "scale"], ["select", "handoffMode"],
    ["select", "robot"], ["select", "selectBudgetMode"], ["select", "selectSpatial"], ["select", "selectCoordination"], ["select", "selectCommit"],
    ["button", "play"], ["button", "step"], ["button", "restart"],
    ["button", "openAlgorithmOptions"], ["button", "cancelAlgorithmOptions"],
    ["input", "showLabels"], ["input", "showRoute"], ["input", "selectLegacy"],
    ["input", "enableLllg"], ["input", "enableBatchPriority"], ["input", "enableLtm"],
    ["div", "enableLllgField"], ["div", "enableBatchPriorityField"], ["div", "enableLtmField"],
    ["div", "legacyField"], ["div", "windowField"], ["div", "jointComposition"],
    ["div", "revisionOptions"], ["p", "revisionNotice"], ["ul", "automaticAlgorithmList"], ["p", "automaticAlgorithmNote"],
    ["dialog", "algorithmOptions"], ["form", "algorithmForm"], ["details", "advancedCoordination"],
    ["span", "coordinationHelp"], ["span", "ltmHelp"], ["span", "windowTitle"], ["span", "commitHelp"],
    ["output", "clock"], ["strong", "released"], ["strong", "delivered"], ["strong", "backlog"], ["strong", "pending"],
    ["strong", "currentMode"], ["span", "engineStatus"], ["p", "scenarioDescription"],
    ["span", "portFacts"], ["span", "capacityStatus"], ["p", "mapFacts"]
  ]) {
    makeEl(tag, id);
  }
  byId.get("scale").value = "3";
  byId.get("handoffMode").value = "nearby";
  byId.get("showLabels").checked = true;
  byId.get("showRoute").checked = true;
  byId.get("enableLllg").checked = true;

  const fleet = [...D.fleet, ...D.towHomes];
  const makeFrame = (time, statsOverrides = {}) => ({
    time,
    burst: 0,
    faultId: "R45",
    stats: {
      released: 20,
      delivered: 11,
      backlog: 9,
      pending: 3,
      reserved: 2,
      onboard: 4,
      waitingToDepart: 1,
      deliveredInLastMinute: 6,
      moving: 7,
      activeRobots: 12,
      servedRobots: 5,
      emptyAfterDeliveryM: 12.5,
      localStops: 3,
      departuresFromStaging: 2,
      homeStops: 1,
      ...statsOverrides
    },
    cars: fleet.map((v, idx) => ({
      at: [idx === 0 ? 10 + time : 5, 6],
      angle: 0,
      phase: idx === 0 ? "deliveryDrive" : "idle",
      speed: idx === 0 ? 1.5 : 0,
      energy: 88.5,
      meters: 42.3,
      delivered: idx === 0 ? 2 : 0,
      task: idx === 0 ? "OUT01" : null,
      orders: [],
      load: idx === 0 ? 1 : 0,
      kg: idx === 0 ? 2.5 : 0,
      litres: idx === 0 ? 4.0 : 0,
      start: null
    }))
  });
  const makeInfo = (selected = "R01") => ({
    id: selected,
    history: [{time: 0.2, event: "出发", detail: `${selected} -> IN01`}],
    logs: [{time: 0.5, event: "派单", detail: "P1 -> R01"}],
    route: null,
    start: null
  });

  // Deterministic RAF + clock + mock worker harness
  let fakeNow = 1000;
  let nextRafId = 1;
  let rafScheduled = 0;
  let rafCancelled = 0;
  const rafActive = new Map();
  const flushNextRaf = (now) => {
    assert(rafActive.size > 0, "expected a pending RAF callback to flush");
    const [[id, cb]] = rafActive.entries();
    rafActive.delete(id);
    fakeNow = now;
    cb(now);
  };

  let activeWorker = null;
  const createWarehouseWorker = () => {
    const w = {
      posted: [],
      terminated: false,
      onmessage: null,
      onerror: null,
      postMessage(msg) { w.posted.push(msg); },
      terminate() { w.terminated = true; }
    };
    activeWorker = w;
    return w;
  };
  const emitReady = (frame, info = makeInfo()) => {
    const initMsg = activeWorker.posted.find(m => m.type === "init");
    assert(initMsg, "worker must have received init message");
    const cfg = initMsg.config;
    const revisedKeys = [
      "experimentalSinglePendingPickupEta", "directTwoOrderSwap", "old5SecondPenQuote",
      "coordinationSafeTakeSend", "experimentalUrgentSlot", "coordinationKnownBlockerMemo", "burstQueuePriority"
    ].filter(key => Boolean(cfg[key]));
    activeWorker.onmessage({
      data: {
        type: "ready",
        budgetMode: cfg.budgetMode,
        spatialVariant: cfg.spatialVariant,
        revisedKeys,
        coordinationVariant: cfg.coordinationVariant,
        prefixHorizonS: cfg.prefixHorizonS,
        commitWindowS: cfg.commitWindowS,
        frames: [frame],
        info,
        parcels: []
      }
    });
  };

  const sandbox = {
    document: {
      getElementById: (id) => byId.get(id) ?? null,
      createElement: (tag) => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag)
    },
    Option: class Option {
      constructor(text = "", value = text) {
        this.text = String(text);
        this.value = String(value);
      }
    },
    URLSearchParams,
    location: {search: "", hash: ""},
    localStorage: {getItem: () => null, setItem() {}},
    performance: {now: () => fakeNow},
    requestAnimationFrame(cb) {
      const id = nextRafId++;
      rafScheduled += 1;
      rafActive.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      if (rafActive.delete(id)) rafCancelled += 1;
    },
    WarehouseData: D,
    WarehouseSimulation,
    CoPatrolScenarios: [
      {id: "normal", name: "日常", durationS: 600, description: "日常场景"},
      {id: "double11", name: "双十一", durationS: 2, burst: true, description: "双十一短时长场景"}
    ],
    createWarehouseWorker
  };
  vm.createContext(sandbox);
  const viewSource = fs.readFileSync(path.join(__dirname, "../web/view.js"), "utf8");
  vm.runInContext(viewSource, sandbox, {filename: "web/view.js"});

  const view = sandbox.CoPatrolView;
  const debug = sandbox.__copatrolDebug;

  // 1) Initial load (paused): 0 RAF callbacks scheduled
  assert.equal(rafScheduled, 0, "must schedule 0 RAF on initial paused load");
  assert.equal(rafActive.size, 0);
  assert.equal(view.playing, false);
  assert.equal(view.loopRunning, false);
  assert.equal(debug.isLoopRunning(), false);

  // Worker ready while paused: still 0 RAF callbacks scheduled
  emitReady(makeFrame(0));
  assert.equal(view.ready, true);
  assert.equal(view.playing, false);
  assert.equal(rafScheduled, 0, "worker ready while paused must schedule 0 RAF");
  assert.equal(rafActive.size, 0);
  assert.equal(view.loopRunning, false);

  // Single-step & UI toggles while paused: still 0 RAF callbacks scheduled
  byId.get("step").dispatchEvent("click");
  activeWorker.onmessage({data: {type: "frames", frames: [makeFrame(1)], info: makeInfo()}});
  assert.equal(view.time, 1);
  byId.get("showLabels").checked = false;
  byId.get("showLabels").dispatchEvent("change");
  view.select("R01");
  assert.equal(rafScheduled, 0, "step/select/toggle while paused must schedule 0 RAF");
  assert.equal(rafActive.size, 0);

  // 2) Collapsed <details> panels skipped DOM redraws while visible stats updated
  assert.equal(byId.get("released").textContent, "20");
  assert.equal(byId.get("delivered").textContent, "11");
  assert.equal(byId.get("backlog").textContent, "9");
  assert.equal(byId.get("pending").textContent, "3");

  assert.equal(queueDetails.open, false);
  assert.equal(byId.get("moving").textContent, "0", "collapsed queueDetails must skip #moving redraw");
  assert.equal(byId.get("activeRobots").textContent, "0", "collapsed queueDetails must skip #activeRobots redraw");
  assert.equal(byId.get("servedRobots").textContent, "0", "collapsed queueDetails must skip #servedRobots redraw");
  assert.equal(byId.get("queueBreakdown").textContent, "", "collapsed queueDetails must skip #queueBreakdown redraw");
  assert.equal(byId.get("handoffBreakdown").textContent, "", "collapsed queueDetails must skip #handoffBreakdown redraw");

  assert.equal(worldLogDetails.open, false);
  assert.equal(worldLog._replaceCount, 0, "collapsed worldLogDetails must skip #worldLog DOM redraw");
  assert.equal(worldLog.children.length, 0);

  const r01Row = tbody.rows.find(r => r.dataset.vehicleRow === "R01");
  assert(r01Row, "R01 row must exist in #robotTable");
  assert.equal(fleetDetails.open, false);
  assert.equal(r01Row.classList.contains("active"), false, "collapsed fleetDetails must skip row active class");
  for (let i = 1; i <= 7; i++) {
    assert.equal(r01Row.cells[i]._textWrites, 0, `collapsed fleetDetails must skip cell[${i}] writes`);
    assert.equal(r01Row.cells[i].textContent, "");
  }

  // 3) Start playback -> active RAF loop -> still skips collapsed <details> -> pause cancels RAF immediately
  byId.get("play").dispatchEvent("click");
  assert.equal(view.playing, true);
  assert.equal(view.loopRunning, true);
  assert.equal(debug.isLoopRunning(), true);
  assert.equal(rafScheduled, 1);
  assert.equal(rafActive.size, 1);

  activeWorker.onmessage({data: {type: "frames", frames: [makeFrame(2), makeFrame(5)], info: makeInfo()}});
  flushNextRaf(1250);
  flushNextRaf(1500);
  assert(view.time > 1, "playback RAF should advance displayTime");
  assert.equal(rafScheduled, 3);
  assert.equal(rafActive.size, 1);

  // Even during active playback with updatePanel=true, collapsed <details> remain skipped
  assert.equal(byId.get("moving").textContent, "0");
  assert.equal(byId.get("queueBreakdown").textContent, "");
  assert.equal(worldLog._replaceCount, 0);
  assert.equal(r01Row.cells[1]._textWrites, 0);

  // Pause immediately cancels the pending RAF callback
  byId.get("play").dispatchEvent("click");
  assert.equal(view.playing, false);
  assert.equal(view.loopRunning, false);
  assert.equal(debug.isLoopRunning(), false);
  assert.equal(rafCancelled, 1, "pausing must immediately cancel the active RAF handle");
  assert.equal(rafActive.size, 0, "no RAF callbacks may remain pending after pause");

  const rafBeforePausedFrames = rafScheduled;
  activeWorker.onmessage({data: {type: "frames", frames: [makeFrame(6)], info: makeInfo()}});
  assert.equal(rafScheduled, rafBeforePausedFrames, "trailing frames while paused must schedule 0 RAF");

  // 4) Toggling each collapsed <details> open immediately redraws that panel (with 0 new RAF while paused)
  queueDetails.open = true;
  queueDetails.dispatchEvent("toggle");
  assert.equal(byId.get("moving").textContent, "7");
  assert.equal(byId.get("activeRobots").textContent, "12");
  assert.equal(byId.get("servedRobots").textContent, "5");
  assert.match(byId.get("queueBreakdown").textContent, /未送达 9 件/);
  assert.match(byId.get("handoffBreakdown").textContent, /卸货后空驶 12\.5 米/);
  assert.equal(worldLog._replaceCount, 0, "opening queueDetails must not redraw still-collapsed worldLogDetails");
  assert.equal(r01Row.cells[1]._textWrites, 0, "opening queueDetails must not redraw still-collapsed fleetDetails");
  assert.equal(rafScheduled, rafBeforePausedFrames);

  worldLogDetails.open = true;
  worldLogDetails.dispatchEvent("toggle");
  assert.equal(worldLog._replaceCount, 1);
  assert.equal(worldLog.children.length, 1);
  assert.match(worldLog.children[0].textContent, /派单 · P1 -> R01/);
  assert.equal(r01Row.cells[1]._textWrites, 0, "opening worldLogDetails must not redraw still-collapsed fleetDetails");
  assert.equal(rafScheduled, rafBeforePausedFrames);

  fleetDetails.open = true;
  fleetDetails.dispatchEvent("toggle");
  assert.equal(r01Row.classList.contains("active"), true);
  assert.equal(r01Row.cells[1].textContent, "S");
  assert.equal(r01Row.cells[2].textContent, WarehouseSimulation.LABELS.deliveryDrive);
  assert.equal(r01Row.cells[3].textContent, "1.50 m/s");
  assert.equal(r01Row.cells[4].textContent, "88.5%");
  assert.equal(r01Row.cells[5].textContent, "OUT01");
  assert.equal(r01Row.cells[6].textContent, "1 件");
  assert.equal(r01Row.cells[7].textContent, "2");
  assert.equal(rafScheduled, rafBeforePausedFrames, "toggling <details> while paused must schedule 0 RAF");

  // 5) Completion (displayTime >= config.durationS) stops RAF immediately without rescheduling
  view.reset("double11", false);
  assert.equal(rafScheduled, rafBeforePausedFrames, "reset(..., false) must schedule 0 RAF");
  assert.equal(rafActive.size, 0);
  emitReady(makeFrame(0));
  activeWorker.onmessage({data: {type: "frames", frames: [makeFrame(1), makeFrame(2)], info: makeInfo()}});
  byId.get("scale").value = "10";

  const rafBeforeCompletionRun = rafScheduled;
  byId.get("play").dispatchEvent("click");
  assert.equal(view.playing, true);
  assert.equal(view.loopRunning, true);
  assert.equal(rafActive.size, 1);

  flushNextRaf(2000); // initializes lastFrame (displayTime = 0), reschedules
  assert.equal(view.time, 0);
  assert.equal(rafActive.size, 1);

  flushNextRaf(2100); // delta = 0.1s * 10x -> displayTime = 1.0s < 2s, reschedules
  assert.equal(view.time, 1);
  assert.equal(rafActive.size, 1);

  flushNextRaf(2200); // delta = 0.1s * 10x -> displayTime = 2.0s >= durationS(2), stops immediately
  assert.equal(view.time, 2);
  assert.equal(view.playing, false, "reaching durationS must immediately stop playing");
  assert.equal(view.loopRunning, false, "reaching durationS must not reschedule RAF");
  assert.equal(debug.isLoopRunning(), false);
  assert.equal(rafActive.size, 0, "no RAF callbacks may remain pending after completion");
  assert.equal(rafScheduled, rafBeforeCompletionRun + 3, "exact RAF count: 1 on play + 2 reschedules, 0 after completion");
  assert.equal(byId.get("play").textContent, "再运行");
  assert.equal(byId.get("step").disabled, true);
  assert.equal(view.budgetMode,"logical");
  // Actual dialog change starts a fresh worker and requires matching READY mode.
  for(const mode of ["wall","logical"]){
    const previous=activeWorker;
    byId.get("openAlgorithmOptions").dispatchEvent("click");
    byId.get("selectBudgetMode").value=mode;
    byId.get("algorithmForm").dispatchEvent("submit");
    assert(previous.terminated);
    assert.notEqual(activeWorker,previous);
    assert.equal(activeWorker.posted.find(x=>x.type==="init").config.budgetMode,mode);
    emitReady(makeFrame(0));
    assert.equal(view.budgetMode,mode);
    assert.equal(view.time,0);
  }
});
