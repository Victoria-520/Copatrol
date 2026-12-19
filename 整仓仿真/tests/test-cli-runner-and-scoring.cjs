"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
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

const {summarizeWindows, comparePerOrderDiff, lateDeliveryPenalty} = require("../cli/warehouse-score.cjs");
const {auditWorldSnapshot} = require("../cli/scenario-checks.cjs");
const runner = require("../cli/experiment-runner.cjs");
const serveWeb = require("../scripts/serve-web.cjs");

test("warehouse-score summarizeWindows accurately computes 90s, 300s+penalty, 600s/603s, P50/P95, backlog split, and hardConstraints", () => {
  // Evaluation cutoff timeS = 700
  const orders = [
    // O1: fast & on-time everywhere (90s ok, 300s ok, 600s ok, latency = 120)
    {id: "O1", releaseAtS: 10, pickupS: 2, firstPickupStartS: 40, firstLoadCompleteS: 42, deliveredAtS: 130, status: "delivered"},
    // O2: late pickup (>90s), delivered late (>300s by 20s), firstLoad <= 600s (latency = 320)
    {id: "O2", releaseAtS: 20, pickupS: 3, firstPickupStartS: 120, firstLoadCompleteS: 123, deliveredAtS: 340, status: "delivered"},
    // O3: delivered late (>300s by 350s), firstLoad in grace (600 < 602 <= 603), finalOut > 600 (latency = 650)
    {id: "O3", releaseAtS: 0, pickupS: 2, firstPickupStartS: 600, firstLoadCompleteS: 602, deliveredAtS: 650, status: "delivered"},
    // O4: unfinished onboard, firstLoad > 603 (605), overdue > 300 by 390s (age = 690)
    {id: "O4", releaseAtS: 10, pickupS: 2, firstPickupStartS: 613, firstLoadCompleteS: 615, deliveredAtS: null, status: "onboard"},
    // O5: unfinished reserved (assigned unpicked), overdue 90s & 300s & 600s & 603s (age = 650)
    {id: "O5", releaseAtS: 50, pickupS: 2, firstPickupStartS: null, firstLoadCompleteS: null, deliveredAtS: null, status: "reserved"},
    // O6: unfinished waiting (pending unassigned), young (not due for 90s, age = 50)
    {id: "O6", releaseAtS: 650, pickupS: 2, firstPickupStartS: null, firstLoadCompleteS: null, deliveredAtS: null, status: "waiting"},
    // O7: released AFTER cutoff -> excluded
    {id: "O7", releaseAtS: 750, pickupS: 2, firstPickupStartS: null, firstLoadCompleteS: null, deliveredAtS: null, status: "waiting"}
  ];

  const clean = summarizeWindows(orders, null, {
    timeS: 700,
    hardConstraints: {collisions: 0, overload: 0, lostCargo: 0, illegalReservations: 0, energyViolations: 0, narrowLaneViolations: 0}
  });

  assert.equal(clean.timeS, 700);
  assert.equal(clean.releasedCount, 6);
  assert.equal(clean.deliveredCount, 3);
  assert.equal(clean.unfinishedCount, 3);
  assert.equal(clean.unfinishedRatio, 0.5);

  // 90s window: O1 onTime, O2/O3/O4 lateStarted (3), O5 overdueUnstarted (1), O6 notDueUnstarted (1)
  assert.equal(clean.window90.within90, 1);
  assert.equal(clean.window90.lateStarted, 3);
  assert.equal(clean.window90.overdueUnstarted, 1);
  assert.equal(clean.window90.notDueUnstarted, 1);
  assert.equal(clean.window90.violations90, 4);

  // 300s window + lateDeliveryPenalty
  assert.equal(clean.window300.within300, 1);
  assert.equal(clean.window300.late300, 2);
  assert.equal(clean.window300.overdueUnfinished300, 2);
  const expectedDelPen = lateDeliveryPenalty(20) + lateDeliveryPenalty(350);
  const expectedUnfPen = lateDeliveryPenalty(390) + lateDeliveryPenalty(350);
  assert(Math.abs(clean.window300.lateDeliveryPenaltyDelivered - expectedDelPen) < 1e-9);
  assert(Math.abs(clean.window300.lateDeliveryPenaltyUnfinished - expectedUnfPen) < 1e-9);
  assert(Math.abs(clean.window300.lateDeliveryPenaltyTotal - (expectedDelPen + expectedUnfPen)) < 1e-9);

  // 600s / 603s first-load windows
  assert.equal(clean.window600.within600, 2); // O1, O2
  assert.equal(clean.window600.grace600To603, 1); // O3 (602)
  assert.equal(clean.window600.after603, 1); // O4 (605)
  assert.equal(clean.window600.unfinishedNotLoaded, 2); // O5, O6
  assert.equal(clean.window600.overdueNotLoaded600, 1); // O5 (age 650)
  assert.equal(clean.window600.overdueNotLoaded603, 1); // O5 (age 650)
  assert.equal(clean.window600.finalOutWithin600, 2); // O1 (120), O2 (320)
  assert.equal(clean.window603.within603, 3);

  // Latency distribution (delivered: [120, 320, 650])
  assert.equal(clean.latency.count, 3);
  assert.equal(clean.latency.p50S, 320);
  assert.equal(clean.latency.p95S, 650);
  assert.equal(clean.latency.maxS, 650);
  assert(Math.abs(clean.latency.meanS - (120 + 320 + 650) / 3) < 1e-9);

  // Backlog split
  assert.equal(clean.backlog.total, 3);
  assert.equal(clean.backlog.pendingUnassigned, 1); // O6
  assert.equal(clean.backlog.assignedUnpicked, 1); // O5
  assert.equal(clean.backlog.onboard, 1); // O4
  assert.equal(clean.backlog.maxWaitingAgeS, 690);

  // Hard constraints pass vs fail
  assert.equal(clean.hardConstraints.passed, true);
  assert.equal(clean.hardConstraints.totalViolations, 0);

  const violated = summarizeWindows(orders, null, {
    timeS: 700,
    hardConstraints: {collisions: 1, overload: 0, lostCargo: 0, illegalReservations: 0, energyViolations: 0, narrowLaneViolations: 0}
  });
  assert.equal(violated.hardConstraints.passed, false);
  assert.equal(violated.hardConstraints.totalViolations, 1);
});

