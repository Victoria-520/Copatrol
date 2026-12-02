"use strict";
const assert=require("node:assert/strict");
require("./warehouse-data.js");
require("./motion.js");
require("./simulation.js");

const D=WarehouseData, M=WarehouseMotion;
const firstHome=[4,7.4], secondHome=[4,9.8], freeBay=[4,5.6];
D.fleet.splice(0,D.fleet.length,...[firstHome,secondHome].map(([x,y],index)=>
  ({id:"P"+(index+1),type:"S",x,y,heading:"east"})));
D.towHomes.length=0;

class ManualWorld extends WarehouseSimulation.World{
  schedule(){}
}

const verifiedPrefixHolds=[firstHome,secondHome,freeBay].map(at=>
  ({at,heading:"east",vehicleTypes:["S"]}));
const scenario={id:"prefix",name:"Prefix regression",warmupS:135,
  durationS:60,inputRate:12,seed:20261111,verifiedPrefixHolds};
const world=new ManualWorld(scenario);
const [first,second]=world.robots;
const orders=world.orders.filter(order=>order.status==="waiting"&&order.eligibleTypes.includes("S"));
const firstOrder=orders.find(order=>order.pickupPortId==="IN04"&&order.deliveryPortId==="OUT07");
const secondOrder=orders.find(order=>order!==firstOrder&&order.pickupPortId==="IN04");
assert(firstOrder&&secondOrder,"Fixture needs two waiting orders");

function travel(vehicle,to,heading="east"){
  const trip=new M.Trip(vehicle.type,vehicle.at,vehicle.heading);
  trip.follow([vehicle.at,to],D.transportProfiles.S.emptyMps,"pickupDrive",D.transportProfiles.S.turn90S);
  trip.turn(heading,"pickupDrive",D.transportProfiles.S.turn90S);
  return trip;
}
function options(horizonS){
  return {horizonS,deadlineMs:performance.now()+3000};
}
function validateEgress(vehicle){
  const exit=travel(vehicle,[1.8,vehicle.at[1]],"west");
  assert(exit.valid);
  assert.equal(world.bookings.earliest(world.tripEntries(exit),world.time,vehicle.id,0),world.time);
}
function assertWaiting(vehicle,order){
  assert.equal(vehicle.plan,null);
  assert.equal(order.status,"waiting");
  assert.equal(order.carrier,null);
  assert(world.pending.get(order.pickupPortId).includes(order));
  assert(vehicle.hold.every(record=>record.t1===Infinity));
}

validateEgress(first);
validateEgress(second);

const blocked=travel(first,secondHome);
assert(blocked.valid);
assert.equal(world.commitDeliveryPrefix(first,blocked,blocked.events.length,[firstOrder],options(20)),null);
assertWaiting(first,firstOrder);

const holdOnly=new M.Trip(first.type,first.at,first.heading);
holdOnly.stop(1,"pickupDrive",[]);
assert.equal(world.commitDeliveryPrefix(first,holdOnly,holdOnly.events.length,[firstOrder],options(20)),null);
assertWaiting(first,firstOrder);

const firstTrip=travel(first,freeBay);
assert(firstTrip.valid);
const actionCount=firstTrip.events.length, firstDuration=firstTrip.seconds;
firstTrip.move([8,freeBay[1]],D.transportProfiles.S.emptyMps,"pickupDrive");
assert.equal(firstTrip.valid,false,"The uncommitted suffix crosses a shelf");
assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[firstOrder],options(firstDuration/2)),null);
assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[firstOrder],{...options(20),deadlineMs:-1}),null);
const wrongStart=new M.Trip("S",freeBay,"east");
wrongStart.follow([freeBay,firstHome],D.transportProfiles.S.emptyMps,"pickupDrive",D.transportProfiles.S.turn90S);
wrongStart.turn("east","pickupDrive",D.transportProfiles.S.turn90S);
assert.equal(world.commitDeliveryPrefix(first,wrongStart,wrongStart.events.length,[firstOrder],options(20)),null);
assertWaiting(first,firstOrder);

const energy=first.energy;
first.energy=10.25+world.predictEnergy({events:firstTrip.events.slice(0,actionCount)});
assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[firstOrder],options(20)),null);
assertWaiting(first,firstOrder);
first.energy=energy;
assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[firstOrder],options(20)),0);
assert.equal(first.plan.trip.events.length,actionCount);
assert.equal(first.plan.until,firstDuration);
for(const records of world.bookings.cells.values()){
  for(const record of records){
    if(record.owner===first.id){
      assert(record.t1<=firstDuration||first.hold.includes(record),"Only the terminal hold may outlast the prefix");
    }
  }
}
assert.equal(firstOrder.status,"reserved");
assert.equal(firstOrder.carrier,first.id);
assert(!world.pending.get(firstOrder.pickupPortId).includes(firstOrder));
assert.notEqual(first.plan.trip.events[0],firstTrip.events[0]);
assert.notEqual(first.plan.trip.events[0].boxes[0],firstTrip.events[0].boxes[0]);

