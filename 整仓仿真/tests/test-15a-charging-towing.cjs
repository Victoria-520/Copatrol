"use strict";

const assert = require("node:assert/strict");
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

const D = WarehouseData;
const M = WarehouseMotion;
const {World} = WarehouseSimulation;
const {auditScenario} = require("../cli/scenario-audit.cjs");
const {auditWorldSnapshot} = require("../cli/scenario-checks.cjs");

const RESERVE = 10;

test("15A static budget table matches live WarehouseData with zero stale reasons and active defers", () => {
  const table = globalThis.WarehouseStaticBudgetTable;
  assert(table && typeof table === "object", "WarehouseStaticBudgetTable must be loaded");
  assert.equal(table.format, "compact-v1");
  assert.equal(table.versions?.schema, "copatrol-static-budget-v1");
  const keys = Object.keys(table.rows || {});
  assert(keys.length > 0, "Static budget table must contain precomputed rows");
  for (const type of ["S", "M", "L"]) {
    assert(keys.some(k => k.startsWith(type + "|")), `Static budget table missing rows for vehicle type ${type}`);
  }

  const durationS = 45;
  const orders = D.makeOrders("normal", 20261217, durationS, 12);
  const w = new World({
    id: "normal",
    name: "15a-freshness-audit",
    seed: 20261217,
    durationS,
    orderCutoffS: durationS,
    inputRate: 12,
    nearbyDispatch: true,
    budgetMode: "logical",
    coordinationVariant: "combined",
    prefixHorizonS: 30,
    coordinationBudgetMs: 200,
    orderRecords: orders,
    fault: {robotId: "R46", atS: Infinity}
  });

  w.advance(durationS, false);
  const stats = w.energyDefer15AStats;
  assert(stats.lookupHit > 0, `Expected 15A static budget lookup hits, got ${stats.lookupHit}`);
  assert(stats.defer > 0, `Expected 15A energy gate to defer safe probes, got ${stats.defer}`);
  assert.equal(stats.errors, 0, "15A energy gate must produce zero errors");
  for (const rec of stats.records) {
    assert.notEqual(rec.lookupReason, "stale", `Unexpected stale 15A lookup reason: ${JSON.stringify(rec)}`);
    assert(!(rec.reasons || []).some(r => String(r).includes("stale")),
      `Unexpected stale reason in 15A record: ${JSON.stringify(rec)}`);
  }

  const snap = auditWorldSnapshot(w, orders, {collect: true});
  assert.equal(snap.passed, true, `Snapshot audit failed: ${JSON.stringify(snap.violations.slice(0, 3))}`);
  assert.equal(snap.energyViolations, 0);
});

