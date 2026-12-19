'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const runner = require(path.join(ROOT, 'cli', 'experiment-runner.cjs'));
const checks = require(path.join(ROOT, 'cli', 'scenario-checks.cjs'));
const { auditScenario } = require(path.join(ROOT, 'cli', 'scenario-audit.cjs'));
const { comparePerOrderDiff } = require(path.join(ROOT, 'cli', 'warehouse-score.cjs'));
const viewHelpers = require(path.join(ROOT, 'web', 'view.js'));

runner.loadEngine();

const PHASE2_TRACKA_BASELINE = path.join(ROOT, 'cli', 'baselines', 'phase2-trackA-aa-combined.json');
const CANONICAL_CSV_PATH = path.join(ROOT, '数据', 'CoPatrol_日常600秒包裹明细.csv');

test('P3-1: Default 60m×38m map validates cleanly and preserves geometry, fleet and historical Track A under its original parking direction', t => {
  runner.reloadEngineForMap('warehouse-l60x38');
  const pack = WarehouseMapPacks.get('warehouse-l60x38');
  assert(pack, 'Built-in warehouse-l60x38 map pack must exist');

  const check = WarehouseData.validateMapPack(pack);
  assert.equal(check.valid, true, `Expected valid map pack, got errors: ${check.errors.join('; ')}`);
  assert.equal(check.errors.length, 0);

  const D = WarehouseData;
  const M = WarehouseMotion;
  assert.equal(D.mapId, 'warehouse-l60x38');
  assert.equal(D.boundary.length, 6);
  assert.deepEqual(D.boundary, [[0, 0], [44, 0], [44, 9], [60, 9], [60, 38], [0, 38]]);
  assert.equal(M.WIDTH, 60);
  assert.equal(M.HEIGHT, 38);
  assert.equal(D.inputs.length, 10);
  assert.equal(D.outputs.length, 10);
  assert.equal(D.charges.length, 10);
  assert.equal(D.repairs.length, 4);
  assert.equal(D.hubDocks.length, 2);
  assert.equal(D.fleet.length, 50);
  assert.equal(D.towHomes.length, 2);
  assert.equal(D.stagingBays.length, 22);
  assert.deepEqual(D.narrowLanes.map(l => l.id), ['S01', 'F-SVC']);
  assert.deepEqual(D.terrains.map(t => t.id), ['G-慢速地面', 'G-上坡']);
  assert.equal(D.shelves.length, 17);
  assert.equal(D.barriers.length, 9);

  // Track A normal 180s combined+04+eta2b numeric equivalence against saved Phase 2 baseline
  const baselineDoc = JSON.parse(fs.readFileSync(PHASE2_TRACKA_BASELINE, 'utf8'));
  const expectedRun = baselineDoc.runs[0];
  assert(expectedRun && Array.isArray(expectedRun.orders), 'Saved Phase 2 Track A baseline must contain orders');

  const scenario = runner.loadScenario('normal');
  const orderBundle = runner.buildOrders({ scenario, seed: 20261111, durationS: 180 });
  const armConfig = runner.parseArmSpec('combined+04+eta2b');
  // Retain the archived control and its exact assertions. Isolate the historical
  // reverse-bay heuristic here only. Production forward costs have separate
  // Dijkstra equivalence and A/A tests, and a new clean-tree benchmark.
  t.mock.method(WarehouseMotion, "staticRouteFrom", (type, origin) =>
    bay => WarehouseMotion.staticRouteDistance(type, bay, origin));
  const actualRun = runner.runSingleExperiment({
    runId: 'p3-trackA-parity',
    track: 'logical',
    arm: 'A1',
    armConfig,
    scenario,
    orders: orderBundle.orders,
    durationS: 180,
    drainS: 0,
    seed: 20261111
  });

  const diff = comparePerOrderDiff(expectedRun.orders, actualRun.orders);
  assert.equal(diff.diffOrders, 0, `Expected 0 diff orders, got ${diff.diffOrders} (${JSON.stringify(diff.samples.slice(0, 3))})`);
  assert.equal(diff.diffPct, 0);
  assert.equal(diff.maxDeltaS, 0);
  assert.equal(diff.identical, true);
  assert.equal(actualRun.worldSummary.delivered, expectedRun.worldSummary.delivered);
});