const claimed=travel(second,freeBay);
assert(claimed.valid);
assert.equal(world.commitDeliveryPrefix(second,claimed,claimed.events.length,[firstOrder],options(20)),null);
assert.equal(world.commitDeliveryPrefix(second,claimed,claimed.events.length,[secondOrder],options(20)),null);
assertWaiting(second,secondOrder);

const activePlan=first.plan;
world.advance(firstDuration/2);
assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[secondOrder],options(20)),null);
assert.equal(first.plan,activePlan);
world.advance(firstDuration);
assert.equal(first.plan,null);
assert.equal(first.phase,"awaitingPrefix");
assert.deepEqual(first.orderIds,[firstOrder.id]);
assert.deepEqual(first.at,freeBay);
assert(first.hold.every(record=>record.t0===firstDuration&&record.t1===Infinity));
validateEgress(first);
validateEgress(second);
function serviceTrip(vehicle,order,pickup,hold,activeWorld=world){
  const trip=new M.Trip(vehicle.type,vehicle.at,vehicle.heading);
  const portId=pickup?order.pickupPortId:order.deliveryPortId;
  activeWorld.visit(trip,vehicle,activeWorld.portMap.get(portId),[order],pickup,vehicle.cargo,false);
  const cargoAfter=pickup?[...vehicle.cargo,order]:vehicle.cargo.filter(item=>item!==order);
  activeWorld.drive(trip,hold,vehicle,pickup?"deliveryDrive":"returning",cargoAfter,false,"east");
  trip.turn("east","returning",D.transportProfiles.S.turn90S);
  assert(trip.valid);
  return trip;
}

const wrongService=serviceTrip(first,secondOrder,true,firstHome);
assert.equal(world.commitDeliveryPrefix(first,wrongService,wrongService.events.length,[firstOrder],options(30)),null);
assert.equal(firstOrder.status,"reserved");
assert.equal(secondOrder.status,"waiting");

const pickup=serviceTrip(first,firstOrder,true,firstHome);
const portId=firstOrder.pickupPortId;
const pickupIndex=pickup.events.findIndex(action=>action.done?.kind==="pickup");
const approachIndex=pickup.events.findIndex(action=>action.resources.includes(portId));
const clearanceIndex=pickup.events.findLastIndex(action=>action.resources.includes(portId));
assert(approachIndex>=0&&approachIndex<pickupIndex&&clearanceIndex>pickupIndex);
const prePickupHold=first.hold;
for(const index of [approachIndex,clearanceIndex]){
  const action=pickup.events[index];
  assert(!M.same(action.from,action.to));
  const resources=action.resources;
  action.resources=resources.filter(resource=>resource!==portId);
  assert.equal(world.commitDeliveryPrefix(first,pickup,pickup.events.length,[firstOrder],options(30)),null);
  assert.equal(first.plan,null);
  assert.equal(first.hold,prePickupHold);
  assert.equal(firstOrder.status,"reserved");
  action.resources=resources;
}
assert.equal(world.commitDeliveryPrefix(first,pickup,pickup.events.length,[firstOrder],options(30)),firstDuration);
const service=first.plan.trip.events.find(action=>action.done?.kind==="pickup");
const pickupUntil=first.plan.until;
world.advance(first.plan.start+(service.t0+service.t1)/2);
assert.equal(firstOrder.status,"reserved","Cargo changes only after pickup completion");
assert.equal(world.commitDeliveryPrefix(first,pickup,pickup.events.length,[firstOrder],options(30)),null);
world.advance(pickupUntil);
assert.deepEqual(first.cargo,[firstOrder]);
assert.equal(firstOrder.status,"onboard");
assert.equal(firstOrder.carrier,first.id);
assert.equal(first.phase,"awaitingPrefix");

const delivery=serviceTrip(first,firstOrder,false,freeBay);
const currentHold=first.hold;
assert.equal(world.commitDeliveryPrefix(first,delivery,delivery.events.length,[firstOrder],options(1)),null);
assert.equal(first.hold,currentHold);
assert.deepEqual(first.cargo,[firstOrder]);
assert.equal(firstOrder.status,"onboard");
assert.deepEqual(first.orderIds,[firstOrder.id]);
assert.equal(world.commitDeliveryPrefix(first,delivery,delivery.events.length,[firstOrder],options(30)),pickupUntil);
world.advance(first.plan.until);
assert.equal(firstOrder.status,"delivered");
assert.equal(firstOrder.carrier,first.id);
assert.deepEqual(first.cargo,[]);
assert.deepEqual(first.orderIds,[]);
assert.equal(first.phase,"idle");
assert.equal(world.summary().delivered,1);
assertWaiting(second,secondOrder);

