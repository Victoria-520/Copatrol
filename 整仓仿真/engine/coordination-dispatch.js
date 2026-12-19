// @ts-check
function initWarehouseCoordinationDispatch(){
"use strict";
if(typeof module==="object"&&module.exports&&!globalThis.WarehouseBudgetClock)require("./budget-clock.js");
const D=WarehouseData,M=WarehouseMotion;
const eligible=(world,order,v)=>world.canCarry?world.canCarry(order,v):order.eligibleTypes.includes(v.type);
const remaining=v=>(v.prefixOrders??[]).filter(o=>o.status!=="delivered");
const idle=v=>!v.plan&&v.phase==="idle"&&!v.prefixOrders&&!v.cargo.length&&!v.orderIds.length;
const boundary=v=>!v.plan&&v.phase==="awaitingPrefix"&&Array.isArray(v.prefixOrders);
function estimate(world,v,orders){
  let at=v.at, seconds=0;
  const cargo=[...v.cargo],pickups=new Map();
  for(const pickup of [true,false]){
    let lastPort=null;
    for(const order of orders){
      if(pickup&&v.cargo.includes(order))continue;
      const id=pickup?order.pickupPortId:order.deliveryPortId;
      const approach=M.portApproach(world.portMap.get(id));
      seconds+=M.distance(at,approach)/D.movementSpeed(v.type,cargo);
      if(id!==lastPort){
        seconds+=3;
        if(world.etaTracker)seconds+=world.etaTracker.estimateWait(id,world.time+seconds,v.id);
      }
      lastPort=id;
      if(pickup){
        pickups.set(order,seconds);
        cargo.push(order);
        seconds+=order.pickupS;
      }else{
        cargo.splice(cargo.indexOf(order),1);
        seconds+=order.dropoffS;
      }
      at=approach;
    }
  }
  return {seconds,pickups};
}
function propose(world,ready,waiting,retryAt=new WeakMap(),deadline=Infinity,clock=null){
  const c=clock&&typeof clock.now==="function"?clock:(world?.budgetClock??globalThis.WarehouseBudgetClock?.activeClock?.()??null);
  const now=typeof clock==="function"?clock:(c?()=>c.now():()=>performance.now());
  const tick=cost=>{if(c)c.tick(cost);};
  let best=null;
  const consider=proposal=>{if(!best||proposal.saving>best.saving)best=proposal};
  const open=ready.filter(v=>v.energy>27&&idle(v)&&!v.coordinationHomebound);
  for(const owner of ready.filter(boundary)){
    if(now()>=deadline)break;
    const old=remaining(owner);
    if(!old.length)continue;
    const baseline=estimate(world,owner,old);
    for(const order of old){
      if(order.status!=="reserved"||order.firstPickupStartS!=null||world.time<(retryAt.get(order)??0))continue;
      for(const v of open){
        tick(2);
        if(now()>=deadline)return best;
        if(!eligible(world,order,v))continue;
        const eta=estimate(world,v,[order]).pickups.get(order);
        const saving=baseline.pickups.get(order)-eta;
        if(saving>=8)consider({kind:"reassign",order,vehicle:v,donor:owner,orders:[order],saving});
      }
    }
    if(old.length>=3||owner.energy<=27)continue;
    for(const order of waiting.slice(0,16)){
      tick(2);
      if(now()>=deadline)return best;
      if(world.time<(retryAt.get(order)??0)||!eligible(world,order,owner)||
        !D.cargoFits(D.transportProfiles[owner.type],[...old,order]))continue;
      const solo=estimate(world,{...owner,cargo:[]},[order]).seconds;
      for(let pos=0;pos<=old.length;pos++){
        const orders=[...old.slice(0,pos),order,...old.slice(pos)];
        const route=estimate(world,owner,orders);
        // Protect the current pickup queue, including orders already late.
        if([...baseline.pickups].some(([item,before])=>route.pickups.get(item)>
          Math.max(before,Math.min(before+5,item.releaseAtS+D.pickupLimitS-world.time))+M.EPS))continue;
        if(world.time+route.pickups.get(order)>order.releaseAtS+D.pickupLimitS&&open.some(v=>eligible(world,order,v)))continue;
        const saving=baseline.seconds+solo-route.seconds;
        if(saving>=3)consider({kind:"insert",vehicle:owner,order,orders,saving});
      }
    }
  }
  return best;
}
function valid(world,v,orders,edit){
  if(!edit||edit.vehicle!==v||!eligible(world,edit.order,v))return false;
  const {order,donor}=edit;
  const own=remaining(v);
  if(orders.length!==own.length+1||!orders.includes(order)||own.includes(order)||
    own.some(item=>!orders.includes(item)||item.carrier!==v.id||
      !(item.status==="reserved"&&!v.cargo.includes(item)||item.status==="onboard"&&v.cargo.includes(item)))||
    v.cargo.some(item=>!own.includes(item)))return false;
  if(edit.kind==="insert")return boundary(v)&&order.status==="waiting"&&order.carrier===null&&
    world.pending.get(order.pickupPortId)?.includes(order);
  return edit.kind==="reassign"&&idle(v)&&donor&&donor!==v&&world.byId.get(donor.id)===donor&&
    boundary(donor)&&donor.prefixOrders.includes(order)&&donor.orderIds.includes(order.id)&&
    order.status==="reserved"&&order.carrier===donor.id&&!donor.cargo.includes(order)&&order.firstPickupStartS==null;
}
function accept(world,v,orders,edit){
  const {order,donor}=edit;
  if(donor){
    const retained=remaining(donor).filter(item=>item!==order);
    donor.prefixOrders=retained.length?retained:null;
    donor.orderIds=retained.map(item=>item.id);
    donor.destination=retained.length?donor.orderIds.join(" / "):null;
    if(!retained.length)donor.phase="idle";
  }else{
    const queue=world.pending.get(order.pickupPortId);
    queue.splice(queue.indexOf(order),1);
  }
  order.status="reserved";
  order.carrier=v.id;
  world.reserveParcel?.(order,v);
  v.prefixOrders=orders.slice();
  v.orderIds=orders.map(item=>item.id);
  world.metrics.dispatched.add(v.id);
}
globalThis.WarehouseCoordinationDispatch={propose,valid,accept};
}
initWarehouseCoordinationDispatch();
