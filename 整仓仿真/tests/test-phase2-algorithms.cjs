'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
for (const m of [
  'warehouse-data', 'budget-clock', 'motion', 'coordination',
  'coordination-parking', 'coordination-score', 'coordination-dispatch',
  'coordination-relay', 'coordination-04', 'coordination-eta2b',
  'coordination-world', 'static-budget-table', 'simulation'
]) {
  require(path.join(ROOT, 'engine', m + '.js'));
}

const checks = require(path.join(ROOT, 'cli/scenario-checks.cjs'));
const { auditScenario } = require(path.join(ROOT, 'cli/scenario-audit.cjs'));
const { comparePerOrderDiff } = require(path.join(ROOT, 'cli/warehouse-score.cjs'));
const CSV_ORDERS = checks.readOrders(path.join(ROOT, '数据/CoPatrol_日常600秒包裹明细.csv'));

const M = WarehouseMotion;
const D = WarehouseData;
const W = WarehouseSimulation.World;

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('P2-1: single-table sorted Reservations matches brute-force oracle across inserts, hold shrinks, trimTail, and cleanup', () => {
  const rng = lcg(20261218);
  const res = new M.Reservations();
  const oracle = [];
  const owners = ['R01', 'R02', 'R03', 'R04', 'R05'];

  const addRec = (owner, x, y, t0, t1, extraRes = []) => {
    const box = [x, y, x + 0.8, y + 0.8];
    const entries = res.blocks([box], extraRes, 0, t1 === Infinity ? Infinity : t1 - t0);
    const added = res.add(entries, t0, owner);
    for (const r of added) oracle.push(r);
    return added;
  };

  const holds = [];
  for (let i = 0; i < 120; i++) {
    const owner = owners[i % owners.length];
    const x = 10 + Math.floor(rng() * 5);
    const y = 10 + Math.floor(rng() * 5);
    const t0 = +(rng() * 60).toFixed(2);
    const isHold = i % 7 === 0;
    const t1 = isHold ? Infinity : +(t0 + 1 + rng() * 12).toFixed(2);
    const extraRes = i % 5 === 0 ? ['S01'] : [];
    const added = addRec(owner, x, y, t0, t1, extraRes);
    if (isHold) holds.push(added);
  }

  // Mutate half the holds in place (Infinity -> finite)
  for (let i = 0; i < holds.length; i += 2) {
    for (const r of holds[i]) r.t1 = r.t0 + 5.5;
  }

  // Trim tail of one owner
  const trimSet = oracle.filter(r => r.owner === 'R05' && r.t0 >= 30);
  res.trimTail(trimSet, 30);
  for (const r of trimSet) r._trimmed = true;
  const activeOracle = () => oracle.filter(r => !r._trimmed && r.t1 > r.t0 + M.EPS);

  const bruteOverlaps = (entries, start, owner) => {
    const out = new Set();
    const live = activeOracle();
    for (const e of entries) {
      const from = start + e.t0, to = start + e.t1;
      for (const b of live) {
        if (b.owner === owner) continue;
        if (b.t1 <= from + M.EPS || b.t0 >= to - M.EPS) continue;
        const shareRes = e.keys.some(k => k.startsWith('@') && b.keys.includes(k));
        if (shareRes || (e.box && b.box && M.intersects(e.box, b.box))) out.add(b.owner);
      }
    }
    return out;
  };

  for (let q = 0; q < 200; q++) {
    const x = 10 + Math.floor(rng() * 5);
    const y = 10 + Math.floor(rng() * 5);
    const start = +(rng() * 65).toFixed(2);
    const dur = +(1 + rng() * 8).toFixed(2);
    const owner = owners[q % owners.length];
    const entries = res.blocks([[x, y, x + 0.8, y + 0.8]], q % 4 === 0 ? ['S01'] : [], 0, dur);
    const actual = res.overlappingOwners(entries, start, owner);
    const expected = bruteOverlaps(entries, start, owner);
    assert.deepEqual([...actual].sort(), [...expected].sort(), `Mismatch at query ${q}`);
  }

  res.cleanup(25);
  for (const [, list] of res.cells) {
    assert(Array.isArray(list), 'Each bucket in single table must remain an Array');
    for (let i = 1; i < list.length; i++) {
      assert(list[i - 1].t0 <= list[i].t0, 'Bucket must remain sorted by t0');
    }
  }
});

