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
const world=new ManualWorld({id:"prefix",name:"Prefix regression",warmupS:135,
  durationS:60,inputRate:12,seed:20261111,verifiedPrefixHolds});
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

assert.equal(world.commitDeliveryPrefix(first,firstTrip,actionCount,[firstOrder],options(20)),0);
assert.equal(first.plan.trip.events.length,actionCount);
assert.equal(first.plan.until,firstDuration);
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
function serviceTrip(vehicle,order,pickup,hold){
  const trip=new M.Trip(vehicle.type,vehicle.at,vehicle.heading);
  const portId=pickup?order.pickupPortId:order.deliveryPortId;
  world.visit(trip,vehicle,world.portMap.get(portId),[order],pickup,vehicle.cargo,false);
  world.drive(trip,hold,vehicle,pickup?"deliveryDrive":"returning",pickup?[order]:[],false,"east");
  trip.turn("east","returning",D.transportProfiles.S.turn90S);
  assert(trip.valid);
  return trip;
}

const wrongService=serviceTrip(first,secondOrder,true,firstHome);
assert.equal(world.commitDeliveryPrefix(first,wrongService,wrongService.events.length,[firstOrder],options(30)),null);
assert.equal(firstOrder.status,"reserved");
assert.equal(secondOrder.status,"waiting");

const pickup=serviceTrip(first,firstOrder,true,firstHome);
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
console.log("Delivery prefix reservation regression passed.");
