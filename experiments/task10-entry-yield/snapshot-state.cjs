'use strict';
// Serialize/restore complete World state without a second engine or World class.
const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
const M=globalThis.WarehouseMotion;
function row(r){return {box:r.box?[...r.box]:null,keys:[...r.keys],t0:r.t0,t1:r.t1===Infinity?'Infinity':r.t1,owner:r.owner};}
function normT1(v){return v===Infinity||v==='Infinity'?Infinity:v;}
function recordSig(r){return JSON.stringify([r.box??null,r.keys,r.t0,normT1(r.t1),r.owner]);}
function planRefs(plan,orderById,carById){
  if(!plan)return null;
  return JSON.parse(JSON.stringify(plan,(k,v)=>{
    if(v&&typeof v==='object'){
      if(v.id&&orderById.get(v.id)===v)return {__orderRef:v.id};
      if(v.id&&carById.get(v.id)===v)return {__carRef:v.id};
    }
    return v;
  }));
}
function orderFull(o){
  return {id:o.id,pickupPortId:o.pickupPortId,deliveryPortId:o.deliveryPortId,releaseAtS:o.releaseAtS,
    weightKg:o.weightKg,volumeM3:o.volumeM3,dimensionsM:clone(o.dimensionsM),eligibleTypes:[...o.eligibleTypes],
    pickupS:o.pickupS,dropoffS:o.dropoffS,status:o.status,carrier:o.carrier??null,
    deliveredAtS:o.deliveredAtS??null,firstPickupStartS:o.firstPickupStartS??null,leg:o.leg??null,
    classId:o.classId??null,parcel:o.parcel?{id:o.parcel.id,status:o.parcel.status,carrier:o.parcel.carrier,
      relay:o.parcel.relay?clone(o.parcel.relay):null}:null};
}
function vehicleFull(v,orderById,carById){
  return {id:v.id,type:v.type,at:[...v.at],heading:v.heading,energy:v.energy,phase:v.phase,
    plan:planRefs(v.plan,orderById,carById),nextPlan:v.nextPlan,home:[...v.home],
    cargo:v.cargo.map(o=>o.id),orderIds:[...v.orderIds],prefixOrders:v.prefixOrders?v.prefixOrders.map(o=>o.id):null,
    destination:v.destination??null,hold:(v.hold||[]).map(row),chargeCount:v.chargeCount??0,delivered:v.delivered??0,
    meters:v.meters??0,distanceEvents:v.distanceEvents??0,lastDeliveryPort:v.lastDeliveryPort??null,
    history:clone(v.history||[])};
}
function captureFull(w){
  const orderById=new Map(w.orders.map(o=>[o.id,o])),carById=new Map(w.vehicles.map(v=>[v.id,v]));
  const bookings=[...w.bookings.cells].map(([k,rows])=>[String(k),rows.map(row)]);
  return {
    scenario:clone(w.scenario),worldTime:w.time,burstPhase:w.burstPhase,orderIndex:w.orderIndex,
    nextSchedule:w.nextSchedule,nextRobot:w.nextRobot,logs:clone(w.logs),
    orders:w.orders.map(orderFull),pending:[...w.pending].map(([k,a])=>[k,a.map(o=>o.id)]),
    bookings,vehicles:w.robots.map(v=>vehicleFull(v,orderById,carById)),tows:w.tows.map(v=>vehicleFull(v,orderById,carById)),
    commits:[...w.metrics.dispatched].map(car=>({car,delivery:true})),
    metrics:{released:w.metrics.released,delivered:w.metrics.delivered,checkout:[...w.metrics.checkout],
      peakMoving:w.metrics.peakMoving,charges:w.metrics.charges,repairs:w.metrics.repairs},
    deliveryTimes:clone(w.deliveryTimes),handoffMetrics:clone(w.handoffMetrics),
    burstQueueRecoveryAtS:w.burstQueueRecoveryAtS??null,fault:clone(w.fault)
  };
}
function rehydrate(x,orderById,byId){
  if(Array.isArray(x))return x.map(v=>rehydrate(v,orderById,byId));
  if(x&&typeof x==='object'){
    if(x.__orderRef)return orderById.get(x.__orderRef);
    if(x.__carRef)return byId.get(x.__carRef);
    for(const k of Object.keys(x))x[k]=rehydrate(x[k],orderById,byId);
  }
  return x;
}
function parkedSymbol(){
  const probe=new M.Reservations();
  probe.add([{box:[0,0,.1,.1],keys:['probe:0'],t0:0,t1:Infinity}],0,'probe');
  const key=[...probe.cells.keys()].find(k=>typeof k==='symbol');
  if(!key)throw new Error('parking-index symbol not found');
  return key;
}
function restoreFull(cap,World){
  const w=new World(cap.scenario);
  const orders=cap.orders.map(c=>({id:c.id,pickupPortId:c.pickupPortId,deliveryPortId:c.deliveryPortId,
    releaseAtS:c.releaseAtS,weightKg:c.weightKg,volumeM3:c.volumeM3,dimensionsM:clone(c.dimensionsM),
    eligibleTypes:[...c.eligibleTypes],pickupS:c.pickupS,dropoffS:c.dropoffS,status:c.status,carrier:c.carrier??null,
    deliveredAtS:c.deliveredAtS??null,firstPickupStartS:c.firstPickupStartS??null,leg:c.leg??null,
    classId:c.classId??null,parcel:c.parcel?{id:c.parcel.id,status:c.parcel.status,carrier:c.parcel.carrier,
      relay:c.parcel.relay?clone(c.parcel.relay):null}:null}));
  const orderById=new Map(orders.map(o=>[o.id,o])),byId=w.byId;
  w.orders=orders;w.time=cap.worldTime;w.burstPhase=cap.burstPhase;w.orderIndex=cap.orderIndex;
  w.pending=new Map(cap.pending.map(([port,ids])=>[port,ids.map(id=>orderById.get(id))]));
  const sym=parkedSymbol(),canonical=new Map(),cells=new Map();
  for(const [key,rows] of cap.bookings){
    const out=rows.map(row=>{
      const rec={box:row.box?[...row.box]:null,keys:[...row.keys],t0:row.t0,t1:normT1(row.t1),owner:row.owner};
      const sig=recordSig(rec);let stored=canonical.get(sig);if(!stored){stored=rec;canonical.set(sig,stored);}return stored;
    });
    cells.set(key===String(sym)?sym:key,out);
  }
  const bookings=new M.Reservations();bookings.cells=cells;w.bookings=bookings;
  for(const c of [...cap.vehicles,...cap.tows]){
    const v=w.byId.get(c.id),holdSource=c.hold||[];
    v.at=[...c.at];v.heading=c.heading;v.energy=c.energy;v.phase=c.phase;v.nextPlan=c.nextPlan;v.home=[...c.home];
    v.cargo=c.cargo.map(id=>orderById.get(id));v.orderIds=[...c.orderIds];v.destination=c.destination;
    v.prefixOrders=c.prefixOrders?c.prefixOrders.map(id=>orderById.get(id)):null;
    v.plan=c.plan?rehydrate(JSON.parse(JSON.stringify(c.plan)),orderById,byId):null;
    v.hold=holdSource.map(h=>{const sig=recordSig(h);return canonical.get(sig)||{box:h.box?[...h.box]:null,keys:[...h.keys],t0:h.t0,t1:normT1(h.t1),owner:h.owner};});
    for(const k of ['history','chargeCount','delivered','meters','distanceEvents','lastDeliveryPort'])v[k]=clone(c[k]);
  }
  w.metrics={released:cap.metrics.released,delivered:cap.metrics.delivered,
    dispatched:new Set(cap.commits.filter(c=>c.delivery).map(c=>c.car)),checkout:new Set(cap.metrics.checkout),
    peakMoving:cap.metrics.peakMoving,charges:cap.metrics.charges,repairs:cap.metrics.repairs};
  w.nextSchedule=cap.nextSchedule;w.nextRobot=cap.nextRobot;w.logs=clone(cap.logs);
  w.deliveryTimes=clone(cap.deliveryTimes);w.handoffMetrics=clone(cap.handoffMetrics);
  w.burstQueueRecoveryAtS=cap.burstQueueRecoveryAtS??undefined;w.fault=clone(cap.fault);
  return w;
}
module.exports={captureFull,restoreFull,recordSig,normT1};