test("warehouse-score comparePerOrderDiff detects exact equality, delivery shifts, presence mismatches, and missing orders", () => {
  const a = [
    {id: "P1", firstPickupStartS: 10, deliveredAtS: 50},
    {id: "P2", firstPickupStartS: 20, deliveredAtS: 80},
    {id: "P3", firstPickupStartS: 30, deliveredAtS: null}
  ];
  const same = comparePerOrderDiff(a, a.map(o => ({...o})));
  assert.equal(same.identical, true);
  assert.equal(same.diffOrders, 0);
  assert.equal(same.diffPct, 0);
  assert.equal(same.maxDeltaS, 0);

  const shifted = [
    {id: "P1", firstPickupStartS: 10, deliveredAtS: 50},
    {id: "P2", firstPickupStartS: 21.5, deliveredAtS: 84.25},
    {id: "P3", firstPickupStartS: 30, deliveredAtS: 110},
    {id: "P4", firstPickupStartS: 40, deliveredAtS: 120}
  ];
  const diff = comparePerOrderDiff(a, shifted);
  assert.equal(diff.identical, false);
  assert.equal(diff.totalOrders, 4);
  assert.equal(diff.diffOrders, 3); // P2 shifted, P3 null->110, P4 missing in A
  assert.equal(diff.pickupDiffOrders, 1); // P2 pickup shifted by 1.5s
  assert.equal(diff.presenceMismatchCount, 2); // P3 and P4
  assert.deepEqual(diff.missingInA, ["P4"]);
  assert.deepEqual(diff.missingInB, []);
  assert.equal(diff.maxDeltaS, Infinity);
  assert.equal(diff.maxPickupDeltaS, 1.5);
});

