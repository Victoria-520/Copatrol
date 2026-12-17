'use strict';

// Isolated read-only comparison. No production imports, routes, reservations or writes.
const MAX_PERMUTATIONS = 6;
const RESCUE_MARGIN_S = 1;
const PROXY_LIMIT_S = 300;
const PINNED_BASE = 'f028e576469c28da048e2eb59c57bd85d5245cf6';
const text = v => typeof v === 'string' && v.length > 0;
const finite = Number.isFinite;
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const modeOK = mode => mode === 'explicit-deadlines' || mode === 'diagnostic-release-plus-300';
// The projection fingerprints at most three orders/slots, not a reservation table.
function boundaryFingerprint(s) {
  return JSON.stringify([s.baselineSha, s.scenarioId, s.inputRate, s.coordinationVariant,
    s.nearbyDispatch, s.spatialVariant, s.commitWindowS, s.deliveryPrefix, s.burst, s.fault,
    s.relay, s.beforeFirstUnload, s.nowS, s.fixedStopS, s.vehicleId, s.outId, s.version,
    s.stockOrderIds, s.orders.map(o => [o.id, o.status, o.original, o.releaseAtS, o.dueAtS,
      o.dropoffS, o.vehicleId, o.outId]), s.slots.map(x => [x.orderId, x.startS, x.endS,
      x.kind, x.vehicleId, x.outId, x.poseKey, x.resources])]);
}
function ordersValid(orders) {
  return Array.isArray(orders) && orders.every(o => o && text(o.id) &&
    finite(o.releaseAtS) && o.releaseAtS >= 0 && (o.dueAtS === undefined || typeof o.dueAtS === 'number') &&
    text(o.outId) && o.outId !== 'H01') &&
    new Set(orders.map(o => o.id)).size === orders.length;
}
function deadlineFor(row, mode) {
  if (mode === 'explicit-deadlines') {
    return finite(row.dueAtS) && row.dueAtS >= row.releaseAtS ? row.dueAtS : null;
  }
  if (mode !== 'diagnostic-release-plus-300' || row.dueAtS !== undefined) return null;
  const due = row.releaseAtS + PROXY_LIMIT_S;
  return finite(due) && due > row.releaseAtS ? due : null;
}
function penalty(late) {
  const d = Math.max(0, late);
  return Math.min(d, 10) + 2 * Math.max(0, Math.min(d, 15) - 10) +
    3 * Math.max(0, Math.min(d, 60) - 15) + 5 * Math.max(0, Math.min(d, 120) - 60) +
    8 * Math.max(0, d - 120) + 10 * Math.min(1, Math.max(0, (d - 2) / 3));
}
function scopeOK(s) {
  return s && s.baselineSha === PINNED_BASE && s.scenarioId === 'normal' &&
    s.coordinationVariant === 'baseline' && s.nearbyDispatch === true &&
    s.spatialVariant === 'dstar_lite' && [12, 20, 28].includes(s.inputRate) &&
    s.commitWindowS === null && s.deliveryPrefix === false &&
    s.burst === false && s.fault === false && s.relay === false &&
    s.beforeFirstUnload === true && finite(s.nowS) && s.nowS >= 0 &&
    finite(s.fixedStopS) && s.fixedStopS >= s.nowS &&
    text(s.vehicleId) && text(s.outId) && s.outId !== 'H01' && text(s.version);
}
function shapeOK(s) {
  if (!Array.isArray(s.orders) || !Array.isArray(s.slots) ||
      s.slots.length < 2 || s.slots.length > 3 || s.orders.length !== s.slots.length ||
      !ordersValid(s.orders) || !Array.isArray(s.stockOrderIds)) return false;
  const byId = new Map(s.orders.map(o => [o.id, o]));
  const original = s.slots.map(x => x?.orderId);
  if (new Set(original).size !== original.length || original.some(id => !byId.has(id)) ||
      s.stockOrderIds.length !== original.length ||
      new Set(s.stockOrderIds).size !== original.length || s.stockOrderIds.some(id => !byId.has(id))) return false;
  const first = s.slots[0];
  return s.orders.every(o => o.status === 'onboard' && o.vehicleId === s.vehicleId &&
      o.outId === s.outId && o.original === true && o.releaseAtS <= s.nowS &&
      finite(o.dropoffS) && o.dropoffS > 0 && o.dropoffS === s.orders[0].dropoffS) &&
    s.slots.every((x, i) => x.vehicleId === s.vehicleId && x.outId === s.outId &&
      x.kind === 'final-out' && text(x.poseKey) && x.poseKey === first.poseKey &&
      Array.isArray(x.resources) && x.resources.length === 1 && x.resources[0] === s.outId &&
      finite(x.startS) && finite(x.endS) && x.endS > x.startS &&
      Math.abs((x.endS - x.startS) - s.orders[0].dropoffS) <= 1e-7 &&
      x.startS === (i ? s.slots[i - 1].endS : s.nowS) && x.endS <= s.fixedStopS);
}
function* permutations(ids) {
  if (ids.length === 1) { yield ids.slice(); return; }
  for (const id of ids) {
    for (const tail of permutations(ids.filter(other => id !== other))) yield [id, ...tail];
  }
}
function score(ids, ends, due, countPenalty) {
  const rows = ids.map((id, i) => ({ id, predictedOutAtS: ends[i], dueAtS: due.get(id),
    lateS: Math.max(0, ends[i] - due.get(id)) }));
  const lateIds = rows.filter(r => r.lateS > 0).map(r => r.id);
  return { rows, lateIds, lateCount: lateIds.length, maxLateS: Math.max(...rows.map(r => r.lateS)),
    totalLateS: rows.reduce((a, r) => a + r.lateS, 0),
    penalty: rows.reduce((a, r) => a + countPenalty(r.lateS), 0) };
}
// Costs are nonnegative; inside this deliberately conservative region all candidate sums
// (even three terms at 8 * lateS + 10) remain finite. Keep the exact old scoring order
// outside the region so numeric overflow still stops rejected alternatives in the same place.
const PROVED_FINITE_LATE_S = Number.MAX_VALUE / 64;
function makePairTable(ends, due) {
  const table = new Map();
  for (const [id, dueAtS] of due) {
    const cells = ends.map(predictedOutAtS => {
      const lateS = Math.max(0, predictedOutAtS - dueAtS);
      return { row: { id, predictedOutAtS, dueAtS, lateS },
        hasCushion: dueAtS - predictedOutAtS >= RESCUE_MARGIN_S, penalty: undefined };
    });
    if (cells.some(c => c.row.lateS > PROVED_FINITE_LATE_S)) return null;
    table.set(id, cells);
  }
  return table;
}
function scorePairs(cells, countPenalty) {
  let totalLateS = 0, totalPenalty = 0, maxLateS = 0;
  const rows = [], lateIds = [];
  for (const cell of cells) {
    const { row } = cell;
    // Lazy per-slot/order work: rejected permutations do not need these charges.
    if (cell.penalty === undefined) cell.penalty = countPenalty(row.lateS);
    totalPenalty += cell.penalty;
    totalLateS += row.lateS;
    maxLateS = Math.max(maxLateS, row.lateS);
    rows.push(row);
    if (row.lateS > 0) lateIds.push(row.id);
  }
  return { rows, lateIds, lateCount: lateIds.length, maxLateS, totalLateS, penalty: totalPenalty };
}
function pairRejection(cells, stock, stockLateIds) {
  let lateCount = 0, newLate = false, insufficientCushion = false, maxTail = false;
  for (const { row: { id, lateS }, hasCushion } of cells) {
    if (lateS > 0) {
      lateCount++;
      newLate ||= !stockLateIds.has(id);
      maxTail ||= lateS > stock.maxLateS;
    } else if (stockLateIds.has(id) && !hasCushion) insufficientCushion = true;
  }
  // Preserve exact baseline rejection precedence, even when multiple conditions fail.
  if (lateCount >= stock.lateCount) return 'nonImproving';
  if (newLate) return 'newLate';
  if (insufficientCushion) return 'insufficientCushion';
  if (maxTail) return 'maxTail';
  return null;
}
function rankedBetter(a, b) {
  for (const k of ['lateCount', 'penalty', 'maxLateS', 'totalLateS']) {
    if (a[k] !== b[k]) return a[k] < b[k];
  }
  return false; // Enumerate in the native installed order; ties keep the first.
}
function decide(snapshot, options = {}) {
  const { enabled = false, deadlineMode, checkpoint, maxPermutations = MAX_PERMUTATIONS } = options;
  const originalA = Array.isArray(snapshot?.stockOrderIds) ? snapshot.stockOrderIds.slice() : null;
  let examined = 0;
  const work = { usedPairTable: false, penaltyEvaluations: 0, fullCandidateScores: 0, prunedCandidates: 0 };
  const countPenalty = lateS => { work.penaltyEvaluations++; return penalty(lateS); };
  const keep = reason => ({ status: 'keep-stock', reason, comparedStockOrderIds: originalA,
    suggestedOrderIds: originalA, examined, work });
  if (!enabled) return keep('off');
  if (!scopeOK(snapshot) || !shapeOK(snapshot)) return keep('ineligible-or-incomplete-boundary');
  if (typeof checkpoint !== 'function' || !Number.isInteger(maxPermutations) ||
      maxPermutations < 0 || maxPermutations > MAX_PERMUTATIONS) return keep('missing-budget-or-freshness-gate');
  if (!modeOK(deadlineMode)) return keep('missing-deadline-policy');
  const expectedVersion = snapshot.version;
  const expectedFingerprint = boundaryFingerprint(snapshot);
  const guard = () => {
    try {
      const value = checkpoint();
      if (value?.version !== expectedVersion || !scopeOK(snapshot) || !shapeOK(snapshot) ||
          boundaryFingerprint(snapshot) !== expectedFingerprint) return 'stale';
      if (value.budgetRemaining !== true) return 'budget-exhausted';
      return null;
    } catch { return 'gate-unavailable'; }
  };
  let failure = guard();
  if (failure) return keep(failure);
  const due = new Map(snapshot.orders.map(o => [o.id, deadlineFor(o, deadlineMode)]));
  if ([...due.values()].some(x => x === null)) return keep('missing-or-invalid-deadline');
  const ends = snapshot.slots.map(x => x.endS);
  const table = makePairTable(ends, due);
  work.usedPairTable = table !== null;
  const pairsFor = ids => ids.map((id, index) => table.get(id)[index]);
  const stock = table ? scorePairs(pairsFor(originalA), countPenalty) :
    score(originalA, ends, due, countPenalty);
  if (!finite(stock.penalty) || !finite(stock.totalLateS)) return keep('invalid-score');
  const stockLateIds = new Set(stock.lateIds);
  let best = null;
  const rejected = { nonImproving: 0, newLate: 0, insufficientCushion: 0, maxTail: 0 };
  const installed = snapshot.slots.map(x => x.orderId);
  const permutationCount = installed.length === 3 ? 6 : 2;
  const iterator = permutations(installed);
  // Check the hard count cap and caller-supplied cooperative gate before every extraction.
  while (examined < permutationCount) {
    if (examined >= maxPermutations) return keep('permutation-cap');
    failure = guard();
    if (failure) return keep(failure);
    const ids = iterator.next().value;
    examined += 1; // Includes A if it occurs in the enumeration.
    if (eq(ids, originalA)) continue;
    let metrics;
    if (table) {
      const cells = pairsFor(ids);
      const reason = pairRejection(cells, stock, stockLateIds);
      if (reason) { rejected[reason]++; work.prunedCandidates++; continue; }
      work.fullCandidateScores++;
      metrics = scorePairs(cells, countPenalty);
    } else {
      // Numeric edge cases retain the baseline pipeline and order of checks.
      work.fullCandidateScores++;
      metrics = score(ids, ends, due, countPenalty);
      if (!finite(metrics.penalty) || !finite(metrics.totalLateS)) return keep('invalid-score');
      if (metrics.lateCount >= stock.lateCount) { rejected.nonImproving++; continue; }
      if (metrics.lateIds.some(id => !stockLateIds.has(id))) { rejected.newLate++; continue; }
      if (metrics.rows.some(r => stockLateIds.has(r.id) && r.lateS === 0 &&
          r.dueAtS - r.predictedOutAtS < RESCUE_MARGIN_S)) { rejected.insufficientCushion++; continue; }
      if (metrics.maxLateS > stock.maxLateS) { rejected.maxTail++; continue; }
    }
    if (!best || rankedBetter(metrics, best.metrics)) best = { ids, metrics };
  }
  failure = guard();
  if (failure) return keep(failure);
  if (!best) return { ...keep('no-admissible-reduction'), deadlineMode, predictedStock: stock, rejected };
  return { status: 'would-switch', reason: 'strictly-fewer-predicted-late', deadlineMode, examined,
    comparedStockOrderIds: originalA, suggestedOrderIds: best.ids, predictedStock: stock,
    predictedAlternative: best.metrics, rejected, work };
}

