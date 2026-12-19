"use strict";

const assert = require("node:assert/strict");
const {performance} = require("node:perf_hooks");
const {test} = require("node:test");

for (const file of [
  "warehouse-data.js",
  "budget-clock.js",
  "motion.js",
  "coordination.js",
  "coordination-parking.js",
  "coordination-score.js",
  "coordination-dispatch.js",
  "coordination-relay.js",
  "coordination-04.js",
  "coordination-eta2b.js",
  "coordination-world.js",
  "static-budget-table.js",
  "simulation.js"
]) {
  require("../engine/" + file);
}

const {createBudgetClock} = WarehouseBudgetClock;
const {RollingSearch} = WarehouseCoordination;
const {World} = WarehouseSimulation;
const {auditWorldSnapshot} = require("../cli/scenario-checks.cjs");
const {comparePerOrderDiff} = require("../cli/warehouse-score.cjs");

function busyWaitMs(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Intentional CPU busy-wait to prove logical-budget determinism is immune to wall-clock jitter.
  }
}

test("RollingSearch resolves multi-agent corridor conflict via priority inheritance and yielding deterministically under logical clock", () => {
  // Corridor graph: nodes 0 - 1 - 2, with a side siding node "1s" connected to 1.
  // A1 (high priority=10) starts at 0, goal=2.
  // A2 (low priority=1) starts at 1 (blocking A1!), goal=1 (already at rest, can yield to 1s).
  function runOnce(injectSpin) {
    const clock = createBudgetClock({budgetMode: "logical", logicalUnitsPerMs: 100});
    const search = new RollingSearch({
      swap: true,
      localGuidance: true,
      traffic: false,
      maxEvents: 10,
      maxExpansions: 300,
      now: () => clock.now(),
      tick: c => clock.tick(c)
    });

    const occupiedAt = (context, excludeId, cell, t0, t1) => {
      for (const p of context.paths) {
        if (p.id === excludeId) continue;
        // Check initial hold before first step or after last step
        let curCell = p.initialState;
        let curT = context.nowS;
        for (const s of p.steps) {
          if (curCell === cell && curT < t1 - 1e-7 && t0 < s.startS - 1e-7) return p.id;
          // During transition occupy both endpoints
          if ((s.priorState === cell || s.action.state === cell) && s.startS < t1 - 1e-7 && t0 < s.endS - 1e-7) {
            return p.id;
          }
          curCell = s.action.state;
          curT = s.endS;
        }
        if (curCell === cell && curT < t1 - 1e-7) return p.id;
      }
      return null;
    };

    const problem = {
      nowS: 0,
      horizonS: 20,
      deadlineMs: clock.now() + 50,
      versionKey: "corridor-v1",
      agents: [
        {id: "A1", goalKey: "2", state: "0", readyAtS: 0, priority: 10},
        {id: "A2", goalKey: "1", state: "1", readyAtS: 0, priority: 1}
      ],
      stateKey: (_agent, state) => String(state),
      candidates: (agent, state) => {
        if (injectSpin) busyWaitMs(1);
        if (agent.id === "A1") {
          if (state === "0") return [{id: "A1:0->1", kind: "move", state: "1", durationS: 3, progress: 1, guide: 6, to: "1"}];
          if (state === "1") return [{id: "A1:1->2", kind: "move", state: "2", durationS: 3, progress: 1, guide: 3, to: "2"}];
          return [];
        }
        // A2 can yield to siding "1s" or return to "1"
        if (state === "1") return [{id: "A2:yield-1s", kind: "yield", state: "1s", durationS: 2, progress: 0, guide: 2, to: "1s"}];
        if (state === "1s") return [{id: "A2:return-1", kind: "move", state: "1", durationS: 2, progress: 0, guide: 2, to: "1"}];
        return [];
      },
      blockers: (agent, action, timeS, _path, context) => {
        const blocker = occupiedAt(context, agent.id, action.to, timeS, timeS + action.durationS);
        return blocker ? [blocker] : [];
      },
      wait: (_agent, state, _timeS, durationS) => ({id: `wait@${state}`, kind: "wait", state, durationS, progress: 0, to: state}),
      lowerBound: (agent, state) => {
        if (agent.id === "A1") return state === "2" ? 0 : state === "1" ? 3 : 6;
        return 0;
      },
      terminal: (agent, state) => agent.id === "A1" && state === "2",
      validate: (agent, action, timeS, _path, context) => {
        if (action.kind === "wait") return true;
        return !occupiedAt(context, agent.id, action.to, timeS, timeS + action.durationS);
      },
      validatePlan: () => true
    };

    const res = search.plan(problem);
    return {
      score: res.score,
      paths: res.paths.map(p => ({id: p.id, state: p.state, steps: p.steps.map(s => ({id: s.action.id, startS: s.startS, endS: s.endS}))})),
      stats: res.stats,
      clockUnits: clock.snapshot().units
    };
  }

  const r1 = runOnce(false);
  const r2 = runOnce(true);

  assert(r1.stats.inheritances > 0, "A1 blocked by A2 must trigger priority inheritance");
  assert(r1.stats.yieldMoves > 0, "A2 must execute a yield move to let A1 pass");
  const a1 = r1.paths.find(p => p.id === "A1");
  assert.equal(a1.state, "2", "A1 must reach goal node 2 after A2 yields");
  assert.deepEqual(r1, r2, "Logical-clock RollingSearch must produce bit-for-bit identical output under CPU spin");
});