test("scenario-checks auditWorldSnapshot detects injected energy < 0, cargo overload, collision/overlap, obstacle overlap, and lost/duplicated cargo under {collect: true}", () => {
  function makeCleanWorld() {
    const orders = WarehouseData.makeOrders("normal", 20261217, 20, 12);
    const w = new WarehouseSimulation.World({
      id: "normal",
      name: "snapshot-injection-test",
      seed: 20261217,
      durationS: 30,
      orderCutoffS: 20,
      inputRate: 12,
      nearbyDispatch: true,
      budgetMode: "logical",
      coordinationVariant: "baseline",
      orderRecords: orders,
      fault: {robotId: "R46", atS: Infinity}
    });
    w.advance(10, false);
    const clean = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(clean.passed, true, `Baseline world should be clean: ${JSON.stringify(clean.violations)}`);
    return {w, orders};
  }

  // 1. Injected negative energy (< 0)
  {
    const {w, orders} = makeCleanWorld();
    w.robots[0].energy = -0.25;
    const res = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(res.passed, false);
    assert(res.energyViolations >= 1, "Must detect negative energy floor violation");
  }

  // 2. Injected cargo overload (weight + volume + maxItemEdgeM on S vehicle)
  {
    const {w, orders} = makeCleanWorld();
    const sCar = w.robots.find(r => r.type === "S");
    const heavyOrder = w.orders[0];
    heavyOrder.status = "onboard";
    heavyOrder.carrier = sCar.id;
    heavyOrder.weightKg = 50; // S maxKg is 12
    heavyOrder.dimensionsM = {length: 0.6, width: 0.5, height: 0.5}; // S maxItemEdgeM is 0.34
    heavyOrder.volumeM3 = 0.15; // 150L > S maxL 42L
    sCar.cargo.push(heavyOrder);
    const res = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(res.passed, false);
    assert(res.overloadViolations >= 1, "Must detect cargo overload violation");
  }

  // 3. Injected vehicle-vehicle overlap
  {
    const {w, orders} = makeCleanWorld();
    const a = w.robots[0];
    const b = w.robots[1];
    a.plan = null;
    b.plan = null;
    a.at = [10, 1.8];
    b.at = [10.05, 1.8];
    const res = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(res.passed, false);
    assert(res.collisions >= 1, "Must detect vehicle-vehicle overlap collision");
  }

  // 4. Injected warehouse obstacle intersection (inside 货架1: x=5.6..19.3, y=4.6..6.2)
  {
    const {w, orders} = makeCleanWorld();
    const v = w.robots[0];
    v.plan = null;
    v.at = [10.0, 5.4];
    const res = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(res.passed, false);
    assert(res.collisions >= 1, "Must detect robot intersecting shelf obstacle");
  }

  // 5. Injected lost/duplicated cargo (order marked onboard without being in any vehicle.cargo)
  {
    const {w, orders} = makeCleanWorld();
    const released = w.orders[0];
    if (released.status === "waiting") {
      const q = w.pending.get(released.pickupPortId);
      const idx = q.findIndex(item => item === released);
      if (idx >= 0) q.splice(idx, 1);
    }
    released.status = "onboard";
    released.carrier = w.robots[0].id;
    const res = auditWorldSnapshot(w, orders, {collect: true});
    assert.equal(res.passed, false);
    assert(res.lostOrDuplicatedCargo >= 1, "Must detect lost/unaccounted onboard cargo");
  }
});

