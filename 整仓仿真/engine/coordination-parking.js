// @ts-check
"use strict";

function initWarehouseCoordinationParking(){
  const M = globalThis.WarehouseMotion;
  const laneType = "L";
  const states = new WeakMap();

  function tripAlong(type, heading, points) {
    const profile = WarehouseData.transportProfiles[type];
    const trip = new M.Trip(type, points[0], heading);
    trip.follow(points, profile.fullMps, "stagingDrive", profile.turn90S);
    return trip;
  }
  function tripBoxes(trip) {
    return trip.events.flatMap(action => action.boxes);
  }
  function primaryLanes(world, parked) {
    const D = WarehouseData;
    const nodes = new Map(D.routeNodes.map(([id, x, y]) => [id, [x, y]]));
    const liveBodies = new Set(parked);
    const lanes = [];
    for (const link of D.routeLinks.filter(link => link.width >= 3)) {
      const {from, to, width} = link;
      const points = [nodes.get(from), ...(link.via ?? []), nodes.get(to)];
      const segments = points.slice(1).map((end, index) => ({start: points[index], end}));
      const id = from + "-" + to;
      if (segments.some(({start, end}) => start[0] !== end[0] && start[1] !== end[1])) {
        lanes.push({id, from, to, width, status: "nonAxisAligned"});
        continue;
      }
      const heading = M.direction(points[0], points[1]);
      const trip = tripAlong(laneType, heading, points);
      const turns = [points[0], points.at(-1)].map(at => M.footprint(laneType, at, heading, M.radius(laneType)));
      const boxes = [...tripBoxes(trip), ...turns];
      if (!trip.valid || !M.boxesClear(turns)) {
        lanes.push({id, from, to, width, status: "warehouseGeometry"});
        continue;
      }
      const blockers = world.vehicles.filter(vehicle => vehicle.hold.some(record =>
        liveBodies.has(record.box) && boxes.some(box => M.intersects(box, record.box)))).map(vehicle => vehicle.id);
      const status = M.boxesClear(boxes, parked) ? "passable" : "parkedVehicles";
      lanes.push({id, from, to, width, status, blockers, segments, boxes});
    }
    return lanes;
  }
  function connectedLanes(lanes) {
    const pending = lanes.filter(lane => lane.status === "passable");
    let largest = [];
    while (pending.length) {
      const component = [pending.pop()];
      const nodes = new Set([component[0].from, component[0].to]);
      for (let added = true; added;) {
        added = false;
        for (let i = pending.length - 1; i >= 0; i--) {
          const lane = pending[i];
          if (!nodes.has(lane.from) && !nodes.has(lane.to)) continue;
          nodes.add(lane.from);
          nodes.add(lane.to);
          component.push(...pending.splice(i, 1));
          added = true;
        }
      }
      if (component.length > largest.length) largest = component;
    }
    return largest;
  }
  function ingressOnLane(point, {start, end}) {
    return point.map((coordinate, axis) => {
      const low = Math.min(start[axis], end[axis]), high = Math.max(start[axis], end[axis]);
      return Math.max(low, Math.min(high, coordinate));
    });
  }
  function exitOptions(point, lanes) {
    return lanes.flatMap(lane => lane.segments.map(segment => {
      const at = ingressOnLane(point, segment);
      return {lane, at, distance: M.distance(point, at), heading: M.direction(segment.start, segment.end)};
    })).sort((a, b) => a.distance - b.distance || a.lane.id.localeCompare(b.lane.id));
  }
  function verifyEgress(world, pose, otherBodies, exit, points, owner, method) {
    const {type, heading} = pose;
    const trip = tripAlong(type, heading, points);
    trip.turn(exit.heading, "stagingDrive", WarehouseData.transportProfiles[type].turn90S);
    const boxes = tripBoxes(trip);
    if (!trip.valid || !M.boxesClear(boxes, otherBodies)) return null;
    if (world.bookings.earliest(world.tripEntries(trip), world.time, owner, 0) !== world.time) return null;
    const narrowLanes = M.narrowAreas.filter(area => boxes.some(box => M.intersects(box, area.box))).map(area => area.id);
    return {lane: exit.lane.id, points, heading: exit.heading, secondsAtFullLoad: trip.seconds, narrowLanes, method};
  }
  function witnessEgress(world, pose, otherBodies, exits, owner = null) {
    const {at} = pose;
    for (const exit of exits) {
      const [x, y] = exit.at;
      for (const bend of [[x, at[1]], [at[0], y]]) {
        const points = [at, bend, exit.at].filter((point, index, all) => !index || !M.same(point, all[index - 1]));
        if (points.length < 2) continue;
        const witness = verifyEgress(world, pose, otherBodies, exit, points, owner, "directConnector");
        if (witness) return witness;
      }
    }
    return null;
  }
  function witnessSpatialEgress(world, pose, otherBodies, exits) {
    const {at, type, heading, id} = pose;
    const {fullMps: speed, turn90S} = WarehouseData.transportProfiles[type];
    for (const exit of exits.slice(0, 4)) {
      const points = M.findPath(at, exit.at, type, otherBodies, world.spatialVariant, {speed, turn90S, heading, goalHeading: exit.heading});
      if (!points || points.length < 2) continue;
      const witness = verifyEgress(world, pose, otherBodies, exit, points, id, world.spatialVariant);
      if (witness) return witness;
    }
    return null;
  }
  function auditParkedRobots(world, lanes) {
    return world.robots.map(vehicle => {
      const {id, type, at, heading} = vehicle;
      const pose = {id, type, at, heading};
      if (vehicle.plan || !["idle", "awaitingPrefix"].includes(vehicle.phase)) return {...pose, status: "unavailableState"};
      const otherBodies = world.bookings.parkedBoxes(world.time, [id]);
      const body = M.footprint(type, at, heading);
      if (!M.boxesClear([body], otherBodies)) return {...pose, status: "blockedPose"};
      const exits = exitOptions(at, lanes);
      const witness = witnessEgress(world, pose, otherBodies, exits, id) ?? witnessSpatialEgress(world, pose, otherBodies, exits);
      return witness ? {...pose, status: "verified", witness} : {...pose, status: "noEgressWitness"};
    });
  }
  function auditParking(world, {includeParkedRobotEgress = false, includeHomes = false, bays = WarehouseData.stagingBays} = {}) {
    const D = WarehouseData;
    const parked = world.bookings.parkedBoxes(world.time);
    const lanes = primaryLanes(world, parked);
    const connected = connectedLanes(lanes), backbone = new Set(connected.map(lane => lane.id));
    const protectedLanes = lanes.filter(lane => lane.status === "passable");
    const types = Object.keys(D.transportProfiles);
    const holds = [], results = [];
    const parkingEnvelopes = new Map();
    for (const bay of bays) {
      for (const type of types) {
        for (const heading of M.DIRECTIONS) {
          const {id, at} = bay, body = M.footprint(type, at, heading);
          const pose = {bay: id, at, type, heading};
          const conflict = protectedLanes.find(lane => lane.boxes.some(box => M.intersects(body, box)));
          if (!M.boxesClear([body])) results.push({...pose, status: "warehouseGeometry"});
          else if (!M.boxesClear([body], parked)) results.push({...pose, status: "parkedVehicles"});
          else if (M.narrowAreas.some(area => M.intersects(body, area.box))) results.push({...pose, status: "narrowLane"});
          else if (conflict) results.push({...pose, status: "mainLane", lane: conflict.id});
          else {
            const widest = parkingEnvelopes.get(id);
            parkingEnvelopes.set(id, widest ? M.union(widest, body) : body);
            holds.push({pose, body});
          }
        }
      }
    }
    const exitsByBay = new Map();
    const verified = new Map();
    for (const {pose, body} of holds) {
      const {bay, at, type, heading} = pose;
      const otherBodies = [...parked, ...[...parkingEnvelopes].filter(([id]) => id !== bay).map(([, box]) => box)];
      if (!M.boxesClear([body], otherBodies)) {
        results.push({...pose, status: "otherStagingPose"});
        continue;
      }
      if (!exitsByBay.has(bay)) exitsByBay.set(bay, exitOptions(at, connected));
      const witness = witnessEgress(world, pose, otherBodies, exitsByBay.get(bay));
      if (!witness) {
        results.push({...pose, status: "noEgressWitness"});
        continue;
      }
      results.push({...pose, status: "verified", witness});
      const key = bay + "/" + heading;
      if (!verified.has(key)) verified.set(key, {bay, at, heading, vehicleTypes: []});
      verified.get(key).vehicleTypes.push(type);
    }
    if (includeHomes) {
      const staging = [...parkingEnvelopes.values()];
      for (const vehicle of world.robots) {
        if (vehicle.plan || vehicle.phase !== "idle" || !M.same(vehicle.at, vehicle.home)) continue;
        const {type, heading, at, id} = vehicle;
        const body = M.footprint(type, at, heading);
        if (M.narrowAreas.some(area => M.intersects(body, area.box)) ||
          protectedLanes.some(lane => lane.boxes.some(box => M.intersects(body, box)))) continue;
        const bodies = [...world.bookings.parkedBoxes(world.time, [id]), ...staging];
        if (!M.boxesClear([body], bodies)) continue;
        const pose = {at, type, heading, id};
        const exits = exitOptions(at, connected);
        if (!witnessEgress(world, pose, bodies, exits, id)) continue;
        verified.set(id, {bay: id, owner: id, at, heading, vehicleTypes: [type]});
      }
    }
    results.sort((a, b) => a.bay.localeCompare(b.bay) || types.indexOf(a.type) - types.indexOf(b.type) ||
      M.DIRECTIONS.indexOf(a.heading) - M.DIRECTIONS.indexOf(b.heading));
    return {timeS: world.time, parkedBodies: parked.length,
      mainLinks: lanes.map(({id, width, status, blockers = []}) => ({id, width, status, blockers, inBackbone: backbone.has(id)})),
      verifiedPrefixHolds: [...verified.values()], results,
      ...(includeParkedRobotEgress ? {parkedRobotEgress: auditParkedRobots(world, connected)} : {})};
  }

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
      holds = auditParking(world,{bays:candidateBays(world),includeHomes:world.scenario.coordinationCertifiedHomes===true}).verifiedPrefixHolds;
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
    const parked = world.bookings.parkedBoxes(world.time,excluded,true,world.futureBlocker);
    // Only static geometric estimates are cached. Occupancy, remaining load
    // and durations are checked again by the committing planner on every call.
    let forward;
    function metres(from, to) {
      const key = [type, ...from, ...to].join("/");
      if (!cache.has(key)) {
        if (cache.size >= 16000) cache.delete(cache.keys().next().value);
        cache.set(key, from===vehicle.at
          ? (forward??=M.staticRouteFrom(type,from))(to)
          : M.staticRouteDistance(type,from,to));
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
      const step = metres(vehicle.at, hold.at);
      const remaining = metres(hold.at, target);
      if (!Number.isFinite(step + remaining) || step > speed * horizon) continue;
      choices.set(key, {hold, remaining, cost: step + remaining});
    }
    return [...choices.values()].sort((a,b) => a.cost-b.cost || a.remaining-b.remaining)
      .slice(0,limit).map(choice => choice.hold);
  }

  globalThis.WarehouseCoordinationParking = {init,rank,auditParking};
  if (typeof module === "object" && module.exports) module.exports = globalThis.WarehouseCoordinationParking;
}
initWarehouseCoordinationParking();
