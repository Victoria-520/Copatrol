"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const {test} = require("node:test");

const SIM_ROOT = path.resolve(__dirname, "..");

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
  require(path.join(SIM_ROOT, "engine", file));
}

const D = WarehouseData;
const {World} = WarehouseSimulation;
const {auditScenario} = require("../cli/scenario-audit.cjs");
const {auditWorldSnapshot, verifyOrderState} = require("../cli/scenario-checks.cjs");

function runAudited50CarScenario({name, scenarioId, durationS, seed, mode, burst}) {
  const isCombined = mode === "combined";
  const orders = D.makeScenarioOrders({seed, durationS, warmupS: 135, inputRate: 12, burst});
  if (burst && durationS >= burst.to + 120) {
    const inPeriod = (start, end) => orders.filter(o => o.releaseAtS > start && o.releaseAtS <= end).length;
    assert(orders.some(o => o.releaseAtS === 0), "Expected initial backlog");
    assert(inPeriod(burst.from, burst.to) / (burst.to - burst.from) >
      1.6 * inPeriod(burst.to, durationS) / (durationS - burst.to), "Expected a real ebb");
    assert(inPeriod(burst.to, durationS) > 0, "Ordinary orders must continue after the burst");
  }
  const totals = {
    collisions: 0,
    narrowLaneViolations: 0,
    overloadViolations: 0,
    lostOrDuplicatedCargo: 0,
    illegalReservations: 0,
    energyViolations: 0,
    snapshotsChecked: 0,
    violations: []
  };

  let summary = null;
  let fleetCount = 0;
  let robotCount = 0;
  let towCount = 0;
  let auditStats = null;

  try {
    const audited = auditScenario(() => {
      const w = new World({
        id: scenarioId,
        name,
        seed,
        durationS,
        orderCutoffS: durationS,
        inputRate: 12,
        nearbyDispatch: true,
        budgetMode: "logical",
        coordinationVariant: isCombined ? "combined" : "baseline",
        ...(burst ? {burst} : {}),
        ...(isCombined ? {
          prefixHorizonS: 30,
          coordinationBudgetMs: 200,
          coordinationLocalGuidance: true,
          coordinationTraffic: true,
          lateRecovery04: true,
          eta2b: true,
          eta2bPreTailReject: true
        } : {}),
        warmupS: 135, firstRound: true, bookingHorizonS: 140,
        orderRecords: orders
      });

      fleetCount = w.vehicles.length;
      robotCount = w.robots.length;
      towCount = w.tows.length;

      for (let t = 0; t <= durationS; t += 2) {
        w.advance(t, false);
        const snap = auditWorldSnapshot(w, orders, {collect: true});
        const orderCheck = verifyOrderState(w, orders, {collect: true});
        totals.snapshotsChecked++;
        totals.collisions += snap.collisions;
        totals.narrowLaneViolations += snap.narrowLaneViolations;
        totals.overloadViolations += snap.overloadViolations;
        totals.lostOrDuplicatedCargo += snap.lostOrDuplicatedCargo + orderCheck.lostOrDuplicatedCargo;
        totals.energyViolations += snap.energyViolations;
        for (const v of snap.violations) {
          if (totals.violations.length < 20) totals.violations.push(v);
        }
        for (const v of orderCheck.violations) {
          if (totals.violations.length < 20) totals.violations.push(v);
        }
      }
      summary = w.summary();
      return {};
    });
    auditStats = audited.audit;
  } catch (err) {
    totals.illegalReservations++;
    totals.violations.push({kind: "illegalReservation", message: err.message});
  }

  assert.equal(robotCount, 50, `${name}: expected 50 transport robots`);
  assert.equal(towCount, 2, `${name}: expected 2 tow vehicles`);
  assert.equal(fleetCount, 52, `${name}: expected 52 total vehicles`);
  assert(totals.snapshotsChecked >= Math.floor(durationS / 2), `${name}: expected >= ${Math.floor(durationS / 2)} snapshots`);

  const detail = totals.violations.length ? ` First violations: ${JSON.stringify(totals.violations.slice(0, 5))}` : "";
  assert.equal(totals.collisions, 0, `${name}: zero collisions required.${detail}`);
  assert.equal(totals.narrowLaneViolations, 0, `${name}: zero narrow-lane violations required.${detail}`);
  assert.equal(totals.overloadViolations, 0, `${name}: zero overload violations (volume+weight+maxItemEdgeM) required.${detail}`);
  assert.equal(totals.lostOrDuplicatedCargo, 0, `${name}: zero lost or duplicated cargo required.${detail}`);
  assert.equal(totals.illegalReservations, 0, `${name}: zero illegal reservations required.${detail}`);
  assert.equal(totals.energyViolations, 0, `${name}: zero energy violations required.${detail}`);

  assert(auditStats && auditStats.commits > 0, `${name}: expected audited reservation commits > 0`);
  assert(summary && summary.delivered > 0, `${name}: expected real progress with delivered > 0, got ${summary?.delivered}`);
}

test("50-robot + 2-tow full warehouse safety audit (baseline normal, 200s): zero hard-constraint violations", () => {
  runAudited50CarScenario({
    name: "50car-baseline-normal-200s",
    scenarioId: "normal",
    durationS: 200,
    seed: 20261111,
    mode: "baseline"
  });
});

test("50-robot + 2-tow full warehouse safety audit (baseline double11 burst, 200s): zero hard-constraint violations", () => {
  runAudited50CarScenario({
    name: "50car-baseline-double11-200s",
    scenarioId: "double11",
    durationS: 200,
    seed: 20261111,
    mode: "baseline",
    burst: {from: 85, to: 340}
  });
});

test("50-robot + 2-tow full warehouse safety audit (combined+04+eta2b logical budget, 180s): zero hard-constraint violations", () => {
  runAudited50CarScenario({
    name: "50car-combined-04-eta2b-180s",
    scenarioId: "normal",
    durationS: 180,
    seed: 20261111,
    mode: "combined"
  });
});

test("50-robot combined+04+eta2b: double11 surge and ebb through 660s", () => {
  runAudited50CarScenario({
    name: "combined-double11-ebb", scenarioId: "double11", durationS: 660,
    seed: 20261111, mode: "combined", burst: {from: 85, to: 340}
  });
});