// Actual log audit only. Treat the input as the frozen original-order cohort, not leg IDs.
function auditActual(orders, observedEvents, { deadlineMode, fixedStopS } = {}) {
  const fail = (reason, detail = []) => ({ status: 'not-comparable', reason, detail });
  if (!ordersValid(orders) || !Array.isArray(observedEvents) ||
      !finite(fixedStopS) || fixedStopS < 0) return fail('invalid-cohort-or-stop');
  if (!modeOK(deadlineMode)) return fail('missing-deadline-policy');
  const byId = new Map(orders.map(o => [o.id, o]));
  const actual = new Map();
  let ignoredIntermediate = 0;
  for (const e of observedEvents) {
    const o = byId.get(e?.originalOrderId);
    if (!o || !finite(e.atS) || e.atS < o.releaseAtS || e.atS > fixedStopS ||
        !text(e.outId)) return fail('invalid-observed-event', [e?.originalOrderId ?? null]);
    if (e.kind === 'h01-intake' && e.outId === 'H01') { ignoredIntermediate++; continue; }
    if (e.kind !== 'final-out' || e.outId !== o.outId || actual.has(o.id)) {
      return fail('invalid-or-duplicate-final-out', [o.id]);
    }
    actual.set(o.id, e.atS);
  }
  const dueById = new Map(orders.map(o => [o.id, deadlineFor(o, deadlineMode)]));
  const missingIds = orders.filter(o => o.releaseAtS <= fixedStopS &&
    dueById.get(o.id) === null).map(o => o.id);
  if (missingIds.length) return fail('missing-or-invalid-deadline', missingIds);
  const rows = orders.map(o => {
    const dueAtS = dueById.get(o.id), finalOutAtS = actual.get(o.id) ?? null;
    const due = o.releaseAtS <= fixedStopS && dueAtS !== null && dueAtS <= fixedStopS;
    const state = o.releaseAtS > fixedStopS ? 'not-released' : !due ? 'not-due' :
      finalOutAtS === null ? 'due-unserved' : finalOutAtS <= dueAtS ? 'on-time' : 'late-out';
    return { id: o.id, dueAtS, finalOutAtS, state,
      latenessLowerBoundS: state === 'due-unserved' ? fixedStopS - dueAtS : null };
  });
  const tally = state => rows.filter(r => r.state === state).length;
  const onTime = tally('on-time'), lateOut = tally('late-out'), dueUnserved = tally('due-unserved');
  const denominator = onTime + lateOut + dueUnserved;
  const maxCompletedLatenessS = rows.reduce((m, r) => r.state === 'late-out' ?
    Math.max(m, r.finalOutAtS - r.dueAtS) : m, 0);
  return { status: 'observed', deadlineMode, denominator, onTime, lateOut, dueUnserved,
    lateCount: lateOut + dueUnserved, onTimeRate: denominator ? onTime / denominator : null,
    notDue: tally('not-due'), notReleased: tally('not-released'),
    actualOut: actual.size, ignoredIntermediate, maxCompletedLatenessS, rows };
}
module.exports = { PINNED_BASE, MAX_PERMUTATIONS, RESCUE_MARGIN_S, decide, auditActual };
