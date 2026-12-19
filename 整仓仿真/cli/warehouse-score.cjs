// @ts-check
"use strict";

const assert = require("node:assert/strict");
const PICKUP_LIMIT_S = 90;

/** @param {number[]} samples @param {string} [unit] */
function distribution(samples, unit = "S") {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = fraction => sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  return {
    count: sorted.length,
    ["p50" + unit]: percentile(.50),
    ["p95" + unit]: percentile(.95),
    ["max" + unit]: sorted.at(-1) ?? null
  };
}

/** @param {EstimateOrder} order @param {number} timeS @param {number} [epsilon] */
function pickupOutcome(order, timeS, epsilon = 1e-7) {
  const dueAtS = order.releaseAtS + PICKUP_LIMIT_S;
  if (order.firstPickupStartS != null && order.firstPickupStartS <= timeS + epsilon) {
    return order.firstPickupStartS <= dueAtS + epsilon ? "onTime" : "lateStarted";
  }
  return timeS >= dueAtS - epsilon ? "overdueUnstarted" : "notDueUnstarted";
}

/** @param {EstimateOrder[]} orders @param {number} timeS @param {number} [epsilon] */
function scoreOrders(orders, timeS, epsilon = 1e-7) {
  const pickup = {limitS: PICKUP_LIMIT_S, onTime: 0, lateStarted: 0, overdueUnstarted: 0, notDueUnstarted: 0};
  const delivered = [], unfinished = [];
  let backlogAreaOrderS = 0;
  for (const order of orders) {
    if (order.releaseAtS > timeS + epsilon) continue;
    pickup[pickupOutcome(order, timeS, epsilon)]++;
    const deliveredAtS = order.deliveredAtS;
    if (deliveredAtS != null && deliveredAtS <= timeS + epsilon) {
      delivered.push(deliveredAtS - order.releaseAtS);
      backlogAreaOrderS += deliveredAtS - order.releaseAtS;
    } else {
      const ageS = Math.max(0, timeS - order.releaseAtS);
      unfinished.push(ageS);
      backlogAreaOrderS += ageS;
    }
  }
  const released = delivered.length + unfinished.length;
  return {
    released,
    delivered: delivered.length,
    deliveredPerMinute: timeS > 0 ? 60 * delivered.length / timeS : null,
    backlog: unfinished.length,
    backlogAreaOrderS,
    firstPickup: {...pickup, violations: pickup.lateStarted + pickup.overdueUnstarted},
    delays: {
      delivered: distribution(delivered),
      unfinished: distribution(unfinished),
      unfinishedFraction: released ? unfinished.length / released : null
    }
  };
}

function observationWindows(checkpoints) {
  let previous = {timeS: 0, released: 0, delivered: 0, backlog: 0, backlogAreaOrderS: 0, firstPickup: {violations: 0}};
  return checkpoints.map(current => {
    const seconds = current.timeS - previous.timeS;
    assert(seconds > 0, "Window ends must increase");
    const delivered = current.delivered - previous.delivered;
    const row = {
      fromS: previous.timeS, toS: current.timeS, arrivals: current.released - previous.released,
      delivered, deliveredPerMinute: 60 * delivered / seconds,
      newPickupViolations: current.firstPickup.violations - previous.firstPickup.violations,
      backlogChange: current.backlog - previous.backlog,
      meanBacklog: (current.backlogAreaOrderS - previous.backlogAreaOrderS) / seconds
    };
    previous = current;
    return row;
  });
}