test("Low-battery S/M/L vehicles trigger charging, complete recharge above RESERVE, return to service, and never violate energy floor", () => {
  const durationS = 240;
  const seed = 20261111;
  const lowVehicles = ["R01", "R02", "R03"]; // S, M, L types respectively

  function makeParcel(id, releaseAtS, pickupPortId, deliveryPortId, type) {
    const dims = type === "L"
      ? {length: 0.50, width: 0.42, height: 0.38}
      : type === "M"
        ? {length: 0.36, width: 0.30, height: 0.28}
        : {length: 0.20, width: 0.16, height: 0.12};
    const weightKg = type === "L" ? 15 : type === "M" ? 5 : 1.2;
    const volumeM3 = Number((dims.length * dims.width * dims.height).toFixed(6));
    const eligibleTypes = Object.keys(D.transportProfiles).filter(t =>
      D.cargoFits(D.transportProfiles[t], [{dimensionsM: dims, weightKg, volumeM3}]));
    return {
      id,
      releaseAtS,
      pickupPortId,
      deliveryPortId,
      classId: type === "L" ? "L" : type === "M" ? "M" : "XS",
      dimensionsM: dims,
      weightKg,
      volumeM3,
      eligibleTypes,
      pickupS: type === "L" ? 6 : 2,
      dropoffS: 60 / 9
    };
  }

  for (const variant of ["baseline", "combined"]) {
    // Early traffic exercises concurrent dispatch while R01/R02/R03 charge;
    // post-recharge orders at IN01/IN04 verify recharged robots actively return to service.
    const orders = [
      makeParcel("EARLY-1", 1, "IN02", "OUT01", "S"),
      makeParcel("EARLY-2", 4, "IN03", "OUT02", "M"),
      makeParcel("EARLY-3", 8, "IN05", "OUT07", "S"),
      makeParcel("POST-CHG-S1", 165, "IN04", "OUT07", "S"),
      makeParcel("POST-CHG-M1", 166, "IN01", "OUT07", "M"),
      makeParcel("POST-CHG-L1", 167, "IN01", "OUT07", "L")
    ];
    const tracker = Object.fromEntries(lowVehicles.map(id => [id, {
      sawChargeDrive: false,
      sawCharging: false,
      rechargedAtS: null,
      energyRightAfterCharge: null,
      returnedIdleAfterRecharge: false,
      activeAfterRecharge: false,
      minEnergy: Infinity
    }]));

    const result = auditScenario(() => {
      const w = new World({
        id: "normal",
        name: `charging-lifecycle-${variant}`,
        seed,
        durationS,
        orderCutoffS: durationS,
        inputRate: 12,
        nearbyDispatch: true,
        budgetMode: "logical",
        coordinationVariant: variant,
        ...(variant === "combined" ? {
          prefixHorizonS: 30,
          coordinationBudgetMs: 200
        } : {}),
        initialBattery: {R01: 24, R02: 26, R03: 25},
        orderRecords: orders,
        fault: {robotId: "R46", atS: Infinity}
      });

      for (let t = 0; t <= durationS; t += 2) {
        w.advance(t, false);
        const snap = auditWorldSnapshot(w, orders, {collect: true});
        assert.equal(snap.passed, true,
          `[${variant}] Audit violation at t=${t}: ${JSON.stringify(snap.violations.slice(0, 3))}`);
        assert.equal(snap.energyViolations, 0);

        for (const id of lowVehicles) {
          const v = w.byId.get(id);
          const pose = w.pose(v);
          const tr = tracker[id];
          tr.minEnergy = Math.min(tr.minEnergy, v.energy, w.energyAt(v));
          if (pose.phase === "chargeDrive") tr.sawChargeDrive = true;
          if (pose.phase === "charging") tr.sawCharging = true;
          if (v.chargeCount >= 1 && tr.rechargedAtS === null) {
            tr.rechargedAtS = w.time;
            tr.energyRightAfterCharge = v.energy;
          }
          if (tr.rechargedAtS !== null && v.phase === "idle" && !v.plan) {
            tr.returnedIdleAfterRecharge = true;
          }
          if (tr.rechargedAtS !== null && w.time > tr.rechargedAtS &&
              (["pickupDrive", "pickup", "deliveryDrive", "delivery"].includes(pose.phase) || v.delivered > 0 || v.orderIds.length > 0)) {
            tr.activeAfterRecharge = true;
          }
        }
      }
      return {
        summary: w.summary(),
        chargeCounts: Object.fromEntries(lowVehicles.map(id => [id, w.byId.get(id).chargeCount])),
        finalEnergy: Object.fromEntries(lowVehicles.map(id => [id, w.byId.get(id).energy]))
      };
    });

    assert(result.audit.commits > 0, `[${variant}] Expected audited commits > 0`);
    assert(result.summary.charges >= lowVehicles.length,
      `[${variant}] Expected at least ${lowVehicles.length} completed charges, got ${result.summary.charges}`);
    assert(result.summary.delivered > 0, `[${variant}] Expected real deliveries > 0`);

    for (const id of lowVehicles) {
      const tr = tracker[id];
      assert(result.chargeCounts[id] >= 1, `[${variant}] ${id} must complete charging`);
      assert(tr.sawCharging, `[${variant}] ${id} must enter charging phase`);
      assert(tr.returnedIdleAfterRecharge || tr.activeAfterRecharge,
        `[${variant}] ${id} must return to idle/active service after recharging`);
      assert(tr.minEnergy >= 0, `[${variant}] ${id} dropped below energy floor (${tr.minEnergy})`);
      assert(tr.energyRightAfterCharge > RESERVE,
        `[${variant}] ${id} post-recharge energy (${tr.energyRightAfterCharge}) must exceed RESERVE (${RESERVE})`);
      assert(tr.energyRightAfterCharge >= 85,
        `[${variant}] ${id} expected high post-recharge energy (>= 85), got ${tr.energyRightAfterCharge}`);
      assert(result.finalEnergy[id] > RESERVE,
        `[${variant}] ${id} final energy (${result.finalEnergy[id]}) must remain above RESERVE (${RESERVE})`);
    }
  }

  // Focused 3-vehicle (S, M, L) fleet proof: every low-battery robot must recharge first
  // and then actively pick up and deliver a post-recharge parcel in both baseline & combined.
  const savedFleet = D.fleet.slice();
  const savedTows = D.towHomes.slice();
  try {
    D.fleet.splice(0, D.fleet.length,
      {id: "CHG-S", type: "S", zone: "A", x: 8, y: 7, heading: "east"},
      {id: "CHG-M", type: "M", zone: "A", x: 10.9, y: 0.88, heading: "east"},
      {id: "CHG-L", type: "L", zone: "A", x: 13.2, y: 0.88, heading: "east"}
    );
    D.towHomes.splice(0, D.towHomes.length);

    for (const variant of ["baseline", "combined"]) {
      const postOrders = [
        makeParcel("SVC-S", 150, "IN04", "OUT07", "S"),
        makeParcel("SVC-M", 151, "IN01", "OUT07", "M"),
        makeParcel("SVC-L", 152, "IN01", "OUT07", "L")
      ];
      const w = new World({
        id: "normal",
        name: `post-recharge-service-${variant}`,
        seed,
        durationS: 420,
        orderCutoffS: 420,
        inputRate: 12,
        nearbyDispatch: true,
        budgetMode: "logical",
        coordinationVariant: variant,
        ...(variant === "combined" ? {prefixHorizonS: 40, coordinationBudgetMs: 200} : {}),
        initialBattery: {"CHG-S": 24, "CHG-M": 25, "CHG-L": 25},
        orderRecords: postOrders
      });

      for (let t = 0; t <= 420; t += 2) {
        w.advance(t, false);
        const snap = auditWorldSnapshot(w, postOrders, {collect: true});
        assert.equal(snap.passed, true,
          `[${variant}] 3-car post-charge audit violation at t=${t}: ${JSON.stringify(snap.violations.slice(0, 3))}`);
        if (w.summary().delivered === postOrders.length) break;
      }

      for (const v of w.robots) {
        assert(v.chargeCount >= 1, `[${variant}] ${v.id} must complete charging`);
        assert(v.energy > RESERVE, `[${variant}] ${v.id} energy (${v.energy}) must stay above RESERVE`);
      }
      assert.equal(w.summary().delivered, postOrders.length,
        `[${variant}] All 3 post-recharge parcels must be delivered by recharged fleet (got ${w.summary().delivered}/${postOrders.length})`);
    }
  } finally {
    D.fleet.splice(0, D.fleet.length, ...savedFleet);
    D.towHomes.splice(0, D.towHomes.length, ...savedTows);
  }
});