const rankingWorld=new ManualWorld(scenario);
const [specialist,alternate]=rankingWorld.robots;
const sparse=rankingWorld.orders.find(order=>order.id===firstOrder.id);
const flexible=rankingWorld.orders.find(order=>order.id===secondOrder.id);
function offer(order,vehicle,to,estimatedDeliveryS){
  const trip=travel(vehicle,to);
  return {order,vehicle,trip,actionCount:trip.events.length,estimatedDeliveryS};
}
const offers=[
  offer(flexible,specialist,freeBay,13),offer(flexible,alternate,freeBay,65),
  offer(sparse,specialist,secondHome,24),offer(sparse,specialist,freeBay,27)
];
assert.equal(rankingWorld.commitRegretDelivery(offers,{...options(20),deadlineMs:-1}),null);
assert.equal(sparse.status,"waiting");
assert.equal(flexible.status,"waiting");
const selected=rankingWorld.commitRegretDelivery(offers,options(20));
assert.equal(selected.order,sparse,"Two candidate positions on the same vehicle give only one alternative");
assert.equal(selected.vehicle,specialist,"The blocked candidate must be skipped without losing the order");
assert.equal(sparse.status,"reserved");
assert.equal(flexible.status,"waiting");
assert(rankingWorld.pending.get(flexible.pickupPortId).includes(flexible));


const batchWorld=new ManualWorld({...scenario,seed:20261112,warmupS:480,inputRate:28});
const batchDriver=batchWorld.robots[0];
const batch=["IN04-0015","IN04-0024"].map(id=>batchWorld.orders.find(order=>order.id===id));
assert(batch.every(order=>order?.status==="waiting"&&order.pickupPortId==="IN04"&&order.deliveryPortId==="OUT07"));
assert(D.cargoFits(D.transportProfiles.S,batch));
const [parcelA,parcelB]=batch;
function finishBatchStep(trip){
  assert.equal(batchWorld.commitDeliveryPrefix(batchDriver,trip,trip.events.length,batch,options(30)),batchWorld.time);
  batchWorld.advance(batchDriver.plan.until);
}
finishBatchStep(serviceTrip(batchDriver,parcelA,true,freeBay,batchWorld));
assert.deepEqual(batchDriver.cargo,[parcelA]);
assert.equal(parcelB.status,"reserved");
assert.equal(parcelB.carrier,batchDriver.id);

const takeRemaining=serviceTrip(batchDriver,parcelB,true,firstHome,batchWorld);
const batchHold=batchDriver.hold;
assert.equal(batchWorld.commitDeliveryPrefix(batchDriver,takeRemaining,takeRemaining.events.length,[parcelB],options(30)),null);
assert.equal(batchDriver.hold,batchHold);
assert.deepEqual(batchDriver.cargo,[parcelA]);
assert.equal(parcelB.status,"reserved");
assert.equal(batchDriver.plan,null);
finishBatchStep(takeRemaining);
assert.deepEqual(batchDriver.cargo,batch);

finishBatchStep(serviceTrip(batchDriver,parcelA,false,freeBay,batchWorld));
assert.equal(parcelA.status,"delivered");
assert.deepEqual(batchDriver.cargo,[parcelB]);
assert.equal(batchDriver.phase,"awaitingPrefix");
assert.deepEqual(batchDriver.orderIds,batch.map(order=>order.id));
finishBatchStep(serviceTrip(batchDriver,parcelB,false,firstHome,batchWorld));
assert.equal(parcelB.status,"delivered");
assert.equal(batchDriver.phase,"idle");
assert.deepEqual(batchDriver.cargo,[]);
assert.deepEqual(batchDriver.orderIds,[]);
assert.equal(batchWorld.summary().delivered,2);

const [charger]=D.charges;
D.charges.length=1;
const [dockX,dockY]=charger.port.map((x,i)=>x-M.V[charger.heading][i]*D.nominal.S.length/2);
Object.assign(D.fleet[1],{x:dockX,y:dockY,heading:charger.heading});
const blockedWorld=new ManualWorld(scenario);
const [driver,parked]=blockedWorld.robots;
assert(M.boxesClear([M.footprint(parked.type,parked.at,parked.heading)]));
const waiting=blockedWorld.orders.find(order=>order.id===firstOrder.id);
const waypoint=travel(driver,freeBay);
assert(blockedWorld.findBooking(driver,waypoint));
assert.equal(blockedWorld.commitDeliveryPrefix(driver,waypoint,waypoint.events.length,[waiting],options(20)),null);
assert.equal(waiting.status,"waiting");
assert.equal(driver.plan,null);
assert.equal(parked.plan,null);
console.log("Delivery prefix reservation regression passed.");