test('P2-2: footprint-dependency pathMemo hits on distant move, invalidates on closure and road reopening', () => {
  const world = new W({
    id: 'normal', name: 'pathMemo test', durationS: 100,
    inputRate: 12, coordinationVariant: 'baseline', orderRecords: [], budgetMode: 'logical'
  });
  const v = world.robots[0];
  const from = [...v.at], to = M.portApproach(world.portMap.get('IN04'));
  const runDrive = () => {
    const t = new M.Trip(v.type, from, v.heading);
    world.drive(t, to, v, 'stagingDrive', [], false);
    return t;
  };

  let findCalls = 0;
  const origFind = M.findPath;
  M.findPath = function (...args) { findCalls++; return origFind.apply(this, args); };
  try {
    const t1 = runDrive();
    assert(t1.valid && t1.events.length >= 1, 'Initial drive from robot pose to IN04 must be valid');
    assert.equal(findCalls, 1);

    // Unrelated distant stationary car -> MUST hit pathMemo (no extra findPath)
    world.bookings.add(world.bookings.blocks([[55.0, 34.0, 56.0, 35.0]], [], 0, Infinity), 0, 'FAR_CAR');
    const t2 = runDrive();
    assert(t2.valid && Math.abs(t2.seconds - t1.seconds) < 1e-6);
    assert.equal(findCalls, 1, 'Distant parked vehicle must not invalidate pathMemo');

    // Closure directly on an interior moving segment of t1 -> MUST invalidate
    const seg = t1.events.find(e => !M.same(e.from, e.to) && M.distance(e.from, e.to) >= 1.5) || t1.events[Math.floor(t1.events.length / 2)];
    const mid = [(seg.from[0] + seg.to[0]) / 2, (seg.from[1] + seg.to[1]) / 2];
    const blocker = world.bookings.add(world.bookings.blocks([[mid[0] - 0.5, mid[1] - 0.5, mid[0] + 0.5, mid[1] + 0.5]], [], 0, Infinity), 0, 'BLOCKER');
    const t3 = runDrive();
    assert.equal(findCalls, 2, 'Obstacle on corridor must invalidate pathMemo');
    if (t3.valid) assert(t3.seconds >= t1.seconds - 1e-6);

    // Reopen road -> MUST invalidate detour/blocked cache and recover original optimal route
    for (const r of blocker) r.t1 = 0;
    world.bookings.cleanup(1);
    const t4 = runDrive();
    assert(t4.valid && Math.abs(t4.seconds - t1.seconds) < 1e-6);
    assert.equal(findCalls, 3, 'Reopened road must invalidate detour pathMemo');
  } finally {
    M.findPath = origFind;
  }
});

test('P2-4: rolling in-transit pre-continuation splices cleanly with 0 violations and A/A=0 determinism', () => {
  const run = () => auditScenario(() => {
    const w = new W({
      id: 'normal', name: 'rolling test', durationS: 120, warmupS: 135, seed: 20261111,
      inputRate: 12, coordinationVariant: 'combined', lateRecovery04: true, eta2b: true,
      orderRecords: CSV_ORDERS, budgetMode: 'logical', rollingInTransit: true
    });
    for (let t = 2; t <= 120; t += 2) {
      w.advance(t, false);
      const snap = checks.auditWorldSnapshot(w, w.orders, { collect: true });
      assert.equal(snap.passed, true, 'Zero hard-constraint violations during rolling splice');
    }
    return {
      metrics: { ...w.coordinationMetrics },
      orders: w.orders.map(o => ({ id: o.id, deliveredAtS: o.deliveredAtS, firstPickupStartS: o.firstPickupStartS }))
    };
  });
  const a = run();
  const b = run();
  assert(a.metrics.inTransitContinuations > 0, 'Expected active in-transit continuations');
  assert(a.metrics.inTransitSplices > 0, 'Expected active on-corridor splices');
  const diff = comparePerOrderDiff(a.orders, b.orders);
  assert.equal(diff.diffOrders, 0, 'Track A rolling in-transit must be 100% deterministic');
});

test('P2-5: S01 corridor bypass respects maxConcurrentVehicles=1 and produces 0 narrow-lane violations', () => {
  const w = new W({
    id: 'normal', name: 's01 bypass test', durationS: 150, warmupS: 135, seed: 20261111,
    inputRate: 20, coordinationVariant: 'baseline', budgetMode: 'logical', congestionBypass: true
  });
  // Pre-book S01 heavily to trigger congestion bypass cleanly
  w.bookings.add(w.bookings.blocks([M.narrowAreas.find(a => a.id === 'S01').box], ['S01'], 0, 25), 0, 'HOLD_S01');
  for (let t = 2; t <= 80; t += 2) {
    w.advance(t, false);
    const snap = checks.auditWorldSnapshot(w, w.orders, { collect: true });
    assert.equal(snap.narrowLaneViolations, 0, 'S01 maxConcurrentVehicles=1 must never be violated');
    assert.equal(snap.collisions, 0);
  }
  assert(w.metrics.delivered > 0, 'Warehouse must deliver orders cleanly around congested S01');
});

