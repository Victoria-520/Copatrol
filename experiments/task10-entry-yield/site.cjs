'use strict';

require('./engine/warehouse-data.js');
require('./engine/motion.js');
require('./engine/simulation.js');
const W=globalThis.WarehouseSimulation.World, M=globalThis.WarehouseMotion,
 D=globalThis.WarehouseData,Y=globalThis.WarehouseEntryYield,H=Y._internal;
const {captureFull,restoreFull}=require('./snapshot-state.cjs');
function loadSite({pre,meta}){
 // Recreate the native world shell without dispatching the initial tick.
 class Shell extends W {advance(...args){if(this.ready)return super.advance(...args)}}
 const w=restoreFull(pre,Shell); w.ready=true;
 if(w.robots.length!==pre.vehicles.length)throw Error('fleet');
 const orders=new Map(w.orders.map(o=>[o.id,o]));
 const A=w.byId.get(meta.A),batch=meta.batchA.map(id=>orders.get(id));
 const trip=structuredClone(meta.Atrip);
 for(const e of trip.events) if(e.done?.order) e.done.order=orders.get(e.done.order.__orderRef||e.done.order.id);
 trip.deliveryMission=true;
 const booking={start:meta.Abooking.start,pathEntries:w.tripEntries(trip),parking:w.tripParking(trip)};
 return {w,A,trip,booking,batch,label:meta.label,entry:batch[0].pickupPortId};
}
function list(s){
 const {w,A,trip,booking,entry}=s, a=H.entrySpan(booking.pathEntries,booking.start,entry),out=[];
 if(!a||!H.recoveryEligible(w))return out;
 const ids=new Set(H.tripOrders(trip).map(o=>o.id));
 for(const B of w.robots){
  if(B===A||!B.plan||B.plan.index!==0||!(B.plan.start>w.time+1e-7))continue;
  const Btrip=B.plan.trip,bOrders=H.tripOrders(Btrip);
  if(!bOrders.length||bOrders.some(o=>o.pickupPortId!==entry||ids.has(o.id)))continue;
  const visit=H.entrySpan(w.tripEntries(Btrip),B.plan.start,entry);
  if(H.firstAtEntry(visit,a))out.push({B,Btrip,bOrders,visit});
 }
 return out.sort((x,y)=>x.B.id.localeCompare(y.B.id));
}
module.exports={loadSite,list,W,M,D,Y,H};

