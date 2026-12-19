// @ts-check
"use strict";
function initWarehouseCoordinationScore() {
  // Search branches frequently reuse the same candidate. Extract its few
  // service events once, without retaining trips after the round is over.
  const services = new WeakMap();
  function serviceEvents(action) {
    let events = services.get(action);
    if (!events) {
      events = (action.trip?.events ?? []).filter(event =>
        event.done?.kind === "pickup" ||
        (event.done?.kind === "delivery" &&
          event.done.port === (event.done.order.parcel ?? event.done.order).deliveryPortId));
      services.set(action,events);
    }
    return events;
  }

  function scorePlan(plan,horizonS) {
    const end = plan.nowS+horizonS;
    let duePickups = 0, deliveries = 0, otherPickups = 0, progress = 0, finish = 0, work = 0;
    for (const path of plan.paths) {
      for (const {action,startS} of path.steps) {
        for (const event of serviceEvents(action)) {
          const {kind,order} = event.done;
          if (kind === "pickup") {
            const due = order.releaseAtS + 90;
            const at = startS + event.t0;
            if (order.firstPickupStartS == null && due <= end+1e-7 && at <= due+1e-7) duePickups++;
            otherPickups++;
          } else {
            deliveries++;
            finish += startS + event.t1 - plan.nowS;
          }
        }
        progress += action.progress ?? 0;
        if (action.kind !== "wait") work += action.durationS;
      }
    }
    // At equal predicted violations prefer more final unloads within this
    // common horizon. Travel progress distinguishes windows without a service.
    return [duePickups,deliveries,otherPickups,progress,-finish,-work];
  }
  function lateDeliveryPenalty(late) {
    const d = Math.max(0, Number(late) || 0);
    return Math.min(d, 10)
      + 2 * Math.max(0, Math.min(d, 15) - 10)
      + 3 * Math.max(0, Math.min(d, 60) - 15)
      + 5 * Math.max(0, Math.min(d, 120) - 60)
      + 8 * Math.max(0, d - 120)
      + 10 * Math.min(1, Math.max(0, (d - 2) / 3));
  }

  globalThis.WarehouseCoordinationScore = {scorePlan,lateDeliveryPenalty};
  if (typeof module === "object" && module.exports) module.exports = globalThis.WarehouseCoordinationScore;
}
initWarehouseCoordinationScore();
