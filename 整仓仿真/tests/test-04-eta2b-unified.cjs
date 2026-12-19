"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");

const SIM_ROOT = path.resolve(__dirname, "..");

// Load canonical single-source engine modules directly in Node WITHOUT loading web/worker.js.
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

const {comparePerOrderDiff, lateDeliveryPenalty: cliLateDeliveryPenalty} = require("../cli/warehouse-score.cjs");
const {auditWorldSnapshot} = require("../cli/scenario-checks.cjs");

function snapshotWorld(world) {
  return {
    time: world.time,
    summary: world.summary(),
    orders: world.orders.map(o => ({
      id: o.id,
      releaseAtS: o.releaseAtS,
      firstPickupStartS: o.firstPickupStartS ?? null,
      deliveredAtS: o.deliveredAtS ?? null,
      status: o.status,
      carrier: o.carrier ?? null
    })),
    vehicles: world.vehicles.map(v => ({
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

test("WarehouseCoordination04 and WarehouseCoordinationEta2b run directly in Node CLI without web/worker.js", () => {
  assert.equal(typeof globalThis.WarehouseCoordination04, "object", "WarehouseCoordination04 must be registered");
  assert.equal(typeof globalThis.WarehouseCoordinationEta2b, "object", "WarehouseCoordinationEta2b must be registered");
  assert.equal(typeof globalThis.createWarehouseWorker, "undefined", "web/worker.js must NOT be loaded in Node CLI context");

  const durationS = 75;
  const seed = 20261217;
  const orders = WarehouseData.makeOrders("normal", seed, durationS, 12);
  const w = new WarehouseSimulation.World({
    id: "normal",
    name: "node-cli-04-eta2b",
    seed,
    durationS,
    orderCutoffS: durationS,
    inputRate: 12,
    nearbyDispatch: true,
    budgetMode: "logical",
    coordinationVariant: "combined",
    prefixHorizonS: 30,
    coordinationBudgetMs: 200,
    coordinationLocalGuidance: true,
    coordinationTraffic: true,
    lateRecovery04: true,
    eta2b: true,
    eta2bPreTailReject: true,
    orderRecords: orders,
    fault: {robotId: "R46", atS: Infinity}
  });

  w.advance(durationS, false);
  const summary = w.summary();
  assert(summary.delivered > 0, `Expected real deliveries in Node CLI combined+04+eta2b, got ${summary.delivered}`);
  assert(w.coordinationMetrics.rounds > 0, "Expected coordination rounds > 0");

  const snap = auditWorldSnapshot(w, orders, {collect: true});
  assert.equal(snap.passed, true, `Snapshot audit failed: ${JSON.stringify(snap.violations.slice(0, 3))}`);
});

test("Exact single-source parity: Node World and offline Browser createWarehouseWorker(false) Blob produce identical deliveries and vehicle states", async () => {
  const durationS = 90;
  const seed = 20261111;
  const baseOrders = WarehouseData.makeOrders("normal", seed, durationS, 12);
  const cloneOrders = () => baseOrders.map(o => ({
    ...o,
    dimensionsM: {...o.dimensionsM},
    eligibleTypes: [...o.eligibleTypes]
  }));

  const sharedConfig = {
    id: "normal",
    name: "single-source-parity",
    seed,
    durationS,
    orderCutoffS: durationS,
    inputRate: 12,
    nearbyDispatch: true,
    budgetMode: "logical",
    coordinationVariant: "combined",
    prefixHorizonS: 30,
    coordinationBudgetMs: 200,
    coordinationLocalGuidance: true,
    coordinationTraffic: true,
    lateRecovery04: true,
    eta2b: true,
    eta2bPreTailReject: true,
    fault: {robotId: "R46", atS: Infinity}
  };

  // (a) Node CLI World advancing with the exact same 0.20s frame stepping as web/worker.js
  const nodeWorld = new WarehouseSimulation.World({
    ...sharedConfig,
    orderRecords: cloneOrders()
  });
  const stepCount = Math.ceil(durationS / 0.20);
  for (let i = 1; i <= stepCount; i++) {
    nodeWorld.advance(durationS * i / stepCount, false);
  }
  const nodeSnap = snapshotWorld(nodeWorld);

  // (b) Offline Browser Blob worker via web/index.html -> createWarehouseWorker(false)
  const webDir = path.join(SIM_ROOT, "web");
  const html = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  let workerBlob = null;
  const page = vm.createContext({
    performance,
    Blob,
    URL: {
      createObjectURL(blob) {
        workerBlob = blob;
        return "test:parity-worker";
      },
      revokeObjectURL() {}
    },
    Worker: class {}
  });
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = attrs.match(/src="([^"]+)"/)?.[1];
    if (src === "view.js") break;
    if (src?.endsWith("prefix-trial-ui.js")) continue;
    vm.runInContext(src ? fs.readFileSync(path.join(webDir, src), "utf8") : body, page);
  }
  vm.runInContext("createWarehouseWorker(false)", page);
  assert(workerBlob, "createWarehouseWorker(false) must build a Blob");

  const messages = [];
  const workerSelf = {
    postMessage(msg) {
      if (msg.type === "error") throw new Error("Worker error: " + msg.message);
      messages.push(msg);
    }
  };
  const workerCtx = vm.createContext({performance, self: workerSelf});
  vm.runInContext(await workerBlob.text(), workerCtx);

  // Pass config WITHOUT explicitly repeating lateRecovery04/eta2b to also verify
  // worker native defaults match Node's explicit combined+04+eta2b flags!
  const workerConfig = {
    ...sharedConfig,
    lateRecovery04: undefined,
    eta2b: undefined,
    eta2bPreTailReject: undefined,
    orderRecords: cloneOrders()
  };
  workerCtx.self.onmessage({data: {type: "init", config: workerConfig, selected: "R01"}});
  assert.equal(messages[0].type, "ready");
  workerCtx.self.onmessage({data: {type: "advance", until: durationS, selected: "R01"}});
  assert.equal(messages.at(-1).type, "frames");

  const workerWorld = workerCtx.self.__getWorld();
  assert(workerWorld, "Worker must expose __getWorld()");
  // Normalize across vm.Context realm prototypes while preserving exact values
  const workerSnap = JSON.parse(JSON.stringify(snapshotWorld(workerWorld)));

  // Assert exact single-source parity!
  assert(nodeSnap.summary.delivered > 0, `Expected real deliveries (> 0), got ${nodeSnap.summary.delivered}`);
  assert.equal(workerSnap.summary.delivered, nodeSnap.summary.delivered,
    `Delivered count mismatch: worker=${workerSnap.summary.delivered} vs node=${nodeSnap.summary.delivered}`);
  assert.deepEqual(workerSnap.summary, nodeSnap.summary, "World summary must match identically");

  const diff = comparePerOrderDiff(nodeSnap, workerSnap);
  assert.equal(diff.diffOrders, 0, `Per-order delivery diff must be 0, got ${diff.diffOrders}: ${JSON.stringify(diff.samples.slice(0, 5))}`);
  assert.equal(diff.pickupDiffOrders, 0, `Per-order pickup diff must be 0, got ${diff.pickupDiffOrders}`);
  assert.equal(diff.maxDeltaS, 0, `Expected maxDeltaS === 0, got ${diff.maxDeltaS}`);
  assert.equal(diff.identical, true, "Node and Browser Worker per-order outcomes must be identical");
  assert.deepEqual(workerSnap.vehicles, nodeSnap.vehicles, "Final vehicle states must match identically between Node and Worker");
});

test("WarehouseCoordinationScore.lateDeliveryPenalty matches exact piecewise formula across all segments, 0, negative, and NaN inputs", () => {
  const enginePenalty = WarehouseCoordinationScore.lateDeliveryPenalty;
  assert.equal(typeof enginePenalty, "function");

  // Invalid / non-positive inputs -> 0
  for (const input of [NaN, undefined, null, "", -100, -0.001, 0]) {
    assert.equal(enginePenalty(input), 0, `lateDeliveryPenalty(${String(input)}) must be 0`);
    assert.equal(cliLateDeliveryPenalty(input), 0, `CLI lateDeliveryPenalty(${String(input)}) must be 0`);
  }

  // Exact piecewise boundary and interior verification:
  // min(d,10) + 2*max(0,min(d,15)-10) + 3*max(0,min(d,60)-15) + 5*max(0,min(d,120)-60) + 8*max(0,d-120) + 10*min(1,max(0,(d-2)/3))
  const exactCases = [
    [1, 1],
    [2, 2],
    [3.5, 3.5 + 5],
    [5, 5 + 10],
    [10, 10 + 10],
    [12, 10 + 4 + 10],
    [15, 10 + 10 + 10],
    [30, 10 + 10 + 45 + 10],
    [60, 10 + 10 + 135 + 10],
    [90, 10 + 10 + 135 + 150 + 10],
    [120, 10 + 10 + 135 + 300 + 10],
    [150, 10 + 10 + 135 + 300 + 240 + 10]
  ];
  for (const [late, expected] of exactCases) {
    assert(Math.abs(enginePenalty(late) - expected) < 1e-12,
      `late=${late}: engine=${enginePenalty(late)} expected=${expected}`);
    assert.equal(cliLateDeliveryPenalty(late), enginePenalty(late),
      `CLI and engine penalty disagree at late=${late}`);
  }

  // Strict non-decreasing monotonicity on dense grid 0..200
  let prev = 0;
  for (let d = 0; d <= 200; d += 0.5) {
    const val = enginePenalty(d);
    assert(Number.isFinite(val) && val >= prev - 1e-12, `Non-monotonic penalty at d=${d}: ${val} < ${prev}`);
    assert.equal(cliLateDeliveryPenalty(d), val, `CLI/engine mismatch at d=${d}`);
    prev = val;
  }
});
