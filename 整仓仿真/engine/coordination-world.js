// @ts-check
function initWarehouseCoordinationWorld(){
"use strict";
if(typeof module==="object"&&module.exports){
  if(!globalThis.WarehouseBudgetClock)require("./budget-clock.js");
  require("./coordination-dispatch.js");
}
const D=WarehouseData, M=WarehouseMotion;
const clockFor=(world,fallback=null)=>world?.budgetClock??fallback??globalThis.WarehouseBudgetClock?.activeClock?.()??null;
const budgetNow=world=>clockFor(world)?.now()??performance.now();
const budgetTick=(world,cost=1)=>{clockFor(world)?.tick(cost);};
const wallNow=world=>clockFor(world)?.wallNow()??globalThis.WarehouseBudgetClock?.wallNow?.()??performance.now();
const withClockFor=(world,fallback,fn)=>{
  const B=globalThis.WarehouseBudgetClock, c=clockFor(world,fallback);
  return B&&c?B.withClock(c,fn):fn();
};
const MAX_AGENTS=6, MAX_NEW_ORDERS=4;
const getS01Box=()=>{
  const areas=globalThis.WarehouseMotion?.narrowAreas??M.narrowAreas;
  const area=areas.find(a=>a.id==="S01");
  return area?area.box:null;
};
const COMBINED_BYPASS_WAIT_S=4.0;
// This is a promotion age, never a minimum time to wait for more freight.
const PRIORITY_WAIT_S=30, PICKUP_MARGIN_S=8;
const metricNames=["rounds","timeouts","committedPlans","committedPrefixes","assignedOrders",
  "continuations","blockerAgents","detourPrefixes","yieldPrefixes","fallbackPrefixes","validationFailures","candidatePrefixes","searchMs","validationMs",
  "batchPrioritySelections","deadlinePrioritySelections","priorityCommittedBatches","priorityCommittedOrders",
  "inTransitContinuations","inTransitSplices"];
const stateKey=(_agent,state)=>JSON.stringify([keyOf(state),state.cargo.map(order=>order.id),
  state.remaining.map(order=>[order.id,state.status.get(order)])]);
const keyOf=({at,heading})=>at.join(",")+"/"+heading;
const trafficKeys=event=>M.distance(event.from,event.to)<=M.EPS?[]:[
  M.interpolate(event.from,event.to,.5).map(value=>Math.floor(value/2)).join(",")+"/"+M.direction(event.from,event.to)
];

const KEY_04=Symbol.for("copatrol.review04.aligned-active-native-round.v1");
const KEY_ETA2B=Symbol.for("copatrol.eta2b.closed-pair.v1");

const check04=M.review04Check;
function conflicts(left,right,onConflict){
  for(const a of left.entries)for(const b of right.entries){
    if(check04)check04();
    if(left.start+a.t1<=right.start+b.t0+M.EPS||right.start+b.t1<=left.start+a.t0+M.EPS)continue;
    const overlap=a.box&&b.box?M.intersects(a.box,b.box):!a.box&&!b.box&&a.keys[0]===b.keys[0];
    if(overlap){
      onConflict?.(a,b);
      return true;
    }
  }
  return false;
}

function urgentSlotRescue(D,M,c,waiting,ready,agents,ordinary,atDeadline){
  const world=c.world, now=world.time;
  if(!ordinary.length||!Number.isFinite(now)||!Number.isFinite(atDeadline)||
    typeof world.canCarry!=="function"||typeof D.cargoFits!=="function"||
    !(world.pending instanceof Map)||!(world.byId instanceof Map))return false;
  const started=budgetNow(world);
  if(started+12>=atDeadline)return false;
  const end=Math.min(started+2,atDeadline-10);
  const budget=()=>{budgetTick(world,1);return budgetNow(world)<end;};
  const firstDue=o=>Number.isFinite(o.releaseAtS)?o.releaseAtS+600:NaN;
  const isWaiting=o=>o&&o.leg==null&&o.parcel==null&&o.status==="waiting"&&o.carrier===null&&
    o.firstPickupStartS==null&&firstDue(o)>now&&o.releaseAtS<=now&&Number.isFinite(o.pickupS)&&o.pickupS>=0&&
    Array.isArray(o.eligibleTypes)&&world.pending.get(o.pickupPortId)?.includes(o);
  const isFree=v=>v&&world.byId.get(v.id)===v&&v.phase==="idle"&&v.plan===null&&!v.prefixOrders&&
    v.coordinationHomebound!==true&&v.energy>27&&Array.isArray(v.cargo)&&v.cargo.length===0&&
    Array.isArray(v.orderIds)&&v.orderIds.length===0&&Number.isFinite(v.nextPlan)&&v.nextPlan<=now&&
    !(world.scenario?.fault?.robotId===v.id&&world.fault?.phase!=="done")&&
    Array.isArray(v.at)&&v.at.length===2&&v.at.every(Number.isFinite);
  const approachFor=o=>{
    const port=world.portMap.get(o.pickupPortId);
    if(!port)return null;
    const approach=M.portApproach(port);
    return Array.isArray(approach)&&approach.length===2&&approach.every(Number.isFinite)?approach:null;
  };
  const estimate=(v,o,approach)=>{
    if(!isFree(v)||!approach||!o.eligibleTypes.includes(v.type))return Infinity;
    const p=D.transportProfiles[v.type];
    if(!p||!Number.isFinite(p.emptyMps)||p.emptyMps<=0||!world.canCarry(o,v)||!D.cargoFits(p,[o]))return Infinity;
    return M.distance(v.at,approach)/p.emptyMps+o.pickupS+3;
  };
  const assigned=new Set(agents.flatMap(a=>a.orders));
  const standingVehicles=new Set(agents.map(a=>a.vehicle));
  const cooldown=c.urgentSlotRescueAt??(c.urgentSlotRescueAt=new WeakMap());
  const victims=[];
  for(const row of ordinary){
    if(!budget())return false;
    const {agent,order}=row;
    if(!agents.includes(agent)||agent.locked||agent.yielding||agent.dispatchEdit||agent.dispatchPriority||
      agent.urgentSlotRescue||agent.orders.length!==1||agent.orders[0]!==order||!isWaiting(order))continue;
    const slack=firstDue(order)-now-estimate(agent.vehicle,order,approachFor(order));
    if(slack>=90)victims.push({...row,slack});
  }
  if(!victims.length)return false;
  victims.sort((a,b)=>b.slack-a.slack||a.agent.id.localeCompare(b.agent.id));
  // Sample only the eight earliest waiting records within the guard. Any clock
  // overrun returns stock composition, including stock rotation/retry counters.
  const pool=ready.filter(v=>!standingVehicles.has(v)&&isFree(v));
  /** @type {{order:object,vehicle:object,victim:{agent:any,order:object,hadRetry:boolean,attempts:number},eta:number,slack:number}|null} */
  let best=null;
  for(const order of waiting.slice(0,8)){
    if(!budget())return false;
    if(assigned.has(order)||!isWaiting(order)||(cooldown.get(order)??-Infinity)>now||firstDue(order)-now>120)continue;
    const approach=approachFor(order);
    const next=(vehicle,victim)=>{
      const eta=estimate(vehicle,order,approach), slack=firstDue(order)-now-eta;
      if(!Number.isFinite(eta)||slack<12||slack>55||victim.slack-slack<45)return;
      const candidate={order,vehicle,victim,eta,slack};
      if(!best||firstDue(order)<firstDue(best.order)||
          firstDue(order)===firstDue(best.order)&&(eta<best.eta||
          eta===best.eta&&vehicle.id.localeCompare(best.vehicle.id)<0))best=candidate;
    };
    for(const vehicle of pool){
      if(!budget())return false;
      next(vehicle,victims[0]);
    }
    for(const victim of victims){
      if(!budget())return false;
      next(victim.agent.vehicle,victim);
    }
  }
  if(!best||!budget())return false;
  const {order,vehicle,victim}=best;
  const i=agents.indexOf(victim.agent);
  if(i<0)return false;
  const a=c.agent(vehicle,[order],victim.agent.priority);
  a.urgentSlotRescue=true;
  // The displaced ordinary order did not actually enter planner; restore the
  // native retry count written by its tentative selection. No custody changed.
  if(victim.hadRetry)c.retries.set(victim.order,victim.attempts);
  else c.retries.delete(victim.order);
  c.retries.set(order,(c.retries.get(order)??0)+1);
  cooldown.set(order,now+9);
  agents[i]=a;
  return true;
}

function preferUnload(D,M,world,state,agent,pickup,delivery){
  const v=agent.vehicle;
  // First cut: only two original orders in a live, uncommitted continuation.
  if(!pickup||!delivery||pickup===delivery||agent.locked||agent.dispatchEdit||
      v.plan!==null||v.phase!=="awaitingPrefix"||state.remaining.length!==2||
      pickup.status!=="reserved"||delivery.status!=="onboard"||pickup.leg!=null||delivery.leg!=null||
      pickup.carrier!==v.id||delivery.carrier!==v.id||
      !Array.isArray(v.prefixOrders)||!v.prefixOrders.includes(pickup)||!v.prefixOrders.includes(delivery)||
      v.cargo.length!==1||v.cargo[0]!==delivery||state.cargo.length!==1||state.cargo[0]!==delivery)
    return false;
  const ports=[pickup.pickupPortId,delivery.deliveryPortId,pickup.deliveryPortId].map(id=>world.portMap.get(id));
  const work=[pickup.pickupS,delivery.dropoffS,pickup.dropoffS];
  if(!ports.every(Boolean)||!work.every(x=>Number.isFinite(x)&&x>=0)||
      ![world.time,pickup.releaseAtS,delivery.releaseAtS].every(Number.isFinite)||
      !D.transportProfiles[v.type])return false;
  const points=ports.map(port=>M.portApproach(port));
  if(!points.every(q=>Array.isArray(q)&&q.length===2&&q.every(Number.isFinite))||
     !Array.isArray(state.at)||state.at.length!==2||!state.at.every(Number.isFinite))return false;
  // Native dispatch uses distance / load-dependent speed and a 3-second dock allowance.
  // This is ranking only: no route/appointment/collision claim or reservation write.
  const speeds=[[],[delivery],[pickup],[delivery,pickup]].map(cargo=>D.movementSpeed(v.type,cargo));
  if(!speeds.every(x=>Number.isFinite(x)&&x>0))return false;
  const leg=(a,b,speed,seconds)=>M.distance(a,b)/speed+3+seconds;
  const [inlet,oldOut,newOut]=points,[pickS,oldDropS,newDropS]=work;
  const [empty,oldOnly,newOnly,both]=speeds;
  const inFirstPick=world.time+leg(state.at,inlet,oldOnly,pickS);
  const inFirstOld=inFirstPick+leg(inlet,oldOut,both,oldDropS);
  const inFirstNew=inFirstOld+leg(oldOut,newOut,newOnly,newDropS);
  const outFirstOld=world.time+leg(state.at,oldOut,oldOnly,oldDropS);
  const outFirstPick=outFirstOld+leg(oldOut,inlet,empty,pickS);
  const outFirstNew=outFirstPick+leg(inlet,newOut,newOnly,newDropS);
  if(![inFirstPick,inFirstOld,inFirstNew,outFirstOld,outFirstPick,outFirstNew].every(Number.isFinite))
    return false;
  // Fixed experimental metrics: physical first-load 600s; actual OUT 300s.
  // An uncertain/no-benefit result keeps native IN-first. Native safety remains authoritative.
  const margin=8, oldDue=delivery.releaseAtS+300, newDue=pickup.releaseAtS+300;
  const pickupDue=pickup.releaseAtS+600;
  return inFirstOld>oldDue+margin&&outFirstOld<=oldDue-margin&&
    outFirstPick<=pickupDue-margin&&
    (inFirstNew<=newDue?outFirstNew<=newDue-margin:outFirstNew<=inFirstNew);
}

function certifiedUnload(D,M,controller,agent,state,now,limit,pickup,delivery){
  const world=controller.world, v=agent.vehicle, margin=8;
  const deadline=Math.min(limit,budgetNow(world)+12);
  if(budgetNow(world)>=deadline || !M.same(v.at,state.at) || v.heading!==state.heading) return null;
  const port=world.portMap.get(delivery.deliveryPortId);
  if(!port)return null;
  const target={port,approach:M.portApproach(port),pickup:false,order:delivery};
  const choices=controller.candidates(agent,state,now,deadline,[],target,true);
  let action;
  try{const first=choices.next();if(first.done)return null;action=first.value;}
  finally{choices.return?.();}
  if(budgetNow(world)>=deadline||!action?.trip||action.kind!=='service')return null;
  const {trip}=action;
  const start=world.bookings.earliest([...action.entries,...action.parking],now,v.id,controller.horizonS-action.durationS);
  if(!Number.isFinite(start)||budgetNow(world)>=deadline)return null;
  const prepared=world.prepareDeliveryPrefix(v,trip,trip.events.length,agent.orders,{
    exactStart:start,joint:true,horizonS:controller.horizonS,deadlineMs:deadline
  });
  if(!prepared||prepared.booking.start!==start||budgetNow(world)>=deadline)return null;
  const prefix=prepared.prefix, unload=prefix.events.find(e=>e.done?.kind==='delivery'&&e.done.order===delivery&&e.done.port===delivery.deliveryPortId);
  if(!unload||start+unload.t1>delivery.releaseAtS+300-margin)return null;

  // Include the certified hold at the end of this segment and its actual time
  // when discounting the remaining order. Distances are ranking lower estimates
  // only, never a claim of a reserved second segment.
  const inlet=world.portMap.get(pickup.pickupPortId), out=world.portMap.get(pickup.deliveryPortId);
  if(!inlet||!out)return null;
  const inAt=M.portApproach(inlet), outAt=M.portApproach(out);
  const empty=D.movementSpeed(v.type,[]), carrying=D.movementSpeed(v.type,[pickup]);
  if(![empty,carrying].every(x=>Number.isFinite(x)&&x>0))return null;
  const pickupAt=start+prefix.seconds+M.distance(prefix.point,inAt)/empty+pickup.pickupS+3;
  const outAtS=pickupAt+M.distance(inAt,outAt)/carrying+pickup.dropoffS+3;
  if(![pickupAt,outAtS].every(Number.isFinite)||pickupAt>pickup.releaseAtS+600-margin||
      outAtS>pickup.releaseAtS+300-margin)return null;
  return {action,start};
}

const takeSendStarts=new WeakMap();

function makeStableStraight(D,M,world,horizonS){
  const accepted=new WeakMap();
  let roundAt=NaN, cached=new WeakMap();
  const clearDrive=event=>event && ["pickupDrive","deliveryDrive"].includes(event.state)&&
    !event.done&&!event.car&&!event.resources?.length&&
    event.fromHeading===event.heading&&M.distance(event.from,event.to)>M.EPS&&
    M.direction(event.from,event.to)===event.heading;
  const sameBox=(a,b)=>a&&b&&a.length===b.length&&a.every((n,i)=>n===b[i]);
  const record=(agent,action)=>{
    const v=agent.vehicle, plan=v.plan, last=plan?.trip?.events.at(-1);
    if(action?.kind!=="travel"||!plan?.deliveryPrefix||!clearDrive(last)){
      accepted.delete(v);return;
    }
    accepted.set(v,{plan,last,hold:v.hold,goal:agent.poseGoal});
  };
  const eligible=(agent,{action,startS})=>{
    const v=agent.vehicle, at=world.time;
    if(at!==roundAt){roundAt=at;cached=new WeakMap();}
    if(startS!==at||action.kind!=="travel")return 0;
    let checks=cached.get(agent);
    if(!checks){checks=new WeakMap();cached.set(agent,checks);}
    if(checks.has(action))return checks.get(action);
    checks.set(action,0);
    const prior=accepted.get(v), first=action.trip?.events[0];
    if(!prior||agent.locked||agent.yielding||agent.dispatchPriority||agent.dispatchEdit||
      v.plan||v.phase!=="awaitingPrefix"||!v.prefixOrders||prior.goal!==agent.poseGoal||
      (world.fault&&world.fault.phase!=="done")||
      prior.plan.index!==prior.plan.trip.events.length||
      prior.plan.until>at+M.EPS||at-prior.plan.until>1.5+M.EPS||
      !clearDrive(first)||first.state!==prior.last.state||first.heading!==prior.last.heading||
      !M.same(v.at,prior.last.to)||v.heading!==prior.last.heading||
      !M.same(v.at,first.from)||agent.state.heading!==v.heading||!M.same(agent.state.at,v.at))return 0;
    // Never prefer continuity where the native intake clock or the hard-age
    // boundary is close. Do not override native dispatch/priority scoring.
    if(agent.state.remaining.some(order=>!Number.isFinite(order.releaseAtS)||
      at+horizonS+8>=order.releaseAtS+600||
      (agent.state.status.get(order)==="reserved"&&at+horizonS+8>=order.releaseAtS+D.pickupLimitS)))return 0;
    const box=M.footprint(v.type,v.at,v.heading);
    if(v.hold!==prior.hold||!v.hold.some(hold=>hold.owner===v.id&&
      hold.t1===Infinity&&hold.t0<=at+M.EPS&&sameBox(box,hold.box)&&
      hold.keys.every(key=>world.bookings.cells.get(key)?.includes(hold))))return 0;
    // Even a provisionally released peer reservation disqualifies this
    // tie-break. The normal multi-agent planner may still choose that plan.
    if(!Array.isArray(action.entries)||!Array.isArray(action.parking)||
      world.bookings.overlappingOwners([...action.entries,...action.parking],at,v.id).size)return 0;
    checks.set(action,1);
    return 1;
  };
  const tie=plan=>{
    let total=0;
    for(const path of plan.paths){
      if(!path.agent||!path.steps.length)continue;
      total+=eligible(path.agent,path.steps[0]);
    }
    return total;
  };
  return {record,eligible,tie};
}

function makeKnownBlocker(D,M,world,horizonS,onReuse){
  const memo=new WeakMap();
  const tickS=1.5, slots=3;
  const sameBox=(a,b)=>a&&b&&a.length===b.length&&a.every((n,i)=>n===b[i]);
  function parked(v,record,now){
    return v&&!v.plan&&["idle","awaitingPrefix"].includes(v.phase)&&v.hold.includes(record)&&
      record.owner===v.id&&record.t1===Infinity&&Number.isFinite(record.t0)&&
      record.t0<=now&&sameBox(record.box,M.footprint(v.type,v.at,v.heading));
  }
  function context(agent,action,time,path,now){
    if(time!==now||path.steps.length||path.state!==agent.state||agent.locked||agent.yielding||
      agent.dispatchEdit||agent.dispatchPriority||agent.vehicle.plan||
      (world.fault&&world.fault.phase!=="done")||
      !action.trip||!["travel","service"].includes(action.kind)||
      !Array.isArray(action.entries)||!agent.state.remaining.length||
      agent.state.remaining.some(order=>{
        const status=agent.state.status.get(order);
        return !Number.isFinite(order.releaseAtS)||now+horizonS+8>=order.releaseAtS+600||
          (status!=="onboard"&&now+horizonS+8>=order.releaseAtS+D.pickupLimitS);
      }))return false;
    return true;
  }
  function overlaps(entry,record,now){
    // Match Controller.route followed by Reservations.overlappingOwners.
    const from=now+(entry.t0+now-now), to=now+(entry.t1+now-now);
    return Number.isFinite(from)&&Number.isFinite(to)&&
      to>record.t0+M.EPS&&from<record.t1-M.EPS&&M.intersects(entry.box,record.box);
  }
  return (now,released)=>{
    const waiting=new WeakMap();
    function safeWait(actor){
      if(waiting.has(actor))return waiting.get(actor);
      const hold=actor.hold.find(r=>parked(actor,r,now)&&
        r.keys.every(key=>world.bookings.cells.get(key)?.includes(r)));
      const entries=hold&&world.bookings.blocks([hold.box],[],0,tickS);
      const safe=Boolean(entries&&!world.bookings.overlappingOwners(entries,now,actor.id).size);
      waiting.set(actor,safe);
      return safe;
    }
    function reuse(agent,action,time,path){
      const actor=agent.vehicle, byAction=memo.get(actor), proof=byAction?.get(action.id);
      if(!proof||!context(agent,action,time,path,now))return false;
      const {bookings,record,key,box,index,goal,from,heading,owner,until}=proof;
      const live=bookings===world.bookings&&now<=until&&goal===agent.poseGoal&&
        M.same(from,actor.at)&&heading===actor.heading&&
        world.byId.get(owner.id)===owner&&parked(owner,record,now)&&
        !released.has(record)&&world.bookings.cells.get(key)?.includes(record);
      if(!live){byAction.delete(action.id);return false;}
      const entry=action.entries[index];
      if(!sameBox(box,entry?.box)||!entry.keys.includes(key)||!overlaps(entry,record,now)||!safeWait(actor))
        return false;
      onReuse();
      return true;
    }
    function remember(agent,action,time,path,owners){
      if(owners.size!==1||!context(agent,action,time,path,now))return;
      const owner=world.byId.get(owners.values().next().value), actor=agent.vehicle;
      if(!owner||owner===actor||owner.plan||!safeWait(actor))return;
      const records=owner.hold.filter(record=>parked(owner,record,now)&&!released.has(record));
      if(!records.length)return;
      // Bound proof discovery; "not found in first 32 entries" is not a
      // classification or a restriction on native candidates.
      for(let index=0;index<Math.min(action.entries.length,32);index++){
        const entry=action.entries[index];
        if(!entry.box)continue;
        for(const record of records){
          const key=entry.keys.find(k=>record.keys.includes(k)&&world.bookings.cells.get(k)?.includes(record));
          if(key===undefined||!overlaps(entry,record,now))continue;
          let byAction=memo.get(actor);
          if(!byAction){byAction=new Map();memo.set(actor,byAction);}
          byAction.delete(action.id);
          byAction.set(action.id,{bookings:world.bookings,record,key,index,
            box:entry.box.slice(),goal:agent.poseGoal,from:actor.at.slice(),heading:actor.heading,
            owner,until:now+horizonS});
          if(byAction.size>slots)byAction.delete(byAction.keys().next().value);
          return;
        }
      }
    }
    return {reuse,remember};
  };
}

const legalChargeRetryClock=new WeakMap();
class Controller{
  constructor(world){
    this.world=world;
    this.horizonS=world.scenario.prefixHorizonS??30;
    this.lookaheadS=this.horizonS*2;
    this.budgetMs=world.scenario.coordinationBudgetMs??200;
    if(!Number.isFinite(this.horizonS)||this.horizonS<20||this.horizonS>40||
      !Number.isFinite(this.budgetMs)||this.budgetMs<=0)throw new Error("无效的整仓协同窗口或求解预算");
    this.holds=null;
    this.budgetClock=world.budgetClock??globalThis.WarehouseBudgetClock?.createBudgetClock(world.scenario)??null;
    const clock=this.budgetClock;
    this.search=new WarehouseCoordination.RollingSearch({
      localGuidance:world.scenario.coordinationLocalGuidance!==false,
      traffic:world.scenario.coordinationTraffic!==false,
      jointTreeLimit:world.scenario.coordinationJointTree===true?256:0,
      jointCommitAnchors:world.scenario.coordinationJointTree===true&&world.scenario.coordinationCommitAnchors===true,
      jointParkingRepair:world.scenario.coordinationJointTree===true&&world.scenario.coordinationCommitAnchors===true&&world.scenario.coordinationJointParkingRepair===true,
      guidanceS:this.horizonS,maxEvents:12,maxExpansions:450,
      now:clock?()=>clock.now():undefined,
      tick:clock?cost=>clock.tick(cost):undefined
    });
    // Named counters plus diagnostic arrays, feature flags and histograms.
    /** @type {Record<string,any>} */
    this.metrics=Object.fromEntries(metricNames.map(key=>[key,0]));
    this.metrics.horizonS=this.horizonS;
    this.metrics.lookaheadS=this.lookaheadS;
    this.metrics.budgetMs=this.budgetMs;
    this.metrics.batchPriority=world.scenario.coordinationBatchPriority===true;
    this.metrics.onlineDispatch=world.scenario.coordinationOnlineDispatch===true;
    this.metrics.insertedOrders=0;
    this.metrics.reassignedOrders=0;
    this.metrics.jointParkingRepair=this.search.options.jointParkingRepair===true;
    this.metrics.certifiedHomes=world.scenario.coordinationCertifiedHomes===true;
    this.metrics.localGuidance=this.search.options.localGuidance;
    this.metrics.traffic=this.search.options.traffic;
    this.metrics.rejections={};
    this.metrics.roundMs=[];
    this.metrics.firstCommitMs=[];
    this.metrics.jointTreeLimit=this.search.options.jointTreeLimit;
    this.metrics.jointTreePeakNodes=0;
    this.metrics.jointInFlightRootMatches=0;
    this.metrics.jointCommitAnchors=this.search.options.jointCommitAnchors;
    this.metrics.jointAnchorGroupOverrides=this.metrics.jointCommitAnchors&&world.scenario.coordinationAnchorGroupOverrides!==false;
    this.metrics.jointContinuedGroups=0;
    this.metrics.jointPeerConflictKinds={};
    this.metrics.jointPeerConflictSamples=[];
    this.metrics.jointCommitGroups=0;
    this.metrics.jointCommitGroupsRecorded=0;
    this.metrics.jointCommitCheckpointsMerged=0;
    this.metrics.search={};
    this.retries=new WeakMap();
    this.onlineRetryAt=new WeakMap();
    this.knownBlocker=world.scenario.coordinationKnownBlockerMemo===true?
      makeKnownBlocker(D,M,world,this.horizonS,()=>{this.metrics.knownBlockerMemoHits++;}):null;
    if(this.knownBlocker)this.metrics.knownBlockerMemoHits=0;
    this.priorityRetries=new WeakMap();
    this.fairTurn=0;
    this.poses=new WeakMap();
    this.committedActions=new WeakMap();
    this.stableStraight=world.scenario.coordinationStableStraight===true?
      makeStableStraight(D,M,world,this.horizonS):null;
    this.tripKeys=new WeakMap();
    this.nextTripKey=0;
  }
  recordTraversal(event){
    const keys=trafficKeys(event);
    if(keys.length)this.search.recordTraversal(keys,this.world.time);
  }
  target(state,agent){
    const pickup=state.remaining.find(order=>state.status.get(order)==="reserved");
    const delivery=state.remaining.find(order=>state.status.get(order)==="onboard");
    const order=pickup??delivery;
    if(order){
      const port=this.world.portMap.get(pickup?order.pickupPortId:order.deliveryPortId);
      const approach=M.portApproach(port);
      return {port,approach,pickup:Boolean(pickup),order};
    }
    if(agent.homebound&&!M.same(state.at,agent.vehicle.home))return {approach:agent.vehicle.home,home:true};
    return null;
  }
  lowerBound(agent,state){
    const target=this.target(state,agent);
    if(!target)return 0;
    const remaining=M.distance(state.at,target.approach)/D.transportProfiles[agent.vehicle.type].emptyMps;
    return remaining+(target.order?(target.pickup?target.order.pickupS:target.order.dropoffS):0);
  }
  availableHolds(vehicle,at,excluded){
    const occupied=this.world.bookings.parkedBoxes(this.world.time,[vehicle.id,...excluded],true,this.world.futureBlocker);
    const tableRows=globalThis.WarehouseSimulation?.energyDefer15A?.rowsFor(this.world);
    const score=tableRows?hold=>{
      const r3=v=>(Math.round(v*1e3)/1e3).toFixed(3);
      const hit=Object.hasOwn(tableRows,vehicle.type+"|"+r3(hold.at[0])+"|"+r3(hold.at[1])+"|"+hold.heading);
      return M.distance(hold.at,at)+(hit?0:1.5);
    }:hold=>M.distance(hold.at,at);
    return this.holds.filter(hold=>(!hold.owner||hold.owner===vehicle.id)&&hold.vehicleTypes.includes(vehicle.type)&&
      !occupied.some(box=>M.intersects(box,M.footprint(vehicle.type,hold.at,hold.heading))))
      .sort((a,b)=>score(a)-score(b));
  }
  action(agent,state,trip,id,kind,progress){
    if(!trip.valid||!trip.events.length||trip.seconds>this.horizonS+M.EPS)return null;
    const successor=this.actionState(state,trip,kind);
    let activeActionKey=this.tripKeys.get(trip);
    if(this.metrics.jointTreeLimit&&activeActionKey===undefined){
      activeActionKey=++this.nextTripKey;
      this.tripKeys.set(trip,activeActionKey);
    }
    return {id,kind,progress,durationS:trip.seconds,trip,actions:trip.events,activeActionKey,
      trafficKeys:[...new Set(trip.events.flatMap(trafficKeys))],entries:this.world.tripEntries(trip),parking:this.world.tripParking(trip),
      state:successor};
  }
  actionState(state,trip,kind){
    const cargo=[...state.cargo], status=new Map(state.status);
    for(const {done} of trip.events){
      if(done?.kind==="pickup"){
        cargo.push(done.order);
        status.set(done.order,"onboard");
      }else if(done?.kind==="delivery"){
        cargo.splice(cargo.indexOf(done.order),1);
        status.set(done.order,"delivered");
      }
    }
    const held=state.remaining.filter(order=>status.get(order)!=="delivered");
    return {at:trip.point,heading:trip.heading,cargo,status,remaining:held,yielded:kind==="yield"};
  }
  *candidates(agent,state,time,deadline,excluded,targetOverride=null,serviceOnly=false){
    const {vehicle}=agent, world=this.world;
    if(targetOverride&&("target" in targetOverride||"serviceProofOnly" in targetOverride)){serviceOnly=targetOverride.serviceProofOnly===true;targetOverride=targetOverride.target??(targetOverride.port?targetOverride:null);}
    const target=targetOverride??this.target(state,agent), horizon=Math.min(this.horizonS,this.world.time+this.lookaheadS-time);
    const {turn90S}=D.transportProfiles[vehicle.type];
    const speed=D.movementSpeed(vehicle.type,state.cargo);
    const fit=trip=>trip.valid&&trip.seconds<=horizon+M.EPS;
    const stage=target?.pickup?"pickupDrive":target?.port?"deliveryDrive":"returning";
    const available=this.availableHolds(vehicle,target?.approach??state.at,excluded);
    const start=()=>new M.Trip(vehicle.type,state.at,state.heading);
    const speculative=time>world.time+M.EPS&&Number.isFinite(this.lookaheadS);
    const maxTotal=agent.inTransitContinue?2:(speculative?1:2);
    const uniqueBays=(list,skipSelf=false,limit=8)=>{
      const out=[], seenPos=new Set();
      for(const h of list){
        if(skipSelf&&M.distance(state.at,h.at)<.4)continue;
        const pos=h.at[0]+","+h.at[1];
        if(seenPos.has(pos))continue;
        seenPos.add(pos);
        out.push(h);
        if(out.length>=limit)break;
      }
      return out;
    };
    const s01Box=getS01Box();
    const canBypass=Boolean(s01Box&&!world._extraAvoidBoxes&&world.scenario.congestionBypass!==false&&typeof world.withExtraAvoidBoxes==="function");
    let bypassYielded=false, serviceS01Blocked=false;
    const isS01Congested=action=>{
      if(!canBypass||bypassYielded||budgetNow(world)>=deadline)return false;
      if(!action.entries.some(e=>!e.box&&e.keys[0]==="@S01"))return false;
      const s01=world.bookings.cells.get("@S01");
      if(!s01||!s01.some(r=>r.owner!==vehicle.id&&r.t1>time+M.EPS))return false;
      const earliest=world.bookings.earliest([...action.entries,...action.parking],time,vehicle.id,Math.max(0,horizon-action.durationS));
      return earliest===null||earliest>time+COMBINED_BYPASS_WAIT_S;
    };
    let yielded=0;
    if(target?.port){
      const stageItems=state.remaining.filter(order=>state.status.get(order)===(target.pickup?"reserved":"onboard"));
      const nextPortIndex=stageItems.findIndex(order=>(target.pickup?order.pickupPortId:order.deliveryPortId)!==target.port.id);
      const items=nextPortIndex<0?stageItems:stageItems.slice(0,nextPortIndex);
      const work=target.pickup?"pickupS":"dropoffS";
      for(let count=items.length;count>=1&&yielded<maxTotal&&budgetNow(world)<deadline;count--){
        const batch=items.slice(0,count);
        if(M.distance(state.at,target.approach)/speed+batch.reduce((sum,item)=>sum+item[work],0)+3>horizon)continue;
        const base=start();
        world.visit(base,vehicle,target.port,batch,target.pickup,state.cargo,true);
        if(!fit(base))continue;
        const after=target.pickup?[...state.cargo,...batch]:state.cargo.filter(order=>!batch.includes(order));
        const tailSpeed=D.movementSpeed(vehicle.type,after);
        const targets=uniqueBays(available.filter(hold=>base.seconds+M.distance(base.point,hold.at)/tailSpeed<horizon),false,agent.inTransitContinue?6:(speculative?3:8));
        if(!world.nearbyDispatch&&!target.pickup){
          targets.sort((a,b)=>M.distance(a.at,vehicle.home)-M.distance(b.at,vehicle.home));
        }
        for(const hold of targets){
          budgetTick(world,2);
          if(budgetNow(world)>=deadline||yielded>=maxTotal)break;
          const trip=Object.assign(new M.Trip(vehicle.type,base.point,base.heading),base,{events:[...base.events]});
          world.drive(trip,hold.at,vehicle,target.pickup?"deliveryDrive":"stagingDrive",after,true,hold.heading);
          trip.turn(hold.heading,"stagingDrive",turn90S);
          if(!fit(trip))continue;
          const action=this.action(agent,state,trip,"service/"+target.port.id+"/"+keyOf(hold)+"/"+count,
            "service",(target.pickup?35:60)*count);
          if(action){
            yielded++;yield action;
            if(isS01Congested(action)){
              serviceS01Blocked=true;
              const altAction=world.withExtraAvoidBoxes([s01Box],()=>{
                const altBase=start();
                world.visit(altBase,vehicle,target.port,batch,target.pickup,state.cargo,true);
                if(!fit(altBase))return null;
                const altHolds=[hold,...targets.filter(h=>h!==hold&&altBase.seconds+M.distance(altBase.point,h.at)/tailSpeed<horizon).slice(0,2)];
                for(const h of altHolds){
                  if(budgetNow(world)>=deadline)return null;
                  const altTrip=Object.assign(new M.Trip(vehicle.type,altBase.point,altBase.heading),altBase,{events:[...altBase.events]});
                  world.drive(altTrip,h.at,vehicle,target.pickup?"deliveryDrive":"stagingDrive",after,true,h.heading);
                  altTrip.turn(h.heading,"stagingDrive",turn90S);
                  if(!fit(altTrip))continue;
                  altTrip._corridorBypass=true;
                  return this.action(agent,state,altTrip,"service/"+target.port.id+"/"+keyOf(h)+"/"+count+"/bypass",
                    "service",(target.pickup?35:60)*count);
                }
                return null;
              });
              if(altAction){bypassYielded=true;yield altAction;}
            }
          }
        }
      }
    }
    const needTravelBypass=Boolean(serviceS01Blocked&&!bypassYielded&&target&&yielded>=maxTotal);
    if(serviceOnly||(yielded>=maxTotal&&!needTravelBypass)||budgetNow(world)>=deadline)return;
    let ranked;
    if(target){
      const rankingVehicle={...vehicle,at:state.at,heading:state.heading,cargo:state.cargo};
      ranked=WarehouseCoordinationParking.rank(world,rankingVehicle,target.port??target.approach,speculative?4:7);
      if((!speculative||agent.inTransitContinue)&&available.length){
        const seen=new Set(ranked.map(h=>h.at[0]+","+h.at[1]));
        const extra=uniqueBays(available.filter(h=>!seen.has(h.at[0]+","+h.at[1])),true,8);
        if(extra.length)ranked=[...ranked,...extra];
      }
      if(target.home)ranked=[...available.filter(hold=>M.same(hold.at,vehicle.home)),...ranked];
    }else ranked=agent.yielding?available.slice(0,speculative?4:10):[];
    const visited=new Set();
    const tried=agent.visitedPoses;
    const current=target?M.staticRouteDistance(vehicle.type,state.at,target.approach):0;
    for(const hold of ranked){
      budgetTick(world,2);
      if(budgetNow(world)>=deadline||(needTravelBypass?bypassYielded:yielded>=maxTotal))break;
      const key=keyOf(hold);
      if(visited.has(key)||tried.has(hold.at.join(","))||M.distance(state.at,hold.at)<.4||M.distance(state.at,hold.at)/speed>horizon)continue;
      visited.add(key);
      const remaining=target?M.staticRouteDistance(vehicle.type,hold.at,target.approach):0;
      if(target&&remaining>=current-.25)continue;
      if(needTravelBypass){
        const altAction=world.withExtraAvoidBoxes([s01Box],()=>{
          const altTrip=start();
          world.drive(altTrip,hold.at,vehicle,stage,state.cargo,true,hold.heading);
          if(!altTrip.valid)return null;
          altTrip.turn(hold.heading,stage,turn90S);
          if(!fit(altTrip))return null;
          altTrip._corridorBypass=true;
          return this.action(agent,state,altTrip,"hold/"+key+"/bypass","travel",
            Math.max(1,Math.min(20,current-remaining)));
        });
        if(altAction){bypassYielded=true;yield altAction;break;}
        continue;
      }
      const trip=start();
      world.drive(trip,hold.at,vehicle,target?stage:"stagingDrive",state.cargo,true,hold.heading);
      if(!trip.valid)continue;
      trip.turn(hold.heading,stage,turn90S);
      if(!fit(trip))continue;
      const improvement=target?current-remaining:0;
      const action=this.action(agent,state,trip,"hold/"+key,target?"travel":"yield",
        target?Math.max(1,Math.min(20,improvement)):.05);
      if(action){
        yielded++;yield action;
        if(target&&isS01Congested(action)){
          const altAction=world.withExtraAvoidBoxes([s01Box],()=>{
            const altTrip=start();
            world.drive(altTrip,hold.at,vehicle,stage,state.cargo,true,hold.heading);
            if(!altTrip.valid)return null;
            altTrip.turn(hold.heading,stage,turn90S);
            if(!fit(altTrip))return null;
            altTrip._corridorBypass=true;
            return this.action(agent,state,altTrip,"hold/"+key+"/bypass","travel",
              Math.max(1,Math.min(20,improvement)));
          });
          if(altAction){bypassYielded=true;yield altAction;}
        }
      }
    }
    // A certified stop that temporarily adds distance can open a new route.
    // Try it only on the actual boundary when no forward candidate succeeded, and retain visited stops.
    if(time!==world.time||!target||!vehicle.prefixOrders||yielded>0)return;
    for(const hold of uniqueBays(available.slice().sort((a,b)=>M.distance(state.at,a.at)-M.distance(state.at,b.at)),true,6)){
      budgetTick(world,2);
      if(budgetNow(world)>=deadline||yielded>=maxTotal)break;
      const key=keyOf(hold);
      if(visited.has(key)||tried.has(hold.at.join(","))||M.distance(state.at,hold.at)<.4)continue;
      const trip=start();
      world.drive(trip,hold.at,vehicle,"stagingDrive",state.cargo,true,hold.heading);
      if(!trip.valid)continue;
      trip.turn(hold.heading,"stagingDrive",turn90S);
      if(!fit(trip))continue;
      const action=this.action(agent,state,trip,"detour/"+key,"relocation",.05);
      if(action){yielded++;yield action}
    }
    if(yielded===0&&tried.size>0)this.poses.delete(vehicle);
  }
  agent(vehicle,orders,priority,yielding=false){
    const poseGoal=JSON.stringify(orders.filter(order=>order.status!=="delivered")
      .map(order=>[order.id,order.status==="waiting"?"reserved":order.status]));
    const memory=this.poses.get(vehicle);
    const visitedPoses=memory?.goal===poseGoal?memory.visited:new Set();
    return {id:vehicle.id,vehicle,orders,priority,yielding,poseGoal,visitedPoses,
      homebound:!this.world.nearbyDispatch&&(orders.length>0||vehicle.coordinationHomebound===true),
      goalKey:orders.map(order=>order.id).join("+"),
      state:{at:vehicle.at,heading:vehicle.heading,cargo:[...vehicle.cargo],
        status:new Map(orders.map(order=>[order,order.status==="waiting"?"reserved":order.status])),
        remaining:orders.filter(order=>order.status!=="delivered")}};
  }
  priorityDispatch(waiting,ready){
    const world=this.world;
    const lanes=new Map(), vehicleOptions=new Map();
    const free=ready.filter(v=>!v.prefixOrders&&!v.coordinationHomebound&&v.energy>27);
    if(!free.length)return null;
    for(const order of waiting){
      const key=JSON.stringify([order.pickupPortId,order.deliveryPortId]);
      if(!lanes.has(key))lanes.set(key,[]);
      lanes.get(key).push(order);
    }
    function options(inlet){
      if(!vehicleOptions.has(inlet)){
        const approach=M.portApproach(world.portMap.get(inlet));
        const byType=new Map();
        for(const vehicle of free){
          if(!byType.has(vehicle.type))byType.set(vehicle.type,[]);
          const travelS=M.distance(vehicle.at,approach)/D.transportProfiles[vehicle.type].emptyMps;
          byType.get(vehicle.type).push({vehicle,travelS});
        }
        for(const choices of byType.values()){
          choices.sort((a,b)=>a.travelS-b.travelS||a.vehicle.id.localeCompare(b.vehicle.id));
        }
        vehicleOptions.set(inlet,byType);
      }
      return vehicleOptions.get(inlet);
    }
    const candidates=[];
    for(const queue of lanes.values()){
      const inlet=queue[0].pickupPortId;
      for(const [type,choices] of options(inlet)){
        const order=queue.find(item=>choices.some(({vehicle})=>world.canCarry?world.canCarry(item,vehicle):item.eligibleTypes.includes(type)));
        if(!order)continue;
        const attempts=this.retries.get(order)??0;
        const permitted=world.canCarry?choices.filter(({vehicle})=>world.canCarry(order,vehicle)):choices;
        const {vehicle,travelS}=permitted[attempts%Math.min(permitted.length,12)];
        const tryBy=order.releaseAtS+Math.min(PRIORITY_WAIT_S,
          D.pickupLimitS-permitted[0].travelS-PICKUP_MARGIN_S);
        const due=world.time+M.EPS>=tryBy;
        const batch=world.cargoBatch(vehicle,inlet,order,queue);
        if(!due&&batch.length<2)continue;
        const etaWait=world.etaTracker?world.etaTracker.estimateWait(inlet,world.time+travelS,vehicle.id):0;
        candidates.push({order,vehicle,batch,tryBy,due,attempts,travelS,rankS:travelS+etaWait,
          lastAttempt:this.priorityRetries.get(order)??-Infinity});
      }
    }
    return candidates.sort((a,b)=>Number(b.due)-Number(a.due)||a.lastAttempt-b.lastAttempt||
      a.tryBy-b.tryBy||b.batch.length-a.batch.length||a.rankS-b.rankS||
      a.vehicle.id.localeCompare(b.vehicle.id))[0]??null;
  }
  selectAgents(ready,blockerIds=[],roundDeadline=Infinity){
    const ordinary=this.world.scenario.experimentalUrgentSlot===true?[]:null;
    const world=this.world;
    const sisr=world.scenario.faultSisr!==false;
    const waiting=[...world.pending.values()].flat().filter(o=>!(o.releaseAtS>world.time+M.EPS))
      .sort((a,b)=>(sisr?(Number(Boolean(b._faultReleased))-Number(Boolean(a._faultReleased))):0)||a.releaseAtS-b.releaseAtS);
    const edit=this.metrics.onlineDispatch?WarehouseCoordinationDispatch.propose(world,ready,waiting,this.onlineRetryAt,
      budgetNow(world)+this.budgetMs*.1,clockFor(world,this.budgetClock)):null;
    if(edit){
      this.onlineRetryAt.set(edit.order,world.time+9);
      ready=ready.filter(v=>v!==edit.vehicle&&v!==edit.donor);
    }
    const ongoing=ready.filter(v=>v.prefixOrders||v.coordinationHomebound===true);
    const activeMissions=world.robots.filter(v=>v.prefixOrders?.length).length;
    const onboardOngoing=ongoing.filter(v=>v.cargo.length>0);
    const otherOngoing=ongoing.filter(v=>v.cargo.length===0);
    const orderedOngoing=[...onboardOngoing,...otherOngoing];
    if(orderedOngoing.length)this.fairTurn%=orderedOngoing.length;
    const ongoingCap=onboardOngoing.length>=MAX_AGENTS-2?MAX_AGENTS-1:MAX_AGENTS-2;
    const active=[...orderedOngoing.slice(this.fairTurn),...orderedOngoing.slice(0,this.fairTurn)].slice(0,ongoingCap);
    if(orderedOngoing.length)this.fairTurn=(this.fairTurn+active.length)%orderedOngoing.length;
    const agents=active.map((vehicle,index)=>this.agent(vehicle,vehicle.prefixOrders??[],100-index));
    const dispatched=new Set();
    if(edit){
      const agent=this.agent(edit.vehicle,edit.orders,106);
      agent.dispatchEdit=edit;
      agents.unshift(agent);
      dispatched.add(edit.order);
    }
    const priority=this.metrics.batchPriority?this.priorityDispatch(waiting.filter(item=>!dispatched.has(item)),ready):null;
    if(priority){
      const {order,vehicle,batch,due,attempts}=priority;
      const agent=this.agent(vehicle,batch,105);
      agent.dispatchPriority=due?"deadline":"batch";
      agents.unshift(agent);
      this.retries.set(order,attempts+1);
      this.priorityRetries.set(order,world.time);
      for(const item of batch)dispatched.add(item);
      this.metrics[due?"deadlinePrioritySelections":"batchPrioritySelections"]++;
    }
    const blockers=blockerIds.map(id=>ready.find(vehicle=>vehicle.id===id))
      .filter(vehicle=>vehicle&&!agents.some(agent=>agent.vehicle===vehicle)&&
        (vehicle.prefixOrders||vehicle.energy>27)).slice(0,MAX_AGENTS-agents.length);
    for(const vehicle of blockers){
      const orders=vehicle.prefixOrders??[];
      agents.push(this.agent(vehicle,orders,96,!orders.length&&!vehicle.coordinationHomebound));
    }
    this.metrics.blockerAgents+=blockers.length;
    const urgentFault=sisr?waiting.filter(o=>o._faultReleased):[];
    const normalWaiting=sisr&&urgentFault.length?waiting.filter(o=>!o._faultReleased):waiting;
    const oldest=normalWaiting.slice(0,MAX_NEW_ORDERS-1);
    const later=normalWaiting.slice(oldest.length);
    const rotation=later.length?Math.floor(world.time/1.5)%later.length:0;
    const tail=[...later.slice(rotation),...later.slice(0,rotation)];
    const ranked=[...urgentFault,...(this.metrics.rounds%3===2?[...tail,...oldest]:[...oldest,...tail])];
    const wipFull=activeMissions>=18&&agents.length>0;
    const etaTracker=world.etaTracker;
    const selectedVehicles=new Set(agents.map(a=>a.vehicle));
    let freeIdleCount=world.robots.reduce((n,r)=>n+(
      !r.plan&&r.phase==="idle"&&!r.prefixOrders&&!r.coordinationHomebound&&
      !r.cargo.length&&!r.orderIds.length&&r.energy>27&&!selectedVehicles.has(r)&&
      (world.scenario.fault?.robotId!==r.id||world.fault?.phase==="done")
    ?1:0),0);
    for(const order of ranked){
      if(wipFull||agents.length>=MAX_AGENTS-1)break;
      if(dispatched.has(order))continue;
      const inlet=world.portMap.get(order.pickupPortId);
      const options=ready.filter(v=>!v.prefixOrders&&!v.coordinationHomebound&&v.energy>27&&
        (world.canCarry?world.canCarry(order,v):order.eligibleTypes.includes(v.type))&&!agents.some(agent=>agent.vehicle===v));
      options.sort((a,b)=>{
        const eta=v=>{
          const travel=M.distance(v.at,inlet.at)/D.transportProfiles[v.type].emptyMps;
          const wait=etaTracker?etaTracker.estimateWait(order.pickupPortId,world.time+travel,v.id):0;
          return travel+wait;
        };
        const repeat=v=>world.scenario.firstRound&&world.time<72&&world.metrics.dispatched.has(v.id)?12:0;
        return eta(a)+repeat(a)-eta(b)-repeat(b)||a.id.localeCompare(b.id);
      });
      if(!options.length)continue;
      const attempts=this.retries.get(order)??0;
      const vehicle=options[attempts%Math.min(12,options.length)];
      const availQueue=(world.pending.get(order.pickupPortId)??[]).filter(item=>!dispatched.has(item));
      const batch=world.cargoBatch(vehicle,order.pickupPortId,order,availQueue).filter(item=>!dispatched.has(item));
      if(batch.length===1&&typeof world.shouldHoldSingleton==="function"&&world.shouldHoldSingleton(order,freeIdleCount)){
        world.metrics.singletonHolds=(world.metrics.singletonHolds||0)+1;
        continue;
      }
      const hadRetry=ordinary!==null&&this.retries.has(order);
      this.retries.set(order,attempts+1);
      for(const item of batch)dispatched.add(item);
      const agent=this.agent(vehicle,batch,50+Math.min(45,world.time-order.releaseAtS));
      agents.push(agent);
      freeIdleCount=Math.max(0,freeIdleCount-1);
      if(ordinary)ordinary.push({agent,order,attempts,hadRetry});
    }
    if(ordinary)urgentSlotRescue(D,M,this,waiting,ready,agents,ordinary,roundDeadline);
    return agents;
  }
  continueGroup(selected,available,versionKey){
    if(!this.metrics.jointTreeLimit||!selected.length||selected.some(agent=>agent.dispatchEdit))return selected;
    const now=this.world.time;
    const ready=new Map(available.map(vehicle=>[vehicle.id,vehicle]));
    const suggestions=new Map(selected.map(agent=>[agent.id,agent]));
    const fairLeads=new Set(selected.slice(0,2).map(agent=>agent.id));
    const priority=selected.find(agent=>agent.dispatchPriority);
    for(const key of [...this.search.jointTrees.keys()].reverse()){
      const team=[];
      for(const [id,goalKey] of JSON.parse(key)){
        let agent=suggestions.get(id);
        const vehicle=this.world.byId.get(id);
        if(!agent&&ready.has(id)){
          const orders=vehicle.prefixOrders??[];
          agent=this.agent(vehicle,orders,96,!orders.length&&!vehicle.coordinationHomebound);
        }
        if(!agent&&vehicle?.plan){
          const projected=this.committedActions.get(vehicle);
          if(projected?.plan===vehicle.plan&&projected.endS===vehicle.plan.until&&projected.endS>now+M.EPS&&
            (!this.metrics.jointCommitAnchors||(projected.startS===vehicle.plan.start&&projected.trip===vehicle.plan.trip))){
            agent={...projected.agent,state:projected.action.state,readyAtS:projected.endS,
              activeActionKey:projected.action.activeActionKey,activeStartS:projected.startS,locked:true};
          }
        }
        if(!agent||agent.goalKey!==goalKey)break;
        team.push(agent);
      }
      if(selected.some(agent=>agent.urgentSlotRescue&&!team.includes(agent))||
        (priority&&!team.includes(priority))||this.search.jointGroupKey(team)!==key||!team.some(agent=>agent.locked)||
        !team.some(agent=>!agent.locked&&fairLeads.has(agent.id)))continue;
      if(this.search.canContinueJointGroup(team,now,versionKey,stateKey,this.metrics.jointAnchorGroupOverrides)){
        this.metrics.jointContinuedGroups++;
        return team;
      }
    }
    return selected;
  }
  occupied(at,heading,vehicle,t0,t1){
    return this.world.bookings.blocks([M.footprint(vehicle.type,at,heading)],[],t0,t1);
  }
  route(agent,path,includeTerminal,trace=false){
    const now=this.world.time, vehicle=agent.vehicle;
    if(agent.locked)return {entries:[],start:now};
    let at=vehicle.at, heading=vehicle.heading, cursor=now;
    const entries=[];
    const addHold=(t0,t1,kind)=>{
      const pieces=this.occupied(at,heading,vehicle,t0-now,t1-now);
      for(const entry of pieces)entries.push(trace?{...entry,conflictKind:kind}:entry);
    };
    for(const {action,startS,endS} of path.steps){
      if(startS>cursor+M.EPS)addHold(cursor,startS,"waiting");
      if(action.trip){
        for(const entry of action.entries){
          const shifted={...entry,t0:entry.t0+startS-now,t1:entry.t1+startS-now};
          if(trace){
            const event=action.trip.events.find(e=>e.t0===entry.t0&&e.t1===entry.t1);
            shifted.conflictKind=event&&M.distance(event.from,event.to)>M.EPS?"driving":"maneuverOrService";
          }
          entries.push(shifted);
        }
      }else addHold(startS,endS,"waiting");
      at=action.state.at;heading=action.state.heading;cursor=endS;
    }
    if(includeTerminal)addHold(cursor,Infinity,trace&&path.steps.some(({action})=>action.trip)?"afterActionHold":"stationaryHold");
    return {entries,start:now};
  }
  recordPeerConflict(left,right,a,b){
    const kinds=[a.conflictKind,b.conflictKind].sort().join("/");
    const counts=this.metrics.jointPeerConflictKinds;
    counts[kinds]=(counts[kinds]??0)+1;
    const samples=this.metrics.jointPeerConflictSamples;
    if(samples.length<16&&!samples.some(sample=>sample.kinds===kinds)){
      const describe=(route,entry)=>({
        id:route.id,kind:entry.conflictKind,fromS:route.start+entry.t0,
        untilS:Number.isFinite(entry.t1)?route.start+entry.t1:null,box:entry.box??null
      });
      const untilS=Math.min(left.start+a.t1,right.start+b.t1);
      samples.push({kinds,vehicles:[describe(left,a),describe(right,b)],
        overlapFromS:Math.max(left.start+a.t0,right.start+b.t0),
        overlapUntilS:Number.isFinite(untilS)?untilS:null});
    }
  }
  firstStep(path){
    return path.steps.find(step=>step.action.trip&&step.endS<=this.world.time+this.horizonS+M.EPS);
  }
  prefixRoute(agent,path){
    const now=this.world.time, {vehicle}=agent;
    if(agent.locked)return {id:agent.id,start:now,entries:[]};
    const step=this.firstStep(path);
    if(!step)return {id:agent.id,start:now,entries:this.occupied(vehicle.at,vehicle.heading,vehicle,0,Infinity)};
    const {action,startS}=step;
    const waiting=startS>now+M.EPS?this.occupied(vehicle.at,vehicle.heading,vehicle,now-startS,0):[];
    return {id:agent.id,start:startS,entries:[...waiting,...action.entries,...action.parking]};
  }
  /** @param {object & Record<string,any>} plan
   * @param {{world:WarehouseInstance, now:number, byId:Map<string,any>, released:Set<any>, still?:()=>boolean}} context */
  review04NativeValidateForecast(plan,{world,now,byId,released,still},traceRejection){
    const routes=[];
    for(const path of plan.paths){
      if(still&&!still())return false;
      routes.push({id:path.id,...this.route(byId.get(path.id),path,true,Boolean(traceRejection))});
    }
    for(let index=0;index<routes.length;index++){
      if(still&&!still())return false;
      const {entries,id}=routes[index];
      if(world.bookings.overlappingOwners(entries,now,id,released).size){
        traceRejection?.("jointRootPendingForecastLiveConflict");
        return false;
      }
      const route=routes[index];
      let stationary;
      const peer=routes.slice(0,index).find(other=>conflicts(route,other,traceRejection?(a,b)=>{
        this.recordPeerConflict(route,other,a,b);
        stationary=b.conflictKind==="stationaryHold"||b.conflictKind==="afterActionHold";
      }:undefined));
      if(peer){
        traceRejection?.("jointRootPendingForecastPeerConflict",stationary?[peer.id,id]:[id,peer.id]);
        return false;
      }
    }
    // The forecast may depart a bay again within the lookahead, but the
    // submitted first prefix has to keep that bay reserved indefinitely.
    const prefixes=[];
    for(const path of plan.paths){
      if(still&&!still())return false;
      prefixes.push(this.prefixRoute(byId.get(path.id),path));
    }
    return prefixes.every((route,index)=>{
      if(still&&!still())return false;
      if(world.bookings.overlappingOwners(route.entries,route.start,route.id,released).size){
        traceRejection?.("jointRootPendingCommitLiveConflict");
        return false;
      }
      const peer=prefixes.slice(0,index).find(other=>conflicts(route,other));
      if(peer){
        traceRejection?.("jointRootPendingCommitPeerConflict",[route.id,peer.id]);
        return false;
      }
      return true;
    });
  }
  schedule(){
    return withClockFor(this.world,this.budgetClock,()=>{
    const world=this.world, now=world.time;
    if(world.scenario.lateRecovery04===true&&!this[KEY_04]){
      const mod04=globalThis.WarehouseCoordination04||
        (typeof require==="function"?require("./coordination-04.js"):null);
      mod04?.bind(this,{finalDueFor:o=>(o.parcel??o).releaseAtS+300});
    }
    const use2B=world.scenario.eta2b===true&&world.scenario.lateRecovery04!==false&&world.coordinationVariant==="combined";
    if(use2B&&!this[KEY_ETA2B]){
      const mod2b=globalThis.WarehouseCoordinationEta2b||
        (typeof require==="function"?require("./coordination-eta2b.js"):null);
      mod2b?.bind(this,{World:globalThis.WarehouseSimulation.World,Controller,M,D,
        deadlineFor:o=>(o.parcel??o).releaseAtS+300,
        approvedEarlyOutPoints:({dueS,outS})=>dueS-outS});
    }
    const ready=world.robots.filter(v=>!v.plan&&["idle","awaitingPrefix"].includes(v.phase)&&
      (world.scenario.fault?.robotId!==v.id||world.fault?.phase==="done"));
    const needCharge=ready.filter(v=>v.energy<=27&&v.nextPlan<=now&&!v.prefixOrders);
    if(needCharge.length>=2&&world.scenario.calendarExactCharge!==false&&typeof world.planBatchCharging==="function"){
      const chargePlan=world.planBatchCharging(needCharge);
      needCharge.sort((a,b)=>(chargePlan.get(a.id)?.start??Infinity)-(chargePlan.get(b.id)?.start??Infinity)||
        a.energy-b.energy||a.id.localeCompare(b.id));
      for(const v of needCharge){
        v.nextPlan=now+3;
        world.charge(v,chargePlan.get(v.id)?.dock??null);
      }
    }else{
      for(const v of needCharge){
        v.nextPlan=now+3;
        world.charge(v);
      }
    }
    const runPreContinue=dl=>{
      if(this.holds&&this.selectAgents===Controller.prototype.selectAgents&&
        this.continueGroup===Controller.prototype.continueGroup&&
        world.scenario.rollingInTransit!==false&&budgetNow(world)<dl-5){
        this.preContinueInTransit(dl-5);
      }
    };
    const available=ready.filter(v=>!v.plan);
    if(!available.length||(!available.some(v=>v.prefixOrders||v.coordinationHomebound)&&
      ![...world.pending.values()].some(queue=>queue.some(o=>!(o.releaseAtS>now+M.EPS))))){
      runPreContinue(budgetNow(world)+this.budgetMs);
      return;
    }
    if(!this.holds)this.holds=WarehouseCoordinationParking.init(world);
    const wallStarted=wallNow(world);
    const started=budgetNow(world), deadlineMs=started+this.budgetMs;
    const versionKey=world.fault?.phase??"normal";
    const agents=this.continueGroup(this.selectAgents(available,[],deadlineMs),available,versionKey);
    if(!agents.length){
      runPreContinue(deadlineMs);
      return;
    }
    const searchDeadline=deadlineMs-Math.min(65,this.budgetMs*.35);
    const generationDeadline=started+(searchDeadline-started)*.48;
    const rootSafeCache=new Map();
    // Lazy blocker probing: only probe when a priority agent fails to get a clear root candidate.
    if(agents.length<MAX_AGENTS&&budgetNow(world)<generationDeadline){
      const lead=agents.find(agent=>!agent.locked&&(agent.vehicle.prefixOrders||agent.vehicle.coordinationHomebound))
        ??agents.find(agent=>!agent.locked&&agent.orders.length);
      if(lead){
        const leadCap=Math.min(generationDeadline,budgetNow(world)+Math.max(12,(generationDeadline-started)/Math.max(1,agents.length)));
        const leadSafe=[...this.candidates(lead,lead.state,now,leadCap,[])];
        rootSafeCache.set(lead.id,leadSafe);
        const leadClear=leadSafe.some(action=>action.kind!=="relocation"&&
          world.bookings.earliest([...action.entries,...action.parking],now,lead.id,this.horizonS-action.durationS)!==null);
        if(!leadClear&&budgetNow(world)<generationDeadline){
          const blockerIds=this.probeBlockers(available,Math.min(generationDeadline,budgetNow(world)+this.budgetMs*.10),lead);
          const blockers=blockerIds.map(id=>available.find(vehicle=>vehicle.id===id))
            .filter(vehicle=>vehicle&&!agents.some(agent=>agent.vehicle===vehicle)&&
              (vehicle.prefixOrders||vehicle.energy>27)).slice(0,MAX_AGENTS-agents.length);
          for(const vehicle of blockers){
            const orders=vehicle.prefixOrders??[];
            agents.push(this.agent(vehicle,orders,96,!orders.length&&!vehicle.coordinationHomebound));
          }
          this.metrics.blockerAgents+=blockers.length;
        }
      }
    }
    const byId=new Map(agents.map(agent=>[agent.id,agent]));
    const movable=agents.filter(agent=>!agent.locked);
    const released=new Set(movable.flatMap(agent=>agent.vehicle.hold));
    const excluded=movable.map(agent=>agent.id);
    const knownBlocker=this.knownBlocker?.(now,released);
    const aligned04=this[KEY_04];
    /** @type {{advance:Function,finish:Function}|undefined} */
    let round04;
    let current04=true, proposed04;
    const books04=world.bookings;
    const openNote04=ctx=>{
      if(!aligned04||takeSendTrial?.action||!ctx.stockBest?.paths?.length||ctx.now()>=searchDeadline)return;
      if(round04===undefined)round04=aligned04.open({controller:this,agents,nowS:now,versionKey,searchDeadline,
        sameSnapshot:()=>current04&&world.time===now&&world.bookings===books04})??null;
      round04?.advance(ctx);
    };
    const optionCache=new Map();
    const safeTakeSend=world.scenario.coordinationSafeTakeSend===true;
    /** @type {{agent:any,stock:any[],action:any}|null} */
    let takeSendTrial=null;
    const options=(agent,state,time,limit,allowTakeSend=true)=>{
      const key=[agent.id,keyOf(state),state.remaining.map(order=>state.status.get(order)).join(","),time].join("|");
      if(optionCache.has(key))return optionCache.get(key);
      let safe;
      if(time===now&&state===agent.state&&rootSafeCache.has(agent.id)){
        safe=rootSafeCache.get(agent.id);
        rootSafeCache.delete(agent.id);
      }else{
        safe=[...this.candidates(agent,state,time,limit,[])];
      }
      let candidates=safe;
      // Native route and hold checks already exclude this vehicle.
      // Retrying with only its own ID cannot add a distinct candidate.
      const excludesPeer=excluded.length>1||(excluded.length===1&&excluded[0]!==agent.id);
      if(time===now&&safe.length<2&&(excludesPeer||world.coordinationPathExclusions?.length)&&budgetNow(world)<limit){
        world.coordinationPathExclusions=excluded;
        try{
          const distinct=[...this.candidates(agent,state,time,limit,excluded)].filter(action=>
            !safe.some(other=>action.id===other.id&&action.actions.length===other.actions.length&&
              action.actions.every((event,index)=>M.same(event.to,other.actions[index].to)&&
                event.heading===other.actions[index].heading&&Math.abs(event.t1-other.actions[index].t1)<M.EPS)));
          if(distinct.length)candidates=[...safe,...distinct];
        }finally{world.coordinationPathExclusions=null;}
      }
      // A single optional probe after preserving the original IN candidates.
      if(safeTakeSend&&allowTakeSend&&!takeSendTrial&&state===agent.state&&time===now&&limit-budgetNow(world)>=5){
        const pickup=state.remaining.find(order=>state.status.get(order)==="reserved");
        const delivery=state.remaining.find(order=>state.status.get(order)==="onboard");
        if(preferUnload(D,M,world,state,agent,pickup,delivery)){
          takeSendTrial={agent,stock:candidates,action:null};
          const proposed=certifiedUnload(D,M,this,agent,state,now,limit,pickup,delivery);
          if(proposed){
            takeSendTrial.action=proposed.action;
            takeSendStarts.set(proposed.action.trip,proposed.start);
            candidates=[...candidates,proposed.action];
          }
        }
      }
      if(budgetNow(world)<limit||candidates.length)optionCache.set(key,candidates);
      this.metrics.candidatePrefixes+=candidates.length;
      const observer=/** @type {this & {review04ObserveOriginalRootOptions?:(entry:object)=>void}} */(this);
      if(time===now&&state===agent.state&&typeof observer.review04ObserveOriginalRootOptions==="function")
        observer.review04ObserveOriginalRootOptions({agent,state,timeS:time,limitMs:limit,options:Object.freeze(candidates.slice())});
      return candidates;
    };
    const eta2b=use2B?this[KEY_ETA2B]?.(
      {controller:this,available,agents,byId,started,searchDeadline,deadlineMs,clock:()=>budgetNow(world)}):null;
    this.metrics.rounds++;
    const previousForRecovery=this.search.previous;
    let result;
    try{
      const perAgentShare=Math.max(10,(generationDeadline-started)/Math.max(1,movable.length));
      for(const agent of movable){
        if(budgetNow(world)>=generationDeadline)break;
        options(agent,agent.state,now,Math.min(generationDeadline,budgetNow(world)+perAgentShare));
      }
      result=this.search.plan({nowS:now,horizonS:this.lookaheadS,deadlineMs:searchDeadline,agents,
        eta2bAdvance:eta2b?.step,
        aligned04Advance:aligned04?openNote04:undefined,
        candidates:(agent,state,time)=>options(agent,state,time,searchDeadline),
        guidanceCandidates:(agent,state,time,meta)=>agent.locked?[]:options(agent,state,time,meta?.deadlineMs??searchDeadline),
        wait:(agent,state,time,durationS)=>({id:"wait",kind:"wait",state,durationS,progress:0}),
        stateKey,
        reuseAction:(agent,state,time,old)=>{
          if(!old.trip||takeSendStarts.has(old.trip)||time+old.durationS>now+this.lookaheadS+M.EPS||
            (old.kind==="yield"&&!agent.yielding)||
            (old.kind==="relocation"&&time!==now)||
            (time===now&&old.kind!=="service"&&agent.visitedPoses.has(old.trip.point.join(","))))return null;
          // The origin, cargo and outstanding work match the cached transition.
          // Rebuild its successor and revalidate all current reservations.
          return this.action(agent,state,old.trip,old.id,old.kind,old.progress);
        },
        versionKey,
        lowerBound:(agent,state)=>this.lowerBound(agent,state),
        scorePlan:plan=>{
          const stock=WarehouseCoordinationScore.scorePlan(plan,this.lookaheadS);
          return this.stableStraight?[...stock,this.stableStraight.tie(plan)]:stock;
        },
        terminal:(agent,state)=>agent.locked||(!this.target(state,agent)&&(!agent.yielding||state.yielded===true)),
        blockers:(agent,action,time)=>{
          const entries=action.entries??this.occupied(action.state.at,action.state.heading,agent.vehicle,0,action.durationS);
          const terminal=action.parking??[];
          return world.bookings.overlappingOwners([...entries,...terminal],time,agent.id);
        },
        validate:(agent,action,time,path,view)=>{
          const certifiedStart=takeSendStarts.get(action.trip);
          if(certifiedStart!==undefined&&time>certifiedStart+M.EPS)return false;
          if(knownBlocker?.reuse(agent,action,time,path))return false;
          const trial={...path,steps:[...path.steps,{action,startS:time,endS:time+action.durationS}]};
          const route=this.route(agent,trial,false);
          const owners=world.bookings.overlappingOwners(route.entries,now,agent.id,released);
          if(owners.size){knownBlocker?.remember(agent,action,time,path,owners);return false;}
          return view.paths.every(other=>other.id===agent.id||
            !conflicts(route,this.route(byId.get(other.id),other,false)));
        },
        validatePlan:(plan,traceRejection)=>this.review04NativeValidateForecast(plan,{world,now,byId,released},traceRejection)
      });
    }finally{
      try{proposed04=round04?.finish(result);}finally{current04=false;}
      this.metrics.searchMs+=wallNow(world)-wallStarted;
    }
    eta2b?.seal(result);
    const wallValidationStarted=wallNow(world);
    if(movable.length<agents.length&&result?.stats.jointRootMatches)this.metrics.jointInFlightRootMatches++;
    if(result?.stats)for(const [key,value] of Object.entries(result.stats)){
      if(key==="jointRetainedNodes")this.metrics.jointTreePeakNodes=Math.max(this.metrics.jointTreePeakNodes,value);
      if(typeof value==="number")this.metrics.search[key]=(this.metrics.search[key]??0)+value;
    }
    const accepted=[];
    let roundBudgetRejected=false;
    const onReject=reason=>{
      if(reason==="budget")roundBudgetRejected=true;
      this.metrics.validationFailures++;
      this.metrics.rejections[reason]=(this.metrics.rejections[reason]??0)+1;
    };
    const prepareStock04=()=>{
      for(const path of result?.paths??[]){
        const agent=byId.get(path.id), step=this.firstStep(path);
        if(!step)continue;
        const {vehicle,orders}=agent, {action:{trip},startS:start}=step;
        const prepared=world.prepareDeliveryPrefix(vehicle,trip,trip.events.length,orders,
          {exactStart:start,joint:true,horizonS:this.horizonS,deadlineMs,onReject,dispatchEdit:agent.dispatchEdit,[Symbol.for("copatrol.15a.current-route-fence.v2")]:agent.dispatchEdit?undefined:"native-group"});
        if(prepared)accepted.push({agent,prepared,action:step.action});
      }
    };
    const attemptedUnload=Boolean(takeSendTrial?.action&&result?.paths?.some(path=>
      path.id===takeSendTrial.agent.id&&this.firstStep(path)?.action?.trip===takeSendTrial.action.trip));
    let firstCommit=null;
    const recordCommit=()=>{firstCommit??=wallNow(world)-wallStarted};
    let committed=[];
    if(!takeSendTrial?.action&&!proposed04&&eta2b?.ready())prepareStock04();
    const eta2bCommitted=!(takeSendTrial?.action||proposed04)&&eta2b?.publish({result,accepted});
    if(eta2bCommitted){
      recordCommit();
      this.metrics.validationMs+=wallNow(world)-wallValidationStarted;
      const wallElapsed2b=wallNow(world)-wallStarted;
      this.metrics.roundMs.push(wallElapsed2b);
      this.metrics.firstCommitMs.push(firstCommit);
      if(budgetNow(world)-started>=this.budgetMs||roundBudgetRejected||(result?.stats?.timedOut&&!result?.stats?.complete))this.metrics.timeouts++;
      return;
    }
    if(accepted.length){
      // The quote may have been vetoed by a *new* lock, task or reservation.
      // Rebuild the stock proof under the current state and original deadline.
      accepted.length=0;
    }
    const optionalCommitDeadline04=Math.min(deadlineMs,searchDeadline+Math.min(12,(deadlineMs-searchDeadline)*.25));
    if(proposed04&&!takeSendTrial?.action&&budgetNow(world)<optionalCommitDeadline04){
      const trial04=aligned04.prepare(proposed04,{result,deadlineMs:optionalCommitDeadline04,byId,released});
      if(trial04){
        const changed04=this.commit(trial04.prepared,optionalCommitDeadline04,recordCommit,{allOrNone:true,still:trial04.still});
        if(changed04.length){
          result=trial04.result;
          committed=changed04;
          aligned04.published(trial04,changed04);
        }else aligned04.declined(proposed04,"native-strict-commit-rejected");
      }
    }
    if(!committed.length){prepareStock04();committed=accepted.length?this.commit(accepted,deadlineMs,recordCommit):[];}
    if(committed.length){
      const paths=result.paths.filter(path=>committed.some(({agent})=>agent.id===path.id));
      this.search.remember({...result,paths},versionKey);
    }
    const missedUnload=attemptedUnload&&!committed.some(({agent})=>agent===takeSendTrial.agent)&&
      !takeSendTrial.agent.vehicle.plan;
    if(missedUnload&&committed.length&&budgetNow(world)<deadlineMs){
      // Keep the peer bookings just committed; check the stock alternatives
      // against the actual, current table. Never publish the refused OUT plan.
      const stockOptions=()=>takeSendTrial.stock;
      const recovered=this.safeFallback([takeSendTrial.agent],stockOptions,deadlineMs,onReject,recordCommit);
      if(recovered.length)committed=[...committed,...recovered];
    }
    if(!committed.length&&budgetNow(world)<deadlineMs){
      const fallbackOptions=safeTakeSend?(agent,state,time,limit)=>
        takeSendTrial?.action&&agent===takeSendTrial.agent?takeSendTrial.stock:options(agent,state,time,limit,false):options;
      committed=this.safeFallback(movable,fallbackOptions,deadlineMs,onReject,recordCommit);
    }
    if(!committed.length&&budgetNow(world)<deadlineMs){
      committed=this.recoverFutureParking(movable,previousForRecovery,versionKey,agent=>optionCache.get([agent.id,keyOf(agent.state),agent.state.remaining.map(order=>agent.state.status.get(order)).join(","),now].join("|")),deadlineMs,recordCommit);
    }
    if(committed.length&&this.metrics.jointTreeLimit)this.metrics.jointCommitGroups++;
    if(committed.length&&this.metrics.jointCommitAnchors){
      const execution=committed.map(({agent})=>{
        const {id,action,startS,endS}=this.committedActions.get(agent.vehicle);
        return {id,action,startS,endS};
      });
      const recorded=this.search.recordCommittedGroup({
        agents,nowS:now,endS:now+this.lookaheadS,versionKey,stateKey,committed:execution
      });
      if(recorded){
        this.metrics.jointCommitGroupsRecorded++;
        this.metrics.jointCommitCheckpointsMerged+=recorded.merged;
        this.metrics.jointTreePeakNodes=Math.max(this.metrics.jointTreePeakNodes,recorded.nodes);
      }
    }
    if(this.selectAgents===Controller.prototype.selectAgents&&
      this.continueGroup===Controller.prototype.continueGroup&&
      budgetNow(world)<deadlineMs-5){
      this.commitSurplus(deadlineMs-5,committed.length,optionCache,recordCommit);
      if(world.scenario.rollingInTransit!==false&&budgetNow(world)<deadlineMs-5){
        this.preContinueInTransit(deadlineMs-5);
      }
    }
    aligned04?.afterCommit({committed,deadlineMs});
    this.metrics.validationMs+=wallNow(world)-wallValidationStarted;
    const wallElapsed=wallNow(world)-wallStarted;
    this.metrics.roundMs.push(wallElapsed);
    if(firstCommit!==null)this.metrics.firstCommitMs.push(firstCommit);
    if(budgetNow(world)-started>=this.budgetMs||roundBudgetRejected||(result?.stats?.timedOut&&!result?.stats?.complete))this.metrics.timeouts++;
    });
  }
  preContinueInTransit(deadlineMs){
    const world=this.world, now=world.time;
    if(world.scenario.rollingInTransit===false||!this.holds||budgetNow(world)>=deadlineMs-2)return 0;
    const moving=world.robots.filter(v=>v.plan&&v.plan.deliveryPrefix&&!v.queuedPlan&&
      v.prefixOrders?.length>0&&v.phase!=="fault"&&v.plan.until>now+0.6&&
      (world.scenario.fault?.robotId!==v.id||world.fault?.phase==="done"));
    if(!moving.length)return 0;
    const earliestRelease=v=>{
      let min=Infinity;
      for(const o of v.prefixOrders){
        if(o.status!=="delivered"&&Number.isFinite(o.releaseAtS)&&o.releaseAtS<min)min=o.releaseAtS;
      }
      return min;
    };
    moving.sort((a,b)=>Number(b.cargo.length>0)-Number(a.cargo.length>0)||earliestRelease(a)-earliestRelease(b)||
      a.plan.until-b.plan.until||a.id.localeCompare(b.id));
    let committed=0, inspected=0;
    for(const v of moving){
      if(committed>=6||inspected>=10||budgetNow(world)>=deadlineMs-2)break;
      const plan=v.plan, events=plan.trip.events, committedTo=plan.committedTo??events.length;
      if(plan.index>=committedTo)continue;
      const finalAt=events[committedTo-1].to;
      let tailStart=committedTo;
      for(let k=committedTo-1;k>=plan.index+1;k--){
        if(events[k].done||events[k].resources.length)break;
        tailStart=k;
      }
      const postService=tailStart>plan.index+1;
      const branches=[];
      for(let idx=tailStart;idx<committedTo;idx++){
        const prev=events[idx-1];
        if(!prev||prev.t1-prev.t0<=1e-5)continue;
        const t=plan.start+prev.t1;
        if(t<now+0.6)continue;
        if(t>now+10.0)break;
        if(M.same(prev.to,finalAt))continue;
        const body=M.footprint(v.type,prev.to,prev.heading);
        if(M.narrowAreas.some(area=>M.intersects(body,area.box)))continue;
        branches.push({branchIdx:idx,branchTime:t,isSplice:true,postService:postService&&idx===tailStart});
        break;
      }
      if(plan.until>=now+0.6&&plan.until<=now+5.0&&events[committedTo-1].t1-events[committedTo-1].t0>1e-5){
        branches.push({branchIdx:committedTo,branchTime:plan.until,isSplice:false,postService:false});
      }
      if(!branches.length)continue;
      inspected++;
      let doneForVehicle=false;
      for(const branch of branches){
        if(doneForVehicle||budgetNow(world)>=deadlineMs-2)break;
        const {branchIdx,branchTime,isSplice}=branch;
        const prev=events[branchIdx-1];
        const branchAt=prev.to, branchHeading=prev.heading;
        const branchCargo=[...v.cargo];
        const branchStatus=new Map(v.prefixOrders.map(o=>[o,o.status==="waiting"?"reserved":o.status]));
        for(let i=plan.index;i<branchIdx;i++){
          const d=events[i].done;
          if(!d)continue;
          if(d.kind==="pickup"){
            if(!branchCargo.includes(d.order))branchCargo.push(d.order);
            branchStatus.set(d.order,"onboard");
          }else if(d.kind==="delivery"){
            const ci=branchCargo.indexOf(d.order);
            if(ci>=0)branchCargo.splice(ci,1);
            branchStatus.set(d.order,"delivered");
          }
        }
        const branchRemaining=v.prefixOrders.filter(o=>branchStatus.get(o)!=="delivered");
        if(!branchRemaining.length)break;
        const poseGoal=JSON.stringify(branchRemaining.map(o=>[o.id,branchStatus.get(o)]));
        const virtualState={at:branchAt,heading:branchHeading,cargo:branchCargo,status:branchStatus,remaining:branchRemaining,yielded:false};
        const virtualAgent={
          id:v.id,vehicle:v,orders:v.prefixOrders,priority:100,yielding:false,
          poseGoal,visitedPoses:new Set(),homebound:!world.nearbyDispatch,
          goalKey:v.prefixOrders.map(o=>o.id).join("+"),state:virtualState,
          inTransitContinue:true
        };
        const target=this.target(virtualState,virtualAgent);
        if(!target)break;
        const nearEnd=plan.until<=now+6.5;
        const allowTravel=!isSplice||branch.postService||nearEnd||
          (target.approach&&M.distance(branchAt,target.approach)/D.movementSpeed(v.type,branchCargo)>this.horizonS-4);
        const currentEndDist=allowTravel?M.staticRouteDistance(v.type,finalAt,target.approach):Infinity;
        const candDeadline=Math.min(deadlineMs-1,budgetNow(world)+14);
        const source=this.candidates(virtualAgent,virtualState,branchTime,candDeadline,[],null,!allowTravel);
        try{
          for(const action of source){
            budgetTick(world,2);
            if(budgetNow(world)>=deadlineMs-1)break;
            if(action.kind==="relocation"||action.kind==="yield")continue;
            if(isSplice&&action.kind!=="service"){
              if(M.same(action.trip.point,finalAt))continue;
              const nextEndDist=M.staticRouteDistance(v.type,action.trip.point,target.approach);
              const minGain=branch.postService?0.5:nearEnd?1.5:6.0;
              if(currentEndDist-nextEndDist<minGain)continue;
            }
            let exactStart=branchTime;
            if(!isSplice){
              const maxWait=Math.min(3.0,this.horizonS-action.durationS);
              if(maxWait<-M.EPS)continue;
              const found=world.bookings.earliest([...action.entries,...action.parking],branchTime,v.id,Math.max(0,maxWait));
              if(found===null||found>branchTime+3.0+M.EPS)continue;
              exactStart=found;
            }
            const prepared=world.prepareContinuationAt(v,branch,action.trip,action.trip.events.length,v.prefixOrders,{
              horizonS:this.horizonS,deadlineMs:deadlineMs-1,exactStart
            });
            if(prepared&&world.commitInTransitContinuation(v,prepared)){
              this.metrics.inTransitContinuations++;
              if(prepared.isSplice)this.metrics.inTransitSplices++;
              this.metrics.committedPrefixes++;
              this.metrics.continuations++;
              this.committedActions.delete(v);
              this.poses.set(v,{goal:poseGoal,visited:new Set([branchAt.join(",")])});
              v.coordinationHomebound=virtualAgent.homebound&&!M.same(prepared.prefix.point,v.home);
              committed++;
              doneForVehicle=true;
              break;
            }
          }
        }finally{source.return?.();}
      }
    }
    return committed;
  }
  commitSurplus(deadlineMs,stage1CommittedCount,optionCache,recordCommit){
    const world=this.world, now=world.time;
    const MAX_TOTAL_PER_TICK=14;
    let remainingSlots=MAX_TOTAL_PER_TICK-stage1CommittedCount;
    if(remainingSlots<=0||budgetNow(world)>=deadlineMs)return [];
    const surplusCommitted=[];
    const tryCommitAgent=(agent,waitCap=2.0)=>{
      const {vehicle,orders}=agent;
      if(vehicle.plan||budgetNow(world)>=deadlineMs-1)return false;
      const cacheKey=[agent.id,keyOf(agent.state),agent.state.remaining.map(order=>agent.state.status.get(order)).join(","),now].join("|");
      const cached=optionCache?.get(cacheKey);
      const candDeadline=Math.min(deadlineMs,budgetNow(world)+12);
      const source=cached??this.candidates(agent,agent.state,now,candDeadline,[]);
      try{
        for(const action of source){
          budgetTick(world,2);
          if(budgetNow(world)>=deadlineMs)break;
          if(action.kind==="relocation"||action.kind==="yield")continue;
          const maxWait=Math.min(waitCap,this.horizonS-action.durationS);
          if(maxWait<-M.EPS)continue;
          const start=world.bookings.earliest([...action.entries,...action.parking],now,vehicle.id,Math.max(0,maxWait));
          if(start===null||start>now+waitCap+M.EPS)continue;
          const prepared=world.prepareDeliveryPrefix(vehicle,action.trip,action.trip.events.length,orders,{
            exactStart:start,joint:true,horizonS:this.horizonS,deadlineMs,
            [Symbol.for("copatrol.15a.current-route-fence.v2")]:"native-group"
          });
          if(!prepared)continue;
          const done=this.commit([{agent,prepared,action}],deadlineMs+5,recordCommit);
          if(done.length){
            surplusCommitted.push(...done);
            return true;
          }
        }
      }finally{if(!cached)source.return?.();}
      return false;
    };
    // Phase 2A: remaining awaitingPrefix continuation (onboard deliveries first!) and homebound vehicles.
    const continuations=world.robots.filter(v=>!v.plan&&
      ((v.phase==="awaitingPrefix"&&v.prefixOrders?.length)||(v.phase==="idle"&&v.coordinationHomebound===true))&&
      (world.scenario.fault?.robotId!==v.id||world.fault?.phase==="done"));
    const earliestRelease=v=>{
      if(!v.prefixOrders?.length)return Infinity;
      let min=Infinity;
      for(const o of v.prefixOrders){
        if(o.status!=="delivered"&&Number.isFinite(o.releaseAtS)&&o.releaseAtS<min)min=o.releaseAtS;
      }
      return min;
    };
    continuations.sort((a,b)=>Number(b.cargo.length>0)-Number(a.cargo.length>0)||earliestRelease(a)-earliestRelease(b)||a.id.localeCompare(b.id));
    for(const v of continuations){
      if(remainingSlots<=0||budgetNow(world)>=deadlineMs-3)break;
      const agent=this.agent(v,v.prefixOrders??[],100);
      if(tryCommitAgent(agent,v.cargo.length>0?8.0:4.0))remainingSlots--;
    }
    if(remainingSlots<=0||budgetNow(world)>=deadlineMs-3)return surplusCommitted;
    // Phase 2B: bay-aware WIP backpressure — only launch surplus new idle dispatches while shared bays have headroom.
    let activeMissions=world.robots.filter(v=>v.prefixOrders?.length).length;
    const awaitingOnboard=continuations.filter(v=>!v.plan&&v.cargo.length>0).length;
    if(activeMissions>=14||awaitingOnboard>2)return surplusCommitted;
    const sisr=world.scenario.faultSisr!==false;
    const waiting=[...world.pending.values()].flat()
      .filter(o=>o.status==="waiting"&&o.carrier===null&&!(o.releaseAtS>now+M.EPS))
      .sort((a,b)=>(sisr?(Number(Boolean(b._faultReleased))-Number(Boolean(a._faultReleased))):0)||a.releaseAtS-b.releaseAtS||a.id.localeCompare(b.id));
    if(!waiting.length)return surplusCommitted;
    const idleVehicles=world.robots.filter(v=>!v.plan&&
      v.phase==="idle"&&!v.prefixOrders&&!v.coordinationHomebound&&
      !v.cargo.length&&!v.orderIds.length&&v.energy>27&&
      (world.scenario.fault?.robotId!==v.id||world.fault?.phase==="done"));
    if(!idleVehicles.length)return surplusCommitted;
    const usedVehicles=new Set();
    const assignedOrders=new Set();
    const repeatPenalty=v=>world.scenario.firstRound&&now<72&&world.metrics.dispatched.has(v.id)?12:0;
    const etaTracker=world.etaTracker;
    for(const order of waiting){
      if(remainingSlots<=0||activeMissions>=14||budgetNow(world)>=deadlineMs-3)break;
      if(assignedOrders.has(order)||order.status!=="waiting"||order.carrier!==null)continue;
      const inlet=world.portMap.get(order.pickupPortId);
      if(!inlet)continue;
      const approach=M.portApproach(inlet);
      const eligible=idleVehicles.filter(v=>!usedVehicles.has(v)&&!v.plan&&
        (world.canCarry?world.canCarry(order,v):order.eligibleTypes.includes(v.type)));
      if(!eligible.length)continue;
      eligible.sort((a,b)=>{
        const ea=M.distance(a.at,approach)/D.transportProfiles[a.type].emptyMps+repeatPenalty(a);
        const eb=M.distance(b.at,approach)/D.transportProfiles[b.type].emptyMps+repeatPenalty(b);
        return ea-eb||a.id.localeCompare(b.id);
      });
      const shortlist=eligible.slice(0,10).map(v=>{
        const travel=M.staticRouteDistance(v.type,v.at,approach)/D.transportProfiles[v.type].emptyMps;
        const wait=etaTracker?etaTracker.estimateWait(order.pickupPortId,now+travel,v.id):0;
        return {v,eta:travel+wait+repeatPenalty(v)};
      }).sort((a,b)=>a.eta-b.eta||a.v.id.localeCompare(b.v.id));
      const vehicle=shortlist[0].v;
      const availQueue=(world.pending.get(order.pickupPortId)??[])
        .filter(item=>!assignedOrders.has(item)&&item.status==="waiting"&&item.carrier===null&&!(item.releaseAtS>now+M.EPS));
      const batch=world.cargoBatch(vehicle,order.pickupPortId,order,availQueue)
        .filter(item=>!assignedOrders.has(item)&&item.status==="waiting"&&item.carrier===null&&!(item.releaseAtS>now+M.EPS));
      if(!batch.length)continue;
      const freeIdleCount=idleVehicles.length-usedVehicles.size;
      if(batch.length===1&&typeof world.shouldHoldSingleton==="function"&&world.shouldHoldSingleton(order,freeIdleCount)){
        world.metrics.singletonHolds=(world.metrics.singletonHolds||0)+1;
        continue;
      }
      const agent=this.agent(vehicle,batch,50+Math.min(45,now-order.releaseAtS));
      if(tryCommitAgent(agent)){
        usedVehicles.add(vehicle);
        for(const item of batch)assignedOrders.add(item);
        remainingSlots--;
        activeMissions++;
      }
    }
    return surplusCommitted;
  }
  // Last-chance recovery for one onboard order; normal search and commits run first.
  recoverFutureParking(agents,previous,versionKey,cachedRoot,deadlineMs,recordCommit){
    const world=this.world, now=world.time, table=world.bookings;
    if(world.scenario.coordinationFutureParkingRecovery===false||world.coordinationPathExclusions?.length||
      previous?.versionKey!==versionKey||budgetNow(world)>=deadlineMs)return [];
    for(const agent of agents){
      budgetTick(world,1);
      if(budgetNow(world)>=deadlineMs)return [];
      const {vehicle,state,orders}=agent, order=state.remaining[0];
      if(agent.locked||agent.yielding||agent.dispatchEdit||vehicle.plan||
        vehicle.phase!=="awaitingPrefix"||!vehicle.prefixOrders||
        state.remaining.length!==1||state.cargo.length!==1||state.cargo[0]!==order||
        vehicle.cargo.length!==1||vehicle.cargo[0]!==order||
        order.status!=="onboard"||order.carrier!==vehicle.id)continue;
      const target=this.target(state,agent);
      const hasOut=a=>a?.trip?.events.some(e=>e.done?.kind==="delivery"&&
        e.done.order===order&&e.done.port===order.deliveryPortId);
      if(target?.pickup||target?.port?.id!==order.deliveryPortId)continue;
      const path=previous.paths.find(p=>p.id===agent.id);
      const old=path?.steps.find(step=>step.startS>now+M.EPS&&hasOut(step.action)&&
        M.same(step.action.trip.events[0].from,vehicle.at)&&
        step.action.trip.events[0].fromHeading===vehicle.heading);
      if(!old)continue;
      const normal=cachedRoot(agent);
      if(!normal||normal.some(hasOut)||budgetNow(world)>=deadlineMs)continue;
      // Require one exact future row that intersects the old service route at its old departure.
      let blocker=null;
      for(const entry of old.action.entries??[]){
        budgetTick(world,1);
        if(budgetNow(world)>=deadlineMs)return [];
        if(!entry.box||!Number.isFinite(entry.t1))continue;
        for(const key of entry.keys){
          for(const row of table.cells.get(key)??[]){
            if(row.owner===vehicle.id||!row.box||row.t1!==Infinity||
              row.t0<=now+M.EPS||old.startS+entry.t1<=row.t0+M.EPS||
              !M.intersects(entry.box,row.box))continue;
            blocker=row;break;
          }
          if(blocker)break;
        }
        if(blocker)break;
      }
      if(!blocker)continue;
      // Only candidate geometry may omit this exact inactive future row.
      const side=Object.create(world);
      side.futureBlocker=blocker;side.pathMemo=new Map();side.footprintKeys=new WeakMap();
      side.directPairPathContexts=new Map();
      const fork=Object.assign(Object.create(this),{world:side,tripKeys:new WeakMap(),nextTripKey:this.nextTripKey});
      for(const action of fork.candidates(agent,state,now,deadlineMs,[],target,true)){
        budgetTick(world,2);
        if(budgetNow(world)>=deadlineMs)return [];
        if(!hasOut(action)||now+action.durationS>blocker.t0+M.EPS||
          !action.entries.some(e=>e.box&&M.intersects(e.box,blocker.box)))continue;
        const trip=action.trip, entries=[...action.entries,...action.parking];
        if(table.overlappingOwners(entries,now,vehicle.id).size)continue;
        const prepared=world.prepareDeliveryPrefix(vehicle,trip,trip.events.length,orders,
          {exactStart:now,joint:true,horizonS:this.horizonS,deadlineMs});
        if(!prepared||budgetNow(world)>=deadlineMs)return [];
        if(this.metrics.jointTreeLimit)this.nextTripKey=Math.max(this.nextTripKey,fork.nextTripKey);
        const committed=this.commit([{agent,prepared,action}],deadlineMs,recordCommit);
        if(committed.length)this.metrics.futureParkingRecovery=(this.metrics.futureParkingRecovery??0)+1;
        return committed;
      }
      return [];
    }
    return [];
  }
  probeBlockers(ready,deadline,leadAgent=null){
    const world=this.world;
    let vehicle, agent;
    if(leadAgent?.vehicle){
      vehicle=leadAgent.vehicle;
      agent=leadAgent;
    }else{
      const ongoing=ready.filter(v=>v.prefixOrders||v.coordinationHomebound);
      vehicle=leadAgent??ongoing[this.fairTurn%ongoing.length];
      if(!vehicle)return [];
      agent=this.agent(vehicle,vehicle.prefixOrders??[],100);
    }
    const readyIds=new Set(ready.map(other=>other.id));
    const exclusions=[...readyIds];
    const blockers=new Set();
    // Relax only ready vehicles' spatial footprints in this probe. The real
    // table still supplies the owners and validates every submitted movement.
    world.coordinationPathExclusions=exclusions;
    try{
      for(const action of this.candidates(agent,agent.state,world.time,deadline,exclusions)){
        if(action.kind==="relocation")continue;
        const entries=[...action.entries,...action.parking];
        if(world.bookings.earliest(entries,world.time,vehicle.id,this.horizonS-action.durationS)!==null)return [];
        const owners=world.bookings.overlappingOwners(entries,world.time,vehicle.id);
        for(const id of owners)if(readyIds.has(id))blockers.add(id);
        if(blockers.size>=2)break;
      }
    }finally{
      world.coordinationPathExclusions=null;
    }
    return [...blockers];
  }
  tryLegalChargeHold({agent,action,start,parkingCandidate},deadlineMs,onReject,recordCommit){
    const world=this.world, {vehicle,orders}=agent, {trip}=action;
    if(budgetNow(world)>=deadlineMs||world.coordinationPathExclusions?.length||!this.holds||
      orders.some(order=>order.status!=="delivered"&&(!Number.isFinite(order.releaseAtS)||
        world.time+this.horizonS+8>=order.releaseAtS+600||
        (order.status==="reserved"&&world.time+this.horizonS+8>=order.releaseAtS+D.pickupLimitS))))return [];
    const {dock,from}=parkingCandidate;
    // Keep every pickup/delivery already present in this prefix and only trim a
    // travel tail. Find one most recent pre-certified pose; never try another.
    let cut=0;
    for(let i=trip.events.length-2;i>=0;i--){
      budgetTick(world,1);
      const e=trip.events[i];
      if(trip.events[i+1].done||budgetNow(world)>=deadlineMs)break;
      if(e.resources.length||M.same(e.to,trip.point)||M.same(e.to,vehicle.at)||
        agent.visitedPoses.has(e.to.join(",")))continue;
      const hold=this.holds.some(h=>(!h.owner||h.owner===vehicle.id)&&h.heading===e.heading&&
        h.vehicleTypes.includes(vehicle.type)&&M.same(h.at,e.to));
      if(!hold)continue;
      const body=M.footprint(vehicle.type,e.to,e.heading);
      if(!M.boxesClear([body])||M.narrowAreas.some(area=>M.intersects(body,area.box)))continue;
      cut=i+1;break;
    }
    if(!cut||!M.proveStaticInbound(vehicle.type,from,dock.approach,deadlineMs))return [];
    const checked=world.prepareDeliveryPrefix(vehicle,trip,cut,orders,
      {horizonS:this.horizonS,deadlineMs,onReject});
    if(!checked||checked.booking.start>start+M.EPS||budgetNow(world)>=deadlineMs)return [];
    // Rebuild native action identity from the new endpoint. No forecast for
    // the longer action gets written into the reusable search group.
    const shorter=this.action(agent,agent.state,checked.prefix,
      action.id+"/charge-hold/"+cut,action.kind,action.progress);
    if(!shorter)return [];
    const committed=this.commit([{agent,prepared:checked,action:shorter}],deadlineMs,recordCommit);
    if(committed.length)this.metrics.fallbackPrefixes++;
    return committed;
  }
  safeFallback(agents,options,deadlineMs,onReject,recordCommit){
    const world=this.world, now=world.time;
    const possible=[];
    for(const agent of agents){
      budgetTick(world,2);
      if(budgetNow(world)>=deadlineMs)break;
      for(const action of options(agent,agent.state,now,deadlineMs)){
        const start=world.bookings.earliest([...action.entries,...action.parking],now,
          agent.id,this.horizonS-action.durationS);
        const certifiedStart=takeSendStarts.get(action.trip);
        if(start===null||(certifiedStart!==undefined&&start>certifiedStart+M.EPS))continue;
        const plan={nowS:now,paths:[{steps:[{action,startS:start}]}]};
        possible.push({agent,action,start,score:WarehouseCoordinationScore.scorePlan(plan,this.horizonS)});
      }
    }
    possible.sort((a,b)=>{
      const first=a.score.findIndex((value,index)=>Math.abs(value-b.score[index])>M.EPS);
      if(first>=0)return b.score[first]-a.score[first];
      return (b.agent.priority??0)-(a.agent.priority??0)||a.start-b.start;
    });
    let chargeRetry=null;
    const allCommitted=[];
    const committedAgents=new Set();
    const claimedOrders=new Set();
    for(const {agent,action,start:initialStart} of possible){
      budgetTick(world,2);
      if(budgetNow(world)>=deadlineMs)break;
      if(committedAgents.has(agent)||agent.vehicle.plan)continue;
      if(agent.orders.some(order=>claimedOrders.has(order)))continue;
      const start=allCommitted.length
        ?world.bookings.earliest([...action.entries,...action.parking],now,agent.id,this.horizonS-action.durationS)
        :initialStart;
      const certifiedStart=takeSendStarts.get(action.trip);
      if(start===null||(certifiedStart!==undefined&&start>certifiedStart+M.EPS))continue;
      const {trip}=action, {vehicle,orders}=agent;
      const chargeExplain=!chargeRetry&&!allCommitted.length&&world.scenario.legalChargeHold===true&&
        !agent.dispatchEdit&&!agent.dispatchPriority&&!agent.locked&&!agent.yielding&&
        vehicle.phase==="awaitingPrefix"&&vehicle.prefixOrders&&orders.length&&
        ["travel","service"].includes(action.kind)&&trip.events.length>=2?{docks:[]}:undefined;
      const prepared=world.prepareDeliveryPrefix(vehicle,trip,trip.events.length,orders,
        {horizonS:this.horizonS,deadlineMs,onReject,joint:true,exactStart:start,
          dispatchEdit:agent.dispatchEdit,chargeExplain,
          [Symbol.for("copatrol.15a.current-route-fence.v2")]:agent.dispatchEdit?undefined:"native-group"});
      if(!prepared){
        if(chargeExplain?.parkingCandidate)chargeRetry={agent,action,start,parkingCandidate:chargeExplain.parkingCandidate};
        continue;
      }
      const committed=this.commit([{agent,prepared,action}],deadlineMs,recordCommit);
      if(committed.length){
        committedAgents.add(agent);
        for(const order of orders)claimedOrders.add(order);
        allCommitted.push(...committed);
      }
    }
    if(allCommitted.length){
      this.metrics.fallbackPrefixes+=allCommitted.length;
      return allCommitted;
    }
    // All stock fallback alternatives have already had their usual chances.
    const retryClock=legalChargeRetryClock.get(this);
    if(chargeRetry&&retryClock!==now&&budgetNow(world)<deadlineMs){
      legalChargeRetryClock.set(this,now);
      return this.tryLegalChargeHold(chargeRetry,deadlineMs,onReject,recordCommit);
    }
    return [];
  }
  commit(candidates,deadlineMs,recordCommit,strict04){
    const world=this.world, now=world.time;
    // A failed final energy or custody check may invalidate another agent's use of its released hold.
    if(strict04){
      const allIds=new Set(candidates.map(r=>r.agent.vehicle.id)), changedOrders=new Set(), claimed=new Set();
      if(allIds.size!==candidates.length)return [];
      for(const {agent} of candidates){
        const edit=agent.dispatchEdit;
        if(edit?.donor&&allIds.has(edit.donor.id))return [];
        if(edit){if(changedOrders.has(edit.order))return [];changedOrders.add(edit.order);}
        for(const o of agent.orders||[]){if(claimed.has(o))return [];claimed.add(o);}
      }
    }
    let accepted=candidates;
    while(accepted.length&&budgetNow(world)<deadlineMs){
      budgetTick(world,1);
      const released=new Set(accepted.flatMap(({agent})=>agent.vehicle.hold));
      const routes=accepted.map(({agent,prepared:{booking}})=>{
        const {vehicle}=agent, {start,pathEntries,parking}=booking;
        const existing=start>now+M.EPS?this.occupied(vehicle.at,vehicle.heading,vehicle,now-start,0):[];
        return {start,entries:[...existing,...pathEntries,...parking]};
      });
      const feasible=accepted.filter(({agent},index)=>{
        const {entries,start}=routes[index];
        if(!accepted[index].prepared.current())return false;
        if(agent.dispatchEdit&&!WarehouseCoordinationDispatch.valid(world,agent.vehicle,agent.orders,agent.dispatchEdit))return false;
        return !world.bookings.overlappingOwners(entries,start,agent.id,released).size&&
          routes.every((other,otherIndex)=>index===otherIndex||!conflicts(routes[index],other));
      });
      if(feasible.length<accepted.length){if(strict04?.allOrNone)return [];accepted=feasible;continue}
      // Move any optional D* detour metric probe ahead of the first write.
      const detours04=new Set();
      if(strict04){
        for(const {agent,prepared} of accepted){
          budgetTick(world,1);
          if(budgetNow(world)>=deadlineMs)return [];
          if(agent.state.remaining.length>0&&!prepared.prefix.events.some(event=>event.done)){
            const goal=this.target(agent.state,agent), vehicle=agent.vehicle;
            if(goal&&M.staticRouteDistance(vehicle.type,prepared.prefix.point,goal.approach)>=
              M.staticRouteDistance(vehicle.type,agent.state.at,goal.approach)-.25)detours04.add(agent);
          }
        }
      }
      if(budgetNow(world)>=deadlineMs||(strict04&&!strict04.still()))break;
      for(const {agent,prepared} of accepted){
        world.bookings.endHolds(agent.vehicle.hold,prepared.booking.start);
      }
      this.metrics.committedPlans++;
      for(const {agent,prepared,action} of accepted){
        const {vehicle,orders}=agent;
        this.poses.set(vehicle,{goal:agent.poseGoal,visited:new Set([
          ...[...agent.visitedPoses].slice(-5),vehicle.at.join(",")
        ])});
        if(strict04){if(detours04.has(agent))this.metrics.detourPrefixes++;}
        else if(agent.state.remaining.length&&!prepared.prefix.events.some(event=>event.done)){
          const goal=this.target(agent.state,agent);
          if(goal&&M.staticRouteDistance(vehicle.type,prepared.prefix.point,goal.approach)>=
            M.staticRouteDistance(vehicle.type,agent.state.at,goal.approach)-.25)this.metrics.detourPrefixes++;
        }
        world.acceptDeliveryPrefix(vehicle,orders,prepared);
        this.stableStraight?.record(agent,action);
        recordCommit?.();
        if(action&&this.metrics.jointTreeLimit){
          const plan=vehicle.plan;
          const actual=this.metrics.jointCommitAnchors?{
            id:action.id,activeActionKey:action.activeActionKey,
            state:this.actionState(agent.state,plan.trip,action.kind)
          }:action;
          this.committedActions.set(vehicle,{agent,id:agent.id,action:actual,plan,trip:plan.trip,startS:plan.start,endS:plan.until});
        }
        this.metrics.committedPrefixes++;
        if(agent.dispatchEdit){
          this.metrics[agent.dispatchEdit.kind==="insert"?"insertedOrders":"reassignedOrders"]++;
          if(agent.dispatchEdit.kind==="insert")this.metrics.assignedOrders++;
        }
        if(prepared.mission)this.metrics.continuations++;
        else if(orders.length&&!agent.dispatchEdit){
          this.metrics.assignedOrders+=orders.length;
          if(agent.dispatchPriority){
            this.metrics.priorityCommittedBatches++;
            this.metrics.priorityCommittedOrders+=orders.length;
          }
        }
        else if(agent.yielding)this.metrics.yieldPrefixes++;
        vehicle.coordinationHomebound=agent.homebound&&!M.same(prepared.prefix.point,vehicle.home);
      }
      return accepted;
    }
    return [];
  }
}
globalThis.WarehouseCoordinationWorld={Controller};
globalThis.initWarehouseCoordinationWorld=initWarehouseCoordinationWorld;
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseCoordinationWorld;
}
initWarehouseCoordinationWorld();
