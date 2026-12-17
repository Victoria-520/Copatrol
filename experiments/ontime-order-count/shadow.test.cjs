'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { decide, auditActual, PINNED_BASE } = require('./shadow.cjs');

const explicit = 'explicit-deadlines', proxy = 'diagnostic-release-plus-300';
const out = 'OUT07', vehicle = 'V01', version = 'frozen-boundary-v1';
const ids = ['A', 'B', 'C'];
function fixture(due, flag = explicit) {
  return {
    baselineSha: PINNED_BASE, scenarioId: 'normal', inputRate: 12, version,
    coordinationVariant: 'baseline', spatialVariant: 'dstar_lite', nearbyDispatch: true,
    commitWindowS: null, deliveryPrefix: false, burst: false, fault: false, relay: false,
    beforeFirstUnload: true, nowS: 490, fixedStopS: 520, vehicleId: vehicle, outId: out,
    stockOrderIds: ids.slice(0, due.length),
    orders: due.map((d, i) => ({ id: ids[i], status: 'onboard', original: true,
      releaseAtS: flag === proxy ? d - 300 : 0, dropoffS: 10, vehicleId: vehicle, outId: out,
      ...(flag === explicit && d !== undefined ? { dueAtS: d } : {}) })),
    slots: due.map((_, i) => ({ startS: 490 + 10 * i, endS: 500 + 10 * i,
      kind: 'final-out', orderId: ids[i], vehicleId: vehicle, outId: out,
      poseKey: 'out-pose-heading', resources: [out] }))
  };
}
const opts = (deadlineMode = explicit) => ({ enabled: true, deadlineMode,
  checkpoint: () => ({ version, budgetRemaining: true }) });
function freeze(x) {
  if (!x || typeof x !== 'object') return x;
  Object.values(x).forEach(freeze);
  return Object.freeze(x);
}

test('strict benefit from bounded frozen slots; late count precedes total penalty', () => {
  const s = freeze(fixture([390, 502, 380], proxy));
  const before = JSON.stringify(s);
  const result = decide(s, opts(proxy));
  assert.equal(result.status, 'would-switch');
  assert.deepEqual(result.comparedStockOrderIds, ['A', 'B', 'C']);
  assert.deepEqual(result.suggestedOrderIds, ['B', 'C', 'A']);
  assert.equal(result.predictedStock.lateCount, 3);
  assert.equal(result.predictedAlternative.lateCount, 2);
  assert.equal(result.predictedStock.maxLateS, 140);
  assert.equal(result.predictedAlternative.maxLateS, 130);
  assert.deepEqual([result.predictedStock.penalty, result.predictedAlternative.penalty], [1058, 1090]);
  assert.equal(result.examined, 6);
  assert.equal(JSON.stringify(s), before);
});

test('stable ordering for equal-ranked eligible alternatives', () => {
  const r = decide(fixture([390, 502, 390]), opts());
  assert.equal(r.status, 'would-switch');
  assert.deepEqual(r.suggestedOrderIds, ['B', 'A', 'C']);
});

test('A is supplied by native decision, not silently replaced with installed order', () => {
  const s = fixture([550, 550]);
  s.stockOrderIds = ['B', 'A'];
  assert.deepEqual(decide(s).suggestedOrderIds, ['B', 'A']);
  assert.deepEqual(decide(s, opts()).suggestedOrderIds, ['B', 'A']);
  assert.deepEqual(s.slots.map(x => x.orderId), ['A', 'B']);
});

test('would improve count but increase max tail: reject', () => {
  const r = decide(fixture([400, 505]), opts());
  assert.equal(r.status, 'keep-stock');
  assert.equal(r.rejected.maxTail, 1);
});

test('would improve count but newly hurt previously on-time identity: reject', () => {
  const r = decide(fixture([500, 500, 510]), opts());
  assert.equal(r.status, 'keep-stock');
  assert(r.rejected.newLate >= 1);
});

test('exact deadline is timely; a rescued order needs a separate full second cushion', () => {
  const exact = decide(fixture([510, 500]), opts());
  assert.equal(exact.predictedStock.lateCount, 1);
  assert.equal(exact.rejected.insufficientCushion, 1);
  const justLate = decide(fixture([510, 499.999]), opts());
  assert.equal(justLate.rejected.nonImproving, 1);
  const enough = decide(fixture([510, 501]), opts());
  assert.equal(enough.status, 'would-switch');
  assert.equal(enough.predictedAlternative.lateCount, 0); // A completes exactly at its due time.
});

