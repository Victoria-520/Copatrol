"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
require("./warehouse-data.js");
require("./motion.js");
require("./simulation.js");
const {auditScenario}=require("./scenario-audit.cjs");

const D=WarehouseData, M=WarehouseMotion;
D.fleet.splice(0,D.fleet.length,
  {id:"P1",type:"S",x:4,y:7.4,heading:"east"},
  {id:"P2",type:"S",x:4,y:9.8,heading:"east"});
D.towHomes.length=0;

class ManualWorld extends WarehouseSimulation.World{
  schedule(){}
}

function fixture(run){
  return auditScenario(()=>{
    const world=new ManualWorld({id:"audit",durationS:10,seed:20261111,inputRate:1});
    const [first,second]=world.robots;
    run(world,first,second);
    return {};
  });
}

function travel(vehicle,to){
  const trip=new M.Trip(vehicle.type,vehicle.at,vehicle.heading);
  const profile=D.transportProfiles[vehicle.type];
  trip.follow([vehicle.at,to],profile.emptyMps,"pickupDrive",profile.turn90S);
  return trip;
}

function commit(world,vehicle,trip){
  return world.commitBooking(vehicle,trip,"audit",{
    start:0,from:0,to:trip.events.length,pathEntries:world.tripEntries(trip),parking:world.tripParking(trip),transfer:[]
  });
}

test("checks full movement reservations against the same table",()=>{
  assert.throws(()=>fixture((world,first,second)=>{
    commit(world,first,travel(first,second.at));
  }),/Conflicting reservation/);
  const {audit}=fixture((world,first)=>commit(world,first,travel(first,[4,5.6])));
  assert.equal(audit.commits,1);
  assert(audit.entries>0);
});

test("rejects a named port collision even when vehicle bodies do not overlap",()=>{
  assert.throws(()=>fixture((world,first,second)=>{
    const port="IN04";
    world.bookings.add(world.bookings.blocks([],[port],0,2),0,second.id);
    const trip=new M.Trip(first.type,first.at,first.heading);
    trip.stop(1,"pickup",[port]);
    commit(world,first,trip);
  }),/Conflicting reservation @IN04/);
});

test("refuses an incomplete swept body or unauthorised owner exception",()=>{
  assert.throws(()=>fixture((world,first)=>{
    const trip=travel(first,[4,5.6]);
    trip.events[0].boxes=[];
    commit(world,first,trip);
  }),/Invalid swept body/);
  assert.throws(()=>fixture((world,first,second)=>{
    const trip=travel(first,[4,5.6]);
    trip.transfer={id:second.id,repairIndex:trip.events.length-1,
      box:M.footprint(second.type,second.at,second.heading),dock:"M01"};
    world.reserve(first,trip,"audit");
  }),/Only the active small-tow recovery/);
});

test("detects service attempted outside the completion event",()=>{
  assert.throws(()=>fixture((world,first)=>{
    world.complete(first,{kind:"pickup",order:{}});
  }),/Parcel service has not completed/);
});