function pairTimeline(left, right, untilS, afterS, recordedCutoffS, epsilon) {
  const events = new Set([0, untilS]);
  if (afterS <= untilS) events.add(afterS);
  if (recordedCutoffS <= untilS) events.add(recordedCutoffS);
  for (const run of [left, right]) {
    for (const order of run.orders) {
      for (const timeS of [order.releaseAtS + PICKUP_LIMIT_S, order.deliveredAtS]) {
        if (timeS != null && timeS <= untilS) events.add(timeS);
      }
    }
  }
  const deltas = [...events].sort((a, b) => a - b).map(timeS => {
    const a = scoreOrders(left.orders, timeS, epsilon);
    const b = scoreOrders(right.orders, timeS, epsilon);
    return {
      timeS,
      deliveredDelta: b.delivered - a.delivered,
      pickupViolationsDelta: b.firstPickup.violations - a.firstPickup.violations
    };
  });
  const throughputLeadReversals = [], complianceLeadReversals = [];
  let previousThroughputLead = null, previousComplianceLead = null;
  const oneMoreTimeout = [];
  for (let index = 0; index < deltas.length; index++) {
    const point = deltas[index];
    if (point.deliveredDelta !== 0) {
      if (previousThroughputLead && Math.sign(previousThroughputLead.deliveredDelta) !== Math.sign(point.deliveredDelta)) {
        throughputLeadReversals.push({from: previousThroughputLead, to: point, arrivalClosed: point.timeS >= afterS});
      }
      previousThroughputLead = point;
    }
    if (point.pickupViolationsDelta !== 0) {
      if (previousComplianceLead && Math.sign(previousComplianceLead.pickupViolationsDelta) !== Math.sign(point.pickupViolationsDelta)) {
        complianceLeadReversals.push({from: previousComplianceLead, to: point, arrivalClosed: point.timeS >= afterS});
      }
      previousComplianceLead = point;
    }
    if (point.pickupViolationsDelta === 1 && point.deliveredDelta > 0) {
      const next = deltas[index + 1];
      const previous = oneMoreTimeout.at(-1);
      const afterRecordedCutoff = point.timeS >= recordedCutoffS;
      if (previous?.toS === point.timeS && previous.extraDeliveries === point.deliveredDelta &&
          previous.afterRecordedCutoff === afterRecordedCutoff) {
        previous.toS = next?.timeS ?? untilS;
        previous.includesEnd = next === undefined;
      } else {
        oneMoreTimeout.push({
          fromS: point.timeS, toS: next?.timeS ?? untilS,
          includesEnd: next === undefined, extraDeliveries: point.deliveredDelta, afterRecordedCutoff
        });
      }
    }
  }
  return {throughputLeadReversals, complianceLeadReversals, oneMoreTimeout};
}

const ALGORITHM_CONFIG_KEYS = new Set([
  "coordinationVariant",
  "prefixHorizonS",
  "coordinationBudgetMs",
  "coordinationLocalGuidance",
  "coordinationTraffic",
  "coordinationCertifiedHomes",
  "coordinationJointTree",
  "coordinationCommitAnchors",
  "coordinationAnchorGroupOverrides",
  "coordinationBatchPriority",
  "coordinationOnlineDispatch",
  "coordinationJointParkingRepair",
  "coordinationRelay",
  "directTwoOrderSwap",
  "coordinationStableStraight",
  "coordinationKnownBlockerMemo",
  "experimentalSinglePendingPickupEta",
  "legalChargeHold",
  "experimentalUrgentSlot",
  "coordinationSafeTakeSend",
  "old5SecondPenQuote",
  "lateRecovery04",
  "eta2b",
  "eta2bPreTailReject",
  "budgetMode",
  "logicalUnitsPerMs",
  "burstQueuePriority",
  "energyDefer15A",
  "etaSameOutRespectFixedStop",
  "coordinationFutureParkingRecovery",
  "commitWindowS"
]);

function observationConfig(config) {
  const compatible = {};
  for (const [key, value] of Object.entries(config ?? {})) {
    if (ALGORITHM_CONFIG_KEYS.has(key) || key.startsWith("coordination") || key.startsWith("experimental")) continue;
    compatible[key] = value;
  }
  return compatible;
}

