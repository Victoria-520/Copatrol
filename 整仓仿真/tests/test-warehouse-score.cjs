"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {compareRuns, scoreOrders} = require("../cli/warehouse-score.cjs");

const epsilon = 1e-7;
test("first pickup uses the actual service start, including the 90-second boundary", () => {
  const orders = [
    {id: "exact", releaseAtS: 10, firstPickupStartS: 100, deliveredAtS: 120},
    {id: "late", releaseAtS: 10, firstPickupStartS: 105},
    {id: "pending", releaseAtS: 10},
    {id: "young", releaseAtS: 25},
    {id: "future", releaseAtS: 140}
  ];
  assert.equal(scoreOrders(orders, 99, epsilon).firstPickup.violations, 0);
  const due = scoreOrders(orders, 100, epsilon);
  assert.deepEqual(due.firstPickup, {
    limitS: 90, onTime: 1, lateStarted: 0, overdueUnstarted: 2, notDueUnstarted: 1, violations: 2
  });
  assert.equal(due.released, 4);
  assert.equal(due.delivered, 0);
  const later = scoreOrders(orders, 120, epsilon);
  assert.deepEqual(later.firstPickup, {
    limitS: 90, onTime: 1, lateStarted: 1, overdueUnstarted: 2, notDueUnstarted: 0, violations: 3
  });
  assert.equal(later.delivered, 1);
  assert.equal(later.backlog, 3);
  assert.equal(later.delays.delivered.p95S, 110);
  assert.equal(later.backlogAreaOrderS, 425);
});

test("comparison finds a one-violation tradeoff on both sides of the recorded cutoff", () => {
  const config = {checkpoints: [600, 650], recordedCutoffS: 600, arrivalCutoffS: 600, epsilon};
  function run(label, orders) {
    return {
      schemaVersion: 1, label, config, safety: {status: "passed"}, orders,
      checkpoints: config.checkpoints.map(timeS => ({timeS, ...scoreOrders(orders, timeS, epsilon)}))
    };
  }
  const baseline = run("baseline", [
    {id: "a", releaseAtS: 490, firstPickupStartS: 550, deliveredAtS: 620},
    {id: "b", releaseAtS: 490, firstPickupStartS: 560, deliveredAtS: 630},
    {id: "c", releaseAtS: 490, firstPickupStartS: 565, deliveredAtS: 640}
  ]);
  const combined = run("combined", [
    {id: "a", releaseAtS: 490, firstPickupStartS: 581, deliveredAtS: 590},
    {id: "b", releaseAtS: 490, firstPickupStartS: 550, deliveredAtS: 595},
    {id: "c", releaseAtS: 490, firstPickupStartS: 555}
  ]);
  const [pair] = compareRuns([baseline, combined]).comparisons;
  assert.deepEqual(pair.oneMoreTimeout[0].windows, [
    {fromS: 590, toS: 595, includesEnd: false, extraDeliveries: 1, afterRecordedCutoff: false},
    {fromS: 595, toS: 600, includesEnd: false, extraDeliveries: 2, afterRecordedCutoff: false},
    {fromS: 600, toS: 620, includesEnd: false, extraDeliveries: 2, afterRecordedCutoff: true},
    {fromS: 620, toS: 630, includesEnd: false, extraDeliveries: 1, afterRecordedCutoff: true}
  ]);
  assert.equal(pair.checkpoints[0].extraDeliveriesForExactlyOneMorePickupViolation, 2);
  assert.equal(pair.checkpoints[0].metricsDisagree, true);
  assert.equal(pair.throughputLeadReversals.length, 1);
  assert.equal(pair.throughputLeadReversals[0].to.timeS, 640);
  assert.throws(() => compareRuns([baseline, {...combined, safety: {status: "failed"}}]), /Safety checks failed/);
});