test('P2-6 (09: eta_rolling): PortEtaTracker is strictly causal and never alters Controller.lowerBound()', () => {
  const w = new W({
    id: 'normal', name: 'eta rolling test', durationS: 120, warmupS: 135, seed: 20261111,
    inputRate: 12, coordinationVariant: 'combined', orderRecords: CSV_ORDERS, budgetMode: 'logical', etaRolling: true
  });
  assert(w.etaTracker, 'PortEtaTracker should be enabled by default');
  const v = w.robots[0];
  const order = w.orders[0];
  const agent = w.coordination.agent(v, [order], 100);
  const lbBefore = w.coordination.lowerBound(agent, agent.state);

  // Inject large synthetic bias directly into tracker and verify lowerBound is 100% immune
  w.etaTracker.nominalPickup.set(order, 0);
  w.etaTracker.observeComplete(v, { kind: 'pickup', order, port: order.pickupPortId }, 45);
  const lbAfter = w.coordination.lowerBound(agent, agent.state);
  assert.equal(lbAfter, lbBefore, 'AGENTS.md:44 — rolling ETA bias must NEVER enter h_lb lowerBound');

  w.advance(120, false);
  assert(w.etaTracker.observations > 1, 'PortEtaTracker should record causal observations on completion');
});

test('P2-6 (03: fault_sisr): mid-mission fault releases unpicked order, conserves onboard cargo, and recovers post-repair', () => {
  const tape = [
    {
      id: 'ONBOARD-1', releaseAtS: 5, pickupPortId: 'IN04', deliveryPortId: 'OUT07',
      pickupS: 2, dropoffS: 4, eligibleTypes: ['S', 'M', 'L'],
      dimensionsM: { length: 0.2, width: 0.15, height: 0.15 }, volumeM3: 0.0045, weightKg: 1.5
    },
    {
      id: 'UNPICKED-2', releaseAtS: 5, pickupPortId: 'IN04', deliveryPortId: 'OUT08',
      pickupS: 2, dropoffS: 4, eligibleTypes: ['S', 'M', 'L'],
      dimensionsM: { length: 0.2, width: 0.15, height: 0.15 }, volumeM3: 0.0045, weightKg: 1.5
    }
  ];
  const res = auditScenario(() => {
    const w = new W({
      id: 'normal', name: 'fault sisr test', durationS: 260, warmupS: 0, seed: 20261111,
      inputRate: 12, coordinationVariant: 'combined', orderRecords: tape, budgetMode: 'logical',
      faultSisr: true,
      fault: { robotId: 'R46', atS: 10, couplingS: 10, repairS: 14, repairIndex: 0 }
    });
    const r46 = w.byId.get('R46');
    const [o1, o2] = w.orders;
    // Simulate mid-mission state on R46 before orders release at t=5: o1 physically onboard, o2 assigned-unpicked
    w.orderIndex = 2;
    w.metrics.released = 2;
    o1.releaseAtS = 0; o2.releaseAtS = 0;
    o1.status = 'onboard'; o1.carrier = 'R46'; o1.firstPickupStartS = 0;
    o2.status = 'reserved'; o2.carrier = 'R46';
    r46.cargo = [o1];
    r46.prefixOrders = [o1, o2];
    r46.orderIds = ['ONBOARD-1', 'UNPICKED-2'];
    r46.phase = 'awaitingPrefix';

    for (let t = 2; t <= 260; t += 2) {
      w.advance(t, false);
      const snap = checks.auditWorldSnapshot(w, w.orders, { collect: true });
      assert.equal(snap.passed, true, `Zero violations at t=${t}: ${JSON.stringify(snap.violations)}`);
    }
    return { o1, o2, faultReleased: w.metrics.faultReleasedOrders, repairs: w.metrics.repairs };
  });
  assert.equal(res.faultReleased, 1, 'Unpicked reserved order must be released on fault');
  assert.equal(res.repairs, 1, 'Faulted robot must complete tow & repair');
  assert.equal(res.o2.status, 'delivered', 'Released unpicked order must be delivered by a healthy robot');
  assert.notEqual(res.o2.carrier, 'R46', 'Unpicked order should be reassigned to another robot');
  assert.equal(res.o1.status, 'delivered', 'Onboard cargo must be conserved through repair and delivered');
  assert.equal(res.o1.carrier, 'R46', 'Onboard cargo custody must remain on R46');
});

