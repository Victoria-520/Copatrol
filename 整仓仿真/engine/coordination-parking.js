"use strict";

function initWarehouseCoordinationParking(){
  const M = globalThis.WarehouseMotion;
  const states = new WeakMap();

  function candidateBays(world) {
    const D = WarehouseData;
    const bays = [...D.stagingBays];
    // Test side positions along station walls. Keep the approaches of every
    // inlet and outlet clear, including the full footprint of a turning L car.
    const ports = [...world.portMap.values()];
    const protectedAreas = ports.map(port =>
      M.union(M.footprint("L",port.at,"east",M.radius("L")),
        M.footprint("L",M.portApproach(port),"east",M.radius("L"))));
    for (const dock of [...D.charges,...D.repairs,...D.hubDocks]) {
      protectedAreas.push(M.rectangle(dock));
      protectedAreas.push(M.union(M.footprint("L",dock.port,"east",M.radius("L")),
        M.footprint("L",dock.approach,"east",M.radius("L"))));
    }
    protectedAreas.push(...[...D.towHomes,...D.slots,...D.waitZones].map(M.rectangle));
    function offer(id,at) {
      const box = M.footprint("L",at,"east",M.radius("L"));
      if (M.boxesClear([box],protectedAreas) && bays.every(b => M.distance(b.at,at)>=1.55))
        bays.push({id,at});
    }
    for (const port of ports) {
      const inward = M.portApproach(port).map((x,i) => Math.sign(x-port.at[i]));
      for (const offset of [-3,3]) {
        const at = [port.at[0]+.86*inward[0]+offset*inward[1],
                    port.at[1]+.86*inward[1]-offset*inward[0]];
        offer(port.id+(offset<0?"_L":"_R"),at);
      }
    }
    // Perimeter-only stops leave some cross-warehouse routes longer than a
    // loaded car's whole horizon. Probe the shoulders of the connecting aisles.
    const nodes = new Map(D.routeNodes.map(([id,x,y]) => [id,[x,y]]));
    for (const link of D.routeLinks) {
      if (link.width < 3 || link.via) continue;
      const a = nodes.get(link.from), b = nodes.get(link.to);
      const span = M.distance(a,b);
      for (let metres=5; metres<span-3; metres+=8) {
        const centre = M.interpolate(a,b,metres/span);
        for (const side of [-1,1]) {
          const offset = side*(link.width/2+.72);
          offer([link.from,link.to,metres,side].join("_"),
            [centre[0]+offset*(b[1]-a[1])/span,centre[1]-offset*(b[0]-a[0])/span]);
        }
      }
    }
    return bays;
  }

  function init(world) {
    const existing = states.get(world);
    if (existing) return existing.holds;
    let holds = world.scenario.verifiedPrefixHolds;
    if (!holds) {
      const makeAudit = typeof require === "function"
        ? require("../trials/short-prefix/prefix-parking.js")
        : globalThis.initPrefixParking;
      holds = makeAudit().auditParking(world,{bays:candidateBays(world),includeHomes:world.scenario.coordinationCertifiedHomes===true}).verifiedPrefixHolds;
      world.scenario.verifiedPrefixHolds = holds;
    }
    states.set(world, {holds, distances: new Map()});
    return holds;
  }

  function rank(world, vehicle, targetPoint, limit = 6) {
    const holds = init(world);
    const cache = states.get(world).distances;
    const port = Array.isArray(targetPoint)
      ? [...world.portMap.values()].find(p => M.same(p.at, targetPoint))
      : targetPoint;
    const target = port?.edge ? M.portApproach(port) : (port?.at ?? targetPoint);
    const type = vehicle.type;
    const speed = WarehouseData.movementSpeed(type, vehicle.cargo || []);
    const horizon = world.scenario.prefixHorizonS ?? Infinity;
    const excluded = [vehicle.id,...(world.coordinationPathExclusions ?? [])];
    const parked = world.bookings.parkedBoxes(world.time,excluded,true);
    // Only static geometric estimates are cached. Occupancy, remaining load
    // and durations are checked again by the committing planner on every call.
    function metres(from, to) {
      const key = [type, ...from, ...to].join("/");
      if (!cache.has(key)) {
        if (cache.size >= 16000) cache.delete(cache.keys().next().value);
        cache.set(key, M.staticRouteDistance(type, from, to));
      }
      return cache.get(key);
    }
    const choices = new Map();
    for (const hold of holds) {
      if ((hold.owner && hold.owner !== vehicle.id) || !hold.vehicleTypes.includes(type) || M.same(hold.at, vehicle.at)) continue;
      if (M.distance(hold.at, vehicle.at) > speed * horizon) continue;
      const body = M.footprint(type,hold.at,hold.heading);
      if (parked.some(other => M.intersects(body,other))) continue;
      const key = hold.at.join("/");
      const previous = choices.get(key);
      if (previous) {
        if (hold.heading === vehicle.heading) previous.hold = hold;
        continue;
      }
      // Query one distance field per origin/goal across all bays.
      const step = metres(hold.at, vehicle.at);
      const remaining = metres(hold.at, target);
      if (!Number.isFinite(step + remaining) || step > speed * horizon) continue;
      choices.set(key, {hold, remaining, cost: step + remaining});
    }
    return [...choices.values()].sort((a,b) => a.cost-b.cost || a.remaining-b.remaining)
      .slice(0,limit).map(choice => choice.hold);
  }

  globalThis.WarehouseCoordinationParking = {init,rank};
}
initWarehouseCoordinationParking();