test('Production parking direction: 180s CSV, exact A/A and separate action audit on unmodified runtime', () => {
  runner.reloadEngineForMap('warehouse-l60x38');
  const scenario = runner.loadScenario('normal'), seed = 20261111, durationS = 180;
  const tape = runner.buildOrders({scenario, seed, durationS});
  assert.equal(tape.source, 'csv');
  assert.equal(tape.orderSha256, JSON.parse(fs.readFileSync(PHASE2_TRACKA_BASELINE, 'utf8')).workload.orderSha256);
  const paired = runner.runTrackAA({scenario, seed, durationS, drainS: 0, orders: tape.orders,
    armConfig: runner.parseArmSpec('combined+04+eta2b'), audit: true});
  assert.equal(paired.aa.diffPct, 0);
  assert.equal(paired.aa.exactRecords, true);
  assert.equal(paired.auditMatches, true);
  assert.equal(paired.postAudits[0].windows.hardConstraints.totalViolations, 0);
  assert.equal(paired.passed, true);
  const forward = JSON.parse(fs.readFileSync(path.join(ROOT, 'cli', 'baselines',
    'stage1-e57e2d6', 'trace180.json'), 'utf8'));
  assert.equal(forward.tape, tape.orderSha256);
  assert.equal(forward.gitDirty, false);
  assert.equal(forward.orders.length, 65);
  assert.equal(forward.delivered, 23);
  assert.equal(paired.runs[0].worldSummary.delivered, forward.delivered);
  // A/A above is exact. Across Node and CPU builds, allow only the engine's
  // own time epsilon. A missing event or a change of ownership stays a failure.
  for (const [i, actual] of paired.runs[0].orders.entries()) {
    const saved = forward.orders[i];
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(saved).sort());
    for (const field of Object.keys(actual)) {
      const name = actual.id + ' ' + field;
      if (typeof actual[field] === 'number' && typeof saved[field] === 'number') {
        assert.ok(Math.abs(actual[field] - saved[field]) <= WarehouseMotion.EPS, name);
      } else {
        assert.equal(actual[field], saved[field], name);
      }
    }
  }
});

test('P3-2: Universal map switching loads warehouse-compact (36m×24m, 18+1), passes parking & 90s safety audits, and restores default', () => {
  try {
    runner.reloadEngineForMap('warehouse-compact');
    const D = WarehouseData;
    const M = WarehouseMotion;

    assert.equal(D.mapId, 'warehouse-compact');
    assert.equal(M.WIDTH, 36);
    assert.equal(M.HEIGHT, 24);
    assert.equal(M.COLS, 145);
    assert.equal(M.ROWS, 97);
    assert.equal(D.fleet.length, 18);
    assert.equal(D.towHomes.length, 1);

    const compactPack = WarehouseMapPacks.get('warehouse-compact');
    const packCheck = D.validateMapPack(compactPack);
    assert.equal(packCheck.valid, true, `warehouse-compact pack invalid: ${packCheck.errors.join('; ')}`);

    const compactOrders = D.makeOrders('normal', 20261111, 90, 8);
    assert(compactOrders.length > 0, 'Compact map order generator must produce orders');

    const auditWorld = new WarehouseSimulation.World({
      id: 'normal',
      name: 'compact parking audit',
      durationS: 90,
      warmupS: 0,
      seed: 20261111,
      inputRate: 8,
      coordinationVariant: 'baseline',
      orderRecords: runner.cloneOrders(compactOrders),
      budgetMode: 'logical'
    });
    const parkingAudit = WarehouseCoordinationParking.auditParking(auditWorld, { includeParkedRobotEgress: true });
    const blockedLinks = parkingAudit.mainLinks.filter(l => l.status !== 'passable');
    const failedBays = parkingAudit.results.filter(r => r.status !== 'verified');
    const blockedRobots = parkingAudit.parkedRobotEgress.filter(r => r.status !== 'verified');
    assert.equal(blockedLinks.length, 0, `Main link blockers: ${JSON.stringify(blockedLinks)}`);
    assert.equal(failedBays.length, 0, `Staging bay blockers: ${JSON.stringify(failedBays.slice(0, 5))}`);
    assert.equal(blockedRobots.length, 0, `Parked robot egress blockers: ${JSON.stringify(blockedRobots)}`);
    assert(parkingAudit.verifiedPrefixHolds.length > 0, 'Compact map must certify prefix holds');

    for (const variant of ['baseline', 'combined']) {
      const outcome = auditScenario(() => {
        const w = new WarehouseSimulation.World({
          id: 'normal',
          name: `compact-90s-${variant}`,
          durationS: 90,
          warmupS: 0,
          seed: 20261111,
          inputRate: 8,
          coordinationVariant: variant,
          orderRecords: runner.cloneOrders(compactOrders),
          budgetMode: 'logical',
          ...(variant === 'combined'
            ? { prefixHorizonS: 30, lateRecovery04: true, eta2b: true, eta2bPreTailReject: true }
            : {})
        });
        for (let t = 2; t <= 90; t += 2) {
          w.advance(t, false);
          const snap = checks.auditWorldSnapshot(w, w.orders, { collect: true });
          assert.equal(snap.passed, true, `Compact ${variant} violation at t=${t}: ${JSON.stringify(snap.violations)}`);
          assert.equal(snap.collisions, 0);
          assert.equal(snap.narrowLaneViolations, 0);
          assert.equal(snap.overloadViolations, 0);
          assert.equal(snap.lostOrDuplicatedCargo, 0);
          assert.equal(snap.energyViolations, 0);
        }
        return { delivered: w.metrics.delivered, vehicles: w.vehicles.length };
      });
      assert.equal(outcome.vehicles, 19, 'Compact map world must instantiate 18 robots + 1 tow');
      assert(outcome.delivered > 0, `Compact ${variant} must deliver > 0 orders in 90s (got ${outcome.delivered})`);
    }
  } finally {
    runner.reloadEngineForMap('warehouse-l60x38');
  }

  // Verify clean restoration to default 60×38 map
  assert.equal(WarehouseData.mapId, 'warehouse-l60x38');
  assert.equal(WarehouseMotion.WIDTH, 60);
  assert.equal(WarehouseMotion.HEIGHT, 38);
  assert.equal(WarehouseData.fleet.length, 50);
});