function compareRuns(runs) {
  assert(runs.length >= 2, "Provide at least two benchmark results");
  const [first] = runs;
  const identifiers = new Set();
  for (const run of runs) {
    assert.equal(run.schemaVersion, first.schemaVersion, "Benchmark schema differs");
    assert.deepEqual(observationConfig(run.config), observationConfig(first.config), "Benchmark conditions differ");
    assert(!identifiers.has(run.label), "Duplicate run label " + run.label);
    identifiers.add(run.label);
    assert.deepEqual(run.orders.map(({id, releaseAtS}) => [id, releaseAtS]),
      first.orders.map(({id, releaseAtS}) => [id, releaseAtS]), "Order stream differs");
    assert.equal(run.safety.status, "passed", "Safety checks failed for " + run.label);
  }
  const rankings = first.config.checkpoints.map(timeS => {
    const outcomes = runs.map(run => ({label: run.label, ...run.checkpoints.find(row => row.timeS === timeS)}));
    const byDeliveries = [...outcomes].sort((a, b) => b.delivered - a.delivered || a.label.localeCompare(b.label));
    const byPickupCompliance = [...outcomes].sort((a, b) =>
      a.firstPickup.violations - b.firstPickup.violations || a.label.localeCompare(b.label));
    const byComplianceThenDeliveries = [...outcomes].sort((a, b) =>
      a.firstPickup.violations - b.firstPickup.violations || b.delivered - a.delivered || a.label.localeCompare(b.label));
    return {
      timeS,
      byDeliveries: byDeliveries.map(row => ({label: row.label, delivered: row.delivered})),
      byPickupCompliance: byPickupCompliance.map(row => ({
        label: row.label, pickupViolations: row.firstPickup.violations
      })),
      byComplianceThenDeliveries: byComplianceThenDeliveries.map(row => row.label)
    };
  });

  const comparisons = [];
  for (let a = 0; a < runs.length; a++) {
    for (let b = a + 1; b < runs.length; b++) {
      const reference = runs[a], alternative = runs[b];
      const checkpoints = reference.checkpoints.map((left, index) => {
        const right = alternative.checkpoints[index];
        const deliveredDelta = right.delivered - left.delivered;
        const pickupViolationsDelta = right.firstPickup.violations - left.firstPickup.violations;
        return {
          timeS: left.timeS, deliveredDelta, pickupViolationsDelta,
          metricsDisagree: deliveredDelta * pickupViolationsDelta > 0,
          extraDeliveriesForExactlyOneMorePickupViolation:
            pickupViolationsDelta === 1 && deliveredDelta > 0 ? deliveredDelta : null
        };
      });
      const {arrivalCutoffS, recordedCutoffS, epsilon} = first.config;
      const untilS = first.config.checkpoints.at(-1);
      const forward = pairTimeline(reference, alternative, untilS, arrivalCutoffS, recordedCutoffS, epsilon);
      const reverse = pairTimeline(alternative, reference, untilS, arrivalCutoffS, recordedCutoffS, epsilon);
      comparisons.push({
        reference: reference.label, alternative: alternative.label, checkpoints,
        throughputLeadReversals: forward.throughputLeadReversals,
        complianceLeadReversals: forward.complianceLeadReversals,
        oneMoreTimeout: [
          {run: alternative.label, relativeTo: reference.label, windows: forward.oneMoreTimeout},
          {run: reference.label, relativeTo: alternative.label, windows: reverse.oneMoreTimeout}
        ]
      });
    }
  }
  return {
    schemaVersion: first.schemaVersion, observation: observationConfig(first.config), rankings, comparisons,
    safety: runs.map(({label, safety}) => ({label, ...safety}))
  };
}

function lateDeliveryPenalty(late) {
  if (typeof globalThis.WarehouseCoordinationScore?.lateDeliveryPenalty === "function") {
    return globalThis.WarehouseCoordinationScore.lateDeliveryPenalty(late);
  }
  const d = Math.max(0, Number(late) || 0);
  return Math.min(d, 10)
    + 2 * Math.max(0, Math.min(d, 15) - 10)
    + 3 * Math.max(0, Math.min(d, 60) - 15)
    + 5 * Math.max(0, Math.min(d, 120) - 60)
    + 8 * Math.max(0, d - 120)
    + 10 * Math.min(1, Math.max(0, (d - 2) / 3));
}

function resolveFirstLoadCompleteS(order, world, timeS, epsilon) {
  const ledgerEntry = world?.burstFirstLoadLedger?.firstComplete?.get(order.id);
  if (ledgerEntry && Number.isFinite(ledgerEntry.completedAt) && ledgerEntry.completedAt <= timeS + epsilon) {
    return ledgerEntry.completedAt;
  }
  if (Number.isFinite(order.firstLoadCompleteS) && order.firstLoadCompleteS <= timeS + epsilon) {
    return order.firstLoadCompleteS;
  }
  if (Number.isFinite(order.firstPickupStartS)) {
    if (Number.isFinite(order.pickupS)) {
      const estimated = order.firstPickupStartS + order.pickupS;
      const status = order.status ?? order.lastStatus;
      if (estimated <= timeS + epsilon || status === "onboard" || status === "delivered") {
        return estimated;
      }
      return null;
    }
    const status = order.status ?? order.lastStatus;
    if (status === "onboard" || status === "delivered") {
      return order.firstPickupStartS;
    }
  }
  return null;
}

/**
 * @param {WarehouseInstance|null} world
 * @param {EstimateOrder[]} orderList
 * @param {{hardConstraints?:HardEvidence, skipSnapshotAudit?:boolean}} [options]
 */