test('missing, mixed or invalid inputs fail closed; no implicit proxy', () => {
  const s = fixture([510, undefined]);
  assert.equal(decide(s, opts()).reason, 'missing-or-invalid-deadline');
  assert.equal(decide(s, opts(proxy)).reason, 'missing-or-invalid-deadline');
  assert.equal(decide(fixture([510, 501]), opts(undefined)).status, 'would-switch');
  const noMode = { ...opts(), deadlineMode: undefined };
  assert.equal(decide(s, noMode).reason, 'missing-deadline-policy');
  const invalid = fixture([510, 501]);
  invalid.orders[1].dueAtS = -1;
  assert.equal(decide(invalid, opts()).reason, 'missing-or-invalid-deadline');
});

test('same vehicle, OUT, native window and original orders are all required', () => {
  const breakEvidence = [
    s => { s.fixedStopS = 509.999; },
    s => { s.slots[1].resources = ['OUT08']; },
    s => { s.slots[1].poseKey = 'other'; },
    s => { s.orders[0].vehicleId = 'another-car'; },
    s => { s.orders[1].original = false; },
    s => { s.burst = true; },
    s => { s.coordinationVariant = 'combined'; },
    s => { s.deliveryPrefix = true; },
    s => { s.beforeFirstUnload = false; },
    s => { s.beforeFirstUnload = undefined; },
    s => { s.baselineSha = 'stale-baseline'; }
  ];
  for (const change of breakEvidence) {
    const s = fixture([510, 501]);
    change(s);
    assert.equal(decide(s, opts()).reason, 'ineligible-or-incomplete-boundary');
  }
});

test('budget cap and stale version discard partial result; OFF never consults gate', () => {
  const s = fixture([510, 501]);
  const partial = decide(s, { ...opts(), maxPermutations: 1 });
  assert.equal(partial.reason, 'permutation-cap');
  assert.equal(partial.examined, 1);
  assert.deepEqual(partial.suggestedOrderIds, ['A', 'B']);
  assert.equal(decide(s, { ...opts(), maxPermutations: 7 }).reason, 'missing-budget-or-freshness-gate');
  let calls = 0;
  const lateStale = decide(s, { ...opts(), checkpoint: () => ({
    version: ++calls <= 3 ? version : 'changed-at-exit', budgetRemaining: true
  }) });
  assert.equal(lateStale.reason, 'stale');
  assert.equal(lateStale.examined, 2);
  assert.deepEqual(lateStale.suggestedOrderIds, ['A', 'B']);
  assert.equal(decide(s, { ...opts(), checkpoint: () => ({ version, budgetRemaining: false }) }).reason,
    'budget-exhausted');
  const mutated = fixture([510, 501]);
  calls = 0;
  const drift = decide(mutated, { ...opts(), checkpoint: () => {
    if (++calls === 4) mutated.orders[1].dueAtS = 500;
    return { version, budgetRemaining: true };
  } });
  assert.equal(drift.reason, 'stale');
  assert.deepEqual(drift.suggestedOrderIds, ['A', 'B']);
  assert.equal(decide(s, { enabled: false, checkpoint: () => assert.fail('must not read') }).reason, 'off');
});

test('actual audit: deadline equality, H01 ignored, due-unserved included, future not due', () => {
  const orders = [
    { id: 'A', releaseAtS: 1, dueAtS: 10, outId: out },
    { id: 'B', releaseAtS: 2, dueAtS: 15, outId: out },
    { id: 'C', releaseAtS: 3, dueAtS: 21, outId: out },
    { id: 'D', releaseAtS: 4, dueAtS: 14, outId: out },
    { id: 'E', releaseAtS: 22, dueAtS: 24, outId: out }
  ];
  const events = [
    { kind: 'final-out', originalOrderId: 'A', outId: out, atS: 10 },
    { kind: 'h01-intake', originalOrderId: 'B', outId: 'H01', atS: 12 },
    { kind: 'final-out', originalOrderId: 'D', outId: out, atS: 16 }
  ];
  const r = auditActual(orders, events, { deadlineMode: explicit, fixedStopS: 20 });
  assert.deepEqual([r.denominator, r.onTime, r.lateOut, r.dueUnserved, r.lateCount, r.notDue,
    r.notReleased, r.actualOut, r.ignoredIntermediate, r.maxCompletedLatenessS], [3, 1, 1, 1, 2, 1, 1, 2, 1, 2]);
  assert.equal(r.onTimeRate, 1 / 3);
  assert.equal(r.rows[1].latenessLowerBoundS, 5);
  assert.equal(auditActual(orders, [...events, events[0]],
    { deadlineMode: explicit, fixedStopS: 20 }).reason, 'invalid-or-duplicate-final-out');
  assert.equal(auditActual(orders, events,
    { deadlineMode: undefined, fixedStopS: 20 }).reason, 'missing-deadline-policy');
  assert.equal(auditActual(orders, [], { deadlineMode: explicit, fixedStopS: 0 }).onTimeRate, null);
});