test('P2-6 (06: calendar_exact): schedules 4-robot tight charging surge across 2 docks with 0 overlaps', () => {
  const w = new W({
    id: 'normal', name: 'calendar exact test', durationS: 120, warmupS: 0,
    coordinationVariant: 'baseline', orderRecords: [], budgetMode: 'logical', calendarExactCharge: true
  });
  const docks = D.charges.slice(0, 2);
  // Pre-lock dock 0 from t=10..28 on single Reservations table
  w.bookings.add(w.bookings.blocks([M.footprint('S', docks[0].approach, 'south')], [docks[0].id], 0, 18), 10, 'EXISTING');
  const reqs = w.robots.slice(0, 4).map((v, i) => ({
    vehicle: v,
    arrivalByDock: new Map(docks.map(d => [d.id, 5 + i * 2])),
    duration: 20,
    exitTail: 2,
    latestClear: 120,
    docks
  }));
  const sched = WarehouseSimulation.calendarExactSchedule(reqs, w, 12);
  assert.equal(sched.assignments.size, 4, 'All 4 robots must be scheduled');
  // Verify zero pairwise overlap on each dock
  const byDock = new Map();
  for (const a of sched.assignments.values()) {
    const dockId = a.dock?.id ?? a.dockId;
    if (!byDock.has(dockId)) byDock.set(dockId, []);
    byDock.get(dockId).push(a);
  }
  for (const [dockId, list] of byDock) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      assert(list[i - 1].end <= list[i].start + M.EPS, `Overlap on ${dockId}`);
    }
    if (dockId === docks[0].id) {
      for (const a of list) {
        assert(a.end <= 10 + M.EPS || a.start >= 28 - M.EPS, 'Must respect existing Reservations lock');
      }
    }
  }
});

test('P2-7: multiOutBatch pairs nearby OUT ports within dual capacity and departBounded defaults to opt-in OFF', () => {
  const tape = [
    {
      id: 'M1', releaseAtS: 5, pickupPortId: 'IN01', deliveryPortId: 'OUT01',
      pickupS: 2, dropoffS: 4, eligibleTypes: ['S', 'M', 'L'],
      dimensionsM: { length: 0.2, width: 0.2, height: 0.2 }, volumeM3: 0.008, weightKg: 2
    },
    {
      id: 'M2', releaseAtS: 5, pickupPortId: 'IN01', deliveryPortId: 'OUT02',
      pickupS: 2, dropoffS: 4, eligibleTypes: ['S', 'M', 'L'],
      dimensionsM: { length: 0.2, width: 0.2, height: 0.2 }, volumeM3: 0.008, weightKg: 2
    }
  ];
  const wDefault = new W({
    id: 'normal', name: 'multiout test', durationS: 100, warmupS: 0,
    coordinationVariant: 'baseline', orderRecords: tape, budgetMode: 'logical'
  });
  wDefault.time = 5;
  wDefault.releaseOrders();
  const v = wDefault.robots[0];
  const batch = wDefault.cargoBatch(v, 'IN01', wDefault.orders[0]);
  assert.equal(batch.length, 2, 'multiOutBatch should pair adjacent OUT01 + OUT02 at same inlet');
  assert(D.cargoFits(D.transportProfiles[v.type], batch), 'Paired batch must satisfy dual weight+volume limits');

  // Verify departBounded defaults OFF (opt-in only)
  wDefault.time = 25;
  wDefault.orders = new Array(20).fill(wDefault.orders[0]);
  assert.equal(wDefault.shouldHoldSingleton({ releaseAtS: 23 }, 4), false, 'departBounded must default OFF');

  const wOptIn = new W({
    id: 'normal', name: 'departBounded opt-in', durationS: 100, warmupS: 0,
    coordinationVariant: 'baseline', orderRecords: tape, budgetMode: 'logical', departBounded: true
  });
  wOptIn.time = 25;
  wOptIn.orders = new Array(20).fill(wOptIn.orders[0]);
  assert.equal(wOptIn.shouldHoldSingleton({ releaseAtS: 23 }, 4), true, 'departBounded: true must hold new singleton under load');
});