function normalizeHardConstraints(world, orderList, options = {}) {
  const provided = options.hardConstraints ?? null;
  let source = provided;
  if (!source && world && options.skipSnapshotAudit !== true &&
      globalThis.WarehouseData && globalThis.WarehouseMotion) {
    const {auditWorldSnapshot} = require("./scenario-checks.cjs");
    source = auditWorldSnapshot(world, orderList, {collect: true});
  }
  // A missing or negative counter must never turn into a clean bill of health.
  // Returning null preserves the distinction between "zero" and "not observed".
  const counts = {
    collisions: source?.collisions,
    overload: source?.overload ?? source?.overloadViolations,
    lostCargo: source?.lostCargo ?? source?.lostOrDuplicatedCargo,
    illegalReservations: source?.illegalReservations,
    energyViolations: source?.energyViolations,
    narrowLaneViolations: source?.narrowLaneViolations
  };
  const values = Object.values(counts);
  const valid = x => Number.isSafeInteger(x) && x >= 0;
  // A second field may contradict otherwise complete counters. Fail closed
  // on explicit failures and never upgrade an explicit unknown to "audited".
  const total = values.every(valid) ? values.reduce((s,x)=>s+x,0) : null;
  const conflict = Boolean(source && (
    (source.totalViolations != null && source.totalViolations !== total) ||
    (source.overloadViolations != null && source.overloadViolations !== counts.overload) ||
    (source.lostOrDuplicatedCargo != null && source.lostOrDuplicatedCargo !== counts.lostCargo)));
  const audited = Boolean(source && !conflict && valid(total) &&
    (!Object.hasOwn(source,"audited") || source.audited === true) &&
    (!Object.hasOwn(source,"passed") || typeof source.passed === "boolean") &&
    (!Object.hasOwn(source,"totalViolations") || valid(source.totalViolations)) &&
    (!Object.hasOwn(source,"violations") || Array.isArray(source.violations)) &&
    source.auditScope !== "none");
  const failed = Boolean(source && (conflict || source.passed === false || source.error ||
    values.some(x => x != null && (!valid(x) || x !== 0)) || source.violations?.length));
  return {
    ...Object.fromEntries(Object.entries(counts).map(([key,x]) => [key,valid(x) ? x : null])),
    totalViolations: audited ? total : null,
    passed: failed ? false : (audited ? true : null),
    auditScope: !audited ? "none" : provided ? (provided.auditScope ?? "provided") : "final-snapshot",
    audited
  };
}

/**
 * @param {EstimateOrder[]} orders
 * @param {WarehouseInstance|null} [world]
 * @param {{timeS?:number, epsilon?:number, hardConstraints?:HardEvidence, skipSnapshotAudit?:boolean}} [options]
 */