test('native A cross-check: evaluate only frozen engine pure selector in a VM, no World or sim', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', '..', '整仓仿真', 'engine', 'simulation.js'), 'utf8');
  const extract = (from, to) => {
    const a = engine.indexOf(from), b = engine.indexOf(to, a + from.length);
    assert(a >= 0 && b > a);
    return engine.slice(a, b);
  };
  const code = extract('function old5LatePenalty(', 'function old5Quote(') +
    extract('function decideEtaSameOutAtBoundary(', 'function applyEtaSameOutAtBoundary(') +
    'globalThis.stock = decideEtaSameOutAtBoundary;';
  const ctx = vm.createContext({ M: { EPS: 1e-7 } });
  vm.runInContext(code, ctx, { timeout: 1000 });
  function check(releases, expected) {
    const n = releases.length;
    const s = fixture(releases.map(r => r + 300), proxy);
    const cargo = s.orders.map(o => ({ id: o.id, status: 'onboard', carrier: vehicle,
      deliveryPortId: out, dropoffS: 10, releaseAtS: o.releaseAtS }));
    const events = s.slots.map((slot, i) => ({
      t0: slot.startS - s.nowS, t1: slot.endS - s.nowS, state: 'delivery',
      from: [1, 2], to: [1, 2], fromHeading: 'east', heading: 'east', resources: [out],
      done: { order: cargo[i], kind: 'delivery', port: out }
    }));
    const v = { id: vehicle, cargo, plan: { index: 0, start: s.nowS,
      trip: { deliveryMission: true, events } } };
    const w = { coordinationVariant: 'baseline', byId: new Map([[vehicle, v]]), time: s.nowS,
      scenario: { etaSameOutRespectFixedStop: true, durationS: s.fixedStopS } };
    const result = ctx.stock(w, v, 1);
    const native = Array.from(result?.sequence ?? cargo, o => o.id);
    assert.equal(native.length, n);
    assert.deepEqual(native, expected);
    s.stockOrderIds = native;
    assert.deepEqual(decide(s).suggestedOrderIds, expected);
    return { s, result };
  }
  const a = check([90, 202, 80], ['A', 'B', 'C']);
  assert.equal(a.result, null); // Every rescuing option increases native penalty.
  assert.equal(decide(a.s, opts(proxy)).status, 'would-switch');
  const b = check([220, 201], ['B', 'A']);
  assert(b.result); // Verifies the test distinguishes native reorder from raw installed order.
  assert.equal(decide(b.s, opts(proxy)).status, 'keep-stock');
});

test('work witness prunes five full candidate scores and computes only stock penalties', () => {
  const s = fixture([540, 540, 540]);
  let gates = 0;
  const r = decide(s, { ...opts(), checkpoint: () => {
    gates++;
    return { version, budgetRemaining: true };
  } });
  assert.equal(r.reason, 'no-admissible-reduction');
  assert.equal(r.examined, 6);
  assert.equal(gates, 8); // Initial, six extractions, final.
  assert.deepEqual(r.work, { usedPairTable: true, penaltyEvaluations: 3,
    fullCandidateScores: 0, prunedCandidates: 5 });
  assert.equal(r.rejected.nonImproving, 5);
});

