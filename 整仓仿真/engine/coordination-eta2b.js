// @ts-check
"use strict";
function initWarehouseEta2b() {
  if (typeof module === "object" && module.exports && !globalThis.WarehouseBudgetClock) require("./budget-clock.js");
  const clockFor = world => world?.budgetClock ?? globalThis.WarehouseBudgetClock?.activeClock?.() ?? null;
  const budgetNow = world => clockFor(world)?.now() ?? performance.now();
  const budgetTick = (world, cost = 1) => { clockFor(world)?.tick(cost); };
  const KEY = Symbol.for("copatrol.eta2b.closed-pair.v1");
  const Score = globalThis.WarehouseCoordinationScore ||
    (typeof require === "function" ? require("./coordination-score.js") : null);
  const penalty = late => (globalThis.WarehouseCoordinationScore || Score).lateDeliveryPenalty(late);

  // CoPatrol_通用评价标准.md §0–1. Native stage has verified both
  // complete service plans; timing rules are deliberately independent of
  // native rolling search's own heuristic/candidate order.
  const OUT_EPS_S = 1e-7;
  /**
   * @typedef {{deadlineFor?:(order:object,id:string)=>number,
   *   onComparison?:(result:object)=>void, closedSingleOutEpsilonS?:number,
   *   lowerLayers?:(snapshot:{before:object[],after:object[],metric:{rows:any[]}})=>string,
   *   approvedEarlyOutPoints?:(entry:{dueS:number,outS:number,orderId:string})=>number}} ScoreHooks
   * @param {ScoreHooks} [options]
   */
  function makeCommonEvaluation({deadlineFor, lowerLayers, onComparison = () => {}, closedSingleOutEpsilonS = OUT_EPS_S} = {}) {
    if (typeof deadlineFor !== "function") throw new TypeError("verified final OUT deadline source required");
    function record(before, after) {
      if (!before.length || before.length !== after.length) return {status: "unknown", reason: "unpaired-affected-scope"};
      const key = r => r?.order?.id ?? r?.id;
      const prev = new Map(before.map(x => [key(x), x])), used = new Set(), rows = [];
      if (prev.size !== before.length) return {status: "unknown", reason: "duplicate-affected-order"};
      for (const b of after) {
        const id = key(b), a = prev.get(id), due = deadlineFor(b.order ?? a?.order, id);
        if (!id || !a || used.has(id) || ![a.out, b.out, due].every(Number.isFinite))
          return {status: "unknown", reason: "affected-final-out-or-deadline-unknown"};
        const left = Math.max(a.out - due, 0), right = Math.max(b.out - due, 0);
        rows.push({id, due, beforeOut: a.out, afterOut: b.out, left, right, oldPoints: penalty(left), newPoints: penalty(right)});
        used.add(id);
      }
      const tally = field => rows.reduce((a, b) => a + b[field], 0);
      const oldPoints = tally("oldPoints"), newPoints = tally("newPoints");
      const introduced = rows.some(x => x.left === 0 && x.right > 0);
      const added = rows.reduce((s, x) => s + Math.max(x.right - x.left, 0), 0);
      const recovered = rows.reduce((s, x) => s + Math.max(x.left - x.right, 0), 0);
      const multiple = added <= 10 ? 5 : 8;
      const metric = {rows, oldPoints, newPoints, added, recovered, oldLate: rows.filter(x => x.left > 0).length, newLate: rows.filter(x => x.right > 0).length};
      if (closedSingleOutEpsilonS > 0 && rows.length === 1 && Math.abs(rows[0].beforeOut - rows[0].afterOut) <= closedSingleOutEpsilonS)
        return {...metric, status: "equal", reason: "closed-single-out-within-epsilon"};
      if (introduced && (added > 15 || recovered < added * multiple))
        return {...metric, status: "worse", reason: "added-lateness-not-compensated", multiple};
      if (newPoints !== oldPoints)
        return {...metric, status: newPoints < oldPoints ? "better" : "worse", reason: "total-final-out-penalty"};
      const worst = side => rows.map(x => x[side]).sort((a, b) => b - a);
      const a = worst("left"), b = worst("right"), index = a.findIndex((x, i) => x !== b[i]);
      if (index >= 0) return {...metric, status: b[index] < a[index] ? "better" : "worse", reason: "lateness-tail"};
      const status = lowerLayers?.({before, after, metric});
      if (!["better", "equal", "worse"].includes(status)) return {...metric, status: "unknown", reason: "later-layers-not-proven"};
      return {...metric, status, reason: "verified-later-layers"};
    }
    return Object.freeze({
      record,
      approvedCompare: (before, after) => { const r = record(before, after); onComparison(r); return r.status === "better"; },
      directGain: (order, oldOut, newOut) => {
        const due = deadlineFor(order, order?.id);
        return [due, oldOut, newOut].every(Number.isFinite)
          ? penalty(Math.max(0, oldOut - due)) - penalty(Math.max(0, newOut - due))
          : undefined;
      }
    });
  }

  /** @param {ScoreHooks} [options] */
  function makeFinalScore({deadlineFor, approvedEarlyOutPoints, onComparison} = {}) {
    const common = makeCommonEvaluation({
      deadlineFor,
      onComparison,
      closedSingleOutEpsilonS: OUT_EPS_S,
      lowerLayers: ({metric}) => {
        if (metric.rows.length !== 1) return "unknown";
        const {id, due, beforeOut, afterOut, left, right} = metric.rows[0];
        if (beforeOut === afterOut) return "equal";
        if (left !== 0 || right !== 0 || typeof approvedEarlyOutPoints !== "function") return "unknown";
        const before = approvedEarlyOutPoints({orderId: id, dueS: due, outS: beforeOut});
        const after = approvedEarlyOutPoints({orderId: id, dueS: due, outS: afterOut});
        if (!Number.isFinite(before) || !Number.isFinite(after)) return "unknown";
        return after === before ? "equal" : after > before ? "better" : "worse";
      }
    });
    function record(before, after) {
      const same = Array.isArray(before) && Array.isArray(after) && before.length === 1 && after.length === 1 && before[0]?.order === after[0]?.order;
      if (!same || !before[0].order?.id || ![before[0].out, after[0].out].every(Number.isFinite))
        return {status: "unknown", reason: "closed-single-order-final-out-required"};
      return common.record(before, after);
    }
    return Object.freeze({record, approvedCompare: (before, after) => record(before, after).status === "better"});
  }

  function makeNativeGroupTransaction({World, M, D, stageController, controllerFresh, weakSet, weakDelete}) {
    const txs = new WeakMap(), E = M.EPS, stop = Symbol("2b native deadline");
    const fallback = reason => ({status: "fallback", reason});
    const ready = (v, w) => v && w.byId.get(v.id) === v && !v.plan && !v.cargo.length &&
      v.phase === (v.prefixOrders ? "awaitingPrefix" : "idle");
    const writable = (target, key) => {
      const d = Object.getOwnPropertyDescriptor(target, key);
      return d?.writable === true || (!d && Object.getPrototypeOf(target) === Object.prototype &&
        !Object.getOwnPropertyDescriptor(Object.prototype, key) && Object.isExtensible(target));
    };
    const finite = Number.isFinite;
    function stage({world: w, decision, specs, deadlineMs, horizonS, now = () => budgetNow(w), controller, startedMs, stockFresh}) {
      let draft;
      let checks = 0;
      const check = () => {
        if ((++checks & 31) === 0) budgetTick(w, 1);
        if (now() >= deadlineMs || budgetNow(w) >= deadlineMs) throw stop;
      };
      if (!(w instanceof World) || !finite(deadlineMs) || !finite(horizonS) || horizonS <= 0 ||
        !["worse-final-out", "proven-new-opportunity"].includes(decision?.kind) || decision?.status !== "verified" ||
        !Array.isArray(decision.rows) || !Array.isArray(specs) || !specs.length) return fallback("no-complete-approved-pair");
      try {
        check();
        const time = w.time, cal = w.bookings, owners = new Map(), byId = new Map(w.byId), oldOrders = new Set(), rows = new Map();
        if (!(cal instanceof M.Reservations)) return fallback("native-calendar-required");
        for (const x of decision.rows) {
          check(); if (!x?.order || rows.has(x.order) || !finite(x.out)) return fallback("malformed-pair");
          rows.set(x.order, x);
        }
        for (const [o, r] of rows) {
          check(); const v = w.byId.get(o.carrier), to = w.byId.get(r.vehicle);
          if (o.status !== "reserved" || o.firstPickupStartS != null || !ready(v, w) || !ready(to, w) ||
            !v.prefixOrders?.includes(o) || !v.orderIds.includes(o.id) ||
            !w.canCarry(o, to) || o.parcel && (o.parcel.status !== "reserved" || o.parcel.carrier !== v.id))
            return fallback("native-custody-unavailable");
          oldOrders.add(o); owners.set(v.id, v); owners.set(to.id, to);
        }
        if (![...rows.keys()].some(o => o.id === decision.orderId)) return fallback("trigger-outside-group");
        const snapV = new Map(), snapO = new Map(), actualSpecs = new Map();
        for (const [id, v] of owners) {
          check(); const orderlist = v.prefixOrders ?? [];
          if (orderlist.some(o => !oldOrders.has(o)) || v.orderIds.length !== orderlist.length ||
            !orderlist.every(o => v.orderIds.includes(o.id))) return fallback("outstanding-custody-unproved");
          snapV.set(v, [v.at, v.at.slice(), v.heading, v.energy, v.phase, v.plan, v.cargo, v.hold, v.prefixOrders,
            orderlist.slice(), v.orderIds, v.orderIds.slice(), v.destination, v.hold.slice(), v.type]);
          byId.set(id, {...v, prefixOrders: [], orderIds: [], hold: []});
        }
        for (const o of oldOrders) { check(); snapO.set(o, [o.status, o.carrier, o.firstPickupStartS, o.parcel, o.parcel?.status, o.parcel?.carrier, w.orderStamp(o)]); }
        for (const s of specs) {
          check(); const v = byId.get(s.vehicle?.id);
          if (!v || !owners.has(v.id) || actualSpecs.has(v.id) || !(s.trip instanceof M.Trip) ||
            !Array.isArray(s.orders) || !s.orders.length || !finite(s.start) || s.start < time - E)
            return fallback("route-bounds");
          const distinct = new Set(s.orders);
          if (distinct.size !== s.orders.length || s.orders.some(o => rows.get(o)?.vehicle !== v.id)) return fallback("route-custody");
          actualSpecs.set(v.id, s);
        }
        for (const o of oldOrders) {
          check(); if (!actualSpecs.get(rows.get(o).vehicle)?.orders.includes(o)) return fallback("missing-dependent-route");
        }
        if (![...oldOrders].some(o => rows.get(o).vehicle !== o.carrier)) return fallback("no-custody-change");
        draft = cal.beginDraft();
        for (const [id, v] of owners) {
          check(); const spec = actualSpecs.get(id);
          for (const h of v.hold) {
            check(); if (h.owner !== id || h.t1 !== Infinity || !Array.isArray(h.keys) ||
              h.keys.some(k => !cal.cells.get(k)?.includes(h))) return fallback("hold-binding");
            if (spec && (spec.start < h.t0 - E || !writable(h, "t1"))) return fallback("hold-release-before-arrival");
            byId.get(id).hold.push(h);
          }
          if (spec) cal.endHolds(v.hold, spec.start);
        }
        const shadow = Object.create(w, {byId: {value: byId}, pathMemo: {value: new Map()},
          footprintKeys: {value: new WeakMap()}, directPairPathContexts: {value: new Map()}});
        const prepare = World.prototype.prepareDeliveryPrefix, recharge = World.prototype.canRechargeFrom;
        const prepared = new Map();
        for (const [id, s] of actualSpecs) {
          check(); const v = byId.get(id), orderRefs = s.orders.map(o => ({...o, carrier: id}));
          const refs = new Map(s.orders.map((o, i) => [o, orderRefs[i]])), live = new Map(orderRefs.map((o, i) => [o, s.orders[i]]));
          v.phase = "awaitingPrefix"; v.prefixOrders = orderRefs; v.orderIds = orderRefs.map(o => o.id);
          const trip = Object.assign(Object.create(Object.getPrototypeOf(s.trip)), s.trip, {events: s.trip.events.map(e => {
            check(); return e.done?.order ? {...e, done: {...e.done, order: refs.get(e.done.order)}} : {...e};
          })});
          const certified = prepare.call(shadow, v, trip, trip.events.length, orderRefs, {horizonS, deadlineMs, exactStart: s.start, joint: true});
          check(); if (!certified) return fallback("native-prefix-validation");
          const {prefix, booking} = certified;
          for (const t of orderRefs) {
            check(); const acts = prefix.events.filter(e => { check(); return e.done?.order === t; });
            const [p, d] = acts;
            if (acts.length !== 2 || p.done.kind !== "pickup" || d.done.kind !== "delivery" ||
              (t.leg === 1 || d.done.port !== (t.parcel?.deliveryPortId ?? t.deliveryPortId)) ||
              Math.abs(booking.start + d.t1 - rows.get(live.get(t)).out) > E) return fallback("incomplete-native-final-out");
          }
          const wait = s.start > time + E ? cal.blocks([M.footprint(v.type, v.at, v.heading)], [], 0, s.start - time) : [];
          if (cal.overlappingOwners(wait, time, id).size ||
            cal.overlappingOwners([...booking.pathEntries, ...booking.parking], booking.start, id).size)
            return fallback("native-live-or-peer-conflict");
          // v.hold already protects [time,start). Do not double-book the wait.
          const pathRecords = cal.add(booking.pathEntries, booking.start, id);
          const hold = cal.add(booking.parking, booking.start, id);
          prefix.events = prefix.events.map(e => {
            check(); return e.done?.order ? {...e, done: {...e.done, order: live.get(e.done.order)}} : e;
          });
          prefix.deliveryMission = true;
          const label = s.orders.map(x => x.id).join(" / ");
          prepared.set(id, {v, hold, booking, plan: {trip: prefix, pathRecords, start: booking.start, until: booking.start + prefix.seconds, index: 0, label, deliveryPrefix: true},
            label, orders: s.orders.slice()});
        }
        for (const {v, plan} of prepared.values()) {
          check(); const t = plan.trip, energy = v.energy - shadow.predictEnergy(t);
          if (!recharge.call(shadow, v, t, [], plan.until, energy, deadlineMs)) return fallback("joint-charge-unconfirmed");
        }
        check();
        const expected = {w, time, cal, draft, stockFresh, snapV, snapO, deadlineMs, now, fault: w.fault, faultPhase: w.fault?.phase,
          controller, startedMs, owners, prepared, rows, search: controller.search, metricsRef: controller.metrics};
        const writes = [];
        const dispatched = new Set(w.metrics.dispatched);
        for (const [id, v] of owners) {
          check(); const x = prepared.get(id);
          if (x) {
            dispatched.add(id); writes.push([v, "prefixOrders", x.orders], [v, "orderIds", x.orders.map(o => o.id)],
              [v, "hold", x.hold], [v, "plan", x.plan], [v, "destination", x.label], [v, "phase", "awaitingPrefix"]);
            const first = x.plan.trip.events[0];
            if (first.done?.kind === "pickup" && x.plan.start + first.t0 <= time + E)
              writes.push([first.done.order, "firstPickupStartS", x.plan.start + first.t0]);
          } else {
            writes.push([v, "prefixOrders", null], [v, "orderIds", []], [v, "destination", null], [v, "phase", "idle"]);
          }
        }
        for (const [o, row] of rows) {
          check(); writes.push([o, "carrier", row.vehicle]); if (o.parcel) writes.push([o.parcel, "carrier", row.vehicle]);
        }
        writes.push([w.metrics, "dispatched", dispatched]);
        expected.metrics = w.metrics; expected.dispatched = w.metrics.dispatched; expected.dispatchedSet = [...w.metrics.dispatched];
        const newToken = {}; txs.set(newToken, {expected, writes});
        return {status: "staged-native-group", token: newToken};
      } catch (err) { if (err === stop) return fallback("native-deadline"); throw err; }
      finally { draft?.rollback(); }
    }
    function publish(world, token) {
      const record = txs.get(token); if (!record) return false; txs.delete(token);
      const {expected: e, writes} = record, w = world;
      const timeOk = () => e.now() < e.deadlineMs && budgetNow(w) < e.deadlineMs;
      const sameArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      if (!timeOk() || w !== e.w || w.time !== e.time || w.bookings !== e.cal || w.metrics !== e.metrics ||
        w.fault !== e.fault || w.fault?.phase !== e.faultPhase || w.metrics.dispatched !== e.dispatched || !sameArray([...e.dispatched], e.dispatchedSet) ||
        e.controller.search !== e.search || e.controller.metrics !== e.metricsRef || !e.stockFresh(timeOk)) return false;
      for (const [v, s] of e.snapV) {
        if (!timeOk() || w.byId.get(v.id) !== v || v.at !== s[0] || !sameArray(v.at, s[1]) || v.heading !== s[2] || v.energy !== s[3] ||
          v.phase !== s[4] || v.plan !== s[5] || v.cargo !== s[6] || v.cargo.length || v.hold !== s[7] || v.prefixOrders !== s[8] ||
          !sameArray(v.prefixOrders ?? [], s[9]) || v.orderIds !== s[10] || !sameArray(v.orderIds, s[11]) || v.destination !== s[12] || !sameArray(v.hold, s[13]) || v.type !== s[14] || v.queuedPlan || v.nextPlanPending) return false;
      }
      for (const [o, s] of e.snapO) {
        if (!timeOk() || o.status !== s[0] || o.carrier !== s[1] || o.firstPickupStartS !== s[2] || o.parcel !== s[3] ||
          o.parcel?.status !== s[4] || o.parcel?.carrier !== s[5] || w.orderStamp(o) !== s[6]) return false;
      }
      // RollingSearch can legitimately write caches between step() and
      // publish(). Always edit the *latest* state, preserving unrelated paths.
      let bridge;
      try {
        bridge = stageController({...e, world: w, check: () => { if (!timeOk()) throw stop; }});
      } catch (err) { if (err === stop) return false; throw err; }
      if (!bridge || !controllerFresh(bridge, timeOk)) return false;
      writes.push(...bridge.writes);
      if (bridge.transitionRefresh) {
        const next = prepareLatestTransitions(bridge.transitionRefresh, timeOk);
        if (!next) return false;
        writes.push([bridge.search, "transitions", next]);
      }
      if (writes.some(([o, k]) => !writable(o, k)) || !timeOk()) return false;
      /** @type {(()=>void)|undefined} */
      let recordBooking;
      if (!e.draft.publish(() => {
        recordBooking = w.reviewEtaPublication(e.cal, [...e.prepared].map(([id, x]) =>
          ({vehicle: w.byId.get(id), trip: x.plan.trip, booking: x.booking})));
        return timeOk();
      })) return false;
      for (const [o, k, v] of writes) o[k] = v;
      for (const [map, key, , value] of bridge.weak) value === undefined ? weakDelete(map, key) : weakSet(map, key, value);
      recordBooking?.();
      return true;
    }
    return {stage, publish};
  }

  const weakGet = Function.call.bind(WeakMap.prototype.get);
  const weakSet = Function.call.bind(WeakMap.prototype.set);
  const weakDelete = Function.call.bind(WeakMap.prototype.delete);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  function stageController({world, controller: c, startedMs, owners, prepared, rows, check}, Controller, M) {
    if (!(c instanceof Controller) || c.world !== world || !Number.isFinite(startedMs) || startedMs > budgetNow(world) ||
      !(c.poses instanceof WeakMap) || !(c.committedActions instanceof WeakMap) || !(c.tripKeys instanceof WeakMap)) return null;
    const search = c.search, metrics = c.metrics, affected = new Set(owners.keys()), writes = [], slots = [], weak = [];
    const put = (o, k, value) => { check(); slots.push([o, k, o[k]]); writes.push([o, k, value]); };
    const setWeak = (map, key, v) => { check(); weak.push([map, key, weakGet(map, key), v]); };
    const mapFresh = [];
    function filtered(map, match) {
      const snapshot = [], next = new Map();
      for (const [k, v] of map) { check(); snapshot.push([k, v]); if (!match(k)) next.set(k, v); }
      mapFresh.push([map, snapshot]); return next;
    }
    const previous = search.previous;
    if (previous) {
      if (!Array.isArray(previous.paths)) return null;
      put(search, "previous", {...previous, paths: previous.paths.filter(path => { check(); return !affected.has(path.id); })});
    }
    const groupKeys = k => JSON.parse(k).some(([id]) => affected.has(id));
    const transitionKey = k => affected.has(JSON.parse(k)[0]);
    put(search, "jointTrees", filtered(search.jointTrees, groupKeys));
    let transitionRefresh = null;
    if (metrics.jointTreeLimit) put(search, "transitions", filtered(search.transitions, transitionKey));
    else {
      const map = search.transitions;
      if (!(map instanceof Map)) return null;
      check();
      slots.push([search, "transitions", map], [metrics, "jointTreeLimit", metrics.jointTreeLimit]);
      transitionRefresh = {map, affected};
    }
    let nextKey = c.nextTripKey;
    if (!Number.isSafeInteger(nextKey)) return null;
    let continued = 0, reassigned = 0;
    const traceRows = [];
    for (const [order, row] of rows) {
      check(); if (order.carrier !== row.vehicle) reassigned++;
      traceRows.push({orderId: order.id, from: order.carrier, to: row.vehicle, outForecast: row.out});
    }
    for (const [id, v] of owners) {
      check(); const row = prepared.get(id);
      if (!row) {
        setWeak(c.poses, v, undefined); setWeak(c.committedActions, v, undefined);
        put(v, "coordinationHomebound", false); continue;
      }
      const agent = Controller.prototype.agent.call(c, v, row.orders, 0), plan = row.plan, trip = plan.trip;
      if (v.prefixOrders) continued++;
      put(v, "coordinationHomebound", agent.homebound && !M.same(trip.point, v.home));
      setWeak(c.poses, v, {goal: agent.poseGoal, visited: new Set([...([...agent.visitedPoses].slice(-5)), v.at.join(",")])});
      if (metrics.jointTreeLimit) {
        const activeActionKey = ++nextKey, kind = "service", id = "2b-native:" + agent.goalKey;
        setWeak(c.tripKeys, trip, activeActionKey);
        const action = {id, kind, activeActionKey, state: Controller.prototype.actionState.call(c, agent.state, trip, kind)};
        setWeak(c.committedActions, v, {agent, id: agent.id, action, plan, trip, startS: plan.start, endS: plan.until});
      } else setWeak(c.committedActions, v, undefined);
    }
    put(c, "nextTripKey", nextKey);
    for (const [key, delta] of [["committedPlans", 1], ["committedPrefixes", prepared.size], ["reassignedOrders", reassigned], ["continuations", continued]]) {
      if (!Number.isFinite(metrics[key])) return null;
      put(metrics, key, metrics[key] + delta);
    }
    if (metrics.jointTreeLimit) {
      if (!Number.isFinite(metrics.jointCommitGroups)) return null;
      put(metrics, "jointCommitGroups", metrics.jointCommitGroups + 1);
    }
    if (!Array.isArray(c.twoBAudit)) return null;
    const audit = c.twoBAudit, priorAudit = audit.slice();
    put(c, "twoBAudit", [...priorAudit, {tick: world.time, startedMs, preparedAfterMs: budgetNow(world) - startedMs,
      orders: traceRows, plans: [...prepared].map(([vehicle, x]) => ({vehicle, plan: x.plan, trip: x.plan.trip}))}]);
    return {c, world, search, metrics, slots, writes, mapFresh, transitionRefresh, weak, poses: c.poses, committedActions: c.committedActions, tripKeys: c.tripKeys,
      previousPaths: previous?.paths, previousSnapshot: previous?.paths?.slice(), audit, priorAudit};
  }
  function prepareLatestTransitions({map, affected}, timeOk) {
    const next = new Map();
    for (const [key, value] of map) {
      if (!timeOk() || typeof key !== "string") return null;
      let parts;
      try { parts = JSON.parse(key); } catch { return null; }
      if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string") return null;
      if (!affected.has(parts[0])) next.set(key, value);
    }
    return timeOk() ? next : null;
  }
  function controllerFresh(b, timeOk) {
    const c = b.c;
    if (!timeOk() || b.world.coordination !== c || c.search !== b.search || c.metrics !== b.metrics || c.poses !== b.poses ||
      c.committedActions !== b.committedActions || c.tripKeys !== b.tripKeys || !same(b.audit, b.priorAudit) ||
      b.previousPaths && !same(b.previousPaths, b.previousSnapshot)) return false;
    for (const [o, k, v] of b.slots) if (!timeOk() || o[k] !== v) return false;
    for (const [map, prior] of b.mapFresh) {
      if (!timeOk() || map.size !== prior.length) return false;
      let n = 0;
      for (const [k, v] of map) { if (!timeOk() || k !== prior[n][0] || v !== prior[n++][1]) return false; }
    }
    for (const [map, key, old] of b.weak) if (!timeOk() || weakGet(map, key) !== old) return false;
    return timeOk();
  }
  function createControllerBridge({World, Controller, M, D, consumeStock}) {
    const native = makeNativeGroupTransaction({World, M, D, weakSet, weakDelete, controllerFresh,
      stageController: context => stageController(context, Controller, M)});
    function stage({controller, startedMs, deadlineMs, signal, incumbent, alternative, approvedCompare, now, stockToken}) {
      const world = controller?.world, fits = () => Number.isFinite(deadlineMs) &&
        (now ?? (() => budgetNow(world)))() < deadlineMs && budgetNow(world) < deadlineMs;
      const fallback = reason => ({status: "fallback", reason});
      if (!fits() || world?.coordination !== controller || signal?.status !== "verified" ||
        !["worse-final-out", "proven-new-opportunity"].includes(signal.kind) || !signal.nativeEvidence ||
        typeof approvedCompare !== "function" || !incumbent?.rows || !alternative?.rows) return fallback("native-paired-trigger-unavailable");
      const a = new Map(incumbent.rows.map(x => [x.order, x])), b = new Map(alternative.rows.map(x => [x.order, x]));
      if (a.size !== incumbent.rows.length || b.size !== alternative.rows.length || a.size !== b.size ||
        ![...a].every(([order, row]) => b.has(order) && order.carrier === row.vehicle)) return fallback("paired-affected-scope-unavailable");
      const args = {world, controller, startedMs, deadlineMs, horizonS: controller.horizonS, now};
      const decision = {status: "verified", kind: signal.kind, orderId: signal.orderId};
      const stockFresh = consumeStock(stockToken, controller, incumbent, fits);
      if (!stockFresh) return fallback("native-incumbent-witness-unavailable");
      const proposed = native.stage({...args, stockFresh, decision: {...decision, rows: alternative.rows}, specs: alternative.specs});
      if (proposed.status !== "staged-native-group") return proposed;
      if (!fits() || approvedCompare(incumbent.rows.map(x => ({...x})), alternative.rows.map(x => ({...x}))) !== true || !fits())
        return fallback("stock-preferred-or-native-deadline");
      return proposed;
    }
    return {stage, publish: native.publish};
  }

  function createReuseBridge({World, Controller, M, D}) {
    const tokens = new WeakMap();
    const consumeStock = (token, c, incumbent, fits) => {
      const p = tokens.get(token); if (!p) return false;
      tokens.delete(token);
      return fits() && p.c === c && p.incumbent === incumbent && p.fresh(fits) ? p.fresh : null;
    };
    const native = createControllerBridge({World, Controller, M, D, consumeStock});
    function certifyStock(controller, incumbent, deadlineMs, within, frame = {}) {
      const w = controller?.world, spec = incumbent?.specs?.[0], row = incumbent?.rows?.[0];
      if (!(w instanceof World) || incumbent?.rows?.length !== 1 || incumbent?.specs?.length !== 1 ||
        spec?.orders?.length !== 1 || row?.order !== spec.orders[0] || row?.vehicle !== spec.vehicle?.id || !within()) return null;
      const {vehicle, trip, start} = spec, order = row.order;
      const cal = w.bookings, now = w.time, holds = vehicle.hold.slice(), at = vehicle.at.slice(), heading = vehicle.heading, energy = vehicle.energy;
      const scope = vehicle.prefixOrders, ids = vehicle.orderIds, holdRef = vehicle.hold, cargo = vehicle.cargo;
      const fault = w.fault, faultPhase = fault?.phase;
      const parcel = order.parcel, stamp = w.orderStamp(order), type = vehicle.type;
      const unchanged = cal.witness(within);
      const fresh = (fits = within) => unchanged?.(fits) && w.orderStamp(order) === stamp && vehicle.type === type && w.coordination === controller && w.time === now && w.bookings === cal && w.fault === fault && w.fault?.phase === faultPhase &&
        w.byId.get(vehicle.id) === vehicle && !vehicle.plan && vehicle.phase === "awaitingPrefix" && vehicle.energy === energy &&
        same(vehicle.at, at) && vehicle.heading === heading && vehicle.hold === holdRef && same(holds, holdRef) &&
        vehicle.prefixOrders === scope && same(scope ?? [], [order]) && vehicle.orderIds === ids && same(ids, [order.id]) &&
        vehicle.cargo === cargo && !cargo.length && order.status === "reserved" && order.carrier === vehicle.id && order.firstPickupStartS == null &&
        order.parcel === parcel && (!parcel || parcel.status === "reserved" && parcel.carrier === vehicle.id && parcel.firstPickupStartS == null);
      if (!fresh() || !(trip instanceof M.Trip) || !Number.isFinite(row.out)) return null;
      const result = M.review04WithDeadline(within, () => {
        const prepared = World.prototype.prepareDeliveryPrefix.call(w, vehicle, trip, trip.events.length, [order], {
          exactStart: start, joint: true, horizonS: controller.horizonS, deadlineMs,
          [Symbol.for("copatrol.15a.current-route-fence.v2")]: spec.ordinaryFence ? "native-group" : undefined
        });
        if (!prepared || !within() || !fresh()) return null;
        const acts = prepared.prefix.events.filter(e => e.done?.order === order);
        if (acts.length !== 2 || acts[0].done.kind !== "pickup" || acts[1].done.kind !== "delivery" ||
          acts[1].done.port !== (parcel ?? order).deliveryPortId || Math.abs(start + acts[1].t1 - row.out) > M.EPS) return null;
        const b = prepared.booking, wait = start > now + M.EPS ? cal.blocks([M.footprint(vehicle.type, vehicle.at, heading)], [], 0, start - now) : [];
        if (cal.overlappingOwners(wait, now, vehicle.id).size ||
          cal.overlappingOwners([...b.pathEntries, ...b.parking], start, vehicle.id).size) return null;
        return prepared;
      }, frame);
      if (!result.completed || !result.value || !within() || !fresh()) return null;
      const token = {}; tokens.set(token, {c: controller, incumbent, fresh});
      return {token, prepared: result.value};
    }
    return {...native, certifyStock};
  }

  const finite = Number.isFinite;
  const held = (v, o) => v?.phase === "awaitingPrefix" && !v.plan && !v.cargo.length && v.prefixOrders?.length === 1 &&
    v.prefixOrders[0] === o && v.orderIds.length === 1 && v.orderIds[0] === o.id && o.status === "reserved" &&
    o.carrier === v.id && o.firstPickupStartS == null && (o.parcel ?? o).firstPickupStartS == null;
  const free = v => v?.phase === "idle" && !v.plan && !v.queuedPlan && !v.nextPlanPending && !v.coordinationHomebound &&
    !v.cargo.length && !v.orderIds.length && !v.prefixOrders?.length && v.energy > 27;

  // If both OUTs meet the deadline, an earlier one must not consume the
  // last idle spare of a vehicle class. The freed donor may replace it.
  function protectsCoverage(w, owner, receiver, available, order, base, alt) {
    const pickup = spec => spec.start + spec.trip.events.find(e =>
      e.done?.kind === "pickup" && e.done.order === order)?.t0;
    const a = pickup(base.specs[0]), b = pickup(alt.specs[0]), due = order.releaseAtS + WarehouseData.pickupLimitS;
    if (![a,b,due].every(finite) || (a <= due + OUT_EPS_S && b > due + OUT_EPS_S)) return false;
    if (base.rows[0].out > (order.parcel ?? order).releaseAtS + 300 + OUT_EPS_S) return true;
    return available.some(v => v !== receiver && v.type === receiver.type &&
      w.byId.get(v.id) === v && (v.nextPlan ?? 0) <= w.time && v.energy > 27 &&
      !(w.scenario.fault?.robotId === v.id && w.fault?.phase !== "done") &&
      (v === owner ? held(owner, order) && !v.nextPlanPending && !v.queuedPlan : free(v)));
  }
  function finalOut(steps, order) {
    let first = null, out = null;
    for (const {action, startS} of steps ?? []) {
      for (const e of action.trip?.events ?? []) {
        if (e.done?.order !== order) continue;
        if (e.done.kind === "pickup" && e.done.port === order.pickupPortId && first === null) first = startS + e.t1;
        else if (e.done.kind === "delivery" && e.done.port === (order.parcel ?? order).deliveryPortId && first !== null && out === null) out = startS + e.t1;
        else return null;
      }
    }
    return finite(first) && finite(out) && out > first ? out : null;
  }
  function assemble(steps, M, horizonS) {
    if (!steps?.length) return null;
    const a = steps.findIndex(x => x.action.trip), b = steps.findLastIndex(x => x.action.trip);
    if (a < 0 || steps.slice(0, a).some(x => x.action.kind !== "wait") || steps.slice(b + 1).some(x => x.action.kind !== "wait")) return null;
    steps = steps.slice(a, b + 1);
    const first = steps[0], root = first.action.trip, start = first.startS;
    if (!(root instanceof M.Trip) || !root.events.length || !finite(start)) return null;
    if (steps.length === 1 && root.valid && root.seconds <= horizonS + M.EPS) return {trip: root, start};
    let tail = null, end = 0;
    const joined = new M.Trip(root.type, root.events[0].from, root.events[0].fromHeading);
    for (const step of steps) {
      const t = step.action.trip, atS = step.startS - start;
      if (!(t instanceof M.Trip) || !t.valid || !t.events.length || t.type !== root.type || Math.abs(atS - end) > M.EPS ||
        (tail && (!M.same(t.events[0].from, tail.to) || t.events[0].fromHeading !== tail.heading))) return null;
      for (const e of t.events) joined.events.push({...e, t0: e.t0 + atS, t1: e.t1 + atS});
      end = atS + t.seconds;
      if (end > horizonS + M.EPS) return null;
      tail = t.events.at(-1);
    }
    joined.point = tail.to; joined.heading = tail.heading; joined.seconds = end;
    return {trip: joined, start};
  }
  function rank({world, M, D, available, agents, order, owner, within}) {
    const input = world.portMap.get(order.pickupPortId)?.at;
    const output = world.portMap.get((order.parcel ?? order).deliveryPortId)?.at;
    if (!input || !output) return null;
    let best = null;
    for (const v of available) {
      budgetTick(world, 1);
      if (!within()) return null;
      if (v === owner || !free(v) || agents.some(a => a.vehicle === v) || !world.canCarry(order, v)) continue;
      const empty = D.transportProfiles[v.type]?.emptyMps, load = D.movementSpeed(v.type, [order]);
      if (!(empty > 0 && load > 0)) continue;
      const reach = M.distance(v.at, input) / empty, carry = M.distance(input, output) / load;
      const home = v.home ?? output;
      const row = [reach + carry, M.distance(output, home) / empty, v.id];
      if (!best || row[0] < best.row[0] || row[0] === best.row[0] && (row[1] < best.row[1] || row[1] === best.row[1] && row[2] < best.row[2]))
        best = {v, row};
    }
    return best?.v ?? null;
  }
  function quote({world, M, vehicle, order, within, horizonS, allowsChargeCheck, rejectOut, frame = {}}) {
    if (typeof M.review04WithDeadline !== "function" || !within() || !allowsChargeCheck) return null;
    const local = new Map(), seen = world.pathMemo;
    const memo = {has: key => local.has(key) || seen.has(key), get: key => local.has(key) ? local.get(key) : seen.get(key),
      set: (key, value) => local.set(key, value), delete: key => local.delete(key), keys: () => local.keys(), get size() { return local.size; }};
    const view = Object.create(world, {pathMemo: {value: memo}, footprintKeys: {value: new WeakMap()},
      directPairPathContexts: {value: new Map()}, coordinationPathExclusions: {value: null}});
    const result = M.review04WithDeadline(within, () => {
      const trip = view.buildDelivery(vehicle, [order], false);
      if (!trip.valid || !within() || trip.seconds > horizonS + M.EPS) return null;
      if (rejectOut) {
        const earlyOut = finalOut([{action: {trip}, startS: world.time}], order);
        if (finite(earlyOut) && rejectOut(earlyOut) === true) return null;
        if (!within()) return null;
      }
      const planned = view.planDeliveryEnd(vehicle, trip, view.predictEnergy(trip), false, 0);
      if (!planned || !within() || planned.booking.start !== world.time || planned.trip.seconds > horizonS + M.EPS) return null;
      const out = finalOut([{action: {trip: planned.trip}, startS: planned.booking.start}], order);
      if (!finite(out)) return null;
      return {rows: [{vehicle: vehicle.id, order, out}], specs: [{vehicle, orders: [order], trip: planned.trip, start: planned.booking.start}]};
    }, frame);
    return result.completed && within() ? result.value : null;
  }
  function open({controller, available, agents, started, searchDeadline, deadlineMs, M, D, bridge, scoring, clock = () => budgetNow(controller.world),
    readQuote = quote, select = rank, sliceMs = 12}) {
    const w = controller.world, epoch = w.bookings, time = w.time;
    const within = () => clock() < searchDeadline && budgetNow(w) < searchDeadline && w.time === time && w.bookings === epoch;
    const fresh = () => clock() < deadlineMs && budgetNow(w) < deadlineMs && w.time === time && w.bookings === epoch;
    if (!within()) return null;
    const ownerAgents = new Map(agents.map(a => [a.vehicle, a]));
    const spare = available.filter(v => !ownerAgents.has(v) && free(v));
    if (!spare.length) return null;
    let agent = null, order = null, priority = -Infinity;
    for (const v of available) {
      budgetTick(w, 1);
      if (!within()) return null;
      const o = v.prefixOrders?.[0], a = ownerAgents.get(v);
      if (!o || !held(v, o) || !a || a.locked || a.yielding || a.dispatchEdit || a.orders.length !== 1 || a.orders[0] !== o) continue;
      const p = a.priority ?? 0;
      if (agent && p <= priority) continue;
      agent = a; order = o; priority = p;
    }
    if (!agent) return null;
    const owner = agent.vehicle;
    let index = 0, before = true;
    for (const a of agents) {
      if (a === agent) { before = false; continue; }
      const p = a.priority ?? 0;
      if (p > priority || before && p === priority) index++;
    }
    const receiver = select({world: w, M, D, available: spare, agents: [], order, owner, within});
    if (!receiver || !free(receiver) || !spare.includes(receiver) || !within()) return null;
    let tried = false, kept = null, sealed = false, token = null, sealOf;
    function step(best) {
      if (tried || sealed || !within() || !held(owner, order) || !free(receiver)) return;
      const path = best.paths?.[index];
      if (path?.id !== agent.id) return;
      const first = controller.firstStep(path), out = finalOut(path.steps, order);
      if (!first || !finite(out)) return;
      const asTrip = assemble(path.steps, M, controller.horizonS);
      if (!asTrip || !within()) return;
      tried = true;
      budgetTick(w, 5);
      const limit = Math.min(searchDeadline, clock() + Math.min(sliceMs, (searchDeadline - started) * .20));
      const quoteTime = () => within() && clock() < limit;
      const base = {rows: [{vehicle: owner.id, order, out}], specs: [{vehicle: owner, orders: [order], ...asTrip, ordinaryFence: asTrip.trip === first.action.trip}]};
      const frame = {};
      const proof = bridge.certifyStock(controller, base, limit, quoteTime, frame);
      if (!proof || !quoteTime()) return;
      const rejectOut = w.scenario?.eta2bPreTailReject === true
        ? out => scoring.record(base.rows, [{vehicle: receiver.id, order, out}]).status === "worse" : undefined;
      const alt = readQuote({world: w, M, vehicle: receiver, order, within: quoteTime, horizonS: controller.horizonS, allowsChargeCheck: true, rejectOut, frame});
      if (!alt || !quoteTime() || !protectsCoverage(w, owner, receiver, available, order, base, alt)) return;
      if (!scoring.approvedCompare(base.rows, alt.rows) || !quoteTime()) return;
      const signal = {status: "verified", kind: "proven-new-opportunity", orderId: order.id, nativeEvidence: first.action};
      let staging = true;
      const receipt = M.review04WithDeadline(quoteTime, () => bridge.stage({controller, startedMs: started, deadlineMs, signal, incumbent: base,
        alternative: alt, stockToken: proof.token, approvedCompare: scoring.approvedCompare, now: () => !staging || quoteTime() ? clock() : Infinity}), frame);
      staging = false;
      const staged = receipt.completed ? receipt.value : null;
      if (staged?.status === "staged-native-group" && quoteTime()) kept = {owner, order, receiver, first, staged, base, alt, path};
    }
    function seal(result) {
      if (sealed) return; sealed = true;
      if (!kept || !fresh()) return;
      const path = result?.paths?.[index];
      const first = path && controller.firstStep(path);
      if (path?.id !== agent.id || path !== kept.path || !first || first.action !== kept.first.action || first.startS !== kept.first.startS) return;
      if (result.paths.some(p => p.id !== kept.owner.id && p.id !== kept.receiver.id && controller.firstStep(p))) return;
      token = kept.staged.token; sealOf = result;
    }
    function publish({result, accepted}) {
      if (!token || !fresh() || result !== sealOf || !held(kept.owner, kept.order) || !free(kept.receiver) ||
        accepted.length !== 1 || accepted[0].agent.vehicle !== kept.owner ||
        accepted[0].action !== kept.first.action) return false;
      if (w.scenario.lateRecovery04 === false || w.scenario.eta2b !== true ||
          !protectsCoverage(w, owner, receiver, available, order, kept.base, kept.alt)) return false;
      const picked = token; token = null;
      return bridge.publish(w, picked) === true;
    }
    return {step, seal, publish, ready: () => !!token};
  }
  function bind(controller, {World, Controller, M, D, deadlineFor, approvedEarlyOutPoints}) {
    if (controller[KEY] || !World || !Controller || typeof approvedEarlyOutPoints !== "function")
      throw new TypeError("One 2B binding with current full score is required");
    const bridge = createReuseBridge({World, Controller, M, D});
    const scoring = makeFinalScore({deadlineFor, approvedEarlyOutPoints});
    controller.twoBAudit = [];
    const openLane = context => open({...context, M, D, bridge, scoring});
    Object.defineProperty(controller, KEY, {value: openLane, configurable: true});
  }

  globalThis.WarehouseCoordinationEta2b = Object.freeze({bind, KEY, makeFinalScore, protectsCoverage});
  if (typeof module === "object" && module.exports) module.exports = globalThis.WarehouseCoordinationEta2b;
}
initWarehouseEta2b();