test('P3-3: WarehouseData.validateMapPack rejects malformed packs with clear errors', () => {
  const cloneBase = () => JSON.parse(JSON.stringify(WarehouseMapPacks.get('warehouse-compact')));

  // Missing boundary
  const noBoundary = cloneBase();
  delete noBoundary.boundary;
  const r1 = WarehouseData.validateMapPack(noBoundary);
  assert.equal(r1.valid, false);
  assert(r1.errors.some(e => /boundary/i.test(e)), `Expected boundary error, got: ${JSON.stringify(r1.errors)}`);

  // Bad fleet type
  const badFleet = cloneBase();
  badFleet.fleet[0].type = 'INVALID_XL';
  const r2 = WarehouseData.validateMapPack(badFleet);
  assert.equal(r2.valid, false);
  assert(r2.errors.some(e => /fleet/i.test(e)), `Expected fleet error, got: ${JSON.stringify(r2.errors)}`);

  // Out-of-bounds input port (outside 36×24 boundary)
  const oobInput = cloneBase();
  oobInput.inputs[0].at = [999, 999];
  const r3 = WarehouseData.validateMapPack(oobInput);
  assert.equal(r3.valid, false, 'Out-of-bounds input port [999, 999] must be rejected');
  assert(r3.errors.some(e => /inputs|bound|boundary|port/i.test(e)), `Expected port bounds error, got: ${JSON.stringify(r3.errors)}`);

  // Out-of-bounds output port (negative coordinates outside 36×24 boundary)
  const oobOutput = cloneBase();
  oobOutput.outputs[0].at = [-5, 50];
  const r4 = WarehouseData.validateMapPack(oobOutput);
  assert.equal(r4.valid, false, 'Out-of-bounds output port [-5, 50] must be rejected');
  assert(r4.errors.some(e => /outputs|bound|boundary|port/i.test(e)), `Expected port bounds error, got: ${JSON.stringify(r4.errors)}`);
});

