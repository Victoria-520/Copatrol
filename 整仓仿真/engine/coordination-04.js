// @ts-check
"use strict";
function initWarehouse04() {
  if (typeof module === "object" && module.exports && !globalThis.WarehouseBudgetClock) require("./budget-clock.js");
  const clockFor = world => world?.budgetClock ?? globalThis.WarehouseBudgetClock?.activeClock?.() ?? null;
  const budgetNow = world => clockFor(world)?.now() ?? performance.now();
  const budgetTick = (world, cost = 1) => { clockFor(world)?.tick(cost); };
  const Score = globalThis.WarehouseCoordinationScore ||
    (typeof require === "function" ? require("./coordination-score.js") : null);
  const points = late => (globalThis.WarehouseCoordinationScore || Score).lateDeliveryPenalty(late);

  // Synchronous SHA-256 for 04 internal snapshot/action equality proofs
  // (works identically offline in browser Worker and Node without node:crypto).
  const primes = [];
  for (let n = 2; primes.length < 64; n++) {
    if (!primes.some(p => p * p <= n && n % p === 0)) primes.push(n);
  }
  const frac = n => (n - Math.floor(n)) * 4294967296 >>> 0;
  const K = primes.map(p => frac(Math.cbrt(p)));
  const IV = primes.slice(0, 8).map(p => frac(Math.sqrt(p)));
  const rotate = (v, n) => (v >>> n) | (v << (32 - n));
  function sha256Hex(input) {
    if (typeof input !== "string") throw new Error("04 proof input");
    const bytes = new TextEncoder().encode(input);
    const length = Math.ceil((bytes.length + 9) / 64) * 64;
    const block = new Uint8Array(length);
    block.set(bytes);
    block[bytes.length] = 128;
    const view = new DataView(block.buffer);
    const bits = bytes.length * 8;
    view.setUint32(length - 8, Math.floor(bits / 4294967296));
    view.setUint32(length - 4, bits >>> 0);
    const h = IV.slice(), w = new Uint32Array(64);
    for (let start = 0; start < length; start += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(start + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        w[i] = w[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + w[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let [a, b, c, d, e, f, g, j] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (j + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
        const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        j = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      [a, b, c, d, e, f, g, j].forEach((v, i) => { h[i] = (h[i] + v) >>> 0; });
    }
    return h.map(v => v.toString(16).padStart(8, "0")).join("");
  }

  const KEY = Symbol.for("copatrol.review04.aligned-active-native-round.v1");
  const METHOD = "review04NativeValidateForecast";
  const RULE = Object.freeze({throughS: 10, hardS: 15, lowRatio: 5, highRatio: 8});
  const EPS = 1e-7, CLOCK_SLACK = 1e-6;
  const finite = Number.isFinite;
  const parcel = o => o?.parcel ?? o;
  const realId = o => parcel(o)?.id;
  const eq = (a, b) => Math.abs(a - b) <= EPS;
  const at = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= EPS;

  // Compact reservation calendar snapshot (value-based, detects in-place mutations).
  function compactCalendar(cells, within = () => true) {
    const index = new Map(), records = [], membership = [];
    for (const [key, rows] of cells) {
      if (!within()) return null;
      const ids = [];
      for (const r of rows) {
        let i = index.get(r);
        if (i === undefined) {
          i = records.length;
          index.set(r, i);
          records.push([r.owner, r.t0, r.t1, r.box, r.keys]);
        }
        ids.push(i);
      }
      membership.push([String(key), ids]);
    }
    return [membership, records];
  }

  function reservedNoPickup(agent, beta) {
    const v = agent?.vehicle;
    return Boolean(v && beta && v.phase === "awaitingPrefix" && !agent.locked && !v.plan && !agent.dispatchEdit &&
      beta.status === "reserved" && beta.carrier === v.id && agent.state?.status.get(beta) === "reserved" &&
      v.prefixOrders?.includes(beta) && !v.cargo.includes(beta) &&
      beta.firstPickupStartS == null && (beta.parcel ?? beta).firstPickupStartS == null);
  }

  function intent({controller, agent, state, timeS}) {
    const world = controller?.world, vehicle = agent?.vehicle;
    if (!world || !vehicle || world.byId?.get(vehicle.id) !== vehicle || vehicle.plan || agent.locked || state !== agent.state ||
      timeS !== world.time) return {reason: "not-current-native-boundary"};
    const original = controller.target(state, agent), beta = original?.order;
    if (original?.pickup !== true || !agent.orders.includes(beta)) return {reason: "stock-not-beta-first"};
    const alpha = state.remaining.find(o => state.status.get(o) === "onboard");
    if (!alpha || alpha.status !== "onboard" || alpha.carrier !== vehicle.id || !vehicle.cargo.includes(alpha))
      return {reason: "no-current-onboard-alpha"};
    const reserved = beta.status === "reserved" && beta.carrier === vehicle.id && vehicle.prefixOrders?.includes(beta);
    const pending = beta.status === "waiting" && world.scenario.coordinationOnlineDispatch === true && agent.dispatchEdit?.kind === "insert" &&
      agent.dispatchEdit.order === beta && globalThis.WarehouseCoordinationDispatch?.valid(world, vehicle, agent.orders, agent.dispatchEdit) === true;
    if (!reserved && !pending) return {reason: "stock-beta-custody-not-proved"};
    const port = world.portMap.get(alpha.deliveryPortId);
    // A hub deposit is not evidence of final OUT; only report the alternate
    // final-service seam for this question, not exclusion from stock dispatch.
    if (alpha.leg === 1 || !port || port.id !== (alpha.parcel ?? alpha).deliveryPortId) return {reason: "alpha-final-out-unavailable"};
    const target = {order: alpha, port, pickup: false, approach: globalThis.WarehouseMotion.portApproach(port)};
    return {reason: "native-target-available", alpha, beta, original, target};
  }

  // Confirmed OUT cost and guard (uses canonical WarehouseCoordinationScore.lateDeliveryPenalty).
  function finalOutCost(rows) {
    const unknown = reason => ({preference: "unknown", reason});
    if (!Array.isArray(rows) || !rows.length) return unknown("missing-affected-final-outs");
    const ids = new Set();
    let added = 0, saved = 0, incumbent = 0, alternative = 0, newCrossing = false, allSame = true;
    for (const r of rows) {
      if (!r?.id || ids.has(r.id) || ![r.dueS, r.stock?.outS, r.alternative?.outS].every(Number.isFinite))
        return unknown("missing-affected-final-outs");
      ids.add(r.id);
      const late = key => r[key].outS > r.dueS + EPS ? r[key].outS - r.dueS : 0;
      const a = late("stock"), b = late("alternative");
      incumbent += points(a); alternative += points(b);
      saved += Math.max(0, a - b); added += Math.max(0, b - a);
      newCrossing ||= a === 0 && b > 0; allSame &&= eq(r.stock.outS, r.alternative.outS);
    }
    if (![added, saved, incumbent, alternative].every(Number.isFinite)) return unknown("unverified-cost");
    const detail = {added, saved, incumbent, alternative};
    const ratio = added <= RULE.throughS + EPS ? RULE.lowRatio : RULE.highRatio;
    if (newCrossing && (added > RULE.hardS + EPS || saved + EPS < ratio * added))
      return {preference: "stock", reason: "confirmed-5-8-and-cap", ...detail, ratio};
    if (!eq(incumbent, alternative)) return {preference: alternative < incumbent ? "alternative" : "stock", reason: "confirmed-final-out-cost", ...detail};
    return {preference: "unknown", reason: allSame ? "same-out-awaiting-existing-upper-tier-witness" : "equal-points-different-out",
      sameOut: allSame, ...detail};
  }
  function beforePickup(compareRemaining) {
    return rows => {
      const f = finalOutCost(rows);
      if (f.preference !== "unknown") return f.preference;
      if (!f.sameOut || typeof compareRemaining !== "function") return "unknown";
      const result = compareRemaining(rows);
      return ["stock", "alternative", "tie"].includes(result) ? result : "unknown";
    };
  }

  // LateBound partial-path lower bound check.
  function sameOrders(values, orders, exact = false) {
    return Array.isArray(values) && values.every(o => orders.includes(o)) &&
      (!exact || (values.length === 2 && new Set(values).size === 2));
  }
  function scanPath(path, orders) {
    if (!Array.isArray(path?.steps) || path.steps.length > 16 || !Number.isFinite(path.initialReadyAtS) ||
      !Number.isFinite(path.readyAtS) || !sameOrders(path.initialState?.remaining ?? path.agent?.state?.remaining, orders) ||
      !sameOrders(path.state?.remaining, orders)) return null;
    let last = path.initialReadyAtS, n = 0;
    const out = new Map();
    for (const step of path.steps) {
      const {action, startS, endS} = step;
      if (![startS, endS, action?.durationS].every(Number.isFinite) || action.durationS <= 0 ||
        Math.abs(startS + action.durationS - endS) > CLOCK_SLACK || startS < last - EPS) return null;
      last = endS;
      if (!action.trip) { if (action.kind !== "wait") return null; continue; }
      const trip = action.trip;
      if (trip.valid !== true || !Array.isArray(trip.events) || (n += trip.events.length) > 96) return null;
      for (const e of trip.events) {
        if (e.done?.kind !== "delivery") continue;
        const o = e.done.order, i = orders.indexOf(o);
        if (i < 0 || o.leg === 1 || e.done.port !== o.deliveryPortId || out.has(o) ||
          !Number.isFinite(e.t1) || e.t1 <= 0 || e.t1 > action.durationS + EPS) return null;
        out.set(o, startS + e.t1);
      }
    }
    if (Math.abs(path.readyAtS - last) > CLOCK_SLACK ||
      orders.some(o => out.has(o) === path.state.remaining.includes(o))) return null;
    return out;
  }
  function prepareLateBound(subject, stock, dueFor) {
    const {agent, alpha, beta} = subject, orders = [alpha, beta];
    if (stock?.agent !== agent || alpha === beta || !sameOrders(agent.orders, orders, true) ||
      !sameOrders(agent.state?.remaining, orders, true) ||
      orders.some(o => !o?.id || parcel(o) !== o || o.leg === 1 || o.leg === 2 || !o.deliveryPortId) || alpha.id === beta.id) return null;
    const original = scanPath(stock, orders);
    if (!original || original.size !== 2) return null;
    const due = orders.map(o => dueFor(o));
    if (due.some((x, i) => !Number.isFinite(x) || !Number.isFinite(orders[i].releaseAtS) || x < orders[i].releaseAtS)) return null;
    const late = (t, d) => points(t > d + EPS ? t - d : 0);
    const stockPoints = orders.reduce((a, o, i) => a + late(original.get(o), due[i]), 0);
    return path => {
      if (path?.agent !== agent || !path.steps?.length || !path.state?.remaining?.length) return false;
      const out = scanPath(path, orders);
      if (!out) return false;
      const optimistic = orders.reduce((a, o, i) => a + late(out.get(o) ?? (path.readyAtS - CLOCK_SLACK), due[i]), 0);
      return Number.isFinite(optimistic) && optimistic > stockPoints + EPS;
    };
  }

  // Native round evidence collector and comparator.
  const ownerStepsEqual = (a, b) => a.length === b.length && a.every((s, i) => {
    const t = b[i], x = s?.action, y = t?.action;
    return x && y && s.startS === t.startS && s.endS === t.endS && s.priorState === t.priorState &&
      (x === y || (x.trip && x.trip === y.trip && x.kind === y.kind && x.state === y.state) ||
        (x.kind === "wait" && y.kind === "wait" && x.state === y.state));
  });
  function pickupScore(rows, arm) {
    if (rows.some(r => r[arm].pickupLate === null)) return null;
    return rows.filter(r => r[arm].pickupLate).length;
  }
  /**
   * @param {{nowS?:number,endS?:number,versionKey?:unknown,searchDeadlineMs?:number,
   *   nowMs?:()=>number, sameSnapshot?:()=>boolean, agents?:any[], alpha?:any, beta?:any,
   *   finalDueFor?:(...args:any[])=>number, pickupLimitS?:number,
   *   nativeWaitingCustody?:(input:any)=>boolean}} [options]
   */
  function openNativeRound({nowS, endS, versionKey, searchDeadlineMs, nowMs, sameSnapshot, agents, alpha, beta,
    finalDueFor, pickupLimitS, nativeWaitingCustody} = {}) {
    if (!finite(nowS) || !finite(endS) || endS <= nowS || !finite(searchDeadlineMs) || typeof nowMs !== "function" ||
      typeof sameSnapshot !== "function" || typeof finalDueFor !== "function" || !finite(pickupLimitS) || pickupLimitS < 0 ||
      !Array.isArray(agents) || !realId(alpha) || !realId(beta) || realId(alpha) === realId(beta))
      throw new TypeError("native round fields required");
    const byId = new Map(agents.map(a => [a.id, a]));
    if (byId.size !== agents.length) throw new TypeError("duplicate native agent");
    const a = parcel(alpha), b = parcel(beta);
    const owner = agents.find(x => x.vehicle?.cargo?.some(o => parcel(o) === a && o.status === "onboard" && o.carrier === x.id));
    const observedRoots = new WeakSet(), accepted = new WeakSet(), candidates = [];
    const horizonMatch = p => p && p.nowS === nowS && p.endS === endS && p.versionKey === versionKey && Array.isArray(p.paths);
    const nativelyLive = () => sameSnapshot() === true && nowMs() < searchDeadlineMs;
    const eligibleRoot = (agent, state, timeS) => owner && agent === owner && !agent.locked && state === agent.state && at(timeS, nowS);
    let sawRootEnumeration = false, rootComplete = false, rootCutoff = null, roots = 0;
    function observeRootOptions({agent, state, timeS, options, target}) {
      if (!eligibleRoot(agent, state, timeS) || !nativelyLive() || !target || target.pickup !== false || parcel(target.order) !== a ||
        target.port?.id !== a.deliveryPortId || !Array.isArray(options)) return;
      for (const action of options) {
        if (!nativelyLive()) return;
        if (action?.trip?.valid === true && !observedRoots.has(action.trip)) {
          observedRoots.add(action.trip); roots++;
        }
      }
    }
    function finishRootEnumeration({agent, state, timeS, complete, cutoff}) {
      if (!eligibleRoot(agent, state, timeS) || sameSnapshot() !== true) return;
      sawRootEnumeration = true;
      if (complete === true && nativelyLive()) { rootComplete = true; rootCutoff = null; }
      else if (!rootComplete && (cutoff === "search-budget" || cutoff === "native-generation-budget" || nowMs() >= searchDeadlineMs))
        rootCutoff = cutoff === "native-generation-budget" ? cutoff : "search-budget";
    }
    function observeNativeValidation(candidate, valid) {
      if (valid === true && horizonMatch(candidate) && nativelyLive() && !accepted.has(candidate.paths)) {
        accepted.add(candidate.paths);
        candidates.push(candidate);
      }
      return valid;
    }
    function nativeGroup(plan) {
      if (!horizonMatch(plan) || plan.paths.length !== byId.size) return null;
      const map = new Map();
      for (const p of plan.paths) {
        if (!nativelyLive()) return null;
        const agent = byId.get(p?.id);
        if (!agent || p.agent !== agent || p.initialState !== agent.state || map.has(p.id) || !Array.isArray(p.steps)) return null;
        map.set(p.id, p);
      }
      return map;
    }
    const firstTravel = p => p?.steps.find(s => s.action?.trip);
    /** @param {{result?:any,externalAffectedOrders?:any[],compareAbovePickup?:(...args:any[])=>any}} [options] */
    function compare({result, externalAffectedOrders = [], compareAbovePickup} = {}) {
      const cutoff = () => rootCutoff ?? (result?.stats?.timedOut === true || nowMs() >= searchDeadlineMs ? "search-budget" :
        result?.stats?.expansionLimit === true ? "native-expansion-limit" : null);
      /** @param {{alternatives?:any[], [key:string]:unknown}} [data] */
      const proof = (reason, data = {}) => ({reason, rootsObserved: roots, rootEnumerationObserved: sawRootEnumeration,
        rootEnumerationComplete: rootComplete, cutoff: cutoff(), publication: "none", physicalOut: false, ...data});
      const interrupted = () => sameSnapshot() !== true ? "snapshot-changed" : "search-budget";
      if (!owner || !beta || !["reserved", "waiting"].includes(beta.status)) return proof("not-observed-04-scope");
      if (sameSnapshot() !== true) return proof("snapshot-changed");
      if (!roots) {
        if (rootComplete) return proof("no-alternative-root-generated");
        if (cutoff()) return proof("alternative-root-search-incomplete");
        return proof(sawRootEnumeration ? "alternative-root-enumeration-incomplete" : "alternative-root-not-observed");
      }
      if (!nativelyLive()) return proof(interrupted());
      if (!horizonMatch(result) || !accepted.has(result.paths)) return proof("stock-native-group-not-observed");
      const stock = nativeGroup(result);
      if (!stock) return proof(nativelyLive() ? "invalid-stock-group" : interrupted());
      if (!Array.isArray(externalAffectedOrders)) return proof("affected-scope-unknown");
      const alternatives = [];
      for (const candidate of candidates) {
        if (!nativelyLive()) return proof(interrupted(), {alternatives});
        if (candidate.paths === result.paths) continue;
        const p = candidate.paths.find(x => x.id === owner.id), first = firstTravel(p);
        if (!first || !observedRoots.has(first.action.trip)) continue;
        const next = nativeGroup(candidate);
        if (!next) return proof(nativelyLive() ? "invalid-alternative-group" : interrupted(), {alternatives});
        alternatives.push(comparePair(stock, next, externalAffectedOrders, compareAbovePickup));
      }
      if (!nativelyLive()) return proof(interrupted(), {alternatives});
      if (!alternatives.length) return proof(cutoff() ? "alternative-group-search-incomplete" : "alternative-group-not-natively-validated");
      const reason = alternatives.some(r => r.reason === "complete-native-forecast-pair") ? "complete-native-forecast-pair" :
        alternatives.every(r => r.reason === "missing-final-out") ? "missing-final-out" : "alternative-comparison-incomplete";
      return proof(reason, {alternatives});
    }
    function comparePair(stock, next, externalAffectedOrders, compareAbovePickup) {
      const scope = new Map(), known = new Set(agents.flatMap(g => g.orders ?? g.state.remaining ?? []));
      function add(order) {
        const p = parcel(order);
        if (!realId(p) || scope.has(p.id) && scope.get(p.id) !== p) return false;
        scope.set(p.id, p); return true;
      }
      if (!known.has(alpha) || !known.has(beta) || !add(a) || !add(b)) return {reason: "affected-scope-unknown"};
      for (const order of externalAffectedOrders) {
        if (!add(order)) return {reason: "affected-scope-unknown"};
        known.add(order);
      }
      const changedOwners = [];
      for (const [id, former] of stock) {
        if (!nativelyLive()) return {reason: "search-budget-or-snapshot-changed"};
        const other = next.get(id);
        if (!ownerStepsEqual(former.steps, other.steps)) {
          changedOwners.push(id);
          for (const order of former.initialState.remaining ?? []) {
            if (!known.has(order) || !add(order)) return {reason: "affected-scope-unknown"};
          }
        }
      }
      if (!changedOwners.includes(owner.id)) return {reason: "no-distinct-alternative-action"};
      const old = services(stock, scope, known), alternate = services(next, scope, known);
      if (old.error || alternate.error) return {reason: old.error ?? alternate.error, stockIssue: old.error ?? null, alternativeIssue: alternate.error ?? null, changedOwners};
      const missing = side => [...scope.keys()].filter(id => !side.outs.has(id));
      const missingStock = missing(old), missingAlternative = missing(alternate);
      if (missingStock.length || missingAlternative.length)
        return {reason: "missing-final-out", missingStock, missingAlternative, changedOwners};
      const oldPickup = old.pickups.get(b.id), newPickup = alternate.pickups.get(b.id);
      if (!oldPickup || oldPickup.owner !== owner.id || oldPickup.timeS >= old.outs.get(a.id).timeS - EPS || old.outs.get(a.id).owner !== owner.id)
        return {reason: "stock-beta-before-alpha-service-not-observed", changedOwners};
      if (alternate.outs.get(a.id).owner !== owner.id || newPickup?.owner === owner.id && newPickup.timeS < alternate.outs.get(a.id).timeS - EPS)
        return {reason: "alternative-alpha-before-beta-service-not-observed", changedOwners};
      const rows = [];
      for (const [id, order] of scope) {
        if (!nativelyLive()) return {reason: "search-budget-or-snapshot-changed"};
        const due = finalDueFor(order);
        if (!finite(due) || !finite(order.releaseAtS) || due < order.releaseAtS) return {reason: "final-deadline-unknown", id, changedOwners};
        const pickupDueS = order.releaseAtS + pickupLimitS;
        const build = side => {
          const out = side.outs.get(id), pickup = side.pickups.get(id);
          return Object.freeze({outS: out.timeS, outBy: out.owner, lateS: Math.max(0, out.timeS - due),
            pickupStartS: pickup?.timeS ?? null, pickupLate: pickup ? pickup.timeS > pickupDueS + EPS : null});
        };
        rows.push(Object.freeze({id, dueS: due, pickupDueS, stock: build(old), alternative: build(alternate)}));
      }
      Object.freeze(rows);
      const pickup = Object.freeze({stock: pickupScore(rows, "stock"), alternative: pickupScore(rows, "alternative")});
      const above = typeof compareAbovePickup === "function" ? compareAbovePickup(rows) : "unknown";
      if (!nativelyLive()) return {reason: "search-budget-or-snapshot-changed"};
      let preference = ["stock", "alternative"].includes(above) ? above : "unknown";
      let decidedBy = preference === "unknown" ? null : "higher-tier";
      if (above === "tie" && pickup.stock !== null && pickup.alternative !== null) {
        preference = pickup.stock === pickup.alternative ? "tie" : pickup.stock < pickup.alternative ? "stock" : "alternative";
        decidedBy = "pickup-limit-tiebreak";
      }
      return {reason: "complete-native-forecast-pair", rows, changedOwners, pickup, preference, decidedBy};
    }
    function services(group, scope, known) {
      const outs = new Map(), pickups = new Map();
      for (const [id, order] of scope) {
        if (finite(order.firstPickupStartS)) {
          if (order.firstPickupStartS < order.releaseAtS - EPS || order.firstPickupStartS > nowS + EPS)
            return {error: "invalid-recorded-pickup-time"};
          pickups.set(id, {timeS: order.firstPickupStartS});
        }
      }
      for (const [id, path] of group) {
        const agent = path.agent;
        let priorEnd = path.initialReadyAtS;
        if (!finite(priorEnd) || priorEnd < nowS - EPS) return {error: "invalid-native-step"};
        for (const step of path.steps) {
          if (!nativelyLive()) return {error: "search-budget-or-snapshot-changed"};
          const action = step?.action;
          if (!action || !at(step.startS + action.durationS, step.endS) || !finite(action.durationS) || action.durationS <= 0 ||
            step.startS < priorEnd - EPS || step.endS > endS + EPS) return {error: "invalid-native-step"};
          priorEnd = step.endS;
          if (!action.trip) { if (action.kind !== "wait") return {error: "invalid-native-step"}; continue; }
          const trip = action.trip;
          if (trip.valid !== true || action.actions !== trip.events || !Array.isArray(trip.events) || !at(trip.seconds, action.durationS))
            return {error: "invalid-native-trip"};
          for (const event of trip.events) {
            if (!nativelyLive()) return {error: "search-budget-or-snapshot-changed"};
            const d = event.done, order = d?.order, p = parcel(order), key = p?.id;
            if (!order || !scope.has(key)) continue;
            if (scope.get(key) !== p || !known.has(order) || !agent.orders.includes(order)) return {error: "native-order-identity-mismatch"};
            if (!finite(event.t0) || !finite(event.t1) || event.t0 < 0 || event.t1 <= event.t0 || event.t1 > trip.seconds + EPS)
              return {error: "invalid-native-service-time"};
            if (order.status === "waiting" && nativeWaitingCustody?.({agent, order}) !== true) return {error: "native-waiting-custody-unproved"};
            if (d.kind === "pickup" && d.port === order.pickupPortId && order.leg !== 2) {
              if (pickups.has(key)) return {error: "duplicate-pickup-evidence"};
              pickups.set(key, {timeS: step.startS + event.t0, owner: id});
            }
            if (d.kind === "delivery" && order.leg !== 1 && d.port === order.deliveryPortId && d.port === p.deliveryPortId) {
              if (outs.has(key)) return {error: "duplicate-final-out-evidence"};
              outs.set(key, {timeS: step.startS + event.t1, owner: id});
            }
          }
        }
      }
      return {outs, pickups};
    }
    return Object.freeze({observeRootOptions, finishRootEnumeration, observeNativeValidation, compare});
  }

  // In-motion prefetch carry and wait heuristics (relative geometry only).
  function eligibleCarry(world, v) {
    const p = v?.plan, orders = v?.prefixOrders;
    if (!p?.deliveryPrefix || !p.trip?.valid || !finite(p.until) || !finite(p.start) ||
      !(p.start < world.time && world.time < p.until) || orders?.length !== 2 || v.cargo?.length !== 1) return null;
    const a = v.cargo[0], b = orders.find(o => o !== a);
    if (!orders.includes(a) || a.status !== "onboard" || a.carrier !== v.id || a.leg === 1 ||
      b?.status !== "reserved" || b.carrier !== v.id || b.firstPickupStartS != null ||
      (b.parcel ?? b).firstPickupStartS != null || !world.portMap.has(a.deliveryPortId) ||
      a.deliveryPortId !== (a.parcel ?? a).deliveryPortId) return null;
    if (world.scenario?.fault?.robotId === v.id && world.fault?.phase !== "done") return null;
    if (!Number.isInteger(p.index) || !Array.isArray(p.trip.events) || p.index >= p.trip.events.length) return null;
    const tail = p.trip.events.slice(p.index);
    if (tail.some(e => e.done || e.car) || !p.trip.point || !finite(v.energy)) return null;
    const energy = v.energy - world.predictEnergy({events: tail});
    if (!finite(energy) || energy < 10) return null;
    return {v, p, a, b, energy, at: p.trip.point, heading: p.trip.heading, until: p.until, version: world.fault?.phase ?? "normal"};
  }
  function samePose(M, x, y) { return x && y && M.same(x.at, y.at) && x.heading === y.heading; }
  function tripMatches(t, f, m) { return t.valid && t.events.length && samePose(m, {at: t.events[0].from, heading: t.events[0].fromHeading}, f); }
  function boundedProduced(act, f, M) {
    const t = act?.trip, rows = t?.events;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 96 || !rows[0] || !tripMatches(t, f, M) ||
      !Array.isArray(act.entries) || !Array.isArray(act.parking) ||
      !finite(t.seconds) || t.seconds <= 0 || !t.point || typeof t.heading !== "string") return false;
    return rows.every(e => e && !e.car && finite(e.t0) && finite(e.t1) && e.t1 > e.t0 &&
      (!e.done || (e.done.kind === "delivery" && e.done.order === f.a && e.done.port === f.a.deliveryPortId)));
  }
  function commonStep(M, a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return false;
    return a.every((x, i) => {
      const y = b[i];
      return !x.done && !y.done && x.state === y.state && M.same(x.from, y.from) && M.same(x.to, y.to) &&
        x.fromHeading === y.fromHeading && x.heading === y.heading && Math.abs(x.t0 - y.t0) <= M.EPS && Math.abs(x.t1 - y.t1) <= M.EPS &&
        JSON.stringify(x.resources ?? []) === JSON.stringify(y.resources ?? []);
    });
  }
  /** @param {{M:any,controller:any,fork:Function,maxPrefetchMs?:number,maxOptimizeMs?:number,count?:(reason:string)=>void}} args */
  function makeRecovery({M, controller, fork, maxPrefetchMs = 1.5, maxOptimizeMs = 5, count = () => {}}) {
    const carries = new Map(), attempted = new WeakSet();
    let cursor = 0;
    function sweep(w) {
      for (const [v, f] of carries) {
        if (w.time > f.until + 1.5 + M.EPS ||
          (w.fault?.phase ?? "normal") !== f.version || (v.plan && v.plan !== f.p) ||
          f.a.status !== "onboard" || f.a.carrier !== v.id || f.b.status !== "reserved" || f.b.carrier !== v.id ||
          f.b.firstPickupStartS != null || (f.b.parcel ?? f.b).firstPickupStartS != null ||
          !v.cargo.includes(f.a) || !v.prefixOrders?.includes(f.b)) {
          carries.delete(v); count("carry-expired-or-invalid");
        }
      }
    }
    const bounds = (now, deadline, cap) => Math.min(deadline, now + cap);
    function afterCommit({committed, deadlineMs}) {
      sweep(controller.world);
      if (!committed?.length || !finite(deadlineMs) || !controller.holds) return;
      const w = controller.world, now = budgetNow(w), stop = bounds(now, deadlineMs, maxPrefetchMs);
      const books = w.bookings, frameTime = w.time, version = w.fault?.phase ?? "normal";
      const within = () => budgetNow(w) < stop && controller.world === w && w.time === frameTime && w.bookings === books && (w.fault?.phase ?? "normal") === version;
      if (stop - now < .4 || !within()) return;
      for (let n = 0; n < Math.min(w.robots.length, 8) && within(); n++) {
        budgetTick(w, 1);
        const f = eligibleCarry(w, w.robots[cursor++ % w.robots.length]);
        if (!f || attempted.has(f.p)) continue;
        attempted.add(f.p); count("in-motion-attempt");
        try {
          const {id} = f.v, {index, trip} = f.p, ownerMap = w.byId;
          const sameAttempt = () => controller.world === w && w.time === frameTime && w.bookings === books &&
            (w.fault?.phase ?? "normal") === version && w.byId === ownerMap &&
            (!ownerMap || ownerMap.get(id) === f.v) && f.v.id === id && f.v.plan === f.p && f.p.index === index && f.p.trip === trip &&
            f.p.until === f.until && f.p.trip.point === f.at && f.p.trip.heading === f.heading &&
            f.v.prefixOrders?.length === 2 && f.v.prefixOrders.includes(f.a) && f.v.prefixOrders.includes(f.b) &&
            f.v.cargo?.length === 1 && f.v.cargo[0] === f.a && f.a.status === "onboard" && f.a.carrier === id &&
            f.b.status === "reserved" && f.b.carrier === id && f.b.firstPickupStartS == null && (f.b.parcel ?? f.b).firstPickupStartS == null;
          const scratch = fork(controller);
          const v = {...f.v, at: f.at, heading: f.heading, plan: null, phase: "awaitingPrefix", energy: f.energy};
          scratch.world.time = f.until;
          const g = scratch.agent(v, [f.a, f.b], 100);
          const port = w.portMap.get(f.a.deliveryPortId), target = {order: f.a, port, pickup: false, approach: M.portApproach(port)};
          const work = M.review04WithDeadline(within, () => scratch.candidates(g, g.state, f.until, stop, [], {target}).next(), {},
            {retainPostReturn: true});
          const late = !work.completed && Object.hasOwn(work, "postReturnValue");
          const act = late ? work.postReturnValue?.value : work.value?.value;
          if (late) {
            if (!(budgetNow(w) >= stop) || !sameAttempt()) {
              count("in-motion-late-state-changed"); return;
            }
            if (work.postReturnValue?.done !== false || !boundedProduced(act, f, M)) {
              count("in-motion-late-fragment-invalid"); return;
            }
          } else {
            if (!work.completed || !within() || !act?.trip || !tripMatches(act.trip, f, M)) {
              count(work.completed ? "in-motion-no-fragment" : "in-motion-cutoff"); return;
            }
            if (act.trip.events.some(e => e.done && (e.done.kind !== "delivery" || e.done.order !== f.a))) return;
            if (books.overlappingOwners([...act.entries, ...act.parking], f.until, f.v.id).size || !within()) {
              count("in-motion-current-booking-conflict"); return;
            }
          }
          carries.delete(f.v);
          if (carries.size >= 2) { carries.delete(carries.keys().next().value); count("carry-capacity-eviction"); }
          carries.set(f.v, {...f, trip: act.trip, id: act.id, kind: act.kind, progress: act.progress});
          count("in-motion-fragment-stored");
          if (late) count("in-motion-fragment-stored-post-return-expiry");
        } catch { count("in-motion-detached-error"); }
        return;
      }
    }
    function readCarry(s, nowS) {
      const w = controller.world, v = s.agent.vehicle;
      sweep(w); const f = carries.get(v);
      if (!f) return null;
      carries.delete(v);
      if (f.a !== s.alpha || f.b !== s.beta || v.plan || (w.fault?.phase ?? "normal") !== f.version ||
        nowS < f.until - M.EPS || nowS > f.until + 1.5 + M.EPS || !samePose(M, f, s.agent.state)) {
        count("fragment-anchor-stale"); return null;
      }
      return f;
    }
    function seed(f, s, scratch, atS, within) {
      if (!f || !within()) return null;
      try {
        const a = scratch.action(s.agent, s.agent.state, f.trip, f.id, f.kind, f.progress);
        if (!a || scratch.world.bookings.overlappingOwners([...a.entries, ...a.parking], atS, s.agent.id).size || !within()) {
          count("fragment-live-bookings-reject"); return null;
        }
        count("fragment-rebound-at-legal-boundary");
        return a;
      } catch { count("fragment-rebind-error"); return null; }
    }
    function optimizationStop(nativeDeadline, now) {
      return bounds(now, nativeDeadline, Math.min(maxOptimizeMs, Math.max(0, (nativeDeadline - now) * .12)));
    }
    return {afterCommit, readCarry, seed, optimizationStop, commonStep: (a, b) => commonStep(M, a, b)};
  }
  function usefulWait(w, s, path, alphaOutAt, M) {
    if (!finite(alphaOutAt)) return false;
    const port = w.portMap.get(s.beta.pickupPortId);
    if (!port || port.id === s.target.port.id) return false;
    const approach = M.portApproach(port);
    const wait = path.steps.find(step => step.action.kind === "wait" && finite(step.startS) && finite(step.endS) &&
      M.same(step.priorState?.at ?? step.action.state?.at, approach) && alphaOutAt > step.startS && alphaOutAt <= step.endS);
    if (!wait) return false;
    return (w.bookings.cells.get("@" + port.id) ?? []).some(row => row.owner !== s.agent.id && row.t0 <= wait.startS && row.t1 >= wait.endS);
  }
  function releaseForecast(p) { return p && p.steps.length && finite(p.readyAtS) && !p.state.remaining.length ? p.readyAtS : null; }

  function forkController(controller) {
    const live = controller.world, local = new Map();
    const memo = {
      has: k => local.has(k) || live.pathMemo.has(k), get: k => local.has(k) ? local.get(k) : live.pathMemo.get(k),
      set: (k, v) => local.set(k, v), delete: k => local.delete(k), keys: () => local.keys(), get size() { return local.size; }
    };
    const world = Object.assign(Object.create(live), {pathMemo: memo, footprintKeys: new WeakMap(), coordinationPathExclusions: null});
    return Object.assign(Object.create(controller), {world, lookaheadS: Infinity, nextTripKey: 0,
      tripKeys: new WeakMap(), metrics: {...controller.metrics, jointTreeLimit: 0}});
  }

  function ownOrderOut(path, order) {
    const p = parcel(order);
    return Boolean(path.steps.some(step => step.action.trip?.events.some(e =>
      e.done?.kind === "delivery" && parcel(e.done.order) === p && e.done.order.leg !== 1 && e.done.port === p.deliveryPortId)));
  }

  function armTask({controller, seed, subject, takeFirst, deadlineMs, guard, count, initialAction = null, rejectPartial = null}) {
    const {agent, alpha, beta, target} = subject;
    const base = seed.paths.find(p => p.agent === agent);
    if (!base) return null;
    const path = takeFirst ? base : {...base, steps: [], state: agent.state, readyAtS: base.initialReadyAtS};
    const initial = initialAction ? {path: {...path, state: initialAction.state,
      readyAtS: path.readyAtS + initialAction.durationS, steps: [{action: initialAction, priorState: path.state,
        startS: path.readyAtS, endS: path.readyAtS + initialAction.durationS}]}} : null;
    const fresh = initial ? {path} : null;
    let freshHeld = !!fresh, carryTurns = 0, parked = null, freshTried = false, resumed = false;
    const queue = initial ? [initial] : [{path}];
    const startFresh = reason => {
      if (!freshHeld) return false;
      freshHeld = false;
      if (reason === "probe-limit") {
        const i = queue.findIndex(n => n.path !== initial.path && n.path.steps.length <= 8 &&
          ownOrderOut(n.path, alpha) && !ownOrderOut(n.path, beta) && n.path.state.remaining.length === 1);
        if (i >= 0) { parked = {path: queue.splice(i, 1)[0].path}; count("carry-parked"); }
      }
      queue.unshift(fresh); count("carry-fresh-" + reason);
      return true;
    };
    const deferFresh = () => freshHeld;
    const initialService = initialAction?.trip.events.find(e => e.done?.kind === "delivery" && e.done?.order === alpha);
    let alphaServiceAt = initialService ? path.readyAtS + initialService.t1 : Infinity;
    function advance(within) {
      if (!within()) return {done: !queue.length && !freshHeld};
      const head = queue[0]?.path;
      if (freshHeld && head && ownOrderOut(head, alpha) && ownOrderOut(head, beta) && !head.state.remaining.length) {
        queue.shift(); return {candidate: head};
      }
      if (freshHeld && (!queue.length || carryTurns >= 1)) startFresh(queue.length ? "probe-limit" : "exhausted");
      if (parked && freshTried && !resumed) {
        const freshHasResult = queue.some(n => ownOrderOut(n.path, alpha) && ownOrderOut(n.path, beta));
        const freshAlsoNear = queue.some(n => ownOrderOut(n.path, alpha) && n.path.state.remaining.length === 1);
        if (!freshHasResult && !freshAlsoNear) {
          const old = parked; parked = null; resumed = true; queue.unshift(old); count("carry-unparked");
        }
      }
      if (!queue.length) return {done: true};
      if (freshHeld) { carryTurns++; count("carry-priority-turn"); }
      if (queue[0] === fresh) { freshTried = true; count("carry-fresh-turn"); }
      const node = queue.shift(), {path} = node;
      const {state, readyAtS} = path;
      if (ownOrderOut(path, alpha) && ownOrderOut(path, beta) && !state.remaining.length) return {candidate: path};
      if (!takeFirst && rejectPartial?.(path) === true) {
        count("partial-out-bound-cannot-win");
        return {done: !queue.length && !freshHeld && !parked};
      }
      const goal = takeFirst || ownOrderOut(path, alpha) ? undefined : target;
      if (!node.it) {
        node.it = controller.candidates(agent, state, readyAtS, deadlineMs, [], {target: goal});
      }
      const next = guard(within, () => node.it.next());
      if (!next.completed) { count("substep-cutoff"); queue.length = 0; return {done: true}; }
      if (next.value.done) return {};
      const action = next.value.value;
      const earlyA = action.trip?.events.find(e => e.done?.kind === "delivery" && e.done?.order === alpha);
      if (earlyA) alphaServiceAt = Math.min(alphaServiceAt, readyAtS + earlyA.t1);
      const endS = readyAtS + action.durationS;
      if (action.trip?.valid === true && Number.isFinite(endS) && endS > readyAtS)
        queue.push({path: {...path, state: action.state, readyAtS: endS,
          steps: [...path.steps, {action, priorState: state, startS: readyAtS, endS}]}});
      queue.push(node);
      return {};
    }
    return {advance, startFresh, deferFresh, serviceReady: () => Number.isFinite(alphaServiceAt), alphaOutAt: () => alphaServiceAt};
  }

  function verifyComplete({controller, subjects, seed, stockPath, altPath, within, deadlineMs, finalDueFor, compareAbovePickup, guard}) {
    const {alpha, beta, agent, target} = subjects;
    const world = controller.world, now = world.time;
    budgetTick(world, 2);
    const pathsFor = p => seed.paths.map(path => path.agent === agent ? p : path);
    const paths1 = pathsFor(stockPath), paths2 = pathsFor(altPath);
    const endS = Math.max(seed.endS, ...[...paths1, ...paths2].map(p => p.readyAtS));
    const release = new Set(seed.paths.filter(p => !p.agent.locked).flatMap(p => p.agent.vehicle.hold));
    const byId = new Map(seed.paths.map(p => [p.id, p.agent]));
    const proof = openNativeRound({nowS: now, endS, versionKey: seed.versionKey, searchDeadlineMs: deadlineMs,
      nowMs: () => budgetNow(world), sameSnapshot: within, agents: [...byId.values()], alpha, beta, finalDueFor,
      pickupLimitS: globalThis.WarehouseData.pickupLimitS,
      nativeWaitingCustody: ({agent: g, order}) =>
        g.orders.includes(order) && g.dispatchEdit?.order === order &&
        world.scenario.coordinationOnlineDispatch === true &&
        globalThis.WarehouseCoordinationDispatch.valid(world, g.vehicle, g.orders, g.dispatchEdit)});
    const stock = {...seed, endS, paths: paths1}, alt = {...seed, endS, paths: paths2};
    for (const [arm, plan] of [["stock", stock], ["alternative", alt]]) {
      for (const p of plan.paths) {
        if (p.agent.locked) continue;
        let energy = p.agent.vehicle.energy;
        for (const s of p.steps) {
          const action = s.action;
          if (!within()) return {reason: "pair-deadline-or-snapshot-changed"};
          if (action.trip) energy -= world.predictEnergy(action.trip);
        }
        if (!Number.isFinite(energy) || energy < 10) return {reason: "downstream-energy-proof-unknown", arm};
      }
    }
    const first = altPath.steps.find(s => s.action.trip);
    if (!first) return {reason: "no-candidate-first-step"};
    proof.observeRootOptions({agent, state: agent.state, timeS: now, target, options: [first.action]});
    for (const plan of [stock, alt]) {
      const accepted = guard(within, () => controller[METHOD](plan, {world, now, byId, released: release, still: within}));
      if (!accepted.completed) return {reason: "pair-deadline-or-snapshot-changed"};
      if (!accepted.value) return {reason: "native-group-reservation-conflict"};
      proof.observeNativeValidation(plan, true);
    }
    const evidence = proof.compare({result: stock, compareAbovePickup});
    if (evidence.reason !== "complete-native-forecast-pair") return {reason: evidence.reason, evidence};
    const charged = new Set();
    for (const plan of [stock, alt]) {
      for (const path of plan.paths) {
        if (!within()) return {reason: "pair-deadline-or-snapshot-changed", evidence};
        const g = path.agent, s = controller.firstStep(path);
        if (!s || g.locked || charged.has(s.action.trip)) continue;
        const prepared = guard(within, () => controller.world.prepareDeliveryPrefix(g.vehicle, s.action.trip, s.action.trip.events.length, g.orders, {
          horizonS: controller.horizonS, deadlineMs, exactStart: s.startS, joint: true, dispatchEdit: g.dispatchEdit
        }));
        if (!prepared.completed) return {reason: "pair-deadline-or-snapshot-changed", evidence};
        if (!prepared.value) return {reason: "native-first-prefix-prepare-or-charge-rejected", evidence};
        charged.add(s.action.trip);
      }
    }
    return {reason: "active-same-car-pair-native-verified", evidence,
      cost: evidence.alternatives?.filter(row => row.reason === "complete-native-forecast-pair").map(row => finalOutCost(row.rows)),
      activeAlternative: alt};
  }

  /** @param {object & Record<string,any>} controller
   * @param {{finalDueFor?:Function,compareRemainingAbovePickup?:Function,onReceipt?:(row:object)=>void}} [options] */
  function bind(controller, {finalDueFor, compareRemainingAbovePickup, onReceipt = () => {}} = {}) {
    const compareAbovePickup = beforePickup(compareRemainingAbovePickup);
    if (typeof finalDueFor !== "function" || controller[KEY]) throw new TypeError("04 observer options");
    const M = globalThis.WarehouseMotion, counts = Object.create(null);
    if (typeof M.review04WithDeadline !== "function") throw new Error("04 observer requires isolated native cooperative motion overlay");
    const count = k => { counts[k] = (counts[k] ?? 0) + 1; };
    const hash = x => sha256Hex(JSON.stringify(x, (_, v) => v === Infinity ? "Infinity" : v));
    const seenCandidates = new WeakSet();
    const adapter = makeRecovery({M, controller, fork: forkController, count});

    const snapshot = (world, agents, within = () => true) => {
      const calendar = compactCalendar(world.bookings.cells, within);
      if (!calendar || !within()) return null;
      const pending = [...world.pending].map(([id, q]) => [id, q.map(o => [o.id, o.status, o.carrier])]);
      return hash([world.time, world.fault?.phase, calendar, pending, agents.map(a => {
        const v = a.vehicle;
        return [a.id, v.at, v.heading, v.energy, v.phase, v.cargo.map(o => o.id), v.prefixOrders?.map(o => o.id), v.plan?.start, v.plan?.until,
          a.orders.map(o => [o.id, o.status, o.carrier, o.firstPickupStartS, (o.parcel ?? o).firstPickupStartS, o.deliveredAtS])];
      })]);
    };
    const bookingsProof = p => hash([p.start, p.pathEntries, p.parking]);
    const actionProof = s => hash([s.startS, s.action.trip.events.map(e => [e.t0, e.t1, e.from, e.to, e.fromHeading, e.heading,
      e.done?.kind, e.done?.order?.id, e.done?.port])]);
    const decline = (x, reason) => { count(reason); onReceipt({reason, timeS: x.nowS, vehicle: x.id, publication: "none"}); };
    const binding = {
      afterCommit: args => adapter.afterCommit(args),
      prepare(x, {result, deadlineMs, byId, released}) {
        const w = controller.world;
        if (!x || seenCandidates.has(x)) return null;
        seenCandidates.add(x);
        const current = () => w.time === x.nowS && w.bookings === x.books && x.stockResult === result &&
          x.agents.every(a => w.byId.get(a.id) === a.vehicle) && reservedNoPickup(x.subject.agent, x.subject.beta) &&
          snapshot(w, x.agents, () => budgetNow(w) < deadlineMs) === x.snapshot;
        const still = () => budgetNow(w) < deadlineMs && current() && budgetNow(w) < deadlineMs;
        if (!still()) { decline(x, "active-fresh-native-round-unavailable"); return null; }
        const stockPath = result.paths.find(p => p.id === x.id), altPath = x.alt.paths.find(p => p.id === x.id);
        const a = controller.firstStep(stockPath), b = controller.firstStep(altPath);
        if (!a || !b || actionProof(a) === actionProof(b)) { decline(x, "active-no-distinct-executable-prefix"); return null; }
        const shallow = () => w.time === x.nowS && w.bookings === x.books && budgetNow(w) < deadlineMs;
        const accepted = M.review04WithDeadline(shallow, () => controller[METHOD](x.alt, {world: w, now: x.nowS, byId, released, still: shallow}));
        if (!accepted.completed || !accepted.value || !still()) { decline(x, "active-native-group-revalidation-rejected"); return null; }
        const prepared = [];
        for (const p of x.alt.paths) {
          budgetTick(w, 2);
          const agent = byId.get(p.id), step = controller.firstStep(p);
          if (!step) continue;
          if (!agent || agent !== p.agent || agent.locked || !shallow()) { decline(x, "active-group-member-unavailable"); return null; }
          const trip = step.action.trip;
          const staged = M.review04WithDeadline(shallow, () => w.prepareDeliveryPrefix(agent.vehicle, trip, trip.events.length, agent.orders, {
            exactStart: step.startS, joint: true, horizonS: controller.horizonS, deadlineMs, dispatchEdit: agent.dispatchEdit
          }));
          if (!staged.completed || !staged.value) { decline(x, "active-required-prefix-or-charge-rejected"); return null; }
          prepared.push({agent, prepared: staged.value, action: step.action});
        }
        if (!prepared.some(g => g.agent.id === x.id) || !still()) { decline(x, "active-required-group-not-fully-prepared"); return null; }
        const before = actionProof(a), after = actionProof(b);
        const plannedBooking = bookingsProof(prepared.find(g => g.agent.id === x.id).prepared.booking);
        const stockBooking = bookingsProof({start: a.startS, pathEntries: w.tripEntries(a.action.trip), parking: w.tripParking(a.action.trip)});
        if (plannedBooking === stockBooking) { decline(x, "active-booking-not-changed"); return null; }
        return {x, still, result: {...x.alt, stats: result.stats}, prepared, before, after, stockBooking, plannedBooking};
      },
      declined: decline,
      published(trial, committed) {
        const {x, before, after, stockBooking, plannedBooking} = trial;
        if (committed.length !== trial.prepared.length || committed.some((r, i) => r !== trial.prepared[i]))
          throw new Error("active 04 native writer violated all-or-none");
        const chosen = committed.find(r => r.agent.id === x.id);
        const plan = chosen?.agent.vehicle.plan;
        if (!plan || plan.trip !== chosen.prepared.prefix || plan.start !== chosen.prepared.booking.start ||
          actionProof({startS: plan.start, action: {trip: plan.trip}}) !== after ||
          bookingsProof(chosen.prepared.booking) !== plannedBooking)
          throw new Error("active 04 selected prefix was not genuinely installed");
        count("active-native-same-car-submitted");
        onReceipt({reason: "active-native-same-car-submitted", timeS: x.nowS, vehicle: x.id,
          publication: "native-strict-all-or-none", required: trial.prepared.map(r => r.agent.id),
          committed: committed.map(r => r.agent.id), before, after, stockBooking, plannedBooking,
          evidence: x.row, cost: x.cost, affected: x.row.rows.map(o => o.id)});
      },
      open({controller: who, agents, nowS, versionKey, searchDeadline, sameSnapshot}) {
        if (who !== controller) return;
        const subjects = agents.map(agent => ({...intent({controller, agent, state: agent.state, timeS: nowS}), agent}))
          .filter(s => s.target && reservedNoPickup(s.agent, s.beta)).slice(0, 1);
        if (!subjects.length) return;
        count("native-target-round");
        const books = controller.world.bookings;
        let observed;
        const scratch = forkController(controller), scratchContexts = {};
        const guard = (within, work) => M.review04WithDeadline(within, work, scratchContexts);
        const pending = [], pairs = [];
        let stop = null, protectedPath = null;
        const refusedNativePaths = new WeakSet();
        const scopeRef = agents.map(agent => {
          const time = Math.max(agent.readyAtS ?? nowS, nowS);
          return {agent, id: agent.id, steps: [], initialState: agent.state, state: agent.state, readyAtS: time, initialReadyAtS: time};
        });
        for (const s of subjects) {
          const pair = {s, out: [[], []], compared: [], stockBest: null};
          pair.carry = adapter.readCarry(s, nowS);
          pair.rejectPartial = path => pair.outBound?.(path) === true;
          const alt = armTask({controller: scratch, seed: {paths: scopeRef}, subject: s, takeFirst: false, rejectPartial: pair.rejectPartial,
            deadlineMs: searchDeadline, guard, count});
          if (!alt) continue;
          pending.push({task: alt, pair, arm: 1}); pairs.push(pair);
          count("both-lanes-admitted-on-same-round");
        }
        return {
          advance({stockBest, now, deadlineMs}) {
            const beforeNative = () => sameSnapshot() === true && now() < searchDeadline;
            if (deadlineMs !== searchDeadline || !beforeNative() || stockBest?.versionKey !== versionKey) return;
            const pair = pairs[0]; if (!pair) return;
            const nativePath = stockBest.paths.find(p => p.agent === pair.s.agent && controller.firstStep(p));
            if (!nativePath) return;
            if (stop === null) stop = adapter.optimizationStop(searchDeadline, now());
            const within = () => beforeNative() && now() < stop && budgetNow(controller.world) < stop;
            if (!within() || refusedNativePaths.has(nativePath)) return;
            if (nativePath !== protectedPath) {
              const step = controller.firstStep(nativePath), g = pair.s.agent;
              const prepared = guard(within, () => controller.world.prepareDeliveryPrefix(g.vehicle, step.action.trip,
                step.action.trip.events.length, g.orders, {exactStart: step.startS, joint: true, horizonS: controller.horizonS, deadlineMs: stop}));
              if (!prepared.completed || !prepared.value || !within()) {
                refusedNativePaths.add(nativePath); count("original-not-prepared-within-optional-budget"); return;
              }
              protectedPath = nativePath; count("original-prepare-witness-before-optimization");
            }
            if (pair.outBoundPath !== nativePath) {
              pair.outBoundPath = nativePath;
              try { pair.outBound = prepareLateBound(pair.s, nativePath, finalDueFor); }
              catch { pair.outBound = null; count("partial-out-bound-unavailable"); }
            }
            if (pair.carry) {
              const action = adapter.seed(pair.carry, pair.s, scratch, nowS, within);
              pair.carry = null;
              if (action) {
                const step = controller.firstStep(nativePath);
                if (Math.abs(step.startS - nowS) <= M.EPS && adapter.commonStep(step.action.trip.events, action.trip.events)) {
                  count("known-common-native-step-no-compete"); pending.length = 0; pair.common = true; return;
                }
                const alt = armTask({controller: scratch, seed: {paths: scopeRef}, subject: pair.s, takeFirst: false,
                  deadlineMs: stop, guard, count, initialAction: action, rejectPartial: pair.rejectPartial});
                const leg = pending.find(l => l.arm === 1);
                if (leg && alt) { leg.task = alt; pair.reused = true; }
              }
            }
            if (pair.common || !within()) return;
            const releaseUnqualifiedCarry = proof => {
              const leg = pending.find(l => l.arm === 1 && l.pair === pair);
              if (!leg?.task.deferFresh()) return;
              const better = proof.reason === "active-same-car-pair-native-verified" &&
                proof.evidence?.alternatives?.some(r => r.reason === "complete-native-forecast-pair" && r.preference === "alternative");
              if (better) { count("carry-qualified-without-fresh"); return; }
              if (within() && leg.task.startFresh("not-qualified")) {
                pair.out[1] = []; pair.comparisonSeed = undefined; pair.deepArm = 1;
              }
            };
            try {
              for (const pair of pairs) {
                if (pair.stockBest?.paths === stockBest?.paths || stockBest?.versionKey !== versionKey) continue;
                const base = stockBest.paths.find(p => p.agent === pair.s.agent && controller.firstStep(p));
                if (!base) continue;
                const task = armTask({controller: scratch, seed: stockBest, subject: pair.s, takeFirst: true,
                  deadlineMs, guard, count});
                if (!task) continue;
                pair.stockBest = stockBest;
                pair.out[0] = ownOrderOut(base, pair.s.alpha) && ownOrderOut(base, pair.s.beta) && !base.state.remaining.length ? [base] : [];
                if (pair.out[0].length) count("stock-complete-from-native-incumbent");
                for (let i = pending.length - 1; i >= 0; i--) if (pending[i].arm === 0 && pending[i].pair === pair) pending.splice(i, 1);
                if (!pair.out[0].length) pending.push({task, pair, arm: 0});
                count("stock-lane-seeded-from-verified-native-prefix");
              }
              if (pair.out[0].length && pair.out[1].length && pair.comparisonSeed !== pair.stockBest.paths) {
                const proof = verifyComplete({controller: scratch, subjects: pair.s, seed: pair.stockBest, stockPath: pair.out[0][0], altPath: pair.out[1][0],
                  within, deadlineMs: stop, finalDueFor, compareAbovePickup, guard});
                count(proof.reason); pair.compared.push({proof, stockSeedPaths: pair.stockBest.paths});
                pair.comparisonSeed = pair.stockBest.paths;
                releaseUnqualifiedCarry(proof);
              }
              if (!within()) return;
              const stockIndex = pending.findIndex(l => l.arm === 0), altIndex = pending.findIndex(l => l.arm === 1);
              let index = -1;
              if (pair.out[0].length && pair.out[1].length) return;
              if (pair.out[0].length) index = altIndex;
              else if (pair.out[1].length) index = stockIndex;
              else if (!pair.altStarted && altIndex >= 0) index = altIndex;
              else {
                if (pair.deepArm === undefined) {
                  const service = pending[altIndex]?.task.serviceReady();
                  const existingOut = ownOrderOut(nativePath, pair.s.alpha) || ownOrderOut(nativePath, pair.s.beta);
                  const useful = usefulWait(controller.world, pair.s, nativePath, pending[altIndex]?.task.alphaOutAt(), M);
                  if (useful) count("known-pickup-wait-usable-by-alternate");
                  pair.deepArm = service && (!existingOut || useful) ? 1 : 0;
                  count(pair.deepArm ? "optimize-alt-focus" : "optimize-stock-focus");
                }
                index = pair.deepArm === 1 ? altIndex : stockIndex;
              }
              const leg = index >= 0 ? pending.splice(index, 1)[0] : null;
              if (!leg) return;
              if (leg.arm === 1 && !leg.pair.altStarted) {
                if (!leg.pair.stockBest ||
                  !ownOrderOut(leg.pair.stockBest.paths.find(p => p.agent === leg.pair.s.agent), leg.pair.s.beta) ||
                  !ownOrderOut(leg.pair.stockBest.paths.find(p => p.agent === leg.pair.s.agent), leg.pair.s.alpha))
                  count("alternate-started-before-stock-complete-out");
                if (!leg.pair.stockBest) count("alternate-started-before-stock-prefix");
                leg.pair.altStarted = true;
              }
              count(leg.arm === 0 ? "stock-continuation-turn" : "alt-continuation-turn");
              budgetTick(controller.world, 2);
              const next = leg.task.advance(within);
              if (!next.done) pending.push(leg);
              if (!next.candidate || !within()) return;
              count(leg.arm === 0 ? "stock-complete-forecast" : "alt-complete-forecast");

              pair.out[leg.arm].push(next.candidate);
              for (const other of pair.out[1 - leg.arm]) {
                if (!within()) return;
                const [stockPath, altPath] = leg.arm === 0 ? [next.candidate, other] : [other, next.candidate];
                const proof = verifyComplete({controller: scratch, subjects: pair.s, seed: pair.stockBest, stockPath, altPath, within, deadlineMs: stop,
                  finalDueFor, compareAbovePickup, guard});
                count(proof.reason);
                pair.compared.push({proof, stockSeedPaths: pair.stockBest.paths});
                pair.comparisonSeed = pair.stockBest.paths;
                releaseUnqualifiedCarry(proof);
              }
            } catch (error) {
              count("observer-internal-error");
              onReceipt({reason: "observer-internal-error", message: String(error)});
              pending.length = 0;
            }
          },
          finish(result) {
            const proofs = [];
            let candidate;
            for (const pair of pairs) {
              for (const {proof, stockSeedPaths} of pair.compared) {
                const {activeAlternative, ...log} = proof;
                const final = stockSeedPaths === result?.paths;
                proofs.push({...log, seedIsFinalNativeResult: final});
                if (candidate || !final || !activeAlternative || proof.reason !== "active-same-car-pair-native-verified") continue;
                const row = proof.evidence.alternatives.find(r => r.reason === "complete-native-forecast-pair" && r.preference === "alternative");
                if (row && sameSnapshot() === true) {
                  if (observed === undefined) observed = snapshot(controller.world, agents, () => sameSnapshot() === true && budgetNow(controller.world) < searchDeadline);
                  if (observed) candidate = {id: pair.s.agent.id, nowS, books, agents, subject: pair.s, snapshot: observed, stockResult: result, alt: activeAlternative,
                    row, cost: finalOutCost(row.rows)};
                  else count("observation-cutoff");
                }
              }
            }
            const observedRelease = pairs.map(p => ({vehicle: p.s.agent.id, original: releaseForecast(p.out[0][0]),
              alternate: releaseForecast(p.out[1][0])}));
            onReceipt({reason: "same-budget-active-probe", proofs, chosen: !!candidate, observedRelease,
              originalCutoffReached: budgetNow(controller.world) >= searchDeadline,
              originalSearchReportedTimeout: result?.stats?.timedOut === true,
              scope: "late-recovery-same-car-only", publication: "none"});
            pending.length = 0;
            return candidate;
          }
        };
      }
    };
    Object.defineProperty(controller, KEY, {value: binding, configurable: true});
    return Object.freeze({view: () => ({...counts}), unbind: () => { if (controller[KEY] === binding) delete controller[KEY]; }});
  }

  globalThis.WarehouseCoordination04 = Object.freeze({bind, KEY});
  if (typeof module === "object" && module.exports) module.exports = globalThis.WarehouseCoordination04;
}
initWarehouse04();
