"use strict";
const assert=require("node:assert/strict");

function verifyIntervals(bookings,entries,start,vehicle,ignoredOwner,stats){
  const M=WarehouseMotion;
  for(const entry of entries){
    const from=start+entry.t0, to=start+entry.t1;
    assert(to>from,"Invalid reservation interval for "+vehicle.id);
    stats.entries++;
    for(const key of entry.keys){
      for(const existing of bookings.cells.get(key)??[]){
        if(existing.owner===vehicle.id||existing.owner===ignoredOwner)continue;
        if(entry.box&&existing.box&&!M.intersects(entry.box,existing.box))continue;
        stats.intervalChecks++;
        assert(to<=existing.t0+M.EPS||from>=existing.t1-M.EPS,
          "Conflicting reservation "+key+" between "+vehicle.id+" and "+existing.owner+" at "+start);
      }
    }
  }
}

function contains(box,required){
  return box[0]<=required[0]&&box[1]<=required[1]&&box[2]>=required[2]&&box[3]>=required[3];
}

function verifySweep(world,vehicle,action){
  const M=WarehouseMotion;
  const {from,to,fromHeading,heading,boxes,done,car}=action;
  const current=fromHeading===heading?
    M.union(M.footprint(vehicle.type,from,heading),M.footprint(vehicle.type,to,heading)):
    M.footprint(vehicle.type,from,heading,M.radius(vehicle.type));
  assert(M.boxesClear(boxes)&&boxes.some(box=>contains(box,current)),"Invalid swept body for "+vehicle.id);
  if(car){
    const damaged=world.byId.get(car.id);
    assert(damaged,"Unknown towed vehicle");
    const tail=car.turn?
      M.footprint(damaged.type,from,heading,car.offset+M.radius(damaged.type)):
      M.union(M.footprint(damaged.type,car.from,heading),M.footprint(damaged.type,car.to,heading));
    assert(boxes.some(box=>contains(box,tail)),"Missing the towed swept body of "+car.id);
  }
  const resource=done?.port??done?.dock;
  if(resource)assert(action.resources.includes(resource),"Service action lacks "+resource+" reservation");
}

function rescueException(world,vehicle,trip,options){
  const {ignore=[],extra=[]}=options??{};
  if(!ignore.length&&!extra.length)return null;
  const fault=world.fault;
  assert(vehicle.id==="T-小"&&fault?.phase==="waiting"&&world.scenario.fault?.robotId===fault.v.id,
    "Only the active small-tow recovery may ignore existing reservations");
  const damaged=fault.v;
  assert.deepEqual(ignore,[damaged.id]);
  const coupling=trip.events.find(action=>action.done?.kind==="couple");
  const repair=trip.events.find(action=>action.done?.kind==="repair");
  assert(coupling?.done.id===damaged.id&&repair?.done.id===damaged.id&&repair.t0>=coupling.t1,
    "Ignored vehicle must be coupled and transferred to repair by this trip");
  assert(trip.events.some(action=>action.car?.id===damaged.id&&action.t0>=coupling.t1&&action.t1<=repair.t0),
    "Tow exception requires an explicit towed body in the movement plan");
  const detachedBody=WarehouseMotion.footprint(damaged.type,damaged.at,damaged.heading);
  assert(coupling.boxes.some(box=>contains(box,detachedBody)),"Coupling must reserve the stationary broken vehicle");
  const repairBody=WarehouseMotion.footprint(damaged.type,repair.done.at,repair.heading);
  assert.deepEqual(extra,world.bookings.blocks([repairBody],[repair.done.dock],repair.t1,Infinity));
  return {owner:damaged.id,extra};
}

function auditScenario(run){
  const M=WarehouseMotion, D=WarehouseData, world=WarehouseSimulation.World.prototype;
  const reserve=world.reserve, commit=world.commitBooking, complete=world.complete;
  const stats={commits:0,towCommits:0,entries:0,intervalChecks:0,pickups:0,deliveries:0};
  let rescue=null;
  world.reserve=function(vehicle,trip,label,options){
    rescue=rescueException(this,vehicle,trip,options);
    try{
      return reserve.call(this,vehicle,trip,label,options);
    }finally{
      rescue=null;
    }
  };
  world.commitBooking=function(vehicle,trip,label,booking){
    const {start,parking,pathEntries}=booking;
    assert(Number.isFinite(start)&&start+M.EPS>=this.time,"Reservation starts in the past");
    assert(trip.valid&&trip.events.length,"Invalid trip");
    for(const action of trip.events)verifySweep(this,vehicle,action);
    assert.deepEqual(pathEntries,this.tripEntries(trip),"Booking changed or omitted swept action intervals");
    assert.deepEqual(parking,this.tripParking(trip),"Booking does not cover the terminal hold");
    verifyIntervals(this.bookings,pathEntries,start,vehicle,rescue?.owner,stats);
    verifyIntervals(this.bookings,parking,start,vehicle,rescue?.owner,stats);
    if(rescue){
      verifyIntervals(this.bookings,rescue.extra,start,vehicle,rescue.owner,stats);
      stats.towCommits++;
    }
    stats.commits++;
    return commit.call(this,vehicle,trip,label,booking);
  };
  world.complete=function(vehicle,done){
    const pickup=done?.kind==="pickup", delivery=done?.kind==="delivery";
    if(!pickup&&!delivery)return complete.call(this,vehicle,done);
    const plan=vehicle.plan, action=plan?.trip.events[plan.index-1], order=done.order;
    assert(action?.done===done&&this.time+M.EPS>=plan.start+action.t1,"Parcel service has not completed");
    assert.equal(order.carrier,vehicle.id,"Parcel carrier differs from the service vehicle");
    assert.equal(order.status,pickup?"reserved":"onboard","Unexpected parcel status at service completion");
    assert.equal(vehicle.cargo.includes(order),delivery,"Unexpected parcel custody at service completion");
    const result=complete.call(this,vehicle,done);
    assert.equal(order.status,pickup?"onboard":"delivered","Parcel service did not update order status");
    assert.equal(vehicle.cargo.includes(order),pickup,"Parcel service did not update vehicle cargo");
    if(pickup){
      assert(D.cargoFits(D.transportProfiles[vehicle.type],vehicle.cargo),"Pickup exceeds vehicle capacity");
      stats.pickups++;
    }else{
      assert.equal(order.deliveredAtS,this.time);
      stats.deliveries++;
    }
    return result;
  };
  try{
    return {...run(),audit:stats};
  }finally{
    world.complete=complete;
    world.commitBooking=commit;
    world.reserve=reserve;
  }
}

module.exports={auditScenario};