test("Fault and tow rescue lifecycle obeys stationary fault, positive coupling, towed sweep clearance, cargo conservation, and repair recovery", () => {
  const durationS = 260;
  const seed = 20261111;
  const faultRobotId = "R46"; // Starts inside F-SVC at [43, 30.3] when selected as fault.robotId
  const faultAtS = 6;
  const couplingS = 10;
  const repairS = 14;
  const orders = D.makeOrders("normal", seed, durationS, 12);

  let faultPoseAtBegin = null;
  let sawFaultWaiting = false;
  let sawCoupling = false;
  let sawTowingAndTowed = false;
  let sawRepair = false;
  let repairStartS = null;
  let repairDoneS = null;
  let observedCouplingDurationS = null;
  let observedCoupledTurnCount = 0;

  const result = auditScenario(() => {
    const w = new World({
      id: "normal",
      name: "fault-tow-rescue-audit",
      seed,
      durationS,
      orderCutoffS: durationS,
      inputRate: 12,
      nearbyDispatch: true,
      budgetMode: "logical",
      coordinationVariant: "baseline",
      orderRecords: orders,
      fault: {robotId: faultRobotId, atS: faultAtS, couplingS, repairS, repairIndex: 0}
    });

    const damaged = w.byId.get(faultRobotId);
    const tow = w.byId.get("T-小");
    assert(damaged, "Fault robot R46 must exist");
    assert(tow, "Small tow vehicle T-小 must exist");

    for (let t = 0; t <= durationS; t += 1) {
      w.advance(t, false);
      const snap = auditWorldSnapshot(w, orders, {collect: true});
      assert.equal(snap.passed, true, `Audit violation at t=${t}: ${JSON.stringify(snap.violations.slice(0, 3))}`);

      const dPose = w.pose(damaged);
      const tPose = w.pose(tow);

      if (damaged.phase === "fault") {
        sawFaultWaiting = true;
        if (!faultPoseAtBegin) faultPoseAtBegin = [...damaged.at];
        // Disabled vehicle must NEVER move under its own power while faulted
        assert.equal(damaged.plan, null, `Faulted ${faultRobotId} must not hold a self-propelled plan`);
        assert.equal(damaged.meters, 0, `Faulted ${faultRobotId} must not accumulate self-propelled meters`);
        assert(M.same(damaged.at, faultPoseAtBegin), `Faulted ${faultRobotId} moved from ${faultPoseAtBegin} to ${damaged.at}`);
        assert(M.same(dPose.at, faultPoseAtBegin), `Faulted ${faultRobotId} live pose drifted`);
      }

      if (tow.plan && observedCouplingDurationS === null) {
        const coupleEv = tow.plan.trip.events.find(e => e.done?.kind === "couple" && e.done.id === faultRobotId);
        if (coupleEv) {
          observedCouplingDurationS = coupleEv.t1 - coupleEv.t0;
          const towMoves = tow.plan.trip.events.filter(e => e.car?.id === faultRobotId);
          assert(towMoves.length > 0, "Tow plan must contain explicit towed-consist events");
          for (const ev of towMoves) {
            assert(M.boxesClear(ev.boxes), "Towed consist swept boxes must clear all warehouse obstacles");
            if (ev.car.turn) observedCoupledTurnCount++;
          }
        }
      }

      if (tPose.phase === "coupling") {
        sawCoupling = true;
        assert.equal(damaged.phase, "fault", "Damaged vehicle must still be in fault phase while coupling");
      }

      if (tPose.phase === "towing" && damaged.phase === "towed") {
        sawTowingAndTowed = true;
        const dBody = M.orientedBody(damaged.type, dPose.at, dPose.angle);
        const tBody = M.orientedBody(tow.type, tPose.at, tPose.angle);
        assert(M.boxesClear([dBody.box, tBody.box]), `Towed combination must clear obstacles at t=${t}`);
        assert.equal(M.bodiesOverlap(dBody, tBody), false, `Tow vehicle and towed robot must not overlap at t=${t}`);
      }

      if (damaged.phase === "repair") {
        sawRepair = true;
        if (repairStartS === null) repairStartS = w.time;
      }
      if (w.fault?.phase === "done" && repairDoneS === null) {
        repairDoneS = w.time;
      }
    }

    return {
      summary: w.summary(),
      faultPhase: w.fault?.phase ?? null,
      damagedPhase: damaged.phase,
      damagedAt: [...damaged.at]
    };
  });

  assert.equal(sawFaultWaiting, true, "Must observe faulted waiting state");
  assert.equal(sawCoupling, true, "Must observe positive-duration coupling phase");
  assert.equal(sawTowingAndTowed, true, "Must observe towed combination movement");
  assert.equal(sawRepair, true, "Must observe repair phase");
  assert.equal(observedCouplingDurationS, couplingS, `Coupling duration must equal ${couplingS}s`);
  assert(observedCoupledTurnCount >= 1, "Tow plan must include explicit coupled turn tail-clearance sweep");
  assert(result.audit.towCommits >= 1, "auditScenario must audit at least 1 tow rescue commit");
  assert.equal(result.faultPhase, "done", "Fault lifecycle must reach done");
  assert.equal(result.summary.repairs, 1, "Exactly 1 repair must complete");
  assert(repairDoneS !== null && repairStartS !== null && repairDoneS - repairStartS >= repairS - 1,
    `Repair must consume positive duration ~${repairS}s (observed ${repairDoneS - repairStartS}s)`);
  assert(result.damagedPhase !== "fault" && result.damagedPhase !== "repair",
    `Recovered vehicle should return to service, got phase=${result.damagedPhase}`);
  assert(result.summary.delivered > 0, "Warehouse must continue delivering orders during fault and rescue");
});