test('P3-4: Offline Blob worker emits enriched telemetry and dynamically switches to warehouse-compact', async () => {
  const webDir = path.join(ROOT, 'web');
  const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  let workerBlob = null;
  const page = vm.createContext({
    performance,
    Blob,
    URL: {
      createObjectURL(blob) { workerBlob = blob; return 'test:phase3-worker'; },
      revokeObjectURL() {}
    },
    Worker: class {}
  });
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = attrs.match(/src="([^"]+)"/)?.[1];
    if (src === 'view.js') break;
    if (src?.endsWith('prefix-trial-ui.js')) continue;
    vm.runInContext(src ? fs.readFileSync(path.join(webDir, src), 'utf8') : body, page);
  }
  const normalScenario = vm.runInContext("CoPatrolScenarios.find(s => s.id === 'normal')", page);
  vm.runInContext('createWarehouseWorker(false)', page);
  assert(workerBlob, 'createWarehouseWorker(false) must construct an offline Blob');

  const messages = [];
  const worker = vm.createContext({
    performance,
    self: { postMessage: data => messages.push(data) }
  });
  vm.runInContext(await workerBlob.text(), worker);

  // 1) Default 60×38 init + 20s advance enriched telemetry
  worker.self.onmessage({
    data: {
      type: 'init',
      config: { ...normalScenario, mapId: 'warehouse-l60x38', coordinationVariant: 'baseline' },
      selected: 'R01'
    }
  });
  const readyDefault = messages.at(-1);
  assert.equal(readyDefault.type, 'ready', readyDefault.message);
  assert.equal(readyDefault.budgetMode, 'logical');
  assert.equal(readyDefault.mapId, 'warehouse-l60x38');
  assert.deepEqual({ ...readyDefault.mapMeta }, {
    id: 'warehouse-l60x38',
    name: readyDefault.mapName,
    inputs: 10,
    outputs: 10,
    charges: 10,
    repairs: 4,
    fleet: 50,
    tows: 2
  });
  assert.equal(readyDefault.frames[0].cars.length, 52);

  worker.self.onmessage({ data: { type: 'advance', until: 20, selected: 'R01' } });
  const advDefault = messages.at(-1);
  assert.equal(advDefault.type, 'frames', advDefault.message);
  const frame20 = advDefault.frames.at(-1);
  assert(Math.abs(frame20.time - 20) < 1e-6);
  assert(Array.isArray(frame20.orders) && frame20.orders.length > 0, 'Frame must include released orders telemetry');
  assert(frame20.portQueues && typeof frame20.portQueues === 'object', 'Frame must include portQueues');
  assert(frame20.narrowBusy && Array.isArray(frame20.narrowBusy.S01) && Array.isArray(frame20.narrowBusy['F-SVC']),
    'Frame must include narrowBusy keyed by S01 and F-SVC');
  assert(frame20.chargerBusy && Object.keys(frame20.chargerBusy).length === 10,
    'Frame must include chargerBusy for all 10 chargers');
  assert(Array.isArray(frame20.heatStep), 'Frame must include heatStep array');
  assert(Array.isArray(advDefault.info?.conflictPeers), 'Inspect info must include conflictPeers array');

  const diag = frame20.diagnostics;
  assert(diag && typeof diag === 'object', 'Frame must include diagnostics object');
  for (const key of [
    'p50S', 'p95S', 'viol90', 'late300', 'pen300', 'firstLoad600',
    'corridorBypasses', 'multiOutBatches', 'etaObs', 'inTransitSplices',
    'coordTimeouts', 'coordRounds', 'coordRejections',
    'defer15AHits', 'defer15ADefers', 'defer15ANative'
  ]) {
    assert(Object.hasOwn(diag, key), `Missing diagnostics.${key}`);
  }

  // 2) Dynamic map switch to warehouse-compact (18 robots + 1 tow = 19 vehicles)
  worker.self.onmessage({
    data: {
      type: 'init',
      config: { ...normalScenario, mapId: 'warehouse-compact', coordinationVariant: 'baseline', inputRate: 8 },
      selected: 'R01'
    }
  });
  const readyCompact = messages.at(-1);
  assert.equal(readyCompact.type, 'ready', readyCompact.message);
  assert.equal(readyCompact.mapId, 'warehouse-compact');
  assert.equal(readyCompact.mapMeta.fleet, 18);
  assert.equal(readyCompact.mapMeta.tows, 1);
  assert.equal(readyCompact.frames[0].cars.length, 19);

  worker.self.onmessage({ data: { type: 'advance', until: 10, selected: 'R01' } });
  const advCompact = messages.at(-1);
  assert.equal(advCompact.type, 'frames', advCompact.message);
  const compactFrame = advCompact.frames.at(-1);
  assert(Math.abs(compactFrame.time - 10) < 1e-6);
  assert.equal(compactFrame.cars.length, 19);
  assert.equal(Object.keys(compactFrame.chargerBusy).length, 4);
  assert(Array.isArray(compactFrame.narrowBusy.S01));
  // The actual webpage Blob Worker is the one approved wall-clock entry.
  worker.self.onmessage({data:{type:'init',config:{...normalScenario,mapId:'warehouse-compact',
    coordinationVariant:'combined',budgetMode:'wall',orderRecords:[]},selected:'R01'}});
  assert.equal(messages.at(-1).type,'ready',messages.at(-1).message);
  assert.equal(messages.at(-1).budgetMode,'wall');
  assert.equal(worker.self.__getWorld().budgetClock.mode,'wall');
  worker.self.onmessage({data:{type:'advance',until:1,selected:'R01'}});
  assert.equal(messages.at(-1).type,'frames');
  worker.self.onmessage({data:{type:'init',config:{...normalScenario,mapId:'warehouse-compact',
    coordinationVariant:'combined',budgetMode:'logical',orderRecords:[]},selected:'R01'}});
  assert.equal(messages.at(-1).type,'ready',messages.at(-1).message);
  assert.equal(messages.at(-1).budgetMode,'logical');
  assert.equal(worker.self.__getWorld().budgetClock.mode,'logical');
});