test("experiment-runner Track A --aa and --resume work cleanly and enforce Track B zero-observer-effect", () => {
  // Track B must forbid --audit (observer effect)
  assert.throws(() => runner.main(["--track=wall", "--audit", "--duration=10"]), /require logical clock/i);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "copatrol-runner-test-"));
  const outPath = path.join(tmpDir, "aa-report.json");
  const csvPath = path.join(tmpDir, "aa-report.csv");
  const origWrite = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const argv = [
      "--track=logical",
      "--aa",
      "--mode=baseline",
      "--scenario=normal",
      "--synthetic",
      "--seed=20261217",
      "--duration=30",
      `--out=${outPath}`,
      `--csv=${csvPath}`
    ];
    const report1 = runner.main(argv);
    assert.equal(report1.passed, true);
    assert.equal(report1.runs.length, 2);
    assert.equal(report1.aa.diffOrders, 0);
    assert.equal(report1.aa.diffPct, 0);
    assert.equal(report1.aa.identical, true);
    assert.equal(fs.existsSync(outPath), true);
    assert.equal(fs.existsSync(csvPath), true);
    const csvLines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
    assert.equal(csvLines.length, 3, "CSV must have header + 2 AA run rows");

    // Simulate interrupted run: drop A2 from saved JSON and mark A1 with a sentinel so we prove --resume reuses A1
    const saved = JSON.parse(fs.readFileSync(outPath, "utf8"));
    saved.runs[0].resumeSentinel = "kept-from-checkpoint";
    saved.runs = [saved.runs[0]];
    fs.writeFileSync(outPath, JSON.stringify(saved, null, 2), "utf8");

    const report2 = runner.main([...argv, "--resume"]);
    assert.equal(report2.passed, true);
    assert.equal(report2.runs.length, 2);
    assert.equal(report2.runs[0].resumeSentinel, "kept-from-checkpoint", "--resume must reuse completed A1 without recomputing");
    assert.equal(report2.runs[1].resumeSentinel, undefined, "--resume must compute missing A2");
    assert.equal(report2.aa.diffOrders, 0);
    assert.equal(report2.aa.identical, true);
  } finally {
    process.stdout.write = origWrite;
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test("scripts/serve-web.cjs blocks path traversal, null bytes, malformed URIs, and non-GET/HEAD methods", async () => {
  const resolvedRoot = path.resolve(serveWeb.ROOT_DIR);

  // Relative / backslash traversal must return 403 Forbidden
  for (const evil of [
    "../package.json",
    "../../etc/passwd",
    "web/../../package.json",
    "/..\\package.json",
    "/%5c..%5cpackage.json"
  ]) {
    const res = serveWeb.resolveSafePath(evil);
    assert.equal(res.status, 403, `Expected 403 for traversal path "${evil}", got ${JSON.stringify(res)}`);
  }

  // Rooted POSIX traversal must never escape ROOT_DIR (either 403 or clamped strictly inside ROOT_DIR)
  for (const rooted of [
    "/../package.json",
    "/../../etc/passwd",
    "/%2e%2e/package.json",
    "/web/%2e%2e/%2e%2e/package.json",
    "/web/..%2f..%2fpackage.json"
  ]) {
    const res = serveWeb.resolveSafePath(rooted);
    if (res.status === 200) {
      assert(res.fullPath.startsWith(resolvedRoot + path.sep),
        `Traversal path "${rooted}" escaped ROOT_DIR: ${res.fullPath}`);
      assert.notEqual(res.fullPath, path.resolve(resolvedRoot, "..", "package.json"),
        `Traversal path "${rooted}" resolved to parent package.json`);
    } else {
      assert.equal(res.status, 403, `Unexpected status ${res.status} for "${rooted}"`);
    }
  }

  assert.equal(serveWeb.resolveSafePath("/web/index.html%00.js").status, 400);
  assert.equal(serveWeb.resolveSafePath("/%E0%A4%A").status, 400);

  const ok = serveWeb.resolveSafePath("/web/index.html");
  assert.equal(ok.status, 200);
  assert.equal(ok.fullPath, path.join(serveWeb.ROOT_DIR, "web", "index.html"));

  // Live ephemeral HTTP server check
  const server = serveWeb.createServer(serveWeb.ROOT_DIR);
  await new Promise(resolve => {server.listen(0, "127.0.0.1", resolve)});
  const {port} = server.address();

  const request = (method, reqPath) => new Promise((resolve, reject) => {
    const req = http.request({host: "127.0.0.1", port, method, path: reqPath}, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({status: res.statusCode, headers: res.headers, body}));
    });
    req.on("error", reject);
    req.end();
  });

  try {
    const rootRes = await request("GET", "/");
    assert.equal(rootRes.status, 302);
    assert.equal(rootRes.headers.location, "/web/index.html#normal");

    const indexRes = await request("GET", "/web/index.html");
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers["content-type"], /text\/html/);

    // Traversal requests must NEVER serve parent repository package.json
    const trav1 = await request("GET", "/%2e%2e/package.json");
    assert(trav1.status === 403 || trav1.status === 404, `Expected 403/404 for /%2e%2e/package.json, got ${trav1.status}`);
    assert(!trav1.body.includes("copatrol-warehouse"), "Parent package.json leaked via /%2e%2e/package.json");

    const trav2 = await request("GET", "/%5c..%5cpackage.json");
    assert.equal(trav2.status, 403, `Expected 403 for backslash traversal, got ${trav2.status}`);

    const postRes = await request("POST", "/web/index.html");
    assert.equal(postRes.status, 405);
  } finally {
    await new Promise(resolve => {server.close(resolve)});
  }
});