function summarizeWindows(orders, world = null, options = {}) {
  const orderList = Array.isArray(orders) ? orders : (world?.orders ?? []);
  const epsilon = options?.epsilon ?? globalThis.WarehouseMotion?.EPS ?? 1e-7;
  let timeS = options?.timeS;
  if (!Number.isFinite(timeS)) {
    if (Number.isFinite(world?.time)) {
      timeS = world.time;
    } else {
      timeS = 0;
      for (const order of orderList) {
        if (Number.isFinite(order.releaseAtS) && order.releaseAtS > timeS) timeS = order.releaseAtS;
        if (Number.isFinite(order.firstPickupStartS) && order.firstPickupStartS > timeS) timeS = order.firstPickupStartS;
        if (Number.isFinite(order.deliveredAtS) && order.deliveredAtS > timeS) timeS = order.deliveredAtS;
      }
    }
  }

  let released = 0;
  let within90 = 0, lateStarted90 = 0, overdueUnstarted90 = 0, notDueUnstarted90 = 0;
  let within300 = 0, late300 = 0, overdueUnfinished300 = 0;
  let lateDeliveryPenaltyDelivered = 0, lateDeliveryPenaltyUnfinished = 0;
  let firstLoadWithin600 = 0, firstLoadGrace600To603 = 0, firstLoadAfter603 = 0;
  let unfinishedNotLoaded = 0, overdueNotLoaded600 = 0, overdueNotLoaded603 = 0;
  let finalOutWithin600 = 0;
  const deliveredLatencies = [];
  const unfinishedAges = [];
  let pendingUnassigned = 0, assignedUnpicked = 0, onboard = 0;

  for (const order of orderList) {
    if (order.releaseAtS > timeS + epsilon) continue;
    released++;

    const outcome90 = pickupOutcome(order, timeS, epsilon);
    if (outcome90 === "onTime") within90++;
    else if (outcome90 === "lateStarted") lateStarted90++;
    else if (outcome90 === "overdueUnstarted") overdueUnstarted90++;
    else notDueUnstarted90++;

    const firstLoadAtS = resolveFirstLoadCompleteS(order, world, timeS, epsilon);
    if (firstLoadAtS != null) {
      if (firstLoadAtS <= order.releaseAtS + 600 + epsilon) firstLoadWithin600++;
      else if (firstLoadAtS <= order.releaseAtS + 603 + epsilon) firstLoadGrace600To603++;
      else firstLoadAfter603++;
    } else {
      unfinishedNotLoaded++;
      if (timeS > order.releaseAtS + 600 + epsilon) overdueNotLoaded600++;
      if (timeS > order.releaseAtS + 603 + epsilon) overdueNotLoaded603++;
    }

    const deliveredAtS = order.deliveredAtS;
    if (deliveredAtS != null && deliveredAtS <= timeS + epsilon) {
      const latencyS = deliveredAtS - order.releaseAtS;
      deliveredLatencies.push(latencyS);
      if (deliveredAtS <= order.releaseAtS + 300 + epsilon) {
        within300++;
      } else {
        late300++;
        lateDeliveryPenaltyDelivered += lateDeliveryPenalty(deliveredAtS - (order.releaseAtS + 300));
      }
      if (deliveredAtS <= order.releaseAtS + 600 + epsilon) {
        finalOutWithin600++;
      }
    } else {
      const ageS = Math.max(0, timeS - order.releaseAtS);
      unfinishedAges.push(ageS);
      if (timeS > order.releaseAtS + 300 + epsilon) {
        overdueUnfinished300++;
        lateDeliveryPenaltyUnfinished += lateDeliveryPenalty(timeS - (order.releaseAtS + 300));
      }
      const status = order.status ?? order.lastStatus;
      if (status === "onboard") onboard++;
      else if (status === "reserved") assignedUnpicked++;
      else if (status === "waiting") pendingUnassigned++;
      else if (order.firstPickupStartS != null && order.firstPickupStartS <= timeS + epsilon) onboard++;
      else pendingUnassigned++;
    }
  }

  if (world && typeof world.summary === "function" && Math.abs((world.time ?? timeS) - timeS) <= epsilon) {
    const ws = world.summary();
    pendingUnassigned = ws.pending;
    assignedUnpicked = ws.reserved;
    onboard = ws.onboard;
  }

  const deliveredCount = deliveredLatencies.length;
  const unfinishedCount = unfinishedAges.length;
  const latencyDist = distribution(deliveredLatencies, "S");
  const meanS = deliveredCount ? deliveredLatencies.reduce((sum, x) => sum + x, 0) / deliveredCount : null;
  const waitingDist = distribution(unfinishedAges, "S");
  const maxWaitingAgeS = unfinishedAges.length ? waitingDist.maxS : 0;
  const violations90 = lateStarted90 + overdueUnstarted90;

  return {
    timeS,
    releasedCount: released,
    deliveredCount,
    deliveredPerMinute: timeS > 0 ? 60 * deliveredCount / timeS : null,
    unfinishedCount,
    unfinishedRatio: released ? unfinishedCount / released : null,
    window90: {
      limitS: PICKUP_LIMIT_S,
      within90,
      lateStarted: lateStarted90,
      overdueUnstarted: overdueUnstarted90,
      notDueUnstarted: notDueUnstarted90,
      violations90,
      rate90: released ? within90 / released : null
    },
    window300: {
      limitS: 300,
      within300,
      late300,
      overdueUnfinished300,
      rate300: released ? within300 / released : null,
      lateDeliveryPenaltyDelivered,
      lateDeliveryPenaltyUnfinished,
      lateDeliveryPenaltyTotal: lateDeliveryPenaltyDelivered + lateDeliveryPenaltyUnfinished
    },
    window600: {
      limitS: 600,
      within600: firstLoadWithin600,
      grace600To603: firstLoadGrace600To603,
      after603: firstLoadAfter603,
      unfinishedNotLoaded,
      overdueNotLoaded600,
      overdueNotLoaded603,
      finalOutWithin600
    },
    window603: {
      limitS: 603,
      within600: firstLoadWithin600,
      grace: firstLoadGrace600To603,
      within603: firstLoadWithin600 + firstLoadGrace600To603,
      after603: firstLoadAfter603,
      overdueNotLoaded603
    },
    latency: {
      ...latencyDist,
      meanS
    },
    backlog: {
      total: unfinishedCount,
      unfinishedCount,
      unfinishedRatio: released ? unfinishedCount / released : null,
      maxWaitingAgeS,
      waitingAge: waitingDist,
      pendingUnassigned,
      assignedUnpicked,
      onboard
    },
    hardConstraints: normalizeHardConstraints(world, orderList, options)
  };
}