test('P3-5: Phase 3B pure workbench helpers validate CSV, ring buffer, lifecycle/jumps, and report comparisons', () => {
  const {
    parseOrdersCsvText,
    createRingBuffer,
    summarizeOrderLifecycles,
    findJumpTimestamp,
    buildDiagnosticReport,
    compareDiagnosticReports
  } = viewHelpers;

  const defaultData = WarehouseData.buildWarehouseData(WarehouseMapPacks.get('warehouse-l60x38'));
  const compactData = WarehouseData.buildWarehouseData(WarehouseMapPacks.get('warehouse-compact'));

  // 1) parseOrdersCsvText: canonical Chinese CSV
  const canonicalText = fs.readFileSync(CANONICAL_CSV_PATH, 'utf8');
  const parsedCanonical = parseOrdersCsvText(canonicalText, defaultData);
  assert.equal(parsedCanonical.valid, true, `Canonical CSV failed: ${parsedCanonical.errors.join('; ')}`);
  assert(parsedCanonical.orders.length >= 65);
  assert.equal(parsedCanonical.errors.length, 0);

  // Valid English CSV (with compact map)
  const englishCsv = [
    'order_id,release_s,pickup_port,delivery_port,class_id,length_cm,width_cm,height_cm,weight_kg,pickup_s,dropoff_s',
    'ENG-001,1.5,IN01,OUT02,XS,20,15,12,1.2,2,5',
    'ENG-002,4.0,IN04,OUT04,S,28,24,20,3.5,3,5.5'
  ].join('\n');
  const parsedEnglish = parseOrdersCsvText(englishCsv, compactData);
  assert.equal(parsedEnglish.valid, true, `English CSV failed: ${parsedEnglish.errors.join('; ')}`);
  assert.equal(parsedEnglish.orders.length, 2);
  assert.equal(parsedEnglish.orders[0].id, 'ENG-001');
  assert.deepEqual(parsedEnglish.orders[0].eligibleTypes, ['S', 'M', 'L']);

  // Invalid port for compact map (IN10 does not exist in warehouse-compact)
  const badPortCsv = [
    'order_id,release_s,pickup_port,delivery_port,class_id,length_cm,width_cm,height_cm,weight_kg,pickup_s,dropoff_s',
    'BAD-PORT,2.0,IN10,OUT01,XS,20,15,12,1.0,2,5'
  ].join('\n');
  const parsedBadPort = parseOrdersCsvText(badPortCsv, compactData);
  assert.equal(parsedBadPort.valid, false);
  assert(parsedBadPort.errors.some(e => e.includes('IN10')));

  // Negative weight rejected
  const negWeightCsv = [
    'order_id,release_s,pickup_port,delivery_port,class_id,length_cm,width_cm,height_cm,weight_kg,pickup_s,dropoff_s',
    'BAD-WT,2.0,IN01,OUT01,XS,20,15,12,-2.5,2,5'
  ].join('\n');
  const parsedNegWeight = parseOrdersCsvText(negWeightCsv, compactData);
  assert.equal(parsedNegWeight.valid, false);
  assert(parsedNegWeight.errors.length > 0);

  // 2) createRingBuffer: capacity wraparound, get, latest, findByTime
  const rb = createRingBuffer(3);
  assert.equal(rb.capacity, 3);
  assert.equal(rb.length, 0);
  assert.equal(rb.latest(), null);
  assert.equal(rb.findByTime(5), -1);

  for (const t of [1, 2, 3, 4, 5]) rb.push({ time: t, tag: 'f' + t });
  assert.equal(rb.length, 3);
  assert.deepEqual(rb.get(0), { time: 3, tag: 'f3' });
  assert.deepEqual(rb.get(1), { time: 4, tag: 'f4' });
  assert.deepEqual(rb.get(2), { time: 5, tag: 'f5' });
  assert.equal(rb.get(-1), undefined);
  assert.equal(rb.get(3), undefined);
  assert.deepEqual(rb.latest(), { time: 5, tag: 'f5' });
  assert.equal(rb.findByTime(3), 0);
  assert.equal(rb.findByTime(4.2), 1);
  assert.equal(rb.findByTime(10), 2);
  assert.equal(rb.findByTime(0), 0);

  // 3) summarizeOrderLifecycles & findJumpTimestamp
  const synthOrders = [
    { id: 'O1', releaseAtS: 0, pickupPortId: 'IN01', deliveryPortId: 'OUT01', status: 'delivered', firstPickupStartS: 20, firstLoadCompleteS: 22, deliveredAtS: 60, pickupS: 2, dropoffS: 4 },
    { id: 'O2', releaseAtS: 10, pickupPortId: 'IN02', deliveryPortId: 'OUT02', status: 'delivered', firstPickupStartS: 50, firstLoadCompleteS: 53, deliveredAtS: 130, pickupS: 3, dropoffS: 5 },
    { id: 'O3', releaseAtS: 20, pickupPortId: 'IN03', deliveryPortId: 'OUT03', status: 'delivered', firstPickupStartS: 120, firstLoadCompleteS: 123, deliveredAtS: 350, pickupS: 3, dropoffS: 5 },
    { id: 'O4', releaseAtS: 30, pickupPortId: 'IN04', deliveryPortId: 'OUT04', status: 'waiting', firstPickupStartS: null, firstLoadCompleteS: null, deliveredAtS: null, pickupS: 2, dropoffS: 4 }
  ];
  const lc = summarizeOrderLifecycles(synthOrders, 360, 90);
  assert.equal(lc.released, 4);
  assert.equal(lc.delivered, 3);
  assert.equal(lc.pending, 1);
  // Latencies of delivered orders: [60, 120, 330] -> P50 = 120, P95 = 330
  assert.equal(lc.p50S, 120);
  assert.equal(lc.p95S, 330);
  // 90s: O1(20<=90) ok, O2(50<=100) ok, O3(120>110) viol, O4(unstarted at 360>=120) viol -> within90=2, viol90=2
  assert.equal(lc.within90, 2);
  assert.equal(lc.viol90, 2);
  assert.equal(lc.rate90, 0.5);
  // 300s: O1(60<=300) ok, O2(130<=310) ok, O3(350>320, late 30s) late, O4(unstarted at 360>330, late 30s) late
  assert.equal(lc.within300, 2);
  assert.equal(lc.late300, 2);
  assert(lc.pen300 > 0);
  // 600s first-load complete: O1, O2, O3 all completed <= release + 600
  assert.equal(lc.firstLoad600, 3);

  const jumpFrames = [
    { time: 10, burst: 0, diagnostics: { viol90: 0, late300: 0, corridorBypasses: 0 } },
    { time: 86, burst: 1, diagnostics: { viol90: 0, late300: 0, corridorBypasses: 0 } },
    { time: 120, burst: 1, diagnostics: { viol90: 1, late300: 0, corridorBypasses: 0 } },
    { time: 155, burst: 1, diagnostics: { viol90: 1, late300: 0, corridorBypasses: 2 } },
    { time: 330, burst: 2, diagnostics: { viol90: 2, late300: 1, corridorBypasses: 2 } }
  ];
  assert.deepEqual(findJumpTimestamp(jumpFrames, 'burst'), { found: true, time: 86, index: 1 });
  assert.deepEqual(findJumpTimestamp(jumpFrames, 'late90'), { found: true, time: 120, index: 2 });
  assert.deepEqual(findJumpTimestamp(jumpFrames, 'bypass'), { found: true, time: 155, index: 3 });
  assert.deepEqual(findJumpTimestamp(jumpFrames, 'late300'), { found: true, time: 330, index: 4 });
  assert.deepEqual(findJumpTimestamp(jumpFrames.slice(0, 1), 'late300'), { found: false, time: null, index: -1 });

  // 4) buildDiagnosticReport & compareDiagnosticReports (report-v1 vs report-v1 AND report-v1 vs real CLI experiment-v1)
  const cliBaseline = JSON.parse(fs.readFileSync(PHASE2_TRACKA_BASELINE, 'utf8'));
  const cliOrders = cliBaseline.runs[0].orders;

  const reportA = buildDiagnosticReport({
    mapId: 'warehouse-l60x38',
    mapName: defaultData.mapName,
    scenario: 'normal',
    config: { id: 'normal', coordinationVariant: 'baseline', durationS: 180 },
    frame: {
      time: 180,
      stats: { released: cliOrders.length, delivered: 15, backlog: cliOrders.length - 15, pending: 25, reserved: 4, onboard: 21, moving: 8 },
      diagnostics: { coordRounds: 0, coordTimeouts: 0 }
    },
    orders: cliOrders.map((o, idx) => ({
      ...o,
      status: o.lastStatus,
      deliveredAtS: o.deliveredAtS != null ? (idx < 15 ? o.deliveredAtS + 5 : null) : null
    }))
  });
  const reportB = buildDiagnosticReport({
    mapId: 'warehouse-l60x38',
    mapName: defaultData.mapName,
    scenario: 'normal',
    config: { id: 'normal', coordinationVariant: 'combined', prefixHorizonS: 30, durationS: 180 },
    frame: {
      time: 180,
      stats: { released: cliOrders.length, delivered: 19, backlog: cliOrders.length - 19, pending: 22, reserved: 3, onboard: 21, moving: 9 },
      diagnostics: { coordRounds: 80, coordTimeouts: 4 }
    },
    orders: cliOrders.map(o => ({ ...o, status: o.lastStatus }))
  });

  assert.equal(reportA.schemaVersion, 'copatrol-report-v1');
  assert.equal(reportB.schemaVersion, 'copatrol-report-v1');
  assert.equal(reportB.summary.timeoutRate, 5);

  const cmpBrowserVsBrowser = compareDiagnosticReports(reportA, reportB);
  assert.equal(cmpBrowserVsBrowser.schemaA, 'copatrol-report-v1');
  assert.equal(cmpBrowserVsBrowser.schemaB, 'copatrol-report-v1');
  const deliveredRow = cmpBrowserVsBrowser.metrics.find(m => m.key === 'delivered');
  assert.equal(deliveredRow.a, 15);
  assert.equal(deliveredRow.b, 19);
  assert.equal(deliveredRow.delta, 4);
  assert.equal(cmpBrowserVsBrowser.perOrder.common, cliOrders.length);
  assert(cmpBrowserVsBrowser.perOrder.fasterB > 0, 'Report B must show faster deliveries than shifted Report A');

  const cmpBrowserVsCli = compareDiagnosticReports(reportB, cliBaseline);
  assert.equal(cmpBrowserVsCli.schemaA, 'copatrol-report-v1');
  assert.equal(cmpBrowserVsCli.schemaB, 'copatrol-experiment-v1');
  const cliDelivRow = cmpBrowserVsCli.metrics.find(m => m.key === 'delivered');
  assert.equal(cliDelivRow.a, 19);
  assert.equal(cliDelivRow.b, 19);
  assert.equal(cliDelivRow.delta, 0);
  assert.equal(cmpBrowserVsCli.perOrder.common, cliOrders.length);
  assert.equal(cmpBrowserVsCli.perOrder.fasterB, 0);
  assert.equal(cmpBrowserVsCli.perOrder.slowerB, 0);
  assert.equal(cmpBrowserVsCli.perOrder.onlyDeliveredA, 0);
  assert.equal(cmpBrowserVsCli.perOrder.onlyDeliveredB, 0);
});
