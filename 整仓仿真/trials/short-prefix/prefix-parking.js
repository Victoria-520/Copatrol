"use strict";
function initPrefixParking(){
  const D=WarehouseData, M=WarehouseMotion;
  const laneType="L";

  function tripAlong(type,heading,points){
    const profile=D.transportProfiles[type];
    const trip=new M.Trip(type,points[0],heading);
    trip.follow(points,profile.fullMps,"stagingDrive",profile.turn90S);
    return trip;
  }
  function tripBoxes(trip){
    return trip.events.flatMap(action=>action.boxes);
  }
  function primaryLanes(world,parked){
    const nodes=new Map(D.routeNodes.map(([id,x,y])=>[id,[x,y]]));
    const liveBodies=new Set(parked);
    const lanes=[];
    for(const link of D.routeLinks.filter(link=>link.width>=3)){
      const {from,to,width}=link;
      const points=[nodes.get(from),...(link.via??[]),nodes.get(to)];
      const segments=points.slice(1).map((end,index)=>({start:points[index],end}));
      const id=from+"-"+to;
      if(segments.some(({start,end})=>start[0]!==end[0]&&start[1]!==end[1])){
        lanes.push({id,from,to,width,status:"nonAxisAligned"});
        continue;
      }
      const heading=M.direction(points[0],points[1]);
      const trip=tripAlong(laneType,heading,points);
      const turns=[points[0],points.at(-1)].map(at=>M.footprint(laneType,at,heading,M.radius(laneType)));
      const boxes=[...tripBoxes(trip),...turns];
      if(!trip.valid||!M.boxesClear(turns)){
        lanes.push({id,from,to,width,status:"warehouseGeometry"});
        continue;
      }
      const blockers=world.vehicles.filter(vehicle=>vehicle.hold.some(record=>
        liveBodies.has(record.box)&&boxes.some(box=>M.intersects(box,record.box)))).map(vehicle=>vehicle.id);
      const status=M.boxesClear(boxes,parked)?"passable":"parkedVehicles";
      lanes.push({id,from,to,width,status,blockers,segments,boxes});
    }
    return lanes;
  }
  function connectedLanes(lanes){
    const pending=lanes.filter(lane=>lane.status==="passable");
    let largest=[];
    while(pending.length){
      const component=[pending.pop()];
      const nodes=new Set([component[0].from,component[0].to]);
      for(let added=true;added;){
        added=false;
        for(let i=pending.length-1;i>=0;i--){
          const lane=pending[i];
          if(!nodes.has(lane.from)&&!nodes.has(lane.to))continue;
          nodes.add(lane.from);
          nodes.add(lane.to);
          component.push(...pending.splice(i,1));
          added=true;
        }
      }
      if(component.length>largest.length)largest=component;
    }
    return largest;
  }
  function ingressOnLane(point,{start,end}){
    return point.map((coordinate,axis)=>{
      const low=Math.min(start[axis],end[axis]), high=Math.max(start[axis],end[axis]);
      return Math.max(low,Math.min(high,coordinate));
    });
  }
  function exitOptions(point,lanes){
    return lanes.flatMap(lane=>lane.segments.map(segment=>{
      const at=ingressOnLane(point,segment);
      return {lane,at,distance:M.distance(point,at),heading:M.direction(segment.start,segment.end)};
    })).sort((a,b)=>a.distance-b.distance||a.lane.id.localeCompare(b.lane.id));
  }
  function verifyEgress(world,pose,otherBodies,exit,points,owner,method){
    const {type,heading}=pose;
    const trip=tripAlong(type,heading,points);
    trip.turn(exit.heading,"stagingDrive",D.transportProfiles[type].turn90S);
    const boxes=tripBoxes(trip);
    if(!trip.valid||!M.boxesClear(boxes,otherBodies))return null;
    if(world.bookings.earliest(world.tripEntries(trip),world.time,owner,0)!==world.time)return null;
    const narrowLanes=M.narrowAreas.filter(area=>boxes.some(box=>M.intersects(box,area.box))).map(area=>area.id);
    return {lane:exit.lane.id,points,heading:exit.heading,secondsAtFullLoad:trip.seconds,narrowLanes,method};
  }
  function witnessEgress(world,pose,otherBodies,exits,owner=null){
    const {at}=pose;
    for(const exit of exits){
      const [x,y]=exit.at;
      for(const bend of [[x,at[1]],[at[0],y]]){
        const points=[at,bend,exit.at].filter((point,index,all)=>!index||!M.same(point,all[index-1]));
        if(points.length<2)continue;
        const witness=verifyEgress(world,pose,otherBodies,exit,points,owner,"directConnector");
        if(witness)return witness;
      }
    }
    return null;
  }
  function witnessSpatialEgress(world,pose,otherBodies,exits){
    const {at,type,heading,id}=pose;
    const {fullMps:speed,turn90S}=D.transportProfiles[type];
    for(const exit of exits.slice(0,4)){
      const points=M.findPath(at,exit.at,type,otherBodies,world.spatialVariant,{speed,turn90S,heading,goalHeading:exit.heading});
      if(!points||points.length<2)continue;
      const witness=verifyEgress(world,pose,otherBodies,exit,points,id,world.spatialVariant);
      if(witness)return witness;
    }
    return null;
  }
  function auditParkedRobots(world,lanes){
    return world.robots.map(vehicle=>{
      const {id,type,at,heading}=vehicle;
      const pose={id,type,at,heading};
      if(vehicle.plan||!["idle","awaitingPrefix"].includes(vehicle.phase))return {...pose,status:"unavailableState"};
      const otherBodies=world.bookings.parkedBoxes(world.time,[id]);
      const body=M.footprint(type,at,heading);
      if(!M.boxesClear([body],otherBodies))return {...pose,status:"blockedPose"};
      const exits=exitOptions(at,lanes);
      const witness=witnessEgress(world,pose,otherBodies,exits,id)??witnessSpatialEgress(world,pose,otherBodies,exits);
      return witness?{...pose,status:"verified",witness}:{...pose,status:"noEgressWitness"};
    });
  }
  function auditParking(world,{includeParkedRobotEgress=false,includeHomes=false,bays=D.stagingBays}={}){
    const parked=world.bookings.parkedBoxes(world.time);
    const lanes=primaryLanes(world,parked);
    const connected=connectedLanes(lanes), backbone=new Set(connected.map(lane=>lane.id));
    const protectedLanes=lanes.filter(lane=>lane.status==="passable");
    const types=Object.keys(D.transportProfiles);
    const holds=[], results=[];
    const parkingEnvelopes=new Map();
    for(const bay of bays){
      for(const type of types){
        for(const heading of M.DIRECTIONS){
          const {id,at}=bay, body=M.footprint(type,at,heading);
          const pose={bay:id,at,type,heading};
          const conflict=protectedLanes.find(lane=>lane.boxes.some(box=>M.intersects(body,box)));
          if(!M.boxesClear([body]))results.push({...pose,status:"warehouseGeometry"});
          else if(!M.boxesClear([body],parked))results.push({...pose,status:"parkedVehicles"});
          else if(M.narrowAreas.some(area=>M.intersects(body,area.box)))results.push({...pose,status:"narrowLane"});
          else if(conflict)results.push({...pose,status:"mainLane",lane:conflict.id});
          else{
            const widest=parkingEnvelopes.get(id);
            parkingEnvelopes.set(id,widest?M.union(widest,body):body);
            holds.push({pose,body});
          }
        }
      }
    }
    const exitsByBay=new Map();
    const verified=new Map();
    for(const {pose,body} of holds){
      const {bay,at,type,heading}=pose;
      const otherBodies=[...parked,...[...parkingEnvelopes].filter(([id])=>id!==bay).map(([,box])=>box)];
      if(!M.boxesClear([body],otherBodies)){
        results.push({...pose,status:"otherStagingPose"});
        continue;
      }
      if(!exitsByBay.has(bay))exitsByBay.set(bay,exitOptions(at,connected));
      const witness=witnessEgress(world,pose,otherBodies,exitsByBay.get(bay));
      if(!witness){
        results.push({...pose,status:"noEgressWitness"});
        continue;
      }
      results.push({...pose,status:"verified",witness});
      const key=bay+"/"+heading;
      if(!verified.has(key))verified.set(key,{bay,at,heading,vehicleTypes:[]});
      verified.get(key).vehicleTypes.push(type);
    }
    if(includeHomes){
      const staging=[...parkingEnvelopes.values()];
      for(const vehicle of world.robots){
        if(vehicle.plan||vehicle.phase!=="idle"||!M.same(vehicle.at,vehicle.home))continue;
        const {type,heading,at,id}=vehicle;
        const body=M.footprint(type,at,heading);
        if(M.narrowAreas.some(area=>M.intersects(body,area.box))||
          protectedLanes.some(lane=>lane.boxes.some(box=>M.intersects(body,box))))continue;
        const bodies=[...world.bookings.parkedBoxes(world.time,[id]),...staging];
        if(!M.boxesClear([body],bodies))continue;
        const pose={at,type,heading,id};
        const exits=exitOptions(at,connected);
        if(!witnessEgress(world,pose,bodies,exits,id))continue;
        verified.set(id,{bay:id,owner:id,at,heading,vehicleTypes:[type]});
      }
    }
    results.sort((a,b)=>a.bay.localeCompare(b.bay)||types.indexOf(a.type)-types.indexOf(b.type)||
      M.DIRECTIONS.indexOf(a.heading)-M.DIRECTIONS.indexOf(b.heading));
    return {timeS:world.time,parkedBodies:parked.length,
      mainLinks:lanes.map(({id,width,status,blockers=[]})=>({id,width,status,blockers,inBackbone:backbone.has(id)})),
      verifiedPrefixHolds:[...verified.values()],results,
      ...(includeParkedRobotEgress?{parkedRobotEgress:auditParkedRobots(world,connected)}:{})};
  }

  function probePickup(world,parking,{bay,port,type}){
    const hold=parking.verifiedPrefixHolds.find(hold=>hold.bay===bay&&hold.heading==="east"&&
      hold.vehicleTypes.includes(type));
    const order=D.makeOrders("normal",world.scenario.seed,300,world.scenario.inputRate).find(order=>
      order.pickupPortId===port&&order.eligibleTypes.includes(type));
    if(!hold||!order)return {bay,port,type,status:"fixtureUnavailable"};
    const profile=D.transportProfiles[type];
    const vehicle={id:null,type,at:hold.at,heading:hold.heading};
    const trip=new M.Trip(type,hold.at,hold.heading);
    world.visit(trip,vehicle,world.portMap.get(port),[order],true,[],false);
    world.drive(trip,hold.at,vehicle,"stagingDrive",[order],false,hold.heading);
    trip.turn(hold.heading,"stagingDrive",profile.turn90S);
    if(!trip.valid)return {bay,port,type,status:"noVisitRoute"};
    const otherBays=parking.verifiedPrefixHolds.filter(other=>other.bay!==bay).flatMap(other=>
      other.vehicleTypes.map(type=>M.footprint(type,other.at,other.heading)));
    if(!M.boxesClear(tripBoxes(trip),otherBays))return {bay,port,type,status:"otherStagingPose"};
    const entries=[...world.tripEntries(trip),...world.tripParking(trip)];
    const start=world.bookings.earliest(entries,world.time,null,0);
    if(start!==world.time)return {bay,port,type,status:"occupiedTimeWindow"};
    return {bay,port,type,status:"available",order:order.id,seconds:trip.seconds};
  }

  function parkedWarehouse(){
    class ParkedWorld extends WarehouseSimulation.World{
      schedule(){}
    }
    return new ParkedWorld({id:"parkingAudit",name:"Parking geometry",durationS:0,inputRate:12,seed:20261111});
  }
  return {auditParking,parkedWarehouse,probePickup};
}
if(typeof module==="object"&&module.exports)module.exports=initPrefixParking;
