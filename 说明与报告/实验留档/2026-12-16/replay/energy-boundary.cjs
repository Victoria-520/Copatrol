"use strict";
const assert = require("node:assert/strict"), p = require("node:path");
const {execFileSync} = require("node:child_process");
const root = p.resolve(process.argv[2]);
if (!process.argv[4]) {
  const call = file => JSON.parse(execFileSync(process.execPath,[__filename,root,file,"child"],{encoding:"utf8"}));
  const a=call(p.join(root,"engine","simulation.js")), b=call(p.resolve(process.argv[3],"engine","simulation.js"));
  for (const k of Object.keys(a)) assert.deepEqual(a[k].outcome,b[k].outcome,k);
  assert.equal(a.nearWait.outcome.events.length,0);
  assert.equal(a.nearFits.outcome.events[0][0],"Q");
  assert.ok(a.nearFits.outcome.events[0][1]>100);
  assert.deepEqual(a.nearCharge.outcome.events,["charge"]);
  assert.equal(a.nearImmediate.outcome.events[0][1],0);
  for(const k of ["nearWait","nearFits","nearImmediate"]) {
    assert.ok(a[k].calls.length>0);
    assert.ok(a[k].calls.every(n=>n===2),k);
    assert.ok(b[k].calls.every(n=>n===1),k);
  }
  assert.deepEqual(a.nearNoSlot.calls,b.nearNoSlot.calls);
  console.log(JSON.stringify({matchCount:Object.keys(a).length,stock:a,candidate:b},null,2));
  process.exit();
}

for(const n of ["warehouse-data","motion"])require(p.join(root,"engine",n+".js"));
const filename=p.join(root,"engine","simulation.js");
const Module=require("node:module");
const mod=new Module(filename,module);
mod.filename=filename;
mod.paths=Module._nodeModulePaths(p.dirname(filename));
mod._compile(require("node:fs").readFileSync(process.argv[3],"utf8"),filename);
const W=WarehouseSimulation.World,M=WarehouseMotion;
function run({nearbyDispatch,audit=true,energy=28,blockedUntil=100,baseCost=17.8,also=null,rounds=1}){
 const events=[], counts=new Map();
 const o={id:"Q",status:"waiting",carrier:null,releaseAtS:0,pickupPortId:"IN01",deliveryPortId:"OUT01"};
 const other={...o,id:"ALT"};
 const v={id:"R01",type:"S",at:[5,5],home:[5,5],energy};
 const w=new W({name:"fixed",durationS:1600,orderRecords:[],inputRate:0,nearbyDispatch});
 Object.assign(w,{time:0,nearbyDispatch,scenario:{bookingHorizonS:120,directWaitEnergyAudit:audit},
   bookings:new M.Reservations(),pending:new Map([["IN01",[o,other]]]),metrics:{dispatched:new Set()},
   *deliveryCandidates(){yield [o];if(also!==null)yield [other]},
   charge(){events.push("charge")},commitBooking(_,trip,__,booking){events.push([trip.events[0].done.order.id,booking.start]);},note(){},
   // Use the real tail reservation flow and fix tail motion to a no-op,
   // to isolate the waiting charge from route selection.
   drive(){},
 });
 const predictEnergy=w.predictEnergy;
 w.predictEnergy=function(trip,...args){
   if(args.length)counts.set(trip,(counts.get(trip)??0)+1);
   return predictEnergy.call(this,trip,...args);
 };
 w.buildDelivery=(_,batch)=>{
   const [order]=batch, t1=(order===o?baseCost:also)/.015;
   return {type:"S",heading:"east",point:[5,5],valid:true,seconds:t1,events:[{from:[5,5],to:[5,5],boxes:[],
      resources:[order===o?"cell":"open"],t0:0,t1,done:{kind:"delivery",order,port:"OUT01"}}]};
 };
 w.bookings.add(w.bookings.blocks([],["cell"],0,blockedUntil),0,"peer");
 for(let i=0;i<rounds;i++)w.dispatch(v,[],false);
 return {outcome:{events,status:[o.status,other.status]},calls:[...counts.values()]};
}
const result={};
for (const nearbyDispatch of [false,true]){
 const cases={Wait:{},Fits:{energy:28.2},NoSlot:{blockedUntil:Infinity},Immediate:{blockedUntil:0},
   Alternate:{also:1},Charge:{also:18.1}};
 for(const [k,opts] of Object.entries(cases))
   result[(nearbyDispatch?"near":"home")+k]=run({nearbyDispatch,...opts});
}
console.log(JSON.stringify(result));
