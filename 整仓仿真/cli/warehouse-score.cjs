"use strict";

const assert = require("node:assert/strict");
const PICKUP_LIMIT_S = 90;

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

function pickupOutcome(order, timeS, epsilon = 1e-7) {
  const dueAtS = order.releaseAtS + PICKUP_LIMIT_S;
  if (order.firstPickupStartS != null && order.firstPickupStartS <= timeS + epsilon) {
    return order.firstPickupStartS <= dueAtS + epsilon ? "onTime" : "lateStarted";
  }
  return timeS >= dueAtS - epsilon ? "overdueUnstarted" : "notDueUnstarted";
}

function scoreOrders(orders, timeS, epsilon) {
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

module.exports = {compareRuns, distribution, observationConfig, observationWindows, pickupOutcome, scoreOrders};