test("RollingSearch prepareGuidance explores multi-depth forecasts and avoids peer forecast overlap deterministically", () => {
  const clock = createBudgetClock({budgetMode: "logical", logicalUnitsPerMs: 250});
  const search = new RollingSearch({
    localGuidance: true,
    traffic: false,
    guidanceS: 20,
    maxGuidanceDepth: 4,
    guidanceWeight: 10,
    warmWeight: 0.5,
    now: () => clock.now(),
    tick: c => clock.tick(c)
  });

  // Agent A1 goes straight through shared corridor key "C"; Agent A2 has two equal-duration choices:
  // "C" (conflicts with A1's forecast) vs "ALT" (conflict-free, slightly longer guide cost 3.5 vs 3.0).
  // With guidanceWeight=10, A2's forecast must pick "ALT" over "C"!
  const agents = [
    {id: "A1", goalKey: "G1", state: 0, readyAtS: 0},
    {id: "A2", goalKey: "G2", state: 0, readyAtS: 0}
  ];
  const paths = agents.map(a => ({id: a.id, agent: a, state: 0, readyAtS: 0, steps: []}));
  const problem = {
    nowS: 0,
    versionKey: "guide-v1",
    stateKey: (_a, s) => String(s),
    guidanceCandidates: (agent, state) => {
      if (state >= 3) return [];
      if (agent.id === "A1") {
        return [{id: `A1-C-${state}`, state: state + 1, durationS: 3, guide: 3, trafficKeys: [`C-${state}`]}];
      }
      return [
        {id: `A2-C-${state}`, state: state + 1, durationS: 3, guide: 3, trafficKeys: [`C-${state}`]},
        {id: `A2-ALT-${state}`, state: state + 1, durationS: 3, guide: 3.5, trafficKeys: [`ALT-${state}`]}
      ];
    },
    terminal: (_a, s) => s >= 3
  };

  const out = search.prepareGuidance(problem, paths, () => 0, () => false, clock.now() + 100);
  const f1 = out.forecasts.get("A1");
  const f2 = out.forecasts.get("A2");
  assert.equal(f1.length, 3, "A1 forecast must roll out to depth 3");
  assert.equal(f2.length, 3, "A2 forecast must roll out to depth 3");
  assert.deepEqual(f2.map(s => s.action.id), ["A2-ALT-0", "A2-ALT-1", "A2-ALT-2"],
    "A2 guidance rollout must steer away from A1's forecasted trafficKeys");
});

test("RollingSearch maxExpansions and logical deadline truncation are 100% deterministic under wall-clock jitter", () => {
  function runTruncated(mode, injectSpin) {
    const clock = createBudgetClock({budgetMode: "logical", logicalUnitsPerMs: 20});
    const search = new RollingSearch({
      localGuidance: false,
      traffic: false,
      maxEvents: 12,
      maxExpansions: mode === "expansion" ? 12 : 500,
      now: () => clock.now(),
      tick: c => clock.tick(c)
    });
    const problem = {
      nowS: 0,
      horizonS: 30,
      deadlineMs: mode === "deadline" ? clock.now() + 3.0 : clock.now() + 1000,
      versionKey: "trunc-v1",
      agents: [
        {id: "A1", goalKey: "G", state: 0, readyAtS: 0, priority: 2},
        {id: "A2", goalKey: "G", state: 0, readyAtS: 0, priority: 1}
      ],
      stateKey: (_a, s) => String(s),
      candidates: (_a, s) => {
        if (injectSpin) busyWaitMs(1);
        if (s >= 6) return [];
        return [
          {id: `fast-${s}`, state: s + 1, durationS: 2, progress: 1, guide: 2},
          {id: `slow-${s}`, state: s + 1, durationS: 3, progress: 1, guide: 3}
        ];
      },
      wait: (_a, s, _t, d) => ({id: "wait", kind: "wait", state: s, durationS: d, progress: 0}),
      lowerBound: (_a, s) => Math.max(0, 6 - s) * 2,
      terminal: (_a, s) => s >= 6,
      validate: () => true,
      validatePlan: () => true
    };
    const res = search.plan(problem);
    return {
      score: res.score,
      paths: res.paths.map(p => ({id: p.id, state: p.state, steps: p.steps.map(s => s.action.id)})),
      stats: res.stats,
      units: clock.snapshot().units
    };
  }

  const expA = runTruncated("expansion", false);
  const expB = runTruncated("expansion", true);
  assert.equal(expA.stats.expansionLimit, true);
  assert.equal(expA.stats.expansions, 12);
  assert.deepEqual(expA, expB, "maxExpansions truncation must be identical despite CPU busy-wait");

  const dlA = runTruncated("deadline", false);
  const dlB = runTruncated("deadline", true);
  assert.equal(dlA.stats.timedOut, true);
  assert.deepEqual(dlA, dlB, "Logical deadline truncation must be identical despite CPU busy-wait");
});