test('bounded work with an eligible alternative; an expired final guard still loses it', () => {
  const s = fixture([390, 502, 380], proxy);
  const r = decide(s, opts(proxy));
  assert.equal(r.status, 'would-switch');
  assert.equal(r.work.fullCandidateScores + r.work.prunedCandidates, 5);
  assert(r.work.prunedCandidates >= 1);
  assert(r.work.penaltyEvaluations <= 9); // Each slot/order pair at most once.
  let checks = 0;
  const clipped = decide(s, { ...opts(proxy), checkpoint: () => ({
    version, budgetRemaining: ++checks < 8
  }) });
  assert.equal(clipped.reason, 'budget-exhausted');
  assert.deepEqual(clipped.suggestedOrderIds, ['A', 'B', 'C']);
  assert.equal(clipped.examined, 6);
  assert(!('predictedAlternative' in clipped));
  assert.deepEqual(clipped.work, r.work);
});

test('unproven arithmetic uses baseline scoring, including an overflow in a rejected candidate', () => {
  const unit = 2 ** 1020;
  const s = fixture([0, 2 * unit]);
  s.nowS = 0;
  s.fixedStopS = 2 * unit;
  s.orders.forEach(o => { o.dropoffS = unit; });
  s.slots.forEach((slot, i) => { slot.startS = i * unit; slot.endS = (i + 1) * unit; });
  const r = decide(s, opts());
  assert.equal(r.reason, 'invalid-score');
  assert.equal(r.examined, 2); // Stock was finite; alternative is scored before the count gate.
  assert.equal(r.work.usedPairTable, false);
  assert.equal(r.work.fullCandidateScores, 1);
  assert.equal(r.work.prunedCandidates, 0);
});

test('exhaustive small-grid oracle matches all stock orders and result rejection priorities', () => {
  const perm = n => n === 2 ? [['A', 'B'], ['B', 'A']] :
    [['A', 'B', 'C'], ['A', 'C', 'B'], ['B', 'A', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B'], ['C', 'B', 'A']];
  const same = (a, b) => a.join(',') === b.join(',');
  function oracle(s) {
    const due = Object.fromEntries(s.orders.map(o => [o.id, o.dueAtS]));
    const point = t => Math.min(t, 10) + 2 * Math.max(0, Math.min(t, 15) - 10) +
      3 * Math.max(0, Math.min(t, 60) - 15) + 5 * Math.max(0, Math.min(t, 120) - 60) +
      8 * Math.max(0, t - 120) + 10 * Math.min(1, Math.max(0, (t - 2) / 3));
    const cost = sequence => {
      const lateness = Object.fromEntries(sequence.map((id,i) => [id, s.slots[i].endS - due[id]]));
      const late = sequence.filter(id => lateness[id] > 0);
      const positive = sequence.map(id => Math.max(0, lateness[id]));
      return { sequence, lateness, late, key: [late.length, positive.reduce((a,b)=>a+point(b),0),
        Math.max(...positive), positive.reduce((a,b)=>a+b,0)] };
    };
    const stock = cost(s.stockOrderIds);
    const rejected = { nonImproving: 0, newLate: 0, insufficientCushion: 0, maxTail: 0 };
    const eligible = [];
    for (const sequence of perm(s.slots.length)) {
      if (same(sequence, stock.sequence)) continue;
      const alt = cost(sequence);
      if (alt.late.length >= stock.late.length) rejected.nonImproving++;
      else if (alt.late.some(id => !stock.late.includes(id))) rejected.newLate++;
      else if (stock.late.some(id => alt.lateness[id] <= 0 && alt.lateness[id] > -1)) rejected.insufficientCushion++;
      else if (alt.key[2] > stock.key[2]) rejected.maxTail++;
      else eligible.push(alt);
    }
    eligible.sort((a,b) => {
      for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
      return 0;
    });
    return { rejected, sequence: eligible[0]?.sequence ?? stock.sequence,
      status: eligible.length ? 'would-switch' : 'keep-stock' };
  }
  const grid = [350, 499, 500, 500.5, 501, 510, 511, 520];
  const combinations = [...grid.flatMap(a => grid.map(b => [a,b])),
    ...grid.flatMap(a => grid.flatMap(b => grid.map(c => [a,b,c])))];
  let cases = 0;
  for (const due of combinations) for (const stock of perm(due.length)) {
    const s = fixture(due);
    s.stockOrderIds = stock;
    const r = decide(s, opts()), expected = oracle(s);
    assert.deepEqual({ rejected: r.rejected, sequence: r.suggestedOrderIds, status: r.status }, expected,
      JSON.stringify({ due, stock }));
    cases++;
  }
  assert.equal(cases, 3200);
});