function comparePerOrderDiff(runA, runB, options = {}) {
  const ordersA = Array.isArray(runA) ? runA : (runA?.orders ?? []);
  const ordersB = Array.isArray(runB) ? runB : (runB?.orders ?? []);
  const epsilon = options?.epsilon ?? 1e-9;
  const mapA = new Map(ordersA.map(order => [order.id, order]));
  const mapB = new Map(ordersB.map(order => [order.id, order]));
  assert(mapA.size === ordersA.length && mapB.size === ordersB.length, "Duplicate order IDs in A/A comparison");
  const allIds = [...new Set([...mapA.keys(), ...mapB.keys()])].sort();

  let diffOrders = 0;
  let pickupDiffOrders = 0;
  let presenceMismatchCount = 0;
  let maxDeltaS = 0;
  let maxPickupDeltaS = 0;
  const missingInA = [];
  const missingInB = [];
  const samples = [];

  for (const id of allIds) {
    const a = mapA.get(id);
    const b = mapB.get(id);
    if (!a || !b) {
      diffOrders++;
      presenceMismatchCount++;
      if (!a) missingInA.push(id);
      if (!b) missingInB.push(id);
      if (samples.length < 20) {
        samples.push({id, deliveredAtA: a?.deliveredAtS ?? null, deliveredAtB: b?.deliveredAtS ?? null, deltaS: null});
      }
      continue;
    }

    const delA = a.deliveredAtS ?? null;
    const delB = b.deliveredAtS ?? null;
    let deliveryDiffers = false;
    let deltaS = 0;
    if (delA === null && delB === null) {
      deliveryDiffers = false;
    } else if (delA === null || delB === null) {
      deliveryDiffers = true;
      presenceMismatchCount++;
      deltaS = Infinity;
    } else {
      deltaS = Math.abs(delA - delB);
      deliveryDiffers = deltaS > epsilon;
    }

    const pickA = a.firstPickupStartS ?? null;
    const pickB = b.firstPickupStartS ?? null;
    let pickupDiffers = false;
    let pickupDeltaS = 0;
    if (pickA === null && pickB === null) {
      pickupDiffers = false;
    } else if (pickA === null || pickB === null) {
      pickupDiffers = true;
      pickupDeltaS = Infinity;
    } else {
      pickupDeltaS = Math.abs(pickA - pickB);
      pickupDiffers = pickupDeltaS > epsilon;
    }

    if (deliveryDiffers) {
      diffOrders++;
      if (deltaS > maxDeltaS) maxDeltaS = deltaS;
    }
    if (pickupDiffers) {
      pickupDiffOrders++;
      if (pickupDeltaS > maxPickupDeltaS) maxPickupDeltaS = pickupDeltaS;
    }
    if ((deliveryDiffers || pickupDiffers) && samples.length < 20) {
      samples.push({
        id,
        deliveredAtA: delA,
        deliveredAtB: delB,
        deltaS: Number.isFinite(deltaS) ? deltaS : null,
        pickupAtA: pickA,
        pickupAtB: pickB,
        pickupDeltaS: Number.isFinite(pickupDeltaS) ? pickupDeltaS : null
      });
    }
  }

  const totalOrders = allIds.length;
  const diffPct = totalOrders ? (100 * diffOrders) / totalOrders : 0;
  return {
    totalOrders,
    diffOrders,
    diffPct,
    maxDeltaS,
    pickupDiffOrders,
    maxPickupDeltaS,
    presenceMismatchCount,
    missingInA,
    missingInB,
    identical: diffOrders === 0 && pickupDiffOrders === 0 && missingInA.length === 0 && missingInB.length === 0,
    samples
  };
}

module.exports = {
  PICKUP_LIMIT_S,
  comparePerOrderDiff,
  compareRuns,
  distribution,
  lateDeliveryPenalty,
  observationConfig,
  observationWindows,
  pickupOutcome,
  scoreOrders,
  summarizeWindows
};