test("Track A logical-budget World determinism (baseline and combined+04+eta2b) is immune to CPU busy-wait and snapshot audits", () => {
  const durationS = 90;
  const seed = 20261217;
  const baseOrders = WarehouseData.makeOrders("normal", seed, durationS, 12);
  const cloneOrders = () => baseOrders.map(o => ({
    ...o,
    dimensionsM: {...o.dimensionsM},
    eligibleTypes: [...o.eligibleTypes]
  }));

  function runWorld(mode, withJitterAndAudit) {
    const orders = cloneOrders();
    const isCombined = mode === "combined";
    const w = new World({
      id: "normal",
      name: `trackA-${mode}`,
      seed,
      durationS,
      orderCutoffS: durationS,
      inputRate: 12,
      nearbyDispatch: true,
      budgetMode: "logical",
      coordinationVariant: isCombined ? "combined" : "baseline",
      ...(isCombined ? {
        prefixHorizonS: 30,
        coordinationBudgetMs: 200,
        coordinationLocalGuidance: true,
        coordinationTraffic: true,
        lateRecovery04: true,
        eta2b: true,
        eta2bPreTailReject: true
      } : {}),
      orderRecords: orders,
      fault: {robotId: "R46", atS: Infinity}
    });

    const stepS = 3;
    for (let t = stepS; t <= durationS; t += stepS) {
      w.advance(t, false);
      if (withJitterAndAudit) {
        if (t % 15 === 0) busyWaitMs(4);
        const snap = auditWorldSnapshot(w, orders, {collect: true});
        assert.equal(snap.passed, true, `Audit violation at t=${t} (${mode}): ${JSON.stringify(snap.violations.slice(0, 3))}`);
      }
    }

    return {
      summary: w.summary(),
      orders: w.orders.map(o => ({
        id: o.id,
        releaseAtS: o.releaseAtS,
        firstPickupStartS: o.firstPickupStartS ?? null,
        deliveredAtS: o.deliveredAtS ?? null,
        status: o.status
      })),
      vehicles: w.vehicles.map(v => ({
        id: v.id,
        at: [Number(v.at[0].toFixed(9)), Number(v.at[1].toFixed(9))],
        heading: v.heading,
        phase: v.phase,
        delivered: v.delivered,
        meters: Number(v.meters.toFixed(9)),
        energy: Number(v.energy.toFixed(9)),
        orderIds: [...v.orderIds],
        cargo: v.cargo.map(c => c.id)
      }))
    };
  }

  for (const mode of ["baseline", "combined"]) {
    const plain = runWorld(mode, false);
    const jittered = runWorld(mode, true);

    assert(plain.summary.delivered > 0, `${mode}: expected real deliveries (> 0) within ${durationS}s`);
    const diff = comparePerOrderDiff(plain, jittered);
    assert.equal(diff.diffOrders, 0, `${mode}: expected 0 diffOrders, got ${diff.diffOrders}`);
    assert.equal(diff.diffPct, 0, `${mode}: expected 0% diffPct, got ${diff.diffPct}`);
    assert.equal(diff.maxDeltaS, 0, `${mode}: expected maxDeltaS === 0, got ${diff.maxDeltaS}`);
    assert.equal(diff.pickupDiffOrders, 0, `${mode}: expected 0 pickupDiffOrders`);
    assert.equal(diff.identical, true, `${mode}: per-order outcomes must be identical`);
    assert.deepEqual(plain.vehicles, jittered.vehicles, `${mode}: final vehicle poses/deliveries/energy must be identical`);
  }
});
