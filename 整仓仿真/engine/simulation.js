function initWarehouseSimulation(){
"use strict";
if(typeof module==="object"&&module.exports){
  require("./coordination.js");
  require("./coordination-parking.js");
  require("./coordination-score.js");
  require("./coordination-relay.js");
  require("./coordination-world.js");
}
const D=globalThis.WarehouseData, M=globalThis.WarehouseMotion;
const WAIT_TICK=1.5, METER_ENERGY=.085, SERVICE_ENERGY=.015, IDLE_ENERGY=.003, RESERVE=10;
const CHARGE_RATE=1.1, MAX_CHARGE_BOOKING_ATTEMPTS=6;
const waitingEnergy=(from,to)=>IDLE_ENERGY*Math.max(0,to-from);

// Re-time the stationary charging event and its suffix, not the geometry.
function extendCharging(trip,chargeIndex,extraS){
  if(extraS===0)return trip;
  const events=trip.events.map((e,i)=>i<chargeIndex?e:i===chargeIndex?{...e,t1:e.t1+extraS}:
    {...e,t0:e.t0+extraS,t1:e.t1+extraS});
  return Object.assign(Object.create(Object.getPrototypeOf(trip)),trip,{events,seconds:trip.seconds+extraS});
}

// Booking is read-only. A longer charge can move the slot again. Never
// commit a booking produced for a different interval or overrun the bound.
function planChargeWithWait(trip,chargeIndex,readyAtS,arrivalWithoutWait,reserve,find,within=()=>true,extraForWait=waitS=>waitingEnergy(0,waitS)/CHARGE_RATE){
  if(!trip.valid||!Number.isInteger(chargeIndex)||!trip.events[chargeIndex]||
     !Number.isFinite(readyAtS)||!Number.isFinite(arrivalWithoutWait)||arrivalWithoutWait<reserve)return {kind:"energy"};
  let waitS=0;
  for(let attempt=0;attempt<MAX_CHARGE_BOOKING_ATTEMPTS;attempt++){
    if(!within())return {kind:"budget"};
    const adjusted=extendCharging(trip,chargeIndex,extraForWait(waitS));
    const booking=find(adjusted);
    if(!within())return {kind:"budget"};
    if(!Number.isFinite(booking?.start)||booking.start<readyAtS)return {kind:"slot"};
    const nextWaitS=booking.start-readyAtS;
    if(arrivalWithoutWait-waitingEnergy(0,nextWaitS)<reserve)return {kind:"energy"};
    if(nextWaitS===waitS)return {kind:"booked",trip:adjusted,booking};
    waitS=nextWaitS;
  }
  return {kind:"slot"};
}
const LABELS={
  awaitingPrefix:"等待续段",idle:"待派单",stagingDrive:"驶向接单点",checkout:"上线检查",planned:"已接单待发车",pickupDrive:"前往投入口",pickup:"正在装货",
  deliveryDrive:"送往投出口",delivery:"正在卸货",returning:"返回待命位",
  chargeDrive:"前往充电位",charging:"充电中",fault:"故障停机",
  towDrive:"拖车前往故障点",coupling:"正在挂接",towing:"拖车运送中",
  towed:"正在被拖运",repair:"维修中",standby:"拖车待命",clearRepair:"离开维修工位"
};
const PORT_DIR={N:"north",E:"east",S:"south",W:"west"};
const adjustedBays={
  R02:[10.9,.88],R03:[13.2,.88],R05:[21.8,.88],R06:[24.2,.88],R07:[26.3,.88],
  R13:[33.1,3.92],R15:[36.9,3.92],R23:[55.65,13.57],
  R37:[32.32,28.46],R39:[32.32,31],
  R28:[16.4,33.74],R29:[19,33.74],R32:[22,33.74],R33:[24.7,33.74],
  R43:[55.7,33.05],R44:[53.95,33.3],R46:[46.7,32.75],R47:[46.7,34.02]
};
const rounded=n=>Math.round(n*10)/10;
const profile=v=>D.transportProfiles[v.type];
const pointOf=v=>[v.x,v.y];
// Old 5 consumes only complete candidates that native dispatch has already prepared.
// The default 300 s is a Windows simulation comparison limit, not a business SLA.
function old5LatePenalty(late){
  const d=Math.max(0,late);
  return Math.min(d,10)+2*Math.max(0,Math.min(d,15)-10)+3*Math.max(0,Math.min(d,60)-15)+
    5*Math.max(0,Math.min(d,120)-60)+8*Math.max(0,d-120)+10*Math.min(1,Math.max(0,(d-2)/3));
}
function old5Quote(plan,scope,limit,now){
  if(!plan?.trip?.valid||!Number.isFinite(plan.booking?.start)||plan.booking.start<now-M.EPS||
    plan.batch.length!==scope.size||new Set(plan.batch).size!==scope.size||
    plan.batch.some(o=>!scope.has(o)))return null;
  const loads=new Map(), outs=new Map();
  for(const e of plan.trip.events){
    const d=e.done; if(!d)continue;
    if(!scope.has(d.order)||!Number.isFinite(e.t1))return null;
    const table=d.kind==="pickup"?loads:d.kind==="delivery"?outs:null;
    if(!table||table.has(d.order)||d.port!==(d.kind==="pickup"?d.order.pickupPortId:d.order.deliveryPortId))return null;
    table.set(d.order,plan.booking.start+e.t1);
  }
  let penalty=0;
  for(const o of scope){
    const load=loads.get(o),out=outs.get(o);
    if(!Number.isFinite(o.releaseAtS)||!Number.isFinite(load)||!Number.isFinite(out)||load<o.releaseAtS-M.EPS||out<load-M.EPS)return null;
    penalty+=old5LatePenalty(out-o.releaseAtS-limit);
  }
  return {penalty,outs,loads};
}
function chooseOld5Prepared(world,v,original,planned,limit){
  if(planned.length<2||!Number.isFinite(limit)||limit<=0)return original;
  const scope=new Set(original.batch);
  if(!scope.size||scope.size>3||scope.size!==original.batch.length||
    [...scope].some(o=>o.status!=="waiting"||o.carrier!==null||o.leg!=null||o.parcel!=null||
      !world.pending.get(o.pickupPortId)?.includes(o)))return original;
  const a=old5Quote(original,scope,limit,world.time);
  if(!a||a.penalty<=M.EPS)return original;
  let best=original, lowest=a.penalty;
  for(const p of planned){
    if(p===original)continue;
    const b=old5Quote(p,scope,limit,world.time);
    if(!b||b.penalty>=lowest-M.EPS||[...scope].some(o=>
      b.loads.get(o)>o.releaseAtS+600+M.EPS&&b.loads.get(o)>a.loads.get(o)+M.EPS))continue;
    best=p; lowest=b.penalty;
  }
  if(best===original)return original;
  // Only recheck the single selected prepared route using the native reservation probe.
  // Do not replan, and do not accept a moved reservation.
  const booking=world.findBooking(v,best.trip,{searchSeconds:best.old5WaitLimit});
  return booking&&Math.abs(booking.start-best.booking.start)<=M.EPS?best:original;
}
function canCarry(order,vehicle){
  return order.eligibleTypes.includes(vehicle.type)&&
    (order.leg!==1||order.parcel.relay.feeder===vehicle.id)&&
    (order.leg!==2||order.parcel.relay.firstCarrier!==vehicle.id);
}
function holdsPortForVisit(actions,serviceIndex,port,approach){
  for(const step of [-1,1]){
    let reachedApproach=false;
    for(let i=serviceIndex;i>=0&&i<actions.length;i+=step){
      const action=actions[i];
      if(!action.resources.includes(port))return false;
      if(M.same(step<0?action.from:action.to,approach)){
        reachedApproach=true;
        break;
      }
    }
    if(!reachedApproach)return false;
  }
  return true;
}
function makeVehicle(data){
  const at=data.center||pointOf(data);
  return {...data,home:at,at,heading:data.heading,energy:100,plan:null,hold:[],orderIds:[],cargo:[],
    chargeCount:0,destination:null,lastDeliveryPort:null,phase:data.center?"standby":"idle",delivered:0,meters:0,nextPlan:0,history:[],distanceEvents:0};
}
const PICKUP_LIMIT_S=D.pickupLimitS;
function makeOrders(s){
  const cutoff=s.orderCutoffS??s.durationS;
  // The release cursor expects chronological order. Sorting this copy keeps
  // input order for ties and leaves the caller's frozen tape unchanged.
  if(s.orderRecords)return s.orderRecords.filter(order=>order.releaseAtS<=cutoff)
    .sort((a,b)=>a.releaseAtS-b.releaseAtS)
    .map(order=>({...order,status:"unreleased",carrier:null}));
  const warm=s.warmupS||0;
  const burst=s.burst||null;
  const mult=burst?D.arrivals.double11:1;
  const extra=burst?(burst.to-burst.from)*(mult-1):0;
  return D.makeOrders("normal",s.seed,warm+cutoff+extra,s.inputRate).map(o=>{
    let wall=o.releaseAtS-warm;
    if(burst&&wall>burst.from){
      const peakEnd=burst.from+(burst.to-burst.from)*mult;
      wall=wall<=peakEnd?burst.from+(wall-burst.from)/mult:wall-extra;
    }
    return {...o,releaseAtS:Math.max(0,wall),status:"unreleased",carrier:null};
  }).filter(order=>order.releaseAtS<=cutoff);
}
function rankSinglePendingPickupEta(candidates, world, priority, profiles, cargoFits, distance) {
  let sole = null;
  for (const items of world.pending.values()) {
    if (!items.length) continue;
    if (sole !== null || items.length !== 1) return candidates;
    sole = items[0];
  }
  if (!sole || sole.status !== "waiting" || sole.carrier !== null ||
      sole.leg != null || sole.parcel != null || sole.relay != null ||
      !Array.isArray(sole.eligibleTypes)) return candidates;
  const port = world.portMap.get(sole.pickupPortId);
  if (!port || !Array.isArray(port.at) || port.at.length !== 2 || !port.at.every(Number.isFinite)) {
    return candidates;
  }
  const groups = new Map();
  for (let slot = 0; slot < candidates.length; slot++) {
    const index = candidates[slot];
    const vehicle = world.robots[index];
    if (vehicle.phase !== "idle" || vehicle.plan || !(vehicle.nextPlan <= world.time) ||
        vehicle.cargo.length || vehicle.orderIds.length || !(vehicle.energy > 27) ||
        !sole.eligibleTypes.includes(vehicle.type) ||
        !Array.isArray(vehicle.at) || vehicle.at.length !== 2 || !vehicle.at.every(Number.isFinite)) continue;
    const profile = profiles[vehicle.type];
    if (!profile || !Number.isFinite(profile.emptyMps) ||
        profile.emptyMps <= 0 || !cargoFits(profile, [sole])) continue;
    const eta = distance(vehicle.at, port.at) / profile.emptyMps;
    if (!Number.isFinite(eta) || eta < 0) continue;
    const key = priority(vehicle);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ slot, index, eta });
  }
  let next = candidates;
  for (const entries of groups.values()) {
    if (entries.length < 2) continue;
    const ranked = entries.slice().sort((a, b) => a.eta - b.eta || a.slot - b.slot);
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].index === ranked[i].index) continue;
      if (next === candidates) next = candidates.slice();
      next[entries[i].slot] = ranked[i].index;
    }
  }
  return next;
}
// ETA same-OUT: leave the installed route, booking and service slots unchanged.
const ETA_SAME_OUT_TRIAL_MARGIN_S=1;
const ETA_SAME_OUT_CHECKED=new WeakSet();
function decideEtaSameOutAtBoundary(w,v,margin){
  const N=()=>null;
  if(!Number.isFinite(margin)||margin<0||w?.coordinationVariant!=='baseline'||w.relay||w.byId.get(v?.id)!==v)return N();
  const p=v.plan, events=p?.trip?.events, i=p?.index;
  if(!p?.trip?.deliveryMission||p.deliveryPrefix||!Array.isArray(events)||!Number.isInteger(i)||i<0)return N();
  const first=events[i], o0=first?.done?.order;
  if(!o0||first.done.kind!=='delivery'||events[i-1]?.done?.kind==='delivery'||
     Math.abs(w.time-(p.start+first.t0))>1e-7)return N();
  const slots=[];
  for(let j=i;j<events.length&&events[j].done?.kind==='delivery';j++){
    const e=events[j],o=e.done.order;
    if(slots.length>=3||!o||e.done.port!==first.done.port||o.deliveryPortId!==first.done.port||
       e.state!=='delivery'||e.fromHeading!==first.fromHeading||e.heading!==first.heading||
       ![...e.from,...e.to].every((x,k)=>x===first.from[k%2])||e.resources.length!==1||e.resources[0]!==first.done.port||
       (j>i&&Math.abs(e.t0-events[j-1].t1)>1e-7)||!Number.isFinite(e.t1)||e.t1<=e.t0||
       !Number.isFinite(o.dropoffS)||o.dropoffS!==o0.dropoffS||Math.abs((e.t1-e.t0)-o.dropoffS)>1e-7||
       !Number.isFinite(o.releaseAtS)||o.releaseAtS>w.time||o.status!=='onboard'||o.carrier!==v.id||o.leg||o.parcel)
      return N();
    slots.push(e);
  }
  if(slots.length<2||slots.length!==v.cargo.length||new Set(slots.map(e=>e.done.order)).size!==slots.length||
     !slots.every(e=>v.cargo.includes(e.done.order)))return N();
  // The GUI worker has a fixed scenario stop. Arbitrary World.advance()
  // checkpoints, including CLI segments, do not opt into this boundary.
  const fixedStop=w.scenario.etaSameOutRespectFixedStop===true?w.scenario.durationS:null;
  if(Number.isFinite(fixedStop)&&p.start+slots.at(-1).t1>fixedStop+M.EPS)return N();
  const orig=slots.map(e=>e.done.order);
  const late=(o,k)=>p.start+slots[k].t1-o.releaseAtS-300;
  const before=new Map(orig.map((o,k)=>[o,late(o,k)]));
  // Use the existing segmented simulation score for the same affected orders.
  // This does not change the +300 s trial line or the existing rescue rules.
  const originalPenalty=orig.reduce((sum,o)=>sum+old5LatePenalty(before.get(o)),0);
  if(!Number.isFinite(originalPenalty))return N();
  const permutations=xs=>xs.length<2?[xs]:xs.flatMap(o=>permutations(xs.filter(x=>x!==o)).map(t=>[o,...t]));
  const eligible=[];
  let minimumPenalty=Infinity;
  for(const seq of permutations(orig)){
    let rescues=0,tardy=0,worst=0,penalty=0;
    if(seq.some((o,k)=>{
      const d=late(o,k),previous=before.get(o);
      if(previous<=1e-7&&d>1e-7)return true; // do not create new overdue orders
      if(previous>1e-7&&d<=1e-7){if(d>-margin+1e-7)return true;rescues++}
      penalty+=old5LatePenalty(d);
      tardy+=Math.max(0,d);worst=Math.max(worst,d-previous);return false;
    })||!rescues||!Number.isFinite(penalty)||!(penalty<originalPenalty-1e-7))continue;
    eligible.push({seq,penalty,rescues,tardy,worst});
    minimumPenalty=Math.min(minimumPenalty,penalty);
  }
  // Compare ties to the global minimum, not to the prior candidate's score.
  // This avoids chaining several near ties into a non-tied higher penalty.
  let best=null;
  for(const row of eligible){
    if(row.penalty-minimumPenalty>1e-7)continue;
    const {rescues,tardy,worst}=row;
    if(!best||rescues>best.rescues||rescues===best.rescues&&
       (tardy<best.tardy-1e-7||Math.abs(tardy-best.tardy)<1e-7&&worst<best.worst-1e-7))
      best=row;
  }
  if(!best)return N();
  return {slots,orig,sequence:best.seq};
}
function applyEtaSameOutAtBoundary(w,v,margin){
  const s=decideEtaSameOutAtBoundary(w,v,margin);if(!s)return false;
  for(const [k,e] of s.slots.entries())e.done={...e.done,order:s.sequence[k]};
  return true;
}
function tryEtaSameOutAtService(w,v,plan,event){
  const s=w.scenario;
  if(s.etaSameOutDeadlineRescue===false||s.id!=="normal"||s.burst||s.fault||s.commitWindowS!=null||
     !w.nearbyDispatch||w.spatialVariant!=="dstar_lite"||![12,20,28].includes(s.inputRate??D.defaultInputRate)||
     w.coordinationVariant!=="baseline"||w.coordination||w.relay||v.plan!==plan||
     event?.done?.kind!=="delivery"||plan.trip.events[plan.index-1]?.done?.kind==="delivery"||
     Math.abs(w.time-(plan.start+event.t0))>M.EPS||ETA_SAME_OUT_CHECKED.has(event))return false;
  ETA_SAME_OUT_CHECKED.add(event);
  return applyEtaSameOutAtBoundary(w,v,ETA_SAME_OUT_TRIAL_MARGIN_S);
}
function applyNativeBooking(world,v,trip,label,booking){
    const {start,parking,pathEntries}=booking;
    for(const record of v.hold)record.t1=start;
    v.hold=world.bookings.add(parking,start,v.id);
    world.bookings.add(pathEntries,start,v.id);
    v.plan={trip,start,until:start+trip.seconds,index:0,label};
    v.destination=label;
    return start;
}
class World{
  constructor(scenario){
    // Official Task 10 policy: native burst mode only; explicit opt-out remains supported.
    // Keep ordinary and combined scenarios byte-for-byte unchanged.
    if(scenario.burst&&(scenario.coordinationVariant??"baseline")==="baseline"&&scenario.commitWindowS==null){
      scenario={...scenario,burstFirstLoad600:scenario.burstFirstLoad600??true,
        burstFirstLoadExit:scenario.burstFirstLoadExit??true,burstFirstLoadGraceS:scenario.burstFirstLoadGraceS??3};
    }
    this.scenario=scenario;
    this.coordinationVariant=scenario.coordinationVariant??"baseline";
    if(!["baseline","combined"].includes(this.coordinationVariant)){
      throw new Error("不支持的整仓协同算法："+this.coordinationVariant);
    }
    this.nearbyDispatch=scenario.nearbyDispatch!==false;
    this.spatialVariant=scenario.spatialVariant??"dstar_lite";
    if(!["dstar_lite","dijkstra_dstar"].includes(this.spatialVariant)){
      throw new Error("不支持的空间寻路算法："+this.spatialVariant);
    }
    this.time=0;this.nextSchedule=0;this.bookings=new M.Reservations();
    this.robots=D.fleet.map(data=>{
      const bay=scenario.fault?.robotId===data.id?null:adjustedBays[data.id];
      return makeVehicle(bay?{...data,x:bay[0],y:bay[1]}:data);
    });
    this.tows=D.towHomes.map(makeVehicle);
    this.vehicles=[...this.robots,...this.tows];
    this.byId=new Map(this.vehicles.map(v=>[v.id,v]));
    this.orders=makeOrders(scenario);
    this.orderIndex=0;this.pending=new Map(D.inputs.map(port=>[port.id,[]]));
    if((scenario.burstFirstLoadExit===true&&scenario.burst&&scenario.commitWindowS==null&&
      this.coordinationVariant==="baseline"&&!scenario.relay)||scenario.burstFirstLoadAudit===true){
      this.burstFirstLoadLedger={firstComplete:new Map(),remaining:null,ebbAt:null,frozenCount:null,completeAt:null};
    }
    this.deliveryTimes=[];
    this.handoffMetrics={localStops:0,homeStops:0,departuresFromStaging:0,emptyAfterDeliveryM:0};
    this.portMap=new Map([...D.inputs,...D.outputs].map(p=>[p.id,p]));
    this.fault=null;this.burstPhase=0;this.nextRobot=0;this.logs=[];this.pathMemo=new Map();this.footprintKeys=new WeakMap();
    this.metrics={released:0,delivered:0,dispatched:new Set(),checkout:new Set(),peakMoving:0,charges:0,repairs:0};
    for(const v of this.vehicles){
      const override=scenario.initialBattery?.[v.id];
      if(override!==undefined)v.energy=override;
      v.hold=this.stationary(v,v.at,v.heading,0);
    }
    if(this.coordinationVariant==="combined"){
      this.scenario={...scenario};
      if(scenario.coordinationRelay===true)this.relay=new WarehouseRelay.Relay(this);
      this.coordination=new WarehouseCoordinationWorld.Controller(this);
      this.coordinationMetrics=this.coordination.metrics;
      if(this.relay)this.coordinationMetrics.relay=this.relay.metrics;
    }
    void this.energyDefer15AStats;
    this.log("场景开始",scenario.name);
    this.advance(0);
  }
  observeBurstQueueRecovery(){
    // The caller publishes a recovery observed NOW, not a future boundary or order tape.
    if(this.scenario.burstQueuePriority?.enabled===true&&Number.isFinite(this.time)){
      this.burstQueueRecoveryAtS??=this.time;
    }
  }
  preferBurstBacklog(v,trip,booking){
    const rule=this.scenario.burstQueuePriority, cutoff=this.burstQueueRecoveryAtS;
    if(rule?.enabled!==true||!Number.isFinite(cutoff)||!Number.isFinite(booking.start)||
      booking.start<this.time-M.EPS||v.phase!=="idle"||v.plan||v.cargo.length||v.orderIds.length)return;
    const {finalOutLimitS,maxSlackDeltaS,minSlackS}=rule;
    if(!Number.isFinite(finalOutLimitS)||finalOutLimitS<=0||
      !Number.isFinite(maxSlackDeltaS)||maxSlackDeltaS<0||
      !Number.isFinite(minSlackS)||minSlackS<0)return;
    const events=trip.events;
    const isWaitingOriginal=order=>order&&order.parcel==null&&order.leg==null&&
      order.status==="waiting"&&order.carrier===null&&Number.isFinite(order.releaseAtS)&&
      this.pending.get(order.pickupPortId)?.includes(order);
    for(let i=1;i<events.length;i++){
      const early=events[i-1], late=events[i];
      if(early.done?.kind!=="delivery"||late.done?.kind!=="delivery")continue;
      const fresh=early.done.order, old=late.done.order, port=early.done.port;
      if(!isWaitingOriginal(fresh)||!isWaitingOriginal(old)||fresh===old||
        fresh.releaseAtS<cutoff||old.releaseAtS>=cutoff-M.EPS||
        typeof port!=="string"||late.done.port!==port||
        fresh.deliveryPortId!==port||old.deliveryPortId!==port)continue;
      if(early.state!=="delivery"||late.state!=="delivery"||early.car||late.car||
        early.resources.length!==1||late.resources.length!==1||
        early.resources[0]!==port||late.resources[0]!==port||
        early.fromHeading!==early.heading||early.heading!==late.fromHeading||late.fromHeading!==late.heading||
        !M.same(early.from,early.to)||!M.same(early.to,late.from)||!M.same(late.from,late.to)||
        Math.abs(early.t1-late.t0)>M.EPS||
        !Number.isFinite(fresh.dropoffS)||!Number.isFinite(old.dropoffS)||
        early.t1-early.t0+M.EPS<old.dropoffS||late.t1-late.t0+M.EPS<fresh.dropoffS)continue;
      const earlyOut=booking.start+early.t1, lateOut=booking.start+late.t1;
      const newDue=fresh.releaseAtS+finalOutLimitS, oldDue=old.releaseAtS+finalOutLimitS;
      const oldSlack=oldDue-lateOut, newSlack=newDue-earlyOut;
      if(![oldSlack,newSlack,earlyOut,lateOut].every(Number.isFinite)||
        oldSlack+M.EPS<minSlackS||newSlack+M.EPS<minSlackS||
        Math.abs(oldSlack-newSlack)>maxSlackDeltaS+M.EPS||
        oldSlack>newSlack+M.EPS||newDue-lateOut+M.EPS<minSlackS)continue;
      // Both pickups and both orders' vehicle custody stay unchanged. Both OUT
      // events are consecutive and stationary at the same reservation; the
      // changed onboard set exists only between these two stationary events.
      events[i-1]={...early,done:late.done};
      events[i]={...late,done:early.done};
      return;
    }
  }
  log(event,detail){
    this.logs.unshift({time:this.time,event,detail});
    if(this.logs.length>80)this.logs.pop();
  }
  note(v,event,detail=""){
    v.history.unshift({time:this.time,event,detail});
    if(v.history.length>20)v.history.pop();
    this.log(v.id+" · "+event,detail);
  }
  stationary(v,at,heading,start,resource){
    return this.bookings.add(this.bookings.blocks([M.footprint(v.type,at,heading)],resource?[resource]:[],0,Infinity),start,v.id);
  }
  path(trip,to,excluded,{speed,turn90S,goalHeading,avoidFutureParking=false,candidateBoxes=[]}){
    if(this.coordinationPathExclusions)excluded=[...excluded,...this.coordinationPathExclusions];
    const parked=this.bookings.parkedBoxes(this.time+trip.seconds,excluded,avoidFutureParking);
    const extra=[...parked,...candidateBoxes];
    // Parked footprints are fixed geometry even when their release times change.
    const obstacleKeys=parked.map(box=>{
      let key=this.footprintKeys.get(box);
      if(key===undefined){
        key=box.join(",");
        this.footprintKeys.set(box,key);
      }
      return key;
    });
    for(const box of candidateBoxes)obstacleKeys.push(box.join(","));
    const obstacleKey=obstacleKeys.sort().join("/");
    const key=[trip.type,trip.heading,speed,turn90S,goalHeading,trip.point,to,obstacleKey].join("|");
    if(this.pathMemo.has(key))return this.pathMemo.get(key);
    const path=M.findPath(trip.point,to,trip.type,extra,this.spatialVariant,{
      heading:trip.heading,speed,turn90S,goalHeading,contextCache:this.directPairPathContexts
    });
    if(this.pathMemo.size>=850)this.pathMemo.delete(this.pathMemo.keys().next().value);
    this.pathMemo.set(key,path);
    return path;
  }
  drive(trip,to,v,stage,cargo=[],avoidFutureParking=false,goalHeading){
    if(!trip.valid)return;
    const speed=profile(v)?D.movementSpeed(v.type,cargo):D.towProfiles[v.type].uncoupledMps;
    const turn90S=profile(v)?.turn90S??D.towProfiles[v.type].uncoupledTurn90S;
    const path=this.path(trip,to,[v.id],{speed,turn90S,goalHeading,avoidFutureParking});
    trip.follow(path,speed,stage,turn90S);
  }
  visit(trip,v,port,items,pickup,cargo,avoidHomes){
    const heading=PORT_DIR[port.edge], face=M.V[heading];
    const approach=M.portApproach(port);
    const at=port.at.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
    const movement=pickup?"pickupDrive":"deliveryDrive", service=pickup?"pickup":"delivery";
    this.drive(trip,approach,v,movement,cargo,avoidHomes,heading);
    if(!trip.valid)return;
    trip.turn(heading,movement,profile(v).turn90S);
    const profileSpeed=profile(v).dockReverseMps;
    const align=at.map((x,i)=>x-face[i]*.30);
    const lock={resources:[port.id]};
    const leaving={...lock,reverse:true};
    trip.move(align,Math.min(.62,D.movementSpeed(v.type,cargo)),movement,lock);
    trip.move(at,profileSpeed,movement,lock);
    for(const order of items){
      trip.stop(pickup?order.pickupS:order.dropoffS,service,[port.id],
        {kind:service,order,port:port.id});
    }
    trip.move(align,profileSpeed,movement,leaving);
    trip.move(approach,.47,movement,leaving);
  }
  canCarry(order,v){
    return canCarry(order,v)&&!(order.leg===2&&order.status==="waiting"&&order.releaseAtS>this.time+M.EPS);
  }
  reserveParcel(order,v){
    if(order.parcel){
      order.parcel.status="reserved";
      order.parcel.carrier=v.id;
    }
  }
  cargoBatch(v,inlet,first,queue=this.pending.get(inlet)){
    const chosen=[first];
    let considered=0;
    for(const order of queue){
      if(order===first||order.deliveryPortId!==first.deliveryPortId||!this.canCarry(order,v))continue;
      if(D.cargoFits(profile(v),[...chosen,order]))chosen.push(order);
      if(++considered===16||chosen.length===3)break;
    }
    return chosen;
  }
  *deliveryCandidates(v,choices,firstRound=false){
    const broaden=firstRound&&this.time>=72, alreadyDispatched=this.metrics.dispatched.has(v.id);
    const oldest=choices.slice(0,broaden?choices.length:3).map(([inlet,items])=>
      [inlet,items.find(order=>order.eligibleTypes.includes(v.type))]);
    if(alreadyDispatched)for(const [inlet,order] of oldest)yield this.cargoBatch(v,inlet,order);
    const firsts=new Set(oldest.map(([,order])=>order.id));
    const short=[];
    for(const [inlet,items] of choices){
      const pickup=this.portMap.get(inlet).at, seen=new Set();
      let toPickup;
      for(const order of items){
        if(!order.eligibleTypes.includes(v.type)||seen.has(order.deliveryPortId))continue;
        seen.add(order.deliveryPortId);
        // Mark the first destination order even when it already belongs to oldest.
        if(firsts.has(order.id))continue;
        const dropOff=this.portMap.get(order.deliveryPortId).at;
        toPickup??=M.distance(v.at,pickup);
        const span=toPickup+M.distance(pickup,dropOff)+(this.nearbyDispatch?0:M.distance(dropOff,v.home));
        const priority=Math.min(30,(this.time-order.releaseAtS)/7);
        short.push({order,inlet,rank:span-priority});
      }
    }
    short.sort((a,b)=>a.rank-b.rank);
    let alternatives=0;
    for(const {inlet,order} of short){
      yield this.cargoBatch(v,inlet,order);
      if(++alternatives===(firstRound?6:2))break;
    }
    if(!alreadyDispatched)for(const [inlet,order] of oldest)yield this.cargoBatch(v,inlet,order);
  }
  buildDelivery(v,orders,avoidHomes=false){
    const t=new M.Trip(v.type,v.at,v.heading);
    const source=this.portMap.get(orders[0].pickupPortId);
    this.visit(t,v,source,orders,true,[],avoidHomes);
    let remaining=[...orders];
    while(t.valid&&remaining.length){
      const out=remaining[0].deliveryPortId;
      const batch=remaining.filter(o=>o.deliveryPortId===out);
      this.visit(t,v,this.portMap.get(out),batch,false,remaining,avoidHomes);
      remaining=remaining.filter(o=>o.deliveryPortId!==out);
    }
    if(!this.nearbyDispatch)this.drive(t,v.home,v,"returning",[],avoidHomes);
    return t;
  }
  planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds){
    if(!this.nearbyDispatch){
      const booking=this.findBooking(v,base,{searchSeconds});
      return booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE?{trip:base,booking}:null;
    }
    const occupied=this.bookings.parkedBoxes(this.time+base.seconds,[v.id],true);
    const bays=D.stagingBays.filter(bay=>{
      const body=M.footprint(v.type,bay.at,"east");
      return !occupied.some(box=>M.intersects(body,box));
    }).sort((a,b)=>M.distance(base.point,a.at)-M.distance(base.point,b.at));
    const targets=[...bays.slice(0,4),{at:v.home,id:null}];
    const prefix=this.tripEntries(base);
    const waitLimit=searchSeconds??this.scenario.bookingHorizonS??210;
    const findStart=this.bookings.prepareEarliest(prefix,this.time,v.id,waitLimit);
    if(!findStart)return null;
    if(this.burstPhase===2&&findStart([])===null)return null;
    let best=null;
    for(const target of targets){
      const trip=new M.Trip(v.type,base.point,base.heading);
      trip.seconds=base.seconds;
      this.drive(trip,target.at,v,target.id?"stagingDrive":"returning",[],avoidHomes);
      if(!trip.valid)continue;
      const tailEnergy=this.predictEnergy(trip,baseEnergy);
      if(tailEnergy>v.energy-RESERVE)continue;
      const tail=this.tripEntries(trip), parking=this.tripParking(trip);
      const start=findStart([...tail,...parking]);
      if(start===null||tailEnergy+waitingEnergy(this.time,start)>v.energy-RESERVE)continue;
      const readyAt=start+trip.seconds;
      if(!best||readyAt<best.readyAt){
        const tailMeters=trip.events.reduce((distance,e)=>distance+M.distance(e.from,e.to),0);
        trip.events=[...base.events,...trip.events];
        trip.deliveryEnd={bayId:target.id,meters:tailMeters};
        best={trip,booking:{start,parking,pathEntries:[...prefix,...tail]},readyAt};
      }
      if(start<=this.time+0.25)break;
    }
    return best;
  }
  approachCharger(trip,v,dock,cargo,avoidHomes,explainInbound){
    const p=profile(v), face=M.V[dock.heading];
    const before=trip.events.length;
    this.drive(trip,dock.approach,v,"chargeDrive",cargo,avoidHomes,dock.heading);
    if(!trip.valid){
      // Trip.follow marks a null path invalid before appending any actions.
      if(explainInbound)explainInbound.noPath=trip.events.length===before;
      return;
    }
    const at=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
    trip.turn(dock.heading,"chargeDrive",p.turn90S);
    trip.move(at,p.dockReverseMps,"chargeDrive",{resources:[dock.id]});
  }
  buildCharge(v,dock,avoidHomes=false){
    const t=new M.Trip(v.type,v.at,v.heading), p=profile(v);
    this.approachCharger(t,v,dock,[],avoidHomes);
    if(!t.valid)return t;
    const seconds=(93-v.energy)/CHARGE_RATE+3;
    t.stop(seconds,"charging",[dock.id],{kind:"charge",dock:dock.id});
    t.move(dock.approach,p.dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
    this.drive(t,v.home,v,"returning",[],avoidHomes);
    return t;
  }
  predictEnergy(trip,energy=0){
    for(const e of trip.events){
      energy=energy+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*SERVICE_ENERGY;
    }
    return energy;
  }
  tripEntries(trip){
    return trip.events.flatMap(e=>this.bookings.blocks(e.boxes,e.resources,e.t0,e.t1));
  }
  tripParking(trip){
    return this.bookings.blocks([M.footprint(trip.type,trip.point,trip.heading)],[],trip.seconds,Infinity);
  }
  findBooking(v,trip,options={}){
    if(!trip.valid||!trip.events.length)return null;
    const {searchSeconds=this.scenario.bookingHorizonS??210,extra=[],ignore=[]}=options;
    const pathEntries=this.tripEntries(trip);
    const parking=this.tripParking(trip);
    const start=this.bookings.earliest([...pathEntries,...parking,...extra],this.time,v.id,searchSeconds,ignore);
    return start===null?null:{start,parking,pathEntries};
  }
  commitBooking(v,trip,label,booking){
    return applyNativeBooking(this,v,trip,label,booking);
  }
  deliveryPrefix(v,candidate,actionCount,orders){
    if(!(candidate instanceof M.Trip)||candidate.type!==v.type||
      !Number.isInteger(actionCount)||actionCount<1||actionCount>candidate.events.length)return null;
    const prefix=new M.Trip(v.type,v.at,v.heading);
    const cargo=[...v.cargo], remaining=new Set(orders.filter(order=>order.status!=="delivered"));
    const actions=candidate.events.slice(0,actionCount);
    let progresses=false;
    for(const [index,action] of actions.entries()){
      if(!M.same(action.from,prefix.point)||action.fromHeading!==prefix.heading||
        action.t0!==prefix.seconds||!Number.isFinite(action.t1)||action.t1<=action.t0||
        action.car||!M.DIRECTIONS.includes(action.heading))return null;
      const moving=!M.same(action.from,action.to), turning=action.fromHeading!==action.heading;
      if(moving&&turning)return null;
      const swept=turning?M.footprint(v.type,action.from,action.heading,M.radius(v.type)):M.union(
        M.footprint(v.type,action.from,action.heading),M.footprint(v.type,action.to,action.heading));
      if(!action.boxes.some(box=>box[0]<=swept[0]&&box[1]<=swept[1]&&box[2]>=swept[2]&&box[3]>=swept[3])||
        !M.boxesClear(action.boxes))return null;
      const duration=action.t1-action.t0;
      if(moving){
        if(!D.movementAllowed(action.from,action.to))return null;
        const axis=Math.abs(action.from[0]-action.to[0])>M.EPS?0:1;
        if(Math.abs(action.from[1-axis]-action.to[1-axis])>=M.EPS||M.V[action.heading][axis]===0)return null;
        const direction=M.direction(action.from,action.to), midpoint=M.interpolate(action.from,action.to,.5);
        const maxSpeed=D.movementSpeed(v.type,cargo)*M.terrainSpeed(midpoint,direction);
        if(duration+M.EPS<M.distance(action.from,action.to)/maxSpeed)return null;
      }
      if(turning){
        const turns=Math.abs(M.DIRECTIONS.indexOf(action.heading)-M.DIRECTIONS.indexOf(action.fromHeading));
        if(duration+M.EPS<Math.min(turns,4-turns)*profile(v).turn90S)return null;
      }
      if(action.done){
        const {kind,order,port}=action.done;
        const pickup=kind==="pickup";
        if((!pickup&&kind!=="delivery")||!remaining.has(order)||moving||turning)return null;
        const expectedPort=pickup?order.pickupPortId:order.deliveryPortId;
        const expectedDuration=pickup?order.pickupS:order.dropoffS;
        const dock=this.portMap.get(expectedPort), heading=PORT_DIR[dock.edge];
        const face=M.V[heading], at=dock.at.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
        const approach=M.portApproach(dock);
        if(port!==expectedPort||!M.same(action.to,at)||action.heading!==heading||duration+M.EPS<expectedDuration||
          !holdsPortForVisit(actions,index,port,approach))return null;
        const cargoIndex=cargo.indexOf(order);
        if(pickup){
          if(cargoIndex!==-1)return null;
          cargo.push(order);
          if(!D.cargoFits(profile(v),cargo))return null;
        }else{
          if(cargoIndex===-1)return null;
          cargo.splice(cargoIndex,1);
          remaining.delete(order);
        }
      }
      progresses||=moving||Boolean(action.done);
      const to=[...action.to];
      prefix.events.push({...action,from:[...action.from],to,boxes:action.boxes.map(box=>[...box]),
        resources:[...action.resources],done:action.done&&{...action.done}});
      prefix.point=to;prefix.heading=action.heading;prefix.seconds=action.t1;
    }
    const body=M.footprint(v.type,prefix.point,prefix.heading);
    const knownHold=this.scenario.verifiedPrefixHolds?.some(hold=>(!hold.owner||hold.owner===v.id)&&hold.heading===prefix.heading&&
      hold.vehicleTypes.includes(v.type)&&M.same(hold.at,prefix.point));
    if(!progresses||!knownHold||!M.boxesClear([body])||prefix.events.at(-1).resources.length||
      M.narrowAreas.some(area=>M.intersects(body,area.box)))return null;
    return {prefix,cargo};
  }
  canRechargeFrom(v,prefix,cargo,readyAtS,energy,deadlineMs,explain){
    const docks=[...D.charges].sort((a,b)=>M.distance(prefix.point,a.approach)-M.distance(prefix.point,b.approach));
    const waitLimit=this.scenario.bookingHorizonS??210;
    // The native argument is route-end energy before departure wait.
    // 15A still receives that original argument and models the wait itself.
    energy-=waitingEnergy(this.time,readyAtS-prefix.seconds);
    for(const dock of docks){
      if(performance.now()>=deadlineMs){
        if(explain)explain.budget=true;
        return false;
      }
      const route=new M.Trip(v.type,prefix.point,prefix.heading);
      const face=M.V[dock.heading];
      const target=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
      if(M.distance(prefix.point,target)*METER_ENERGY>energy-RESERVE){
        if(explain)explain.docks.push({kind:"energy",dock});
        continue;
      }
      const inbound=explain?{}:undefined;
      this.approachCharger(route,v,dock,cargo,true,inbound);
      if(!route.valid){
        if(explain)explain.docks.push({kind:inbound.noPath?"inboundUnavailable":"dockGeometry",dock});
        continue;
      }
      const energyAtDock=energy-this.predictEnergy(route);
      if(energyAtDock<RESERVE){
        if(explain)explain.docks.push({kind:"energy",dock});
        continue;
      }
      const chargeTime=Math.max(3,(93-energyAtDock)/CHARGE_RATE+3);
      const chargeIndex=route.events.length;
      route.stop(chargeTime,"charging",[dock.id]);
      route.move(dock.approach,profile(v).dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
      if(route.valid){
        const result=planChargeWithWait(route,chargeIndex,readyAtS,energyAtDock,RESERVE,
          adjusted=>({start:this.bookings.earliest(this.tripEntries(adjusted),readyAtS,v.id,waitLimit)}),
          ()=>performance.now()<deadlineMs,
          waitS=>Math.max(3,(93-energyAtDock+waitingEnergy(0,waitS))/CHARGE_RATE+3)-chargeTime);
        if(result.kind==="booked")return true;
        if(result.kind==="budget"){
          if(explain)explain.budget=true;
          return false;
        }
        if(explain)explain.docks.push({kind:result.kind,dock});
      }else if(explain)explain.docks.push({kind:"dockGeometry",dock});
    }
    return false;
  }
  commitDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject}){
    const prepared=this.prepareDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject});
    return prepared?this.acceptDeliveryPrefix(v,orders,prepared):null;
  }
  prepareDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject,exactStart,joint=false,dispatchEdit,chargeExplain}){
    const mission=v.prefixOrders, reject=reason=>{onReject?.(reason);return null};
    if(!Number.isFinite(horizonS)||horizonS<=0||!Number.isFinite(deadlineMs))return reject("limits");
    if(performance.now()>=deadlineMs)return reject("budget");
    if(this.byId.get(v.id)!==v||!profile(v)||v.plan||v.phase!==(mission?"awaitingPrefix":"idle")||
      (this.scenario.fault?.robotId===v.id&&this.fault?.phase!=="done"))return reject("vehicleState");
    if((!orders.length&&!joint)||new Set(orders).size!==orders.length||!D.cargoFits(profile(v),orders))return reject("load");
    if(dispatchEdit){
      if(!joint||!this.scenario.coordinationOnlineDispatch||
        !WarehouseCoordinationDispatch.valid(this,v,orders,dispatchEdit))return reject("custody");
    }else if(mission){
      if(orders.length!==mission.length||!v.cargo.every(order=>mission.includes(order)&&order.status==="onboard")||
        orders.some(order=>!mission.includes(order)||order.carrier!==v.id||
          !["reserved","onboard","delivered"].includes(order.status)||
          (order.status==="onboard"&&!v.cargo.includes(order))))return reject("custody");
    }else if(v.cargo.length||v.orderIds.length||orders.some(order=>!this.canCarry(order,v)||order.status!=="waiting"||order.carrier!==null||
      !this.pending.get(order.pickupPortId)?.includes(order)))return reject("custody");
    const validated=this.deliveryPrefix(v,candidate,actionCount,orders);
    if(!validated)return reject("actions");
    if(performance.now()>=deadlineMs)return reject("budget");
    const {prefix,cargo}=validated, energy=v.energy-this.predictEnergy(prefix);
    if(prefix.seconds>horizonS)return reject("horizon");
    if(energy<RESERVE)return reject("energy");
    const booking=joint?{start:exactStart,pathEntries:this.tripEntries(prefix),parking:this.tripParking(prefix)}:
      this.findBooking(v,prefix,{searchSeconds:horizonS-prefix.seconds});
    if(!booking||!Number.isFinite(booking.start)||booking.start<this.time-M.EPS||
      booking.start+prefix.seconds>this.time+horizonS+M.EPS)return reject("occupied");
    if(prefix.events.some(e=>e.done?.kind==="pickup"&&e.done.order?.leg===2&&
      booking.start+e.t0<e.done.order.releaseAtS-M.EPS))return reject("custody");
    if(energy-waitingEnergy(this.time,booking.start)<RESERVE)return reject("energy");
    this[Symbol.for("copatrol.15a.validated-native-delivery-boundary.v1")]?.(v,prefix,cargo,booking.start+prefix.seconds,energy,deadlineMs,booking.start);
    const canRecharge=this.canRechargeFrom(v,prefix,cargo,booking.start+prefix.seconds,energy,deadlineMs,chargeExplain);
    if(performance.now()>=deadlineMs){
      if(chargeExplain)chargeExplain.budget=true;
      return reject("budget");
    }
    if(!canRecharge){
      if(chargeExplain&&!chargeExplain.budget&&!this.coordinationPathExclusions?.length&&
        this.bookings.parkedBoxes(this.time,[v.id],true).length){
        const inbound=chargeExplain.docks.find(item=>item.kind==="inboundUnavailable");
        if(inbound)chargeExplain.parkingCandidate={dock:inbound.dock,from:prefix.point};
      }
      return reject("chargeUnconfirmed");
    }
    return {prefix,booking,mission,dispatchEdit};
  }
  acceptDeliveryPrefix(v,orders,{prefix,booking,mission,dispatchEdit}){
    prefix.deliveryMission=orders.length>0;
    const label=mission&&!dispatchEdit?v.destination:orders.length?orders.map(order=>order.id).join(" / "):"协同让行";
    this.commitBooking(v,prefix,label,booking);
    this.recordPickupStart(v.plan,prefix.events[0]);
    if(!orders.length)return booking.start;
    v.plan.deliveryPrefix=true;
    if(dispatchEdit){
      WarehouseCoordinationDispatch.accept(this,v,orders,dispatchEdit);
      return booking.start;
    }
    if(mission)return booking.start;
    v.prefixOrders=orders.slice();
    for(const order of orders){
      order.status="reserved";order.carrier=v.id;
      this.reserveParcel?.(order,v);
      const queue=this.pending.get(order.pickupPortId);
      queue.splice(queue.indexOf(order),1);
    }
    v.orderIds=orders.map(order=>order.id);
    this.metrics.dispatched.add(v.id);
    return booking.start;
  }
  commitRegretDelivery(offers,limits){
    const {deadlineMs}=limits, byOrder=new Map();
    if(!Number.isFinite(deadlineMs))return null;
    for(const offer of offers){
      if(performance.now()>=deadlineMs)return null;
      const {order,vehicle,estimatedDeliveryS}=offer;
      const capacity=profile(vehicle);
      if(order.status!=="waiting"||this.byId.get(vehicle.id)!==vehicle||vehicle.plan||vehicle.phase!=="idle"||
        !capacity||!D.cargoFits(capacity,[order])||!Number.isFinite(estimatedDeliveryS)||estimatedDeliveryS<0)continue;
      if(!byOrder.has(order))byOrder.set(order,[]);
      byOrder.get(order).push(offer);
    }
    const priorities=Array.from(byOrder,([order,options])=>{
      options.sort((a,b)=>a.estimatedDeliveryS-b.estimatedDeliveryS);
      const best=options[0], alternate=options.find(option=>option.vehicle!==best.vehicle);
      const regret=alternate?alternate.estimatedDeliveryS-best.estimatedDeliveryS:Infinity;
      return {order,options,regret};
    }).sort((a,b)=>{
      if(a.regret!==b.regret)return a.regret>b.regret?-1:1;
      return a.order.releaseAtS-b.order.releaseAtS||a.options[0].estimatedDeliveryS-b.options[0].estimatedDeliveryS;
    });
    for(const {order,options} of priorities){
      for(const {vehicle,trip,actionCount} of options){
        if(performance.now()>=deadlineMs)return null;
        const start=this.commitDeliveryPrefix(vehicle,trip,actionCount,[order],limits);
        if(start!==null)return {order,vehicle,start};
      }
    }
    return null;
  }
  reserve(v,trip,label,options={}){
    const booking=this.findBooking(v,trip,options);
    return booking?this.commitBooking(v,trip,label,booking):null;
  }
  charge(v){
    const choices=[...D.charges].sort((a,b)=>M.distance(v.at,a.approach)-M.distance(v.at,b.approach));
    let best=null;
    for(const dock of choices){
      // A necessary energy bound only: straight-line travel to the same
      // vehicle centre used by approachCharger, with no wait or service cost.
      const face=M.V[dock.heading];
      const target=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
      const minEnergy=Math.max(0,M.distance(v.at,target)-M.EPS)*METER_ENERGY;
      if(minEnergy>v.energy-2+M.EPS)continue;
      for(const avoidHomes of [false,true]){
        const trip=this.buildCharge(v,dock,avoidHomes);
        if(!trip.valid)continue;
        const chargeIndex=trip.events.findIndex(e=>e.done?.kind==="charge");
        const chargeEvent=trip.events[chargeIndex];
        const energy=trip.events.slice(0,chargeIndex).reduce((sum,e)=>
          sum+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*SERVICE_ENERGY,0);
        if(!chargeEvent||energy>v.energy-2)continue;
        const result=planChargeWithWait(trip,chargeIndex,this.time,v.energy-energy,2,
          adjusted=>this.findBooking(v,adjusted));
        if(result.kind!=="booked")continue;
        const {trip:bookedTrip,booking}=result;
        const finish=booking.start+bookedTrip.events[chargeIndex].t1;
        if(!best||finish<best.finish)best={dock,trip:bookedTrip,booking,finish};
        if(booking.start<=this.time+5)break;
      }
      if(best?.booking.start<=this.time+5)break;
    }
    if(!best)return false;
    this.commitBooking(v,best.trip,best.dock.id,best.booking);
    this.note(v,"预约充电",best.dock.id);
    return true;
  }
  checkout(v){
    const p=profile(v);
    for(const length of [1.2,.82,.54]){
      for(const [heading,axis] of Object.entries(M.V)){
        const t=new M.Trip(v.type,v.at,v.heading);
        t.turn(heading,"checkout",p.turn90S);
        t.move(v.at.map((x,i)=>x+axis[i]*length),Math.min(.65,p.emptyMps),"checkout");
        t.stop(.35,"checkout",[]);
        t.move(v.at,Math.min(.38,p.emptyMps),"checkout",{reverse:true});
        t.turn(v.heading,"checkout",p.turn90S);
        if(!t.valid||this.reserve(v,t,"上线检查",{searchSeconds:27})===null)continue;
        this.metrics.checkout.add(v.id);
        this.note(v,"上线检查","已预约出位、停稳和退回");
        return;
      }
    }
  }
  schedule(){
    this.bookings.cleanup(this.time);
    if(this.scenario.checkoutS&&this.time<this.scenario.checkoutS){
      for(const v of this.robots)if(!v.plan&&!this.metrics.checkout.has(v.id))this.checkout(v);
      return;
    }
    if(this.fault?.phase==="waiting"&&this.time>=this.fault.next) this.scheduleTow();
    if(this.coordination){
      this.coordination.schedule();
      return;
    }
    let attempts=0;
    const first=this.nextRobot, count=this.robots.length;
    const priority=v=>v.energy<=27?0:this.metrics.dispatched.has(v.id)?2:1;
    const firstRound=this.scenario.firstRound&&this.metrics.dispatched.size<count;
    const holdRepeat=firstRound&&this.time<72;
    const candidates=this.robots.map((_,i)=>(first+i)%count)
      .filter(i=>{
        const v=this.robots[i];
        return !v.plan&&v.phase==="idle"&&v.nextPlan<=this.time&&
          (!holdRepeat||!this.metrics.dispatched.has(v.id)||v.energy<=27)&&
          (this.scenario.fault?.robotId!==v.id||this.fault?.phase==="done");
      }).sort((i,j)=>priority(this.robots[i])-priority(this.robots[j]));
    const pickupEtaCandidates=this.scenario.experimentalSinglePendingPickupEta===true
      ?rankSinglePendingPickupEta(candidates,this,priority,D.transportProfiles,D.cargoFits,M.distance):candidates;
    const ordered=pickupEtaCandidates;
    const pair=this.scenario.directTwoOrderSwap;
    const pairEnabled=Number.isFinite(pair?.finalOutLimitS)&&pair.finalOutLimitS>0&&
      Number.isFinite(pair.minSlackS)&&pair.minSlackS>=0&&Number.isFinite(pair.budgetMs)&&pair.budgetMs>0;
    let pairTried=false, old5Pens=0;
    const old5Enabled=this.scenario.old5SecondPenQuote!==false&&!this.relay&&this.coordinationVariant==="baseline";
    if(this.firstLoadRescueActive())this.firstLoadRescuePass={quotesLeft:8,checkMs:0};
    try{
    for(let indexInQueue=0;indexInQueue<ordered.length;indexInQueue++){
      const index=ordered[indexInQueue];
      if(attempts>=14)break;
      const v=this.robots[index];
      const choices=[...this.pending.entries()].filter(([,items])=>items.some(o=>o.eligibleTypes.includes(v.type)));
      if(!choices.length&&v.energy>27)continue;
      attempts++;
      this.nextRobot=(index+1)%count;
      v.nextPlan=this.time+3;
      if(v.energy<=27){this.charge(v);continue}
      choices.sort((a,b)=>{
        const rank=([port,items])=>M.distance(v.at,this.portMap.get(port).at)-Math.min(25,(this.time-items[0].releaseAtS)/6);
        return rank(a)-rank(b);
      });
      const otherIndex=ordered[indexInQueue+1], second=this.robots[otherIndex];
      const tryPair=pairEnabled&&!pairTried&&attempts<14&&second&&!second.plan&&second.energy>27&&
        [...this.pending.values()].reduce((n,queue)=>n+queue.length,0)===2;
      if(tryPair)pairTried=true;
      const paired=this.dispatch(v,choices,firstRound&&!this.metrics.dispatched.has(v.id),tryPair?{
        second,nextRobot:(otherIndex+1)%count,secondFirstRound:firstRound&&!this.metrics.dispatched.has(second.id),
        finalOutLimitS:pair.finalOutLimitS,minSlackS:pair.minSlackS,budgetMs:pair.budgetMs
      }:undefined,old5Enabled&&old5Pens===1);
      if(paired){attempts++;indexInQueue++;old5Pens+=2}
      else if(v.plan?.trip?.deliveryMission)old5Pens++;
    }
    }finally{this.firstLoadRescuePass=null}
  }
  // Diagnostic entry point never returns a writable staged plan or publishes either arm.
  prepareDirectTwoOrderPreview(first,second,originalChoice,options){
    return this.#stageDirectTwoOrder(first,second,originalChoice,options);
  }
  #stageDirectTwoOrder(first,second,originalChoice,{
    finalOutLimitS,minSlackS,deadlineMs,firstRound=false,secondFirstRound=firstRound
  }={},includeTransaction=false){
    const last=reason=>({decision:"keep-original",reason});
    if(this.coordination||this.coordinationVariant!=="baseline"||this.relay||
      !Number.isFinite(finalOutLimitS)||finalOutLimitS<=0||!Number.isFinite(minSlackS)||minSlackS<0||
      !Number.isFinite(deadlineMs)||performance.now()>=deadlineMs)return last("scope-or-budget");
    const [a]=originalChoice?.batch??[];
    if(!a||originalChoice.batch.length!==1||!originalChoice.trip||!originalChoice.booking||
      !first||!second||first===second||first.id===second.id)return last("scope");
    const idle=v=>this.byId.get(v.id)===v&&this.robots.includes(v)&&!v.plan&&v.phase==="idle"&&
      !v.prefixOrders?.length&&!v.cargo.length&&!v.orderIds.length&&v.energy>27&&
      profile(v)&&v.hold.length&&v.hold.every(r=>r.owner===v.id&&r.t0<=this.time+M.EPS&&r.t1===Infinity)&&
      (this.scenario.fault?.robotId!==v.id||this.fault?.phase==="done");
    // First is already in this scheduling turn and may have had its nextPlan set.
    if(!idle(first)||!idle(second)||second.nextPlan>this.time||
      (this.scenario.firstRound&&this.metrics.dispatched.size<this.robots.length&&this.time<72&&
        this.metrics.dispatched.has(second.id)))return last("vehicle-state");
    const orders=[];
    for(const queue of this.pending.values()){
      if(orders.length+queue.length>2)return last("order-state");
      orders.push(...queue);
    }
    const b=orders.find(o=>o!==a);
    if(orders.length!==2||!orders.includes(a)||!b||a.id===b.id||
      orders.some(o=>o.status!=="waiting"||o.carrier!==null||o.leg!=null||o.parcel!=null||o.relay!=null||
        o.firstPickupStartS!==undefined||!Number.isFinite(o.releaseAtS)||
        o.releaseAtS>this.time+M.EPS||!this.pending.get(o.pickupPortId)?.includes(o))){
      return last("order-state");
    }
    const expires=()=>performance.now()>=deadlineMs;
    const ownsAny=Symbol("prove even same-owner future occupancy");
    const originalState={time:this.time,bookings:this.bookings,pending:this.pending,logs:this.logs,
      dispatched:this.metrics.dispatched,firstHold:first.hold,secondHold:second.hold};
    const mutableHolds=new Set([...first.hold,...second.hold]);
    const shadow=()=>{
      const records=new Map();
      const bookings=new M.Reservations();
      // Copy lists and only the two cars' mutable old holds. Untouched records retain identity
      // across keys (including the parking symbol) and all other vehicles' existing hold lists.
      for(const [key,source] of originalState.bookings.cells){
        if(expires())return null;
        bookings.cells.set(key,source.map(r=>{
          if(!mutableHolds.has(r))return r;
          let clone=records.get(r);
          if(!clone){clone={...r};records.set(r,clone)}
          return clone;
        }));
      }
      const cars=[first,second].map(v=>({...v,hold:v.hold.map(r=>records.get(r))}));
      if(cars.some(v=>v.hold.some(r=>!r)))return null;
      return {world:Object.assign(Object.create(Object.getPrototypeOf(this)),{
        bookings,scenario:this.scenario,time:this.time,spatialVariant:this.spatialVariant,
        nearbyDispatch:this.nearbyDispatch,portMap:this.portMap,pathMemo:new Map(),footprintKeys:new WeakMap(),
        directPairPathContexts:new Map()
      }),cars};
    };
    const scenario=this.scenario;
    const score=(o,trip,start)=>{
      const service=trip.events.filter(e=>e.done);
      if(service.length!==2||service[0].done.kind!=="pickup"||service[1].done.kind!=="delivery"||
        service.some(e=>e.done.order!==o||!e.resources.includes(e.done.port))||
        service[0].done.port!==o.pickupPortId||service[1].done.port!==o.deliveryPortId)return null;
      const firstLoadAtS=start+service[0].t1, pickupAtS=start+service[0].t0, outAtS=start+service[1].t1;
      const outDueS=o.releaseAtS+finalOutLimitS;
      return {
        orderId:o.id,pickupAtS,firstLoadAtS,outAtS,outDueS,outSlackS:outDueS-outAtS,
        firstLoadMiss:firstLoadAtS>o.releaseAtS+600+M.EPS,
        pickupMiss:pickupAtS>o.releaseAtS+PICKUP_LIMIT_S+M.EPS,
        outMiss:outAtS>outDueS+M.EPS
      };
    };
    const prepare=(w,v,o,early,supplied)=>{
      if(expires()||!w.canCarry(o,v)||!D.cargoFits(profile(v),[o]))return null;
      let choice=supplied;
      if(!choice){
        const base=w.buildDelivery(v,[o],early);
        if(expires()||!base.valid)return null;
        const energy=w.predictEnergy(base);
        if(energy>v.energy-RESERVE)return null;
        const firstUnload=base.events.find(e=>e.done?.kind==="delivery")?.t1;
        if(!Number.isFinite(firstUnload))return null;
        const waitLimit=early?Math.min(330,scenario.durationS-this.time-firstUnload):undefined;
        if(early&&(!Number.isFinite(waitLimit)||waitLimit<0))return null;
        choice=w.planDeliveryEnd(v,base,energy,early,waitLimit);
      }
      const trip=choice?.trip,start=choice?.booking?.start;
      if(expires()||!trip?.valid||!(trip instanceof M.Trip)||trip.type!==v.type||
        !trip.events.length||!M.same(trip.events[0].from,v.at)||trip.events[0].fromHeading!==v.heading||
        !Number.isFinite(start)||start<this.time-M.EPS)return null;
      const after=v.energy-w.predictEnergy(trip);
      if(!Number.isFinite(after)||after-waitingEnergy(this.time,start)<RESERVE)return null;
      const pathEntries=w.tripEntries(trip),parking=w.tripParking(trip);
      const leave=new Set(v.hold);
      const wait=start>this.time+M.EPS?w.bookings.blocks([M.footprint(v.type,v.at,v.heading)],[],0,start-this.time):[];
      // Check departure waiting, all swept cells/resources, and indefinite terminal parking.
      const noConflict=(entries,at)=>!w.bookings.overlappingOwners(entries,at,ownsAny,leave).size;
      if(!noConflict(wait,this.time)||!noConflict(pathEntries,start)||!noConflict(parking,start))return null;
      const row=score(o,trip,start);
      return row?{row,trip,after,booking:{start,parking,pathEntries}}:null;
    };
    const evaluate=(assignment,stockFirst)=>{
      const stage=shadow();
      if(!stage||expires())return null;
      const {world:w,cars}=stage, rows=[];
      for(let i=0;i<2;i++){
        const car=cars[i];
        const result=prepare(w,car,assignment[i],i===0?firstRound:secondFirstRound,i===0?stockFirst:null);
        if(!result||expires())return null;
        // Reuse the actual native writer, not the instrumentation for published bookings.
        const route=assignment[i].pickupPortId+" → "+assignment[i].deliveryPortId;
        const label=result.trip.deliveryEnd?.bayId?route+" · 接单点 "+result.trip.deliveryEnd.bayId:route;
        applyNativeBooking(w,car,result.trip,label,result.booking);
        rows.push({...result,vehicleId:car.id});
      }
      for(const [i,result] of rows.entries()){
        if(!w.canRechargeFrom(cars[i],result.trip,[],result.booking.start+result.trip.seconds,result.after,deadlineMs)||
          expires())return null;
      }
      return {view:rows.map(({row,vehicleId,booking})=>({...row,vehicleId,startS:booking.start})),
        rows,cars,bookings:w.bookings};
    };
    const original=evaluate([a,b],originalChoice)?.view;
    if(!original||expires())return last("original-pair-unprepared");
    const late=original.find(row=>row.outMiss), other=original.find(row=>!row.outMiss);
    if(!late||!other)return last("no-single-out-to-rescue");
    const prepared=evaluate([b,a],null);
    const swapped=prepared?.view;
    if(!swapped||expires())return {...last("swapped-pair-unprepared"),original};
    if(swapped.some(row=>row.firstLoadMiss||row.outMiss||
      (row.pickupMiss&&!original.find(previous=>previous.orderId===row.orderId)?.pickupMiss))||
      swapped.find(row=>row.orderId===other.orderId).outSlackS<minSlackS-M.EPS){
      return {...last("saving-not-safe"),original,swapped};
    }
    const result={decision:"recommend-swap",publication:"none",rescuedOrderId:late.orderId,original,swapped};
    if(includeTransaction)result.transaction={originalState,realCars:[first,second],orders:[b,a],...prepared};
    return result;
  }
  // Optional CLI instrumentation can validate the chosen pair before any publication
  // and return a recorder to count precisely the two actually committed routes.
  reviewDirectPairPublication(_bookings,_rows){ return undefined; }
  #tryPublishDirectTwoOrder(first,second,originalChoice,options){
    const result=this.#stageDirectTwoOrder(first,second,originalChoice,options,true);
    if(result.decision!=="recommend-swap"||!result.transaction)return false;
    const tx=result.transaction;
    const {originalState:s,realCars:cars,orders,rows,bookings}=tx;
    const fresh=()=>this.time===s.time&&this.bookings===s.bookings&&this.pending===s.pending&&
      this.logs===s.logs&&this.metrics.dispatched===s.dispatched&&
      first.hold===s.firstHold&&second.hold===s.secondHold&&
      cars.every(v=>this.byId.get(v.id)===v&&v.phase==="idle"&&!v.plan&&!v.orderIds.length&&!v.cargo.length)&&
      orders.every(o=>o.status==="waiting"&&o.carrier===null&&this.pending.get(o.pickupPortId)?.includes(o));
    if(performance.now()>=options.deadlineMs||!fresh())return false;
    const pending=new Map(s.pending), dispatched=new Set(s.dispatched), logs=s.logs.slice();
    const writes=[[this,"bookings",bookings],[this,"pending",pending],[this,"logs",logs],
      [this.metrics,"dispatched",dispatched],[this,"nextRobot",options.nextRobot]];
    for(const [i,car] of cars.entries()){
      const order=orders[i], prepared=tx.cars[i], detail="1 件 · "+prepared.destination;
      const queue=pending.get(order.pickupPortId);
      if(queue.filter(o=>o===order).length!==1)return false;
      pending.set(order.pickupPortId,queue.filter(o=>o!==order));
      dispatched.add(car.id);
      const history=[{time:s.time,event:"接单",detail},...car.history].slice(0,20);
      logs.unshift({time:s.time,event:car.id+" · 接单",detail});
      writes.push([car,"hold",prepared.hold],[car,"plan",prepared.plan],
        [car,"destination",prepared.destination],[car,"orderIds",[order.id]],[car,"history",history],
        [car,"nextPlan",s.time+3],[order,"status","reserved"],[order,"carrier",car.id]);
      rows[i].trip.deliveryMission=true;
    }
    if(logs.length>80)logs.length=80;
    const ordinaryWrites=()=>writes.every(([target,key])=>Object.getOwnPropertyDescriptor(target,key)?.writable===true);
    if(performance.now()>=options.deadlineMs||!ordinaryWrites())return false;
    const record=this.reviewDirectPairPublication(bookings,rows.map(({trip,booking},i)=>({vehicle:cars[i],trip,booking})));
    if(!fresh()||!ordinaryWrites())return false;
    // Native own writable fields only, in one synchronous segment: no setters, callbacks,
    // per-car commit, async boundaries or independent mutation of third-party reservations.
    for(const [target,key,value] of writes)target[key]=value;
    record?.();
    return true;
  }
  freezeBurstFirstLoadLedger(ebbAt){
    const ledger=this.burstFirstLoadLedger;
    if(!ledger)return;
    const remaining=new Set();
    for(let i=0;i<this.orderIndex;i++){
      const o=this.orders[i];
      if(o.releaseAtS<ebbAt&&!ledger.firstComplete.has(o.id))remaining.add(o.id);
    }
    ledger.remaining=remaining;
    ledger.ebbAt=ebbAt;ledger.frozenCount=remaining.size;
    ledger.completeAt=remaining.size?null:this.time;
  }
  burstFirstLoadAuditSummary(){
    const ledger=this.burstFirstLoadLedger;
    if(!ledger)return null;
    const rows=[...ledger.firstComplete.values()];
    const counts={within600:0,after600Through603:0,after603:0};
    for(const row of rows){
      if(row.completedAt<=row.releaseAtS+600)counts.within600++;
      else if(row.completedAt<=row.releaseAtS+603)counts.after600Through603++;
      else counts.after603++;
    }
    return {ebbAt:ledger.ebbAt,frozenCount:ledger.frozenCount,completeAt:ledger.completeAt,
      remaining:ledger.remaining?[...ledger.remaining]:null,counts,rows};
  }
  burstFirstLoadExitStatus(){
    const q=this.burstFirstLoadLedger?.remaining;
    if(!this.burstFirstLoadLedger)return {state:"disabled",remaining:[]};
    if(!q)return {state:"not-started",remaining:[]};
    return {state:q.size?"pending":"complete",remaining:[...q]};
  }
  recordBurstFirstLoadGate(reason){
    const counts=this.burstFirstLoadGateCounts??=Object.create(null);
    counts[reason]=(counts[reason]??0)+1;
  }
  firstLoadRescueActive(){
    const q=this.scenario;
    return q.burstFirstLoad600===true&&q.commitWindowS==null&&
      this.coordinationVariant==="baseline"&&!this.coordination&&!this.relay&&
      !!q.burst&&this.burstPhase===2&&this.time>=q.burst.to&&
      (q.burstFirstLoadExit!==true||!!this.burstFirstLoadLedger?.remaining?.size);
  }
  chooseBurstFirstLoad600(original,quotes,budget){
    if(!original||!quotes?.length)return original;
    // The selected plan cannot compete with itself. Preserve the same audit
    // result without reading its events or spending the rescue budget.
    if(quotes.length===1&&quotes[0]===original){
      if(this.scenario.burstFirstLoadGateAudit===true)this.recordBurstFirstLoadGate("prepared-keep");
      return original;
    }
    const clock=performance.now(), limit=clock+Math.max(0,1-budget.checkMs);
    const grace=this.scenario.burstFirstLoadGraceS===3?3:0;
    const ebb=this.scenario.burst.to;
    // Only complete quotes prepared by this vehicle in the current dispatch.
    // No queue/fleet scans, extra planned routes, or new reservation searches.
    const read=(quote)=>{
      const events=quote.trip.events;
      if(!Number.isFinite(quote.booking.start)||quote.batch.length>8||events.length>96)return null;
      const facts=new Map(quote.batch.map(o=>[o,{}]));
      for(const e of events){
        if(performance.now()>=limit)return null;
        const f=facts.get(e.done?.order);
        if(!f)continue;
        const at=quote.booking.start+e.t1;
        if(!Number.isFinite(at))return null;
        if(e.done.kind==="pickup")f.load??=at;
        if(e.done.kind==="delivery"&&e.done.port===e.done.order.deliveryPortId)f.out=at;
      }
      return [...facts.values()].every(f=>Number.isFinite(f.load)&&Number.isFinite(f.out))?facts:null;
    };
    const audit=this.scenario.burstFirstLoadGateAudit===true;
    const keep=()=>{
      if(audit)this.recordBurstFirstLoadGate("prepared-keep");
      return original;
    };
    try{
      const before=read(original);
      if(!before)return keep();
      let pick=original, bestStrict=0, bestGrace=0;
      for(const quote of quotes){
        if(performance.now()>=limit)break;
        if(quote===original||quote.batch.length<original.batch.length)continue;
        const after=read(quote);
        // An original order may not be dropped, loaded later, or delivered later.
        if(!after||[...before].some(([o,old])=>{
          const next=after.get(o);
          return !next||next.load>old.load||next.out>old.out;
        }))continue;
        let strict=0, buffered=0;
        for(const [o,f] of after){
          if(o.releaseAtS>=ebb||!Number.isFinite(o.releaseAtS)||o.status!=="waiting"||
            o.parcel!=null||o.leg!=null||o.firstPickupStartS!==undefined||
            (this.scenario.burstFirstLoadExit===true&&!this.burstFirstLoadLedger?.remaining?.has(o.id)))continue;
          const prev=before.get(o)?.load??Infinity, due=o.releaseAtS+600;
          if(f.load<=due&&prev>due)strict++;
          else if(grace&&f.load<=due+grace&&prev>due+grace)buffered++;
        }
        if(strict>bestStrict||(strict===bestStrict&&buffered>bestGrace)){
          pick=quote;bestStrict=strict;bestGrace=buffered;
        }
      }
      if(pick===original)return keep();
      if(audit)this.recordBurstFirstLoadGate(bestStrict?"prepared-strict-selected":"prepared-buffer-selected");
      return pick;
    }finally{budget.checkMs+=performance.now()-clock}
  }
  dispatch(v,choices,firstRound,pair,old5Second=false){
    // Shared by all vehicles in one schedule pass: at most eight full quotes
    // retained from original work. The 1 ms check cutoff is cooperative, not
    // a hard wall time guarantee against synchronous process preemption.
    const rescue=!pair&&this.firstLoadRescuePass?.quotesLeft>0?this.firstLoadRescuePass:null;
    const prepared=rescue?[]:null;
    let best=null, needsEnergy=false;
    const planned=old5Second&&this.scenario.old5SecondPenQuote!==false&&!this.relay&&!this.coordination&&
      this.coordinationVariant==="baseline"?[]:null;
    for(const batch of this.deliveryCandidates(v,choices,firstRound)){
      const base=this.buildDelivery(v,batch,firstRound);
      if(!base.valid)continue;
      const baseEnergy=this.predictEnergy(base);
      if(baseEnergy>v.energy-RESERVE){needsEnergy=true;continue}
      const firstUnload=base.events.find(e=>e.done?.kind==="delivery").t1;
      const waitLimit=firstRound?Math.min(330,this.scenario.durationS-this.time-firstUnload):undefined;
      if(firstRound&&waitLimit<0)continue;
      const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit);
      if(!plan)continue;
      const {trip,booking}=plan, finish=booking.start+firstUnload;
      const projectedMisses=trip.events.filter(event=>event.done?.kind==="pickup"&&
        booking.start+event.t0>event.done.order.releaseAtS+PICKUP_LIMIT_S+M.EPS).length;
      const isBest=!best||projectedMisses<best.projectedMisses||
        (projectedMisses===best.projectedMisses&&finish<best.finish);
      if(isBest||planned||(rescue&&rescue.quotesLeft>0&&rescue.checkMs<1)){
        const candidate={trip,booking,batch,finish,projectedMisses};
        if(planned){candidate.old5WaitLimit=waitLimit;planned.push(candidate)}
        if(rescue&&rescue.quotesLeft>0&&rescue.checkMs<1){
          rescue.quotesLeft--;prepared.push(candidate);
        }
        if(isBest)best=candidate;
      }
      if(!projectedMisses&&(!firstRound||booking.start<=this.time+12))break;
    }
    if(!best){if(needsEnergy)this.charge(v);return}
    if(pair&&this.#tryPublishDirectTwoOrder(v,pair.second,best,{...pair,firstRound,deadlineMs:performance.now()+pair.budgetMs}))return true;
    if(planned)best=chooseOld5Prepared(this,v,best,planned,this.scenario.old5OutLimitS??300);
    if(prepared?.length&&rescue.checkMs<1)best=this.chooseBurstFirstLoad600(best,prepared,rescue);
    if(this.burstQueueRecoveryAtS!==undefined)this.preferBurstBacklog(v,best.trip,best.booking);
    this.#publishNativeDelivery(v,best);
  }
  #publishNativeDelivery(v,{trip,booking,batch}){
    const inlet=batch[0].pickupPortId;
    const route=inlet+" → "+[...new Set(batch.map(o=>o.deliveryPortId))].join(" / ");
    const label=trip.deliveryEnd?.bayId?route+" · 接单点 "+trip.deliveryEnd.bayId:route;
    trip.deliveryMission=true;
    this.commitBooking(v,trip,label,booking);
    for(const order of batch){order.status="reserved";order.carrier=v.id}
    this.pending.set(inlet,this.pending.get(inlet).filter(o=>!batch.includes(o)));
    v.orderIds=batch.map(o=>o.id);
    this.metrics.dispatched.add(v.id);
    this.note(v,"接单",batch.length+" 件 · "+label);
  }
  beginFault(){
    const config=this.scenario.fault,v=this.byId.get(config.robotId);
    v.phase="fault";
    this.fault={config,v,phase:"waiting",next:this.time};
    this.note(v,"故障停机","保留现场占用，等待小拖车");
  }
  scheduleTow(){
    const f=this.fault, damaged=f.v,tow=this.byId.get("T-小"), p=D.towProfiles[tow.type];
    const dock=D.repairs[f.config.repairIndex||0], stage=[46.7,damaged.at[1]];
    const offset=(D.nominal[damaged.type].length+D.nominal[tow.type].length)/2+D.nominal.couplerGap;
    const attach=[damaged.at[0]+offset,damaged.at[1]], carAt=[dock.port[0],dock.port[1]+D.nominal[damaged.type].length/2];
    const t=new M.Trip(tow.type,tow.at,tow.heading), id=damaged.id, consist={offset,type:damaged.type,id};
    this.drive(t,stage,tow,"towDrive");
    if(t.valid){
      t.turn("east","towDrive",p.uncoupledTurn90S);
      t.move(attach,p.uncoupledMps,"towDrive",{reverse:true});
      t.stop(f.config.couplingS,"coupling",["F-SVC"],{kind:"couple",id},[M.footprint(damaged.type,damaged.at,"east")]);
      const coupledAt=t.seconds;
      t.move([carAt[0],stage[1]],p.coupledMps,"towing",{consist});
      const fromCar=[t.point[0]-offset,t.point[1]], toCar=[t.point[0],t.point[1]-offset];
      const r=offset+M.radius(damaged.type);
      t.add(t.point,"south",p.coupledTurn90S,"towing",[
        [t.point[0]-r,t.point[1]-r,t.point[0]+r,t.point[1]+r]
      ],[dock.label],null,{id,from:fromCar,to:toCar,turn:true,offset});
      t.move([carAt[0],carAt[1]+offset],p.coupledMps,"towing",{reverse:true,resources:[dock.label],consist});
      t.stop(2.5,"towing",[dock.label],{kind:"repair",id,at:carAt,dock:dock.label},
        [M.footprint(damaged.type,carAt,"south")]);
      const repairAt=t.seconds;
      t.move([carAt[0],31.8],p.uncoupledMps,"clearRepair",{resources:[dock.label]});
      const exitPath=this.path(t,tow.home,[id,tow.id],{
        speed:p.uncoupledMps,turn90S:p.uncoupledTurn90S,
        candidateBoxes:[M.footprint(damaged.type,carAt,"south")]
      });
      t.follow(exitPath,p.uncoupledMps,"returning",p.uncoupledTurn90S);
      const carHold=this.bookings.blocks([M.footprint(damaged.type,carAt,"south")],[dock.label],repairAt,Infinity);
      const start=this.reserve(tow,t,dock.label,{extra:carHold,searchSeconds:360,ignore:[id]});
      if(start!==null){
        for(const hold of damaged.hold)hold.t1=start+coupledAt;
        damaged.hold=this.bookings.add(carHold,start,damaged.id);
        f.phase="scheduled";
        this.note(tow,"接到救援任务",id+" → "+dock.label);
        return;
      }
    }
    f.next=this.time+4.5;
  }
  complete(v,done,eventAt=this.time){
    if(!done)return;
    if(done.kind==="pickup"){
      const o=done.order;
      o.status="onboard";v.cargo.push(o);
      const ledger=this.burstFirstLoadLedger;
      if(ledger&&o.leg!==2){
        const original=o.parcel??o;
        const id=original.id;
        // Do not backdate a pickup processed after its event end, or grant
        // early completion when native event polling admits it within EPS.
        const completedAt=Math.max(this.time,eventAt);
        if(!ledger.firstComplete.has(id)){
          ledger.firstComplete.set(id,{id,releaseAtS:original.releaseAtS,completedAt});
        }
        if(ledger.remaining?.delete(id)&&!ledger.remaining.size)ledger.completeAt=completedAt;
      }
      if(o.parcel){
        o.parcel.status="onboard";o.parcel.carrier=v.id;
        if(o.leg===2){
          this.relay.metrics.retrieved++;
          this.relay.metrics.hubWaitS+=this.time-o.pickupS-o.parcel.relay.depositedAtS;
        }
      }
      return;
    }
    if(done.kind==="delivery"){
      const o=done.order;
      if(o.status!=="onboard"||o.deliveryPortId!==done.port)throw new Error("订单交付状态异常 "+o.id);
      v.cargo=v.cargo.filter(item=>item!==o);
      if(o.leg===1){
        this.relay.deposit(o,v);
        this.note(v,"中转入库",o.id+" → "+done.port);
        return;
      }
      o.status="delivered";o.deliveredAtS=this.time;v.delivered++;this.metrics.delivered++;
      if(o.leg===2){
        o.parcel.status="delivered";o.parcel.deliveredAtS=this.time;
        this.relay.metrics.completed++;
      }
      v.lastDeliveryPort=done.port;
      this.deliveryTimes.push(this.time);
      this.note(v,"送达",o.id+" → "+done.port);
      return;
    }
    if(done.kind==="charge"){
      v.energy=Math.max(v.energy,92);v.chargeCount++;this.metrics.charges++;
      this.note(v,"充电完成",done.dock);
      return;
    }
    const damaged=this.byId.get(done.id);
    if(done.kind==="couple"){
      damaged.phase="towed";
      this.note(v,"挂接完成",damaged.id);
    }
    if(done.kind==="repair"){
      damaged.phase="repair";damaged.at=done.at;damaged.heading="south";
      this.fault.phase="repair";
      this.fault.repairUntil=this.time+this.fault.config.repairS;
      this.note(damaged,"进入维修",done.dock);
    }
  }
  recordPickupStart(plan,event){
    if(event?.done?.kind==="pickup"&&plan.start+event.t0<=this.time+M.EPS){
      const order=event.done.order;
      order.firstPickupStartS??=plan.start+event.t0;
      if(order.leg===1)order.parcel.firstPickupStartS??=plan.start+event.t0;
      if(order.leg===2)order.parcel.relay.leg2PickupStartS??=plan.start+event.t0;
    }
  }
  updateVehicle(v){
    const plan=v.plan;
    if(!plan||this.time<plan.start-M.EPS)return;
    const elapsed=this.time-plan.start, events=plan.trip.events;
    while(plan.index<events.length&&events[plan.index].t1<=elapsed+M.EPS){
      const e=events[plan.index++];
      this.recordPickupStart(plan,e);
      const meters=M.distance(e.from,e.to);
      if(meters>0&&plan.trip.deliveryMission&&!plan.started){
        plan.started=true;
        if(!M.same(e.from,v.home)&&D.stagingBays.some(bay=>M.same(bay.at,e.from)))this.handoffMetrics.departuresFromStaging++;
      }
      v.meters+=meters;
      if(meters>0)v.distanceEvents++;
      if(profile(v))v.energy=Math.max(0,v.energy-meters*METER_ENERGY-(e.t1-e.t0)*SERVICE_ENERGY);
      v.at=e.to;v.heading=e.heading;
      this.coordination?.recordTraversal(e);
      if(e.car){
        const damaged=this.byId.get(e.car.id);damaged.at=e.car.to;damaged.heading=e.heading;
      }
      this.complete(v,e.done,plan.start+e.t1);
    }
    const upcomingService=events[plan.index];
    if(upcomingService?.done?.kind==="delivery")tryEtaSameOutAtService(this,v,plan,upcomingService);
    this.recordPickupStart(plan,events[plan.index]);
    if(plan.index===events.length){
      if(plan.deliveryPrefix){
        if(v.prefixOrders.some(order=>order.status!=="delivered")){
          v.plan=null;v.phase="awaitingPrefix";
          return;
        }
        v.prefixOrders=null;
      }else if(plan.trip.deliveryMission){
        const end=plan.trip.deliveryEnd;
        if(end?.bayId){
          this.handoffMetrics.localStops++;
          this.note(v,"抵达接单点",end.bayId+" · 靠近 "+v.lastDeliveryPort);
        }else this.handoffMetrics.homeStops++;
        this.handoffMetrics.emptyAfterDeliveryM+=end?.meters??events.filter(e=>e.state==="returning")
          .reduce((distance,e)=>distance+M.distance(e.from,e.to),0);
      }
      v.phase=profile(v)?"idle":"standby";
      v.plan=null;v.orderIds=[];v.destination=null;
    }
  }
  releaseOrders(){
    while(this.orderIndex<this.orders.length&&this.orders[this.orderIndex].releaseAtS<=this.time+M.EPS){
      const o=this.orders[this.orderIndex++];
      o.status="waiting";
      const job=this.relay?this.relay.release(o):o;
      this.pending.get(job.pickupPortId).push(job);this.metrics.released++;
    }
  }
  advance(until,includeSummary=true){
    while(this.time<until-M.EPS||this.nextSchedule<=this.time+M.EPS){
      const ends=this.vehicles.map(v=>v.plan&&this.time<v.plan.start-M.EPS?v.plan.start:
        v.plan?v.plan.start+v.plan.trip.events[v.plan.index].t1:Infinity);
      const atFault=this.scenario.fault&&this.fault===null?this.scenario.fault.atS:Infinity;
      const atRepair=this.fault?.phase==="repair"?this.fault.repairUntil:Infinity;
      const release=this.orders[this.orderIndex]?.releaseAtS??Infinity;
      const burst=this.scenario.burst;
      const modeChange=burst?(this.burstPhase===0?burst.from:this.burstPhase===1?burst.to:Infinity):Infinity;
      const previous=this.time;
      this.time=Math.min(until,this.nextSchedule,atFault,atRepair,release,modeChange,...ends);
      // Settle only elapsed powered, stationary time in the prior state.
      // Planned events retain their native accounting in updateVehicle().
      if(this.time>previous)for(const v of this.robots){
        if(v.phase==="fault"||v.phase==="towed"||v.phase==="repair")continue;
        const end=v.plan?Math.min(this.time,v.plan.start):this.time;
        if(end>previous)v.energy=Math.max(0,v.energy-waitingEnergy(previous,end));
      }
      let enteredEbb=false;
      if(this.time>=modeChange-M.EPS){
        this.burstPhase++;
        if(this.burstPhase===2){
          enteredEbb=true;
          this.observeBurstQueueRecovery();
        }
        this.log(this.burstPhase===1?"双十一爆单开始":"恢复正常到货",this.burstPhase===1?"供包速率 ×2.5":"供包速率 ×1");
      }
      this.releaseOrders();
      // The tolerance can put release and ebb in the same tick. Include any
      // just-released pre-ebb order, but not orders stamped exactly at ebb.
      if(enteredEbb)this.freezeBurstFirstLoadLedger(burst.to);
      for(const v of this.vehicles)this.updateVehicle(v);
      if(this.time>=atFault-M.EPS)this.beginFault();
      if(this.time>=atRepair-M.EPS){
        this.fault.phase="done";this.fault.v.phase="idle";this.metrics.repairs++;
        this.note(this.fault.v,"维修完成","已归还调度车队");
      }
      if(this.time>=this.nextSchedule-M.EPS){
        this.schedule();this.nextSchedule+=WAIT_TICK;
      }
      const moving=this.vehicles.filter(v=>{
        const e=v.plan?.trip.events[v.plan.index];
        return e&&this.time>=v.plan.start&&M.distance(e.from,e.to)>M.EPS;
      }).length;
      this.metrics.peakMoving=Math.max(this.metrics.peakMoving,moving);
      if(this.time>=until-M.EPS)break;
    }
    return includeSummary?this.summary():undefined;
  }
  pose(v){
    const plan=v.plan,e=plan?.trip.events[plan.index];
    if(e&&this.time>=plan.start){
      const f=Math.min(1,Math.max(0,(this.time-plan.start-e.t0)/(e.t1-e.t0)));
      return {at:M.interpolate(e.from,e.to,f),heading:e.heading,angle:M.turningAngle(e.fromHeading,e.heading,f),phase:e.state,
        speed:M.distance(e.from,e.to)/(e.t1-e.t0)};
    }
    if(v.phase==="towed"){
      const tow=this.tows.find(a=>a.plan?.trip.events[a.plan.index]?.car?.id===v.id);
      if(tow){
        const move=tow.plan.trip.events[tow.plan.index],f=Math.min(1,Math.max(0,(this.time-tow.plan.start-move.t0)/(move.t1-move.t0)));
        const at=move.car.turn?[move.from[0]-move.car.offset*Math.cos(f*Math.PI/2),move.from[1]-move.car.offset*Math.sin(f*Math.PI/2)]:
          M.interpolate(move.car.from,move.car.to,f);
        const distance=move.car.turn?move.car.offset*Math.PI/2:M.distance(move.car.from,move.car.to);
        return {at,heading:move.heading,angle:M.turningAngle(move.fromHeading,move.heading,f),phase:v.phase,
          speed:distance/(move.t1-move.t0)};
      }
    }
    return {at:v.at,heading:v.heading,angle:M.ANGLES[v.heading],phase:plan?"planned":v.phase,speed:0};
  }
  energyAt(v){
    const event=v.plan?.trip.events[v.plan.index];
    if(event?.state!=="charging")return v.energy;
    return Math.min(92,v.energy+Math.max(0,this.time-v.plan.start-event.t0)*1.1);
  }
  pickupSummary(){
    const counts={limitS:PICKUP_LIMIT_S,onTime:0,lateStarted:0,overdueUnstarted:0,notDueUnstarted:0};
    for(let i=0;i<this.orderIndex;i++){
      const order=this.orders[i], due=order.releaseAtS+PICKUP_LIMIT_S;
      if(order.firstPickupStartS!==undefined){
        if(order.firstPickupStartS<=due+M.EPS)counts.onTime++;
        else counts.lateStarted++;
      }else if(this.time>=due-M.EPS)counts.overdueUnstarted++;
      else counts.notDueUnstarted++;
    }
    return {...counts,violations:counts.lateStarted+counts.overdueUnstarted};
  }
  summary(){
    const backwardLimit=this.time-60;
    let firstRecent=this.deliveryTimes.length;
    while(firstRecent>0&&this.deliveryTimes[firstRecent-1]>backwardLimit)firstRecent--;
    const backlog=this.metrics.released-this.metrics.delivered;
    const pending=[...this.pending.values()].reduce((n,a)=>n+a.length,0);
    const onboard=this.vehicles.reduce((n,v)=>n+v.cargo.length,0);
    return {time:rounded(this.time),released:this.metrics.released,delivered:this.metrics.delivered,
      backlog,pending,onboard,reserved:backlog-pending-onboard,
      localStops:this.handoffMetrics.localStops,homeStops:this.handoffMetrics.homeStops,
      departuresFromStaging:this.handoffMetrics.departuresFromStaging,
      emptyAfterDeliveryM:rounded(this.handoffMetrics.emptyAfterDeliveryM),
      deliveredInLastMinute:this.deliveryTimes.length-firstRecent,
      waitingToDepart:this.robots.filter(v=>v.plan&&v.plan.start>this.time).length,
      moving:this.vehicles.filter(v=>this.pose(v).speed>0).length,peakMoving:this.metrics.peakMoving,
      dispatchedRobots:this.metrics.dispatched.size,activeRobots:this.robots.filter(v=>v.distanceEvents>0).length,servedRobots:this.robots.filter(v=>v.delivered>0).length,checkout:this.metrics.checkout.size,charges:this.metrics.charges,repairs:this.metrics.repairs};
  }
}
globalThis.WarehouseSimulation={World,LABELS};
(function(){
 const modules={"public":function(require,module){
"use strict";
/*
 * CoPatrol public energy check - phase 1, isolated module.
 *
 * This file is intentionally standalone: it does not require the engine, does not
 * mutate a vehicle, a plan or a reservation, and does not start a path search.
 * Native action records (M.Trip events) can be passed in directly; the engine
 * remains the owner of validation, reservations, dispatch and charging.
 *
 * Public entry points:
 *   segmentEnergy(input)      one segment with a fixed cargo weight
 *   candidateEnergy(input)    a candidate from "now" through its planned actions
 */
(function initPublicEnergy(global) {
  const EPS = 1e-9;

  // Original native thresholds. They are recorded, not changed. RESERVE is 10 in
  // engine/simulation.js; 27 is the dispatch low-battery gate; 2 is the existing
  // charge-planning buffer. None of them is used to alter native rules here.
  const NATIVE_LIMITS = Object.freeze({
    dispatchLowBattery: 27,
    safetyReserve: 10,
    chargePlanningBuffer: 2
  });

  const CONSTANTS = Object.freeze({
    idleEnergyPerSecond: IDLE_ENERGY,
    actionEnergyPerSecond: 0.015,
    meterEnergyPerMeter: 0.085,
    cargoWeightFactor: 0.20,
    turnEnergyPer90: 0.020,
    terrainFactor: 1.00,
    maxCargoRatioForBound: 1.00,
    safetyReserve: NATIVE_LIMITS.safetyReserve
  });

  const DIRECTIONS = ["north", "east", "south", "west"];

  function numberOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
  }

  function quarterTurns(fromHeading, toHeading) {
    const from = DIRECTIONS.indexOf(fromHeading);
    const to = DIRECTIONS.indexOf(toHeading);
    if (from < 0 || to < 0) return 0;
    const diff = Math.abs(from - to);
    return Math.min(diff, 4 - diff);
  }

  function actionSeconds(action) {
    if (Number.isFinite(action.t0) && Number.isFinite(action.t1)) return action.t1 - action.t0;
    if (Number.isFinite(action.seconds)) return action.seconds;
    if (Number.isFinite(action.durationS)) return action.durationS;
    return 0;
  }

  function actionDistanceM(action) {
    if (Number.isFinite(action.distanceM)) return Math.max(0, action.distanceM);
    if (Array.isArray(action.from) && Array.isArray(action.to)) {
      return Math.hypot(action.to[0] - action.from[0], action.to[1] - action.from[1]);
    }
    return 0;
  }

  function actionTurn90(action) {
    if (Number.isFinite(action.turn90)) return Math.max(0, action.turn90);
    if (Number.isFinite(action.minTurn90)) return Math.max(0, action.minTurn90);
    if (Number.isFinite(action.turnAngleDeg)) {
      const normalized = ((action.turnAngleDeg % 360) + 360) % 360;
      const q = normalized / 90;
      return Math.min(q, 4 - q);
    }
    if (action.fromHeading && action.heading && action.fromHeading !== action.heading) {
      return quarterTurns(action.fromHeading, action.heading);
    }
    return 0;
  }

  function normalizeKind(kind) {
    const value = String(kind || "").toLowerCase();
    if (["wait", "idle", "hold", "waiting", "yield"].includes(value)) return "wait";
    if (["move", "travel", "drive", "driving", "chargeDrive", "pickupDrive", "deliveryDrive"].includes(value)) return "move";
    if (["turn", "turning", "maneuver"].includes(value)) return "turn";
    if (["load", "pickup", "loading"].includes(value)) return "load";
    if (["unload", "delivery", "dropoff", "unloading"].includes(value)) return "unload";
    if (["charge", "charging", "service", "checkout", "couple", "repair"].includes(value)) return "service";
    return "wait";
  }

  function classifyAction(action) {
    if (!action || typeof action !== "object") throw new TypeError("action must be an object");
    if (action.kind) return normalizeKind(action.kind);
    const doneKind = action.done && action.done.kind;
    if (doneKind === "pickup") return "load";
    if (doneKind === "delivery") return "unload";
    if (doneKind === "charge") return "service";
    if (doneKind === "couple" || doneKind === "repair") return "service";
    const distanceM = actionDistanceM(action);
    const turn90 = actionTurn90(action);
    if (distanceM > EPS) return "move";
    if (turn90 > EPS) return "turn";
    return "wait";
  }

  function effectiveCargoRatio(cargoWeightKg, ratedMaxKg) {
    if (!Number.isFinite(cargoWeightKg) || cargoWeightKg < -EPS) {
      throw new RangeError("cargoWeightKg must be a non-negative finite number");
    }
    if (!Number.isFinite(ratedMaxKg) || ratedMaxKg <= 0) {
      throw new RangeError("ratedMaxKg must be a positive finite number");
    }
    // Deliberately no clamp. An overloaded candidate keeps its real weight; the
    // native cargoFits / deliveryPrefix checks remain the only rejection gate.
    return cargoWeightKg / ratedMaxKg;
  }

  function segmentFromAction(action, cargoWeightKg, ratedMaxKg, terrainFactor) {
    const kind = classifyAction(action);
    const seconds = actionSeconds(action);
    if (seconds < -EPS) throw new RangeError("action duration must not be negative");
    const distanceM = kind === "move" ? actionDistanceM(action) : 0;
    const turn90 = kind === "wait" ? 0 : actionTurn90(action);
    const ratio = effectiveCargoRatio(cargoWeightKg, ratedMaxKg);
    const idleSeconds = kind === "wait" ? Math.max(0, seconds) : 0;
    const actionSecondsValue = kind === "wait" ? 0 : Math.max(0, seconds);
    const idleEnergy = idleSeconds * CONSTANTS.idleEnergyPerSecond;
    const actionEnergy = actionSecondsValue * CONSTANTS.actionEnergyPerSecond;
    const perMeter = CONSTANTS.meterEnergyPerMeter *
      (1 + CONSTANTS.cargoWeightFactor * ratio) * terrainFactor;
    const travelEnergy = distanceM * perMeter;
    const turnEnergy = turn90 * CONSTANTS.turnEnergyPer90;
    return {
      kind,
      seconds: Math.max(0, seconds),
      distanceM,
      turn90,
      cargoWeightKg,
      ratedMaxKg,
      cargoRatio: ratio,
      overloaded: ratio > 1 + EPS,
      base: {
        idleSeconds,
        actionSeconds: actionSecondsValue,
        idleEnergy,
        actionEnergy,
        energy: idleEnergy + actionEnergy
      },
      travel: {
        distanceM,
        cargoRatio: ratio,
        loadFactor: 1 + CONSTANTS.cargoWeightFactor * ratio,
        perMeter,
        terrainFactor,
        energy: travelEnergy
      },
      turn: {
        turn90,
        per90: CONSTANTS.turnEnergyPer90,
        energy: turnEnergy
      },
      total: idleEnergy + actionEnergy + travelEnergy + turnEnergy
    };
  }

  function aggregateSegment(segments, cargoWeightKg, ratedMaxKg, terrainFactor) {
    const out = {
      kind: segments.length === 1 ? segments[0].kind : "mixed",
      seconds: 0,
      distanceM: 0,
      turn90: 0,
      cargoWeightKg,
      ratedMaxKg,
      cargoRatio: effectiveCargoRatio(cargoWeightKg, ratedMaxKg),
      overloaded: cargoWeightKg > ratedMaxKg + EPS,
      base: { idleSeconds: 0, actionSeconds: 0, idleEnergy: 0, actionEnergy: 0, energy: 0 },
      travel: { distanceM: 0, cargoRatio: 0, loadFactor: 0, perMeter: 0, terrainFactor, energy: 0 },
      turn: { turn90: 0, per90: CONSTANTS.turnEnergyPer90, energy: 0 },
      total: 0,
      segments
    };
    out.travel.cargoRatio = out.cargoRatio;
    out.travel.loadFactor = 1 + CONSTANTS.cargoWeightFactor * out.cargoRatio;
    out.travel.perMeter = CONSTANTS.meterEnergyPerMeter * out.travel.loadFactor * terrainFactor;
    for (const seg of segments) {
      out.seconds += seg.seconds;
      out.distanceM += seg.distanceM;
      out.turn90 += seg.turn90;
      out.base.idleSeconds += seg.base.idleSeconds;
      out.base.actionSeconds += seg.base.actionSeconds;
      out.base.idleEnergy += seg.base.idleEnergy;
      out.base.actionEnergy += seg.base.actionEnergy;
      out.base.energy += seg.base.energy;
      out.travel.energy += seg.travel.energy;
      out.turn.energy += seg.turn.energy;
      out.total += seg.total;
    }
    out.travel.distanceM = out.distanceM;
    out.turn.turn90 = out.turn90;
    return out;
  }

  /*
   * One segment. Either pass `actions` (native events or simple actions), or
   * aggregate `seconds` / `displacementM` / `turn90` for a single motion.
   * The cargo weight is fixed for this segment; use candidateEnergy when loading
   * or unloading changes the weight inside one route.
   */
  function segmentEnergy(input) {
    if (!input || typeof input !== "object") throw new TypeError("segmentEnergy input must be an object");
    const cargoWeightKg = numberOr(input.cargoWeightKg, numberOr(input.cargoStartKg, 0));
    const ratedMaxKg = numberOr(input.ratedMaxKg, numberOr(input.ratedMaxWeightKg, NaN));
    const terrainFactor = numberOr(input.terrainFactor, CONSTANTS.terrainFactor);
    if (!(terrainFactor > 0)) throw new RangeError("terrainFactor must be positive");
    let actions;
    if (Array.isArray(input.actions)) {
      actions = input.actions;
    } else {
      const seconds = numberOr(input.seconds, numberOr(input.durationS, 0));
      const distanceM = numberOr(input.displacementM, numberOr(input.distanceM, 0));
      const turn90 = numberOr(input.turn90, numberOr(input.minTurn90, NaN));
      const kind = input.kind ||
        (distanceM > EPS ? "move" : Number.isFinite(turn90) && turn90 > EPS ? "turn" : "wait");
      const action = {
        kind,
        seconds,
        distanceM,
        fromHeading: input.fromHeading,
        heading: input.heading,
        turnAngleDeg: input.turnAngleDeg
      };
      if (Number.isFinite(turn90)) action.turn90 = turn90;
      actions = [action];
    }
    const segments = actions.map(action =>
      segmentFromAction(action, cargoWeightKg, ratedMaxKg, terrainFactor));
    return aggregateSegment(segments, cargoWeightKg, ratedMaxKg, terrainFactor);
  }

  function actionWeightDelta(action, kind) {
    if (Number.isFinite(action.weightDeltaKg)) return action.weightDeltaKg;
    if (kind === "load" && Number.isFinite(action.loadKg)) return action.loadKg;
    if (kind === "unload" && Number.isFinite(action.unloadKg)) return -Math.abs(action.unloadKg);
    const doneKind = action.done && action.done.kind;
    const orderWeight = action.done && action.done.order && action.done.order.weightKg;
    if (Number.isFinite(orderWeight)) {
      if (doneKind === "pickup") return orderWeight;
      if (doneKind === "delivery") return -orderWeight;
    }
    return 0;
  }

  function initialCargoWeight(input) {
    if (Number.isFinite(input.cargoWeightKg)) return input.cargoWeightKg;
    if (Array.isArray(input.cargoOrders)) {
      return input.cargoOrders.reduce((sum, order) => {
        if (!order || !Number.isFinite(order.weightKg)) {
          throw new RangeError("cargoOrders entries need a finite weightKg");
        }
        return sum + order.weightKg;
      }, 0);
    }
    return 0;
  }

  function candidateStartPose(input, actions) {
    if (Array.isArray(input.at) && input.heading) {
      return { at: [...input.at], heading: input.heading };
    }
    const first = actions[0];
    if (first && Array.isArray(first.from) && first.fromHeading) {
      return { at: [...first.from], heading: first.fromHeading };
    }
    if (first && Array.isArray(first.at) && first.heading) {
      return { at: [...first.at], heading: first.heading };
    }
    throw new TypeError("candidateEnergy needs a start pose (at + heading) or a first action with from/fromHeading");
  }

  /*
   * A candidate from `nowS` through the end of its planned actions.
   *
   * - pre-booking wait and in-plan wait are both charged at 0.003/s, once;
   * - travel / loading / unloading / turning use the 0.015/s base, not 0.003;
   * - the cargo weight changes only after a load or unload is complete;
   * - `nowS` must not be after `bookingStartS` (the candidate is a pre-commit
   *   estimate; the EnergyLedger settles it forward in time).
   */
  function candidateEnergy(input) {
    if (!input || typeof input !== "object") throw new TypeError("candidateEnergy input must be an object");
    const nowS = numberOr(input.nowS, NaN);
    if (!Number.isFinite(nowS)) throw new RangeError("candidateEnergy needs a finite nowS");
    const bookingStartS = numberOr(input.bookingStartS,
      numberOr(input.booking && input.booking.start,
        numberOr(input.reservationStartS, nowS)));
    if (bookingStartS < nowS - EPS) {
      throw new RangeError("bookingStartS must not precede nowS");
    }
    const energy = numberOr(input.energy, numberOr(input.currentEnergy, NaN));
    if (!Number.isFinite(energy)) throw new RangeError("candidateEnergy needs a finite current energy");
    const ratedMaxKg = numberOr(input.ratedMaxKg, numberOr(input.ratedMaxWeightKg, NaN));
    if (!Number.isFinite(ratedMaxKg) || ratedMaxKg <= 0) {
      throw new RangeError("candidateEnergy needs a positive ratedMaxKg");
    }
    const terrainFactor = numberOr(input.terrainFactor, CONSTANTS.terrainFactor);
    if (!(terrainFactor > 0)) throw new RangeError("terrainFactor must be positive");
    const actions = Array.isArray(input.actions) ? input.actions : [];
    const pose = candidateStartPose(input, actions);
    let cargoWeightKg = initialCargoWeight(input);
    if (cargoWeightKg < -EPS) throw new RangeError("cargo weight must not be negative");

    const segments = [];
    let cursor = bookingStartS;

    function pushWait(startS, endS, planned, reason) {
      if (endS <= startS + EPS) return;
      const seconds = endS - startS;
      segments.push({
        index: segments.length,
        kind: "wait",
        planned,
        reason,
        startS,
        endS,
        seconds,
        distanceM: 0,
        turn90: 0,
        cargoWeightKg,
        ratedMaxKg,
        base: {
          idleSeconds: seconds,
          actionSeconds: 0,
          idleEnergy: seconds * CONSTANTS.idleEnergyPerSecond,
          actionEnergy: 0,
          energy: seconds * CONSTANTS.idleEnergyPerSecond
        },
        travel: { distanceM: 0, cargoRatio: cargoWeightKg / ratedMaxKg, loadFactor: 1, perMeter: 0, terrainFactor, energy: 0 },
        turn: { turn90: 0, per90: CONSTANTS.turnEnergyPer90, energy: 0 },
        total: seconds * CONSTANTS.idleEnergyPerSecond
      });
    }

    // Pre-booking wait: counted once, at the vehicle's current pose.
    pushWait(nowS, bookingStartS, false, "preBooking");

    for (const action of actions) {
      const seconds = actionSeconds(action);
      if (seconds < -EPS) throw new RangeError("action duration must not be negative");
      const relativeStart = Number.isFinite(action.t0) ? bookingStartS + action.t0 : cursor;
      const relativeEnd = Number.isFinite(action.t1) ? bookingStartS + action.t1 : relativeStart + Math.max(0, seconds);
      if (relativeStart < cursor - EPS) {
        throw new RangeError("candidate actions overlap or are out of order near t=" + relativeStart);
      }
      if (relativeStart > cursor + EPS) {
        // In-plan wait: the vehicle waits at the previous action's end pose.
        pushWait(cursor, relativeStart, true, "inPlanGap");
        cursor = relativeStart;
      }
      const kind = classifyAction(action);
      const segment = segmentFromAction(action, cargoWeightKg, ratedMaxKg, terrainFactor);
      segment.index = segments.length;
      segment.planned = true;
      segment.startS = relativeStart;
      segment.endS = relativeEnd;
      segment.action = action;
      segments.push(segment);

      // Weight changes only when the service event is complete. The service
      // event itself is charged with the weight that entered it.
      if (Number.isFinite(action.cargoWeightAfterKg)) {
        if (action.cargoWeightAfterKg < -EPS) throw new RangeError("cargoWeightAfterKg must not be negative");
        cargoWeightKg = action.cargoWeightAfterKg;
      } else {
        cargoWeightKg += actionWeightDelta(action, kind);
        if (cargoWeightKg < -EPS) {
          throw new RangeError("cargo weight would become negative after " + kind + " at t=" + relativeEnd);
        }
      }
      if (Array.isArray(action.to)) pose.at = [...action.to];
      if (action.heading) pose.heading = action.heading;
      cursor = relativeEnd;
    }

    const total = segments.reduce((sum, segment) => sum + segment.total, 0);
    const base = segments.reduce((acc, segment) => {
      acc.idleSeconds += segment.base.idleSeconds;
      acc.actionSeconds += segment.base.actionSeconds;
      acc.idleEnergy += segment.base.idleEnergy;
      acc.actionEnergy += segment.base.actionEnergy;
      acc.energy += segment.base.energy;
      return acc;
    }, { idleSeconds: 0, actionSeconds: 0, idleEnergy: 0, actionEnergy: 0, energy: 0 });
    const travel = {
      distanceM: segments.reduce((sum, segment) => sum + segment.travel.distanceM, 0),
      energy: segments.reduce((sum, segment) => sum + segment.travel.energy, 0)
    };
    const turn = {
      turn90: segments.reduce((sum, segment) => sum + segment.turn.turn90, 0),
      energy: segments.reduce((sum, segment) => sum + segment.turn.energy, 0)
    };
    const cargoWeightKgStart = initialCargoWeight(input);
    return {
      nowS,
      bookingStartS,
      endS: cursor,
      energy,
      endEnergy: energy - total,
      actions,
      ratedMaxKg,
      terrainFactor,
      cargoWeightKg: cargoWeightKgStart,
      cargoWeightKgStart,
      cargoWeightKgEnd: Math.max(0, cargoWeightKg),
      at: pose.at,
      heading: pose.heading,
      preWaitS: segments.filter(segment => segment.reason === "preBooking")
        .reduce((sum, segment) => sum + segment.seconds, 0),
      planWaitS: segments.filter(segment => segment.planned && segment.kind === "wait")
        .reduce((sum, segment) => sum + segment.seconds, 0),
      base,
      travel,
      turn,
      baseEnergy: base.energy,
      travelEnergy: travel.energy,
      turnEnergy: turn.energy,
      total,
      segments
    };
  }

  const API = {
    constants: CONSTANTS,
    nativeLimits: NATIVE_LIMITS,
    classifyAction,
    actionSeconds,
    actionDistanceM,
    actionTurn90,
    segmentEnergy,
    candidateEnergy
  };

  if (typeof module === "object" && module.exports) module.exports = API;
  global.WarehousePublicEnergy = API;
})(globalThis);

},
"gate":function(require,module){
"use strict";
/*
 * Two-layer "when to check" gate for 15A.
 *
 * It does not change route, parking, reservation, priority or energy deduction.
 * It only decides whether this candidate may defer the native charge probe.
 */
const PE = require("../src/public-energy.js");
const RESERVE = PE.constants.safetyReserve; // 10
const CHARGE_BUFFER = 2;                    // original native buffer
const CLEAR_MARGIN = 2;                     // "wide" vs "at the line"
const TRIAL_PERCENT = 50;
const MAX_METER_ENERGY = PE.constants.meterEnergyPerMeter * (1 + PE.constants.cargoWeightFactor); // 0.102
const EPS = 1e-9;

function D() { return globalThis.WarehouseData; }
function round6(value) {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : value;
}
function typeUpper(type) {
  const profile = D().transportProfiles[type];
  if (!profile) throw new Error("unknown type " + type);
  const travel = PE.constants.actionEnergyPerSecond + MAX_METER_ENERGY * profile.emptyMps;
  const turn = PE.constants.actionEnergyPerSecond + PE.constants.turnEnergyPer90 / profile.turn90S;
  const idle = PE.constants.idleEnergyPerSecond;
  return {
    type,
    maxPerSecond: Math.max(travel, turn, idle),
    travel: round6(travel),
    turn: round6(turn),
    idle,
    maxSpeedMps: profile.emptyMps,
    turn90S: profile.turn90S,
    maxKg: profile.maxKg
  };
}
function roughRound({ type, battery, timeBoundS, candidates, trialPercent = TRIAL_PERCENT }) {
  const max = typeUpper(type);
  const upper = max.maxPerSecond * timeBoundS;
  let maxRetreat = 0;
  let budgetKnown = candidates.length > 0;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.retreatEnergyBudget) || !Number.isFinite(candidate.waitBudgetS)) {
      budgetKnown = false;
      break;
    }
    maxRetreat = Math.max(maxRetreat,
      candidate.retreatEnergyBudget + candidate.waitBudgetS * PE.constants.idleEnergyPerSecond);
  }
  const required = budgetKnown ? upper + maxRetreat + RESERVE + CHARGE_BUFFER : null;
  const line = required === null ? trialPercent : Math.max(trialPercent, required);
  const durationCovered = candidates.every(candidate =>
    Number.isFinite(candidate.durationS) && candidate.durationS <= timeBoundS + EPS);
  const allIndependent = candidates.length > 0 && candidates.every(candidate =>
    candidate.dependsOnImmediateCharge === false);
  const covered = budgetKnown && durationCovered && allIndependent && battery > line;
  return {
    layer: "rough",
    type,
    battery: round6(battery),
    timeBoundS,
    trialPercent,
    maxPerSecond: round6(max.maxPerSecond),
    upper: round6(upper),
    maxRetreat: round6(maxRetreat),
    required: required === null ? null : round6(required),
    line: round6(line),
    durationCovered,
    budgetKnown,
    allIndependent,
    covered,
    advice: covered ? "defer-all" : "fine-layer",
    reason: covered ? [] :
      [!durationCovered && "duration-outside-bound",
        !budgetKnown && "retreat-budget-unknown",
        !allIndependent && "immediate-charge-dependency-not-cleared",
        battery <= line && "battery-not-above-line"].filter(Boolean)
  };
}
function fineCandidate({ candidate, type, battery, nowS = 0 }) {
  const end = PE.candidateEnergy({
    nowS,
    bookingStartS: candidate.bookingStartS,
    energy: battery,
    cargoWeightKg: candidate.cargoWeightKgStart,
    ratedMaxKg: candidate.ratedMaxKg,
    at: candidate.prefix.events[0].from,
    heading: candidate.prefix.events[0].fromHeading,
    actions: candidate.prefix.events
  });
  if (end.endEnergy < RESERVE) {
    return {
      layer: "fine",
      candidateId: candidate.id,
      endBattery: round6(end.endEnergy),
      decision: "early-stop",
      reasons: ["cannot-reach-next-replan"],
      nativeChargeCalls: 0
    };
  }
  if (!Number.isFinite(candidate.retreatEnergyBudget) || !Number.isFinite(candidate.waitBudgetS)) {
    return {
      layer: "fine",
      candidateId: candidate.id,
      endBattery: round6(end.endEnergy),
      decision: "probe",
      reasons: ["retreat-budget-unknown"],
      nativeChargeCalls: 1
    };
  }
  const retreatUpper = candidate.retreatEnergyBudget +
    candidate.waitBudgetS * PE.constants.idleEnergyPerSecond;
  const margin = end.endEnergy - retreatUpper - RESERVE;
  const reasons = [];
  if (candidate.dependsOnImmediateCharge === true) reasons.push("depends-on-immediate-charge");
  else if (candidate.dependsOnImmediateCharge !== false) reasons.push("immediate-charge-dependency-unknown");
  if (margin <= CLEAR_MARGIN + EPS) reasons.push("margin-at-line");
  return {
    layer: "fine",
    candidateId: candidate.id,
    endBattery: round6(end.endEnergy),
    retreatUpper: round6(retreatUpper),
    waitEnergy: round6(candidate.waitBudgetS * PE.constants.idleEnergyPerSecond),
    safetyMargin: RESERVE,
    margin: round6(margin),
    decision: reasons.length ? "probe" : "defer",
    reasons,
    nativeChargeCalls: reasons.length ? 1 : 0
  };
}
module.exports = {
  RESERVE,
  CHARGE_BUFFER,
  CLEAR_MARGIN,
  TRIAL_PERCENT,
  typeUpper,
  roughRound,
  fineCandidate
};

},
"lookup":function(require,module){
"use strict";
/* Runtime lookup only: no path search, no dock reservation, no occupancy claim. */

const V = require("./version.cjs");

function round3(value) { return Math.round(value * 1e3) / 1e3; }
function keyFor({ type, endpoint, heading }) {
  return [type, round3(endpoint[0]).toFixed(3), round3(endpoint[1]).toFixed(3), heading].join("|");
}
function lookupBudget(table, input) {
  return lookupWithStale(table, input, () => V.staleReasons(table));
}
function lookupWithStale(table, {
  type, endpoint, heading, expectedWaitS = null,
  dynamicOccupancy = false, estimated = true
} = {}, getStale) {
  if (!table) return { status: "unknown", reason: "no-table", evidence: "unknown" };
  const stale = getStale();
  if (stale.length) {
    return { status: "unknown", reason: "stale-table", stale, evidence: "unknown" };
  }
  if (dynamicOccupancy === true) {
    return { status: "unknown", reason: "dynamic-occupancy", evidence: "unknown" };
  }
  if (estimated !== true) {
    return { status: "unknown", reason: "estimate-uncertain", evidence: "unknown" };
  }
  const key = keyFor({ type, endpoint, heading });
  const raw = table.rows[key];
  if (!raw) return { status: "unknown", reason: "no-entry", key, evidence: "unknown" };
  const row = Array.isArray(raw) ? {
    waitBudgetS: raw[0],
    maxBudget: raw[1],
    lowerBound: raw[2],
    nearestDock: raw[3],
    nearestBudget: raw[4],
    maxDock: raw[5],
    routeCoverage: raw[6]
  } : raw;
  if (expectedWaitS !== null && Number.isFinite(expectedWaitS) &&
    expectedWaitS > row.waitBudgetS + 1e-9) {
    return {
      status: "unknown", reason: "wait-over-budget", key,
      expectedWaitS, waitBudgetS: row.waitBudgetS, evidence: "unknown"
    };
  }
  if (!Number.isFinite(row.maxBudget) || !Number.isFinite(row.lowerBound)) {
    return { status: "unknown", reason: "budget-invalid", key, evidence: "unknown" };
  }
  return {
    status: "static-budget",
    key,
    evidence: "static-route-supported",
    budget: row.maxBudget,
    budgetNoWait: row.maxBudget - row.waitBudgetS * 0.003,
    lowerBound: row.lowerBound,
    nearestDock: row.nearestDock,
    nearestBudget: row.nearestBudget,
    maxDock: row.maxDock,
    waitBudgetS: row.waitBudgetS,
    routeCoverage: row.routeCoverage,
    routeSupported: true,
    dockAvailable: null,
    row
  };
}
// Cache only the immutable-table version verdict. Require an explicit revision
// owned by a frozen runner; missing or invalid revision keeps old behavior.
function createTickLookup(table, getStaticRevision) {
  const memo = new WeakMap();
  return (world, input) => {
    if (typeof getStaticRevision !== "function" || !world ||
        typeof world !== "object" || !Number.isFinite(world.time)) {
      return lookupBudget(table, input);
    }
    const revision = getStaticRevision(world);
    if (typeof revision !== "string" || !revision) return lookupBudget(table, input);
    const data = globalThis.WarehouseData;
    return lookupWithStale(table, input, () => {
      let entry = memo.get(world);
      if (!entry || entry.time !== world.time || entry.revision !== revision ||
          entry.data !== data || entry.tableVersion !== table.versions) {
        entry = { time: world.time, revision, data, tableVersion: table.versions,
          stale: Object.freeze(V.staleReasons(table)) };
        memo.set(world, entry);
      }
      return entry.stale;
    });
  };
}

module.exports = { keyFor, lookupBudget, createTickLookup };

},
"version":function(require,module){
const expected={"schema":"copatrol-static-budget-v1","mapHash":"{\"boundary\":[[0,0],[44,0],[44,9],[60,9],[60,38],[0,38]],\"roads\":[{\"id\":\"W01\",\"x\":0,\"y\":0,\"w\":44,\"h\":3.6,\"level\":\"wide\"},{\"id\":\"W02\",\"x\":0,\"y\":3.6,\"w\":3.6,\"h\":30.8,\"level\":\"wide\"},{\"id\":\"W03\",\"x\":0,\"y\":34.4,\"w\":60,\"h\":3.6,\"level\":\"wide\"},{\"id\":\"W04\",\"x\":56.4,\"y\":9,\"w\":3.6,\"h\":25.4,\"level\":\"wide\"},{\"id\":\"W05\",\"x\":40.4,\"y\":0,\"w\":3.6,\"h\":12.6,\"level\":\"wide\"},{\"id\":\"W06\",\"x\":44,\"y\":9,\"w\":12.4,\"h\":3.6,\"level\":\"wide\"},{\"id\":\"W07\",\"x\":28.2,\"y\":3.6,\"w\":3.6,\"h\":30.8,\"level\":\"wide\"},{\"id\":\"W08\",\"x\":45.9,\"y\":29.5,\"w\":10.5,\"h\":4.9,\"level\":\"wide\"},{\"id\":\"MID01\",\"x\":3.6,\"y\":21,\"w\":24.6,\"h\":3,\"level\":\"medium\"},{\"id\":\"MID02\",\"x\":31.8,\"y\":21,\"w\":24.6,\"h\":3,\"level\":\"medium\"},{\"id\":\"S01\",\"x\":39.8,\"y\":24,\"w\":2,\"h\":10.4,\"level\":\"small\"},{\"id\":\"F-SVC\",\"x\":42.3,\"y\":29.5,\"w\":3.6,\"h\":1.6,\"level\":\"small\"}],\"zones\":[{\"id\":\"A\",\"x\":4.6,\"y\":4.6,\"w\":22.6,\"h\":16.4},{\"id\":\"B\",\"x\":32.6,\"y\":4.6,\"w\":7.8,\"h\":10.6},{\"id\":\"C\",\"x\":44.1,\"y\":12.6,\"w\":12.3,\"h\":8.4},{\"id\":\"D\",\"x\":14.2,\"y\":24.35,\"w\":13.4,\"h\":10.05},{\"id\":\"E\",\"x\":32.4,\"y\":24.35,\"w\":7.4,\"h\":10.05},{\"id\":\"F\",\"x\":41.8,\"y\":24.35,\"w\":4.1,\"h\":10.05}],\"shelves\":[{\"id\":\"货架1\",\"x\":5.6,\"y\":4.6,\"w\":13.7,\"h\":1.6},{\"id\":\"货架2\",\"x\":5.6,\"y\":7.8,\"w\":13.7,\"h\":1.6},{\"id\":\"货架3\",\"x\":5.6,\"y\":11,\"w\":20.6,\"h\":1.6},{\"id\":\"货架4\",\"x\":5.6,\"y\":14.2,\"w\":20.6,\"h\":1.6},{\"id\":\"货架5\",\"x\":5.6,\"y\":17.4,\"w\":20.6,\"h\":1.6},{\"id\":\"货架6\",\"x\":33.3,\"y\":5.1,\"w\":1.6,\"h\":9.6},{\"id\":\"货架7\",\"x\":36.5,\"y\":5.1,\"w\":1.6,\"h\":9.6},{\"id\":\"货架8\",\"x\":50.15,\"y\":14.85,\"w\":5.65,\"h\":1.6},{\"id\":\"货架9\",\"x\":44.5,\"y\":17.85,\"w\":11.3,\"h\":1.4},{\"id\":\"货架10\",\"x\":15.5,\"y\":24.9,\"w\":11.6,\"h\":1.6},{\"id\":\"货架11\",\"x\":14.8,\"y\":28.1,\"w\":9.85,\"h\":1.6},{\"id\":\"货架12\",\"x\":16.1,\"y\":31.3,\"w\":11.05,\"h\":1.6},{\"id\":\"货架13\",\"x\":33.3,\"y\":24.7,\"w\":1.6,\"h\":9.2},{\"id\":\"货架14\",\"x\":36.5,\"y\":24.7,\"w\":1.6,\"h\":9.2},{\"id\":\"货架15\",\"x\":42.3,\"y\":24.7,\"w\":3.6,\"h\":1.6},{\"id\":\"货架16\",\"x\":42.3,\"y\":27.9,\"w\":3.6,\"h\":1.6},{\"id\":\"货架17\",\"x\":42.3,\"y\":31.1,\"w\":3.6,\"h\":1.6}],\"barriers\":[{\"id\":\"禁行储物区\",\"x\":20,\"y\":4.6,\"w\":7.2,\"h\":5.6},{\"id\":\"P-A1\",\"x\":24.45,\"y\":21.1,\"w\":0.86,\"h\":0.75},{\"id\":\"P-A2\",\"x\":26.45,\"y\":23.18,\"w\":0.86,\"h\":0.82},{\"id\":\"P-C1\",\"x\":44.55,\"y\":21,\"w\":0.88,\"h\":1.3},{\"id\":\"P-C2\",\"x\":47.42,\"y\":22.72,\"w\":0.86,\"h\":1.28},{\"id\":\"S01-W1\",\"x\":39.71,\"y\":24.22,\"w\":0.09,\"h\":4.21,\"kind\":\"lane-barrier\"},{\"id\":\"S01-W2\",\"x\":39.71,\"y\":29.68,\"w\":0.09,\"h\":4.56,\"kind\":\"lane-barrier\"},{\"id\":\"S01-E1\",\"x\":41.8,\"y\":24.22,\"w\":0.09,\"h\":5.27,\"kind\":\"lane-barrier\"},{\"id\":\"S01-E2\",\"x\":41.8,\"y\":31.11,\"w\":0.09,\"h\":3.13,\"kind\":\"lane-barrier\"}],\"terrains\":[{\"id\":\"G-慢速地面\",\"x\":3.6,\"y\":21,\"w\":16.4,\"h\":3,\"kind\":\"rough\",\"speedFactor\":0.7},{\"id\":\"G-上坡\",\"x\":44,\"y\":9,\"w\":12.4,\"h\":3.6,\"kind\":\"slope\",\"uphillDirection\":\"east\",\"forbidWestbound\":true,\"speedFactorByDirection\":{\"east\":0.5,\"west\":0.85}}],\"nominal\":{\"S\":{\"length\":0.5,\"width\":0.5},\"M\":{\"length\":0.75,\"width\":0.75},\"L\":{\"length\":1,\"width\":1},\"towLarge\":{\"length\":2.5,\"width\":1.5},\"towSmall\":{\"length\":0.8,\"width\":0.8},\"couplerGap\":0.1},\"charges\":[{\"id\":\"C01\",\"approach\":[8.72,25.3],\"heading\":\"west\",\"port\":[4.65,25.3]},{\"id\":\"C02\",\"approach\":[8.72,27.02],\"heading\":\"west\",\"port\":[4.65,27.02]},{\"id\":\"C03\",\"approach\":[8.72,28.740000000000002],\"heading\":\"west\",\"port\":[4.65,28.740000000000002]},{\"id\":\"C04\",\"approach\":[8.72,30.46],\"heading\":\"west\",\"port\":[4.65,30.46]},{\"id\":\"C05\",\"approach\":[8.72,32.18],\"heading\":\"west\",\"port\":[4.65,32.18]},{\"id\":\"C06\",\"approach\":[8.72,25.3],\"heading\":\"east\",\"port\":[12.8,25.3]},{\"id\":\"C07\",\"approach\":[8.72,27.02],\"heading\":\"east\",\"port\":[12.8,27.02]},{\"id\":\"C08\",\"approach\":[8.72,28.740000000000002],\"heading\":\"east\",\"port\":[12.8,28.740000000000002]},{\"id\":\"C09\",\"approach\":[8.72,30.46],\"heading\":\"east\",\"port\":[12.8,30.46]},{\"id\":\"C10\",\"approach\":[8.72,32.18],\"heading\":\"east\",\"port\":[12.8,32.18]}],\"stagingBays\":[{\"id\":\"Q01\",\"at\":[3.9,5.6]},{\"id\":\"Q02\",\"at\":[4,9.8]},{\"id\":\"Q03\",\"at\":[3.75,20.05]},{\"id\":\"Q04\",\"at\":[0.87,26.65]},{\"id\":\"Q05\",\"at\":[3.3,31.95]},{\"id\":\"Q06\",\"at\":[55.15,20.1]},{\"id\":\"Q07\",\"at\":[59.12,18.05]},{\"id\":\"Q08\",\"at\":[59.12,23.9]},{\"id\":\"Q09\",\"at\":[59.12,29.05]},{\"id\":\"Q10\",\"at\":[59.12,33.1]},{\"id\":\"Q11\",\"at\":[59.12,37.1]},{\"id\":\"Q12\",\"at\":[7.1,37.12]},{\"id\":\"Q13\",\"at\":[15.2,37.12]},{\"id\":\"Q14\",\"at\":[18.1,37.12]},{\"id\":\"Q15\",\"at\":[21.1,37.12]},{\"id\":\"Q16\",\"at\":[26.3,37.12]},{\"id\":\"Q17\",\"at\":[33.05,37.12]},{\"id\":\"Q18\",\"at\":[36.1,37.12]},{\"id\":\"Q19\",\"at\":[42.8,37.12]},{\"id\":\"Q20\",\"at\":[48.4,37.12]},{\"id\":\"Q21\",\"at\":[52.15,37.12]},{\"id\":\"Q22\",\"at\":[55.25,37.12]}],\"waitZones\":[{\"id\":\"Q-C\",\"x\":4.3,\"y\":33.03,\"w\":2.55,\"h\":1.22,\"label\":\"充电待位\"},{\"id\":\"Q-H\",\"x\":32.05,\"y\":24.05,\"w\":1.15,\"h\":1.3,\"label\":\"中转待位\"},{\"id\":\"Q-M\",\"x\":40.98,\"y\":18.63,\"w\":2.4,\"h\":1.75,\"label\":\"维修待位（单车）\"},{\"id\":\"Y-EF\",\"x\":38.12,\"y\":28.43,\"w\":1.68,\"h\":1.25,\"label\":\"普通车避让位\"},{\"id\":\"P-F\",\"x\":45.95,\"y\":24.45,\"w\":1.38,\"h\":3.85,\"label\":\"小拖车准备位\"}],\"routeNodes\":[[\"NW\",1.8,1.8],[\"N0\",30,1.8],[\"NE\",42.2,1.8],[\"TOP\",42.2,10.8],[\"E0\",58.2,10.8],[\"L0\",1.8,22.5],[\"X0\",30,22.5],[\"E1\",58.2,22.5],[\"SW\",1.8,36.2],[\"S0\",30,36.2],[\"SE\",58.2,36.2],[\"MX\",51.6,36.2],[\"MA\",51.6,31.5],[\"HX\",36.1,22.5],[\"EJ\",40.8,22.5],[\"EF-N\",40.8,24],[\"EF-S\",40.8,34.4],[\"ES\",40.8,36.2],[\"FC\",47.48,30.3],[\"F0\",44.4,30.3],[\"F-W\",42.3,30.3],[\"F-E\",45.9,30.3],[\"FJ\",40.8,30.3],[\"CH\",8.72,22.5],[\"CS\",8.72,36.2]],\"routeLinks\":[{\"from\":\"NW\",\"to\":\"N0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"N0\",\"to\":\"NE\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"NE\",\"to\":\"TOP\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"TOP\",\"to\":\"E0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"NW\",\"to\":\"L0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"L0\",\"to\":\"SW\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"SE\",\"to\":\"E1\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"E1\",\"to\":\"E0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"SW\",\"to\":\"CS\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"CS\",\"to\":\"S0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"S0\",\"to\":\"ES\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"ES\",\"to\":\"MX\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"MX\",\"to\":\"SE\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"N0\",\"to\":\"X0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"X0\",\"to\":\"S0\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"L0\",\"to\":\"CH\",\"width\":3,\"candidateOnly\":true},{\"from\":\"CH\",\"to\":\"X0\",\"width\":3,\"candidateOnly\":true},{\"from\":\"X0\",\"to\":\"HX\",\"width\":3,\"candidateOnly\":true},{\"from\":\"HX\",\"to\":\"EJ\",\"width\":3,\"candidateOnly\":true},{\"from\":\"EJ\",\"to\":\"E1\",\"width\":3,\"candidateOnly\":true,\"via\":[[43.55,22.5],[43.55,23.16],[46.42,23.16],[46.42,21.85],[49.09,21.85],[49.09,22.5]]},{\"from\":\"MX\",\"to\":\"MA\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"MA\",\"to\":\"FC\",\"width\":3.6,\"candidateOnly\":true},{\"from\":\"FC\",\"to\":\"F-E\",\"width\":1.6,\"candidateOnly\":true},{\"from\":\"F-E\",\"to\":\"F0\",\"width\":1.6,\"candidateOnly\":true,\"exclusiveResource\":\"F-SVC\"},{\"from\":\"F0\",\"to\":\"F-W\",\"width\":1.6,\"candidateOnly\":true,\"exclusiveResource\":\"F-SVC\"},{\"from\":\"F-W\",\"to\":\"FJ\",\"width\":1.6,\"candidateOnly\":true,\"exclusiveResource\":\"S01\"},{\"from\":\"CH\",\"to\":\"CS\",\"width\":3.45,\"candidateOnly\":true},{\"from\":\"EJ\",\"to\":\"EF-N\",\"width\":2,\"candidateOnly\":true},{\"from\":\"EF-N\",\"to\":\"FJ\",\"width\":2,\"candidateOnly\":true,\"exclusiveResource\":\"S01\"},{\"from\":\"FJ\",\"to\":\"EF-S\",\"width\":2,\"candidateOnly\":true,\"exclusiveResource\":\"S01\"},{\"from\":\"EF-S\",\"to\":\"ES\",\"width\":2,\"candidateOnly\":true}]}","typeHash":"{\"S\":{\"name\":\"S 快速轻载\",\"emptyMps\":1.45,\"fullMps\":0.95,\"maxKg\":12,\"maxL\":42,\"maxItemEdgeM\":0.34,\"turn90S\":0.65,\"dockReverseMps\":0.27},\"M\":{\"name\":\"M 均衡\",\"emptyMps\":1.2,\"fullMps\":0.78,\"maxKg\":30,\"maxL\":100,\"maxItemEdgeM\":0.42,\"turn90S\":0.8,\"dockReverseMps\":0.23},\"L\":{\"name\":\"L 慢速重载\",\"emptyMps\":0.95,\"fullMps\":0.6,\"maxKg\":60,\"maxL\":185,\"maxItemEdgeM\":0.55,\"turn90S\":1.05,\"dockReverseMps\":0.18}}","modelHash":"{\"constants\":{\"idleEnergyPerSecond\":0.003,\"actionEnergyPerSecond\":0.015,\"meterEnergyPerMeter\":0.085,\"cargoWeightFactor\":0.2,\"turnEnergyPer90\":0.02,\"terrainFactor\":1,\"maxCargoRatioForBound\":1,\"safetyReserve\":10},\"nativeLimits\":{\"dispatchLowBattery\":27,\"safetyReserve\":10,\"chargePlanningBuffer\":2},\"formula\":\"full-load-per-meter; max-per-second; 0.5m/s; two turns; 210s wait\",\"schema\":\"static-budget-v1\"}"};
"use strict";
/* Version hashes that must match the generated static budget table. */

const PE = require("../src/public-energy.js");

function D() { return globalThis.WarehouseData; }
function digest(value) {
  return JSON.stringify(value);
}
function mapHash() {
  const D_ = D();
  return digest({
    boundary: D_.boundary,
    roads: D_.roads,
    zones: D_.zones,
    shelves: D_.shelves,
    barriers: D_.barriers,
    terrains: D_.terrains,
    nominal: D_.nominal,
    charges: D_.charges.map(c => ({ id: c.id, approach: c.approach, heading: c.heading, port: c.port })),
    stagingBays: D_.stagingBays,
    waitZones: D_.waitZones,
    routeNodes: D_.routeNodes,
    routeLinks: D_.routeLinks
  });
}
function typeHash() { return digest(D().transportProfiles); }
function modelHash() {
  return digest({
    constants: PE.constants,
    nativeLimits: PE.nativeLimits,
    formula: "full-load-per-meter; max-per-second; 0.5m/s; two turns; 210s wait",
    schema: "static-budget-v1"
  });
}
function currentVersions() {
  return {
    schema: "copatrol-static-budget-v1",
    mapHash: mapHash(),
    typeHash: typeHash(),
    modelHash: modelHash()
  };
}
function staleReasons(table) {
  if (!table || !table.versions) return ["no-table"];
  const current = currentVersions();
  const reasons = [];
  for (const key of ["schema", "mapHash", "typeHash", "modelHash"]) {
    if (expected[key] !== current[key]) reasons.push(key);
  }
  return reasons;
}
module.exports = { currentVersions, mapHash, typeHash, modelHash, staleReasons };

},
"overlay":function(require,module){
const FENCE=Symbol.for("copatrol.15a.current-route-fence.v2");const VALIDATED=Symbol.for("copatrol.15a.validated-native-delivery-boundary.v1");
function auditedOrdinary(ctx,prefix){
 const o=ctx?.options, fence=o?.[FENCE];
 if(fence!==(o?.joint===true?'native-group':'native-direct-booking')||o?.dispatchEdit||
   o.dependsOnImmediateCharge!==undefined&&o.dependsOnImmediateCharge!==false||
   !Array.isArray(prefix?.events)||!prefix.events.length||
   prefix.events.some(e=>e.done?.kind==='charge'||e.resources?.some(k=>/^C\d+$/.test(String(k)))||
     String(e.state??'').toLowerCase().includes('charg')))return false;
 return true;
}

module.exports={auditedOrdinary,FENCE,VALIDATED};
},
"dep":function(require,module){
"use strict";
const {auditedOrdinary}=require("../overlay.cjs");
const PE=require("../src/public-energy.js");
const LOW=27; // The unchanged native dispatch line, not a new threshold.
const EPS=1e-9;
function chargeEvent(event){
  return event?.done?.kind==="charge" ||
    String(event?.state??"").toLowerCase().includes("charg") ||
    (Array.isArray(event?.resources)&&event.resources.some(k=>/^C\d+$/.test(String(k))));
}
function resolveDependency({world,v,prefix,cargo,readyAtS,energy,deadlineMs,ctx,proof}){
  if(ctx?.options?.dependsOnImmediateCharge===true || (Number.isFinite(v?.energy) && v.energy<=LOW) ||
    (Array.isArray(prefix?.events)&&prefix.events.some(chargeEvent)) || chargeEvent(ctx?.boundaryAction))return true;
  if(!proof || proof.world!==world || proof.v!==v || proof.prefix!==prefix || proof.cargo!==cargo ||
    proof.readyAtS!==readyAtS || proof.energy!==energy || proof.deadlineMs!==deadlineMs ||
    proof.nowS!==world.time || proof.bookings!==world.bookings || performance.now()>=deadlineMs ||
    !auditedOrdinary(ctx,prefix))return null;
  // Only a native-validated prefix ending at a legal hold can establish
  // independence to that boundary. The idle wait before actual departure
  // counts; a prefix ending on/below the native low line is not evidence that
  // the next replan can proceed without needing a charger. Do not claim
  // independence from charging beyond this boundary or skip booking checks.
  const wait=Math.max(0,proof.bookingStart-world.time);
  const afterWait=energy-wait*PE.constants.idleEnergyPerSecond;
  if(!Number.isFinite(afterWait) || afterWait<=LOW+EPS)return null;
  return false;
}
module.exports={resolveDependency};

},
"hook":function(require,module){
"use strict";
/*
 * 15A at the real combined-dispatch entry.
 *
 * This module never edits the engine. It wraps two native World methods:
 *
 *   prepareDeliveryPrefix : only marks that a real delivery prefix is being
 *                           prepared for a vehicle (delivery orders present).
 *   canRechargeFrom       : the native charge probe. In shadow/on it first
 *                           evaluates the 15A two-layer gate with the SAME
 *                           prefix-end energy the native call receives.
 *
 * Guarantees:
 *   - off     : the native probe is always called with the exact arguments.
 *   - shadow  : the native probe is still always called; the gate only logs.
 *   - on      : the native probe is replaced by `true` only when the gate's
 *               fine layer says defer. Missing/unknown budget, a changed
 *               route, a tight margin, a yield prefix (empty orders), or any
 *               evaluation error falls back to the native probe.
 *   - The engine's energy deduction (`updateVehicle`) remains the only writer.
 *
 * The cross-round guard is part of the "on" arm and is required by the
 * preflight's condition 4: after a defer, a later candidate for the same
 * vehicle is re-probed if its route (endpoint/heading) changed or its margin
 * is no longer comfortably clear. The margin is always recomputed from the
 * current vehicle energy and the current prefix, never from a cached value.
 */

const {auditedOrdinary, FENCE, VALIDATED} = require("../overlay.cjs");
const {resolveDependency} = require("./charge-dependency.cjs");

const PE = require("src/public-energy.js");
const G = require("gate/dual-gate.cjs");
const L = require("budget/lookup.cjs");

const RESERVE = G.RESERVE;
const CLEAR = G.CLEAR_MARGIN;
const EPS = 1e-9;
const MAX_RECORDS = 6000;

function r6(value) {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : value;
}
function finite(value) {
  return Number.isFinite(value);
}
function sumWeights(cargo) {
  return (cargo || []).reduce((sum, item) => {
    const weight = item && item.weightKg;
    return sum + (Number.isFinite(weight) ? weight : 0);
  }, 0);
}
function cargoStartWeight(endCargo, events) {
  // canRechargeFrom receives the cargo AFTER the prefix. Walk the prefix
  // backwards to get the weight the vehicle carries before it starts.
  let weight = sumWeights(endCargo);
  for (const event of events || []) {
    const done = event && event.done;
    const w = done && done.order && Number.isFinite(done.order.weightKg)
      ? done.order.weightKg : 0;
    if (done && done.kind === "delivery") weight += w;
    if (done && done.kind === "pickup") weight -= w;
  }
  return Math.max(0, weight);
}
function routeKey(type, endpoint, heading) {
  return [type, r6(endpoint[0]), r6(endpoint[1]), heading].join("|");
}

function createStats() {
  return {
    prepares: 0,
    eligibleProbes: 0,
    nativeCalls: 0,
    nativeMs: 0,
    gateMs: 0,
    defer: 0,
    probe: 0,
    earlyStop: 0,
    lookupHit: 0,
    lookupMiss: 0,
    shadowDefer: 0,
    shadowDeferButNativeRejected: 0,
    nativeBudgetRejects: 0,
    errors: 0,
    records: [],
    dropped: 0,
    byVehicle: {},
    chargeDependency: { dependent: 0, independent: 0, unknown: 0 },
    lastDefer: {},
    crossRound: { deferThenChangedProbe: 0, deferThenTightProbe: 0, deferThenDefer: 0 }
  };
}

function evaluate(world, v, prefix, cargo, readyAtS, endEnergy, ctx, mode, stats, table, tickLookup) {
  const type = v && v.type;
  const profile = globalThis.WarehouseData.transportProfiles[type];
  const nowS = world.time;
  const seconds = prefix && prefix.seconds;
  const bookingStartS = readyAtS - seconds;
  const endpoint = prefix && prefix.point;
  const heading = prefix && prefix.heading;
  if (!profile || !finite(nowS) || !finite(seconds) || !finite(bookingStartS) ||
    !Array.isArray(endpoint) || !heading) {
    return { decision: "probe", layer: "context", reasons: ["incomplete-context"], nativeCalls: 1 };
  }
  const routeKeyValue = routeKey(type, endpoint, heading);
  const lookupInput = {
    type, endpoint, heading,
    expectedWaitS: Math.max(0, bookingStartS - nowS),
    dynamicOccupancy: false,
    estimated: true
  };
  const lookup = tickLookup ? tickLookup(world, lookupInput) : L.lookupBudget(table, lookupInput);
  if (lookup.status !== "static-budget") {
    stats.lookupMiss++;
    return {
      decision: "probe", layer: "budget", reasons: ["budget-" + lookup.reason],
      lookupStatus: lookup.status, lookupReason: lookup.reason, nativeCalls: 1
    };
  }
  stats.lookupHit++;
  const waitEnergy = lookup.waitBudgetS * PE.constants.idleEnergyPerSecond;
  const candidate = {
    id: "real-" + (stats.eligibleProbes + 1),
    prefix,
    cargo,
    bookingStartS,
    durationS: seconds,
    startBattery: v.energy,
    endBattery: endEnergy,
    candidateEnergy: v.energy - endEnergy,
    cargoWeightKgStart: cargoStartWeight(cargo, prefix.events),
    ratedMaxKg: profile.maxKg,
    retreatEnergyBudget: lookup.budget - waitEnergy,
    waitBudgetS: lookup.waitBudgetS,
    dependsOnImmediateCharge: ctx?.chargeDependency ?? null,
    nativeSegmentValid: true,
    parkingHold: true,
    blocked: false,
    budgetEvidence: lookup.evidence,
    budgetKey: lookup.key
  };
  const timeBoundS = finite(ctx && ctx.horizonS) ? ctx.horizonS
    : finite(globalThis.__COPATROL_15A_HORIZON__) ? globalThis.__COPATROL_15A_HORIZON__
      : 30;
  const rough = G.roughRound({
    type, battery: v.energy, timeBoundS, candidates: [candidate], trialPercent: 50
  });
  const base = {
    routeKey: routeKeyValue,
    lookupStatus: lookup.status,
    budgetKey: lookup.key,
    budget: r6(lookup.budget),
    lowerBound: r6(lookup.lowerBound),
    waitBudgetS: lookup.waitBudgetS,
    startBattery: r6(v.energy),
    nativeEndBattery: r6(endEnergy),
    durationS: r6(seconds),
    rough
  };
  // Cross-round guard (condition 4). It remembers the last deferred route for
  // the vehicle even if an intervening candidate was probed. A later candidate
  // on a different route must be natively probed again before it is committed.
  // This applies to the rough layer too.
  const previous = stats.byVehicle[v.id];
  const priorDefer = stats.lastDefer[v.id] || null;
  const key = routeKeyValue;
  const routeChanged = Boolean(priorDefer && priorDefer.routeKey !== key);

  if (rough.covered) {
    if (routeChanged) {
      stats.crossRound.deferThenChangedProbe++;
      return {
        ...base, routeKey: key, decision: "probe", layer: "cross-round",
        reasons: ["cross-round-route-changed"], nativeCalls: 1
      };
    }
    if (priorDefer) stats.crossRound.deferThenDefer++;
    return { ...base, routeKey: key, decision: "defer", layer: "rough", reasons: [], nativeCalls: 0 };
  }
  const fine = G.fineCandidate({ candidate, type, battery: v.energy, nowS });
  // The gate's replay must not exceed the native prefix-end energy. If it does,
  // the model under-counts this prefix; treat it as unknown and probe natively.
  if (fine.endBattery > endEnergy + 0.5 + EPS) {
    return {
      ...base, fine, decision: "probe", layer: "fine",
      reasons: ["energy-model-drift"], nativeCalls: 1
    };
  }
  if (fine.decision !== "defer") {
    return {
      ...base, fine, decision: "probe", layer: "fine",
      reasons: fine.reasons.length ? fine.reasons : ["fine-probe"], nativeCalls: 1
    };
  }
  if (routeChanged) {
    stats.crossRound.deferThenChangedProbe++;
    return {
      ...base, fine, decision: "probe", layer: "cross-round",
      reasons: ["cross-round-route-changed"], nativeCalls: 1
    };
  }
  if (priorDefer && fine.margin <= CLEAR + 1 + EPS) {
    stats.crossRound.deferThenTightProbe++;
    return {
      ...base, fine, decision: "probe", layer: "cross-round",
      reasons: ["cross-round-margin-tight"], nativeCalls: 1
    };
  }
  if (priorDefer) stats.crossRound.deferThenDefer++;
  return {
    ...base, fine, decision: "defer", layer: "fine", reasons: [],
    margin: fine.margin, nativeCalls: 0
  };
}

function install({ World, mode, table, horizonS = 30, diagnose = false, getStaticRevision = null }) {
  if (!["off", "shadow", "on"].includes(mode)) throw new Error("invalid hook mode " + mode);
  if (mode !== "off" && !table) throw new Error("shadow/on mode needs the budget table");
  const proto = World.prototype;
  const originalPrepare = proto.prepareDeliveryPrefix;
  const originalProbe = proto.canRechargeFrom;
  if (typeof originalPrepare !== "function" || typeof originalProbe !== "function") {
    throw new Error("World.prototype is missing prepareDeliveryPrefix/canRechargeFrom");
  }
  const worldStates = new WeakMap();
  let fallbackStats = createStats();
  let lastWorldRef = null;
  function rememberWorld(world) {
    lastWorldRef = typeof WeakRef === "function" ? new WeakRef(world) : { deref: () => world };
  }
  function stateFor(world) {
    if (!world || typeof world !== "object") return { stats: fallbackStats, nextId: 1 };
    let st = worldStates.get(world);
    if (!st) {
      st = { stats: createStats(), nextId: 1 };
      worldStates.set(world, st);
    }
    rememberWorld(world);
    return st;
  }
  function statsFor(world) {
    return stateFor(world).stats;
  }
  function resetStats(world) {
    if (world && typeof world === "object") {
      const st = { stats: createStats(), nextId: 1 };
      worldStates.set(world, st);
      rememberWorld(world);
      return st.stats;
    }
    lastWorldRef = null;
    fallbackStats = createStats();
    return fallbackStats;
  }
  function getLastStats() {
    const w = lastWorldRef?.deref();
    return (w && worldStates.get(w)?.stats) || fallbackStats;
  }
  const tickLookup = mode !== "off" && getStaticRevision ? L.createTickLookup(table, getStaticRevision) : null;
  let active = null;
  if (Object.hasOwn(proto, VALIDATED)) throw new Error("native charge witness already bound");
  Object.defineProperty(proto, VALIDATED, {configurable: true, value: function (v,prefix,cargo,readyAtS,energy,deadlineMs,bookingStart) {
    if (mode !== "off" && active?.vehicle === v && active.world === this)
      active.proof = {world:this,v,prefix,cargo,readyAtS,energy,deadlineMs,bookingStart,nowS:this.time,bookings:this.bookings};
  }});
  Object.defineProperty(proto, "energyDefer15AStats", {
    configurable: true,
    get() { return stateFor(this).stats; }
  });

  proto.prepareDeliveryPrefix = function prepare15A(v, candidate, actionCount, orders, options) {
    // Only normal marked combined delivery; all direct and opt-out paths keep the native prepare.
    if(options?.[FENCE]!=="native-group"||options?.joint!==true||this.scenario?.energyDefer15A===false)
      return originalPrepare.apply(this,arguments);
    stateFor(this);
    const previous = active;
    active = {
      vehicle: v,
      world: this,
      boundaryAction: Number.isInteger(actionCount) ? candidate?.events?.[actionCount] : null,
      orders: Array.isArray(orders) ? orders : [],
      options: options || {},
      horizonS: finite(options && options.horizonS) ? options.horizonS : horizonS
    };
    try {
      return originalPrepare.call(this, v, candidate, actionCount, orders, options);
    } finally {
      active = previous;
    }
  };

  proto.canRechargeFrom = function canRecharge15A(v, prefix, cargo, readyAtS, energy, deadlineMs, explain) {
    const st = stateFor(this);
    const stats = st.stats;
    if (mode === "off") {
      // A is the native arm; count every native probe so the pair has the
      // same denominator on both sides.
      stats.nativeCalls++;
      return originalProbe.apply(this, arguments);
    }
    if (!active || active.vehicle !== v || active.world !== this) {
      stats.nativeCalls++;
      return originalProbe.apply(this, arguments);
    }
    // A yield/relocation prefix has no delivery orders; the audit says it must
    // always use the native probe.
    if (active.orders.length === 0) {
      stats.nativeCalls++;
      return originalProbe.apply(this, arguments);
    }
    const proof = active.proof;
    active.proof = null; // The witnessed native call must be the very next call.
    active.chargeDependency = resolveDependency({world:this,v,prefix,cargo,readyAtS,energy,deadlineMs,ctx:active,proof});
    const dep = active.chargeDependency;
    stats.chargeDependency[dep===true?"dependent":dep===false?"independent":"unknown"]++;
    if (!auditedOrdinary(active,prefix)) {
      stats.routeFenceNative = (stats.routeFenceNative ?? 0) + 1;
      stats.nativeCalls++;
      return originalProbe.apply(this, arguments);
    }
    stats.prepares++;
    stats.eligibleProbes++;
    const gateStart = performance.now();
    let decision = null;
    let error = null;
    try {
      decision = evaluate(this, v, prefix, cargo, readyAtS, energy, active, mode, stats, table, tickLookup);
    } catch (err) {
      error = err;
      stats.errors++;
      decision = {
        decision: "probe", layer: "error",
        reasons: ["gate-error:" + (err && err.message ? err.message : String(err))],
        nativeCalls: 1
      };
    }
    const gateMs = performance.now() - gateStart;
    stats.gateMs += gateMs;

    let nativeResult;
    let nativeMs = 0;
    let capturedExplain = explain || null;
    if (decision.decision === "defer" && mode === "on") {
      stats.defer++;
      nativeResult = null;
    } else {
      const nativeArgs = Array.prototype.slice.call(arguments);
      let localExplain = null;
      if (diagnose && (nativeArgs[6] === undefined || nativeArgs[6] === null)) {
        localExplain = { docks: [] };
        nativeArgs[6] = localExplain;
        capturedExplain = localExplain;
      }
      const nativeStart = performance.now();
      try {
        nativeResult = originalProbe.apply(this, nativeArgs);
      } finally {
        nativeMs = performance.now() - nativeStart;
        stats.nativeMs += nativeMs;
      }
      stats.nativeCalls++;
      if (decision.decision === "defer") {
        stats.shadowDefer++;
        if (nativeResult === false) stats.shadowDeferButNativeRejected++;
      } else {
        stats.probe++;
      }
      if (capturedExplain && capturedExplain.budget === true) stats.nativeBudgetRejects++;
    }

    const record = {
      id: "P" + (st.nextId++),
      time: r6(this.time),
      vehicleId: v.id,
      type: v.type,
      endpoint: Array.isArray(prefix && prefix.point) ? [...prefix.point] : null,
      heading: prefix && prefix.heading,
      readyAtS: r6(readyAtS),
      bookingStartS: r6(readyAtS - (prefix && prefix.seconds)),
      prefixSeconds: r6(prefix && prefix.seconds),
      startBattery: r6(v.energy),
      nativeEndBattery: r6(energy),
      decision: decision.decision,
      layer: decision.layer,
      reasons: decision.reasons || [],
      dependsOnImmediateCharge: dep,
      margin: decision.margin ?? (decision.fine ? decision.fine.margin : null),
      roughCovered: Boolean(decision.rough && decision.rough.covered),
      lookupStatus: decision.lookupStatus,
      lookupReason: decision.lookupReason ?? null,
      budgetKey: decision.budgetKey ?? null,
      budget: decision.budget ?? null,
      gateMs: r6(gateMs),
      nativeMs: decision.decision === "defer" && mode === "on" ? 0 : r6(nativeMs),
      nativeResult: nativeResult === undefined ? null : nativeResult,
      nativeExplain: capturedExplain ? {
        budget: capturedExplain.budget === true,
        docks: Array.isArray(capturedExplain.docks)
          ? capturedExplain.docks.map(item => ({ kind: item.kind, dock: item.dock && item.dock.id ? item.dock.id : item.dock }))
          : []
      } : null,
      routeFence: active.options[FENCE],
      futureCharge: decision.decision === "defer" && mode === "on" ? "deferred" :
        nativeResult === true ? "native-accepted" : "native-rejected",
      skippedNative: decision.decision === "defer" && mode === "on",
      error: error ? String(error.message || error) : null
    };
    if (stats.records.length < MAX_RECORDS) stats.records.push(record);
    else stats.dropped++;

    const previous = stats.byVehicle[v.id];
    stats.byVehicle[v.id] = {
      lastDecision: decision.decision,
      routeKey: routeKey(v.type, prefix.point, prefix.heading),
      margin: record.margin,
      time: record.time,
      previousDecision: previous ? previous.lastDecision : null,
      previousRouteKey: previous ? previous.routeKey : null
    };
    if (decision.decision === "defer") {
      stats.lastDefer[v.id] = { routeKey: decision.routeKey, time: record.time };
    }
    return decision.decision === "defer" && mode === "on" ? true : nativeResult;
  };

  function uninstall() {
    proto.prepareDeliveryPrefix = originalPrepare;
    proto.canRechargeFrom = originalProbe;
    delete proto[VALIDATED];
    delete proto.energyDefer15AStats;
  }

  return {
    get stats() { return getLastStats(); },
    statsFor,
    resetStats,
    uninstall
  };
}

module.exports = { install, evaluate, createStats, routeKey, RESERVE, CLEAR };

}};
 const alias={"../src/public-energy.js":"public","src/public-energy.js":"public","gate/dual-gate.cjs":"gate","budget/lookup.cjs":"lookup","./version.cjs":"version","../overlay.cjs":"overlay","./charge-dependency.cjs":"dep"}, cache=Object.create(null);
 function load(id){if(cache[id])return cache[id].exports; const m={exports:{}};
  cache[id]=m; modules[id](name=>load(alias[name]||name),m);return m.exports;}
 const table={"format":"compact-v1","versions":{"schema":"copatrol-static-budget-v1","mapHash":"6e3bc309a8b71c61","typeHash":"c5cc2d99c6ed1fee","modelHash":"f0c63f3429ac7313","generatedAt":"2026-12-11T16:50:15.187Z"},"rows":{"S|3.900|5.600|north":[210,5.02915,2.1522,"C01",4.12099,"C10",1],"S|4.000|9.800|north":[210,4.48795,1.8037,"C01",3.57979,"C10",1],"S|3.750|20.050|north":[210,2.99757,0.8772,"C06",2.08149,"C05",1],"S|0.870|26.650|north":[210,2.53293,0.7242,"C02",1.84389,"C05",1],"S|3.300|31.950|north":[210,2.32041,0.51425,"C05",1.51785,"C01",1],"S|55.150|20.100|north":[210,8.52705,4.40555,"C01",7.56081,"C10",1],"S|59.120|18.050|north":[210,9.35479,4.90025,"C01",8.38855,"C10",1],"S|59.120|23.900|north":[210,9.26107,4.5305,"C01",7.93335,"C10",1],"S|59.120|29.050|north":[210,9.03535,4.86625,"C01",8.39525,"C08",1],"S|59.120|33.100|north":[210,8.95483,4.6427,"C05",7.98859,"C06",1],"S|59.120|37.100|north":[210,8.98773,4.7022,"C05",8.02149,"C06",1],"S|7.100|37.120|north":[210,2.50125,0.5576,"C10",1.58517,"C01",1],"S|15.200|37.120|north":[210,3.19293,0.9707,"C05",2.22669,"C06",1],"S|18.100|37.120|north":[210,3.57573,1.2172,"C05",2.60949,"C06",1],"S|21.100|37.120|north":[210,3.97173,1.4722,"C05",3.00549,"C06",1],"S|26.300|37.120|north":[210,4.65813,1.9142,"C05",3.69189,"C06",1],"S|33.050|37.120|north":[210,5.54913,2.48795,"C05",4.58289,"C06",1],"S|36.100|37.120|north":[210,5.95173,2.7472,"C05",4.98549,"C06",1],"S|42.800|37.120|north":[210,6.83613,3.3167,"C05",5.86989,"C06",1],"S|48.400|37.120|north":[210,7.57533,3.7927,"C05",6.60909,"C06",1],"S|52.150|37.120|north":[210,8.07033,4.11145,"C05",7.10409,"C06",1],"S|55.250|37.120|north":[210,8.47953,4.37495,"C05",7.51329,"C06",1],"S|8.000|7.000|north":[210,4.98955,2.1267,"C01",4.08139,"C10",1],"S|13.000|7.000|north":[210,5.64955,2.5517,"C01",4.74139,"C10",1],"S|17.000|7.000|north":[210,6.17755,2.8917,"C01",5.26939,"C10",1],"S|8.000|10.200|north":[210,4.61995,1.8887,"C01",3.71179,"C10",1],"S|13.000|10.200|north":[210,5.27995,2.3137,"C01",4.37179,"C10",1],"S|17.000|10.200|north":[210,5.80795,2.6537,"C01",4.89979,"C10",1],"S|10.000|13.400|north":[210,4.44835,1.7782,"C01",3.54019,"C10",1],"S|17.000|13.400|north":[210,5.37235,2.3732,"C01",4.46419,"C10",1],"S|10.000|16.600|north":[210,4.01275,1.4977,"C01",3.10459,"C10",1],"S|21.000|20.000|north":[210,4.00605,1.4943,"C01",3.03981,"C10",1],"S|35.700|6.200|north":[210,7.82755,3.9168,"C01",6.86131,"C10",1],"S|39.000|6.200|north":[210,8.26315,4.1973,"C01",7.29691,"C10",1],"S|35.700|8.600|north":[210,7.51075,3.7128,"C01",6.54451,"C10",1],"S|39.000|8.600|north":[210,7.94635,3.9933,"C01",6.98011,"C10",1],"S|35.700|11.000|north":[210,7.19395,3.5088,"C01",6.22771,"C10",1],"S|39.000|11.000|north":[210,7.62955,3.7893,"C01",6.66331,"C10",1],"S|35.700|13.400|north":[210,6.87715,3.3048,"C01",5.91091,"C10",1],"S|39.000|13.400|north":[210,7.31275,3.5853,"C01",6.34651,"C10",1],"S|50.600|13.750|north":[210,8.79775,4.54155,"C01",7.83151,"C10",1],"S|52.600|13.750|north":[210,9.06175,4.71155,"C01",8.09551,"C10",1],"S|54.600|13.750|north":[210,9.32575,4.88155,"C01",8.35951,"C10",1],"S|50.600|17.150|north":[210,8.38855,4.27805,"C01",7.42231,"C10",1],"S|52.600|17.150|north":[210,8.65255,4.44805,"C01",7.68631,"C10",1],"S|54.600|17.150|north":[210,8.91655,4.61805,"C01",7.95031,"C10",1],"S|48.000|20.100|north":[210,7.58325,3.7978,"C01",6.61701,"C10",1],"S|52.000|20.100|north":[210,8.11125,4.1378,"C01",7.14501,"C10",1],"S|16.000|27.300|north":[210,2.39565,0.6426,"C02",1.71717,"C10",1],"S|19.000|27.300|north":[210,2.79165,0.8976,"C02",2.11317,"C10",1],"S|22.000|27.300|north":[210,3.18765,1.1526,"C02",2.50917,"C10",1],"S|25.000|27.300|north":[210,3.58365,1.4076,"C02",2.90517,"C10",1],"S|16.000|30.500|north":[210,2.42469,0.6222,"C04",1.68549,"C06",1],"S|19.000|30.500|north":[210,2.82069,0.8772,"C04",2.08149,"C06",1],"S|22.000|30.500|north":[210,3.21669,1.1322,"C04",2.47749,"C06",1],"S|25.000|30.500|north":[210,3.61269,1.3872,"C04",2.87349,"C06",1],"S|35.700|25.600|north":[210,5.68265,2.4973,"C01",4.71641,"C10",1],"S|38.950|25.600|north":[210,6.11165,2.77355,"C01",5.14541,"C10",1],"S|35.700|27.900|north":[210,5.80267,2.6928,"C01",5.02001,"C09",1],"S|38.950|27.900|north":[210,6.23167,2.96905,"C01",5.44901,"C09",1],"S|35.700|30.200|north":[210,5.72611,2.856,"C05",5.21395,"C08",1],"S|38.950|30.200|north":[210,6.15511,3.13225,"C05",5.64295,"C08",1],"S|35.700|32.600|north":[210,5.86339,2.652,"C05",4.89715,"C06",1],"S|38.950|32.600|north":[210,6.29239,2.92825,"C05",5.32615,"C06",1],"S|42.650|27.100|north":[210,7.70743,3.95505,"C01",6.98021,"C10",1],"S|44.050|27.100|north":[210,7.52263,3.83605,"C01",6.79541,"C10",1],"S|45.450|27.100|north":[210,7.33783,3.71705,"C01",6.61061,"C10",1],"S|42.650|33.550|north":[210,6.72139,3.2045,"C05",5.75515,"C06",1],"S|44.050|33.550|north":[210,6.90619,3.3235,"C05",5.93995,"C06",1],"S|45.450|33.550|north":[210,7.09099,3.4425,"C05",6.12475,"C06",1],"S|5.575|33.640|north":[210,2.24319,0.391425,"C10",1.32711,"C01",1],"S|32.625|24.700|north":[210,4.97295,2.116925,"C01",4.00671,"C10",1],"S|42.180|19.505|north":[210,6.86847,3.337525,"C01",5.90223,"C10",1],"S|38.960|29.055|north":[210,6.11495,3.068075,"C01",5.60279,"C08",1],"S|46.640|26.375|north":[210,7.28701,3.578075,"C01",6.39479,"C10",1],"S|45.660|15.250|north":[210,7.94767,3.99415,"C01",6.98143,"C10",1],"S|48.470|15.250|north":[210,8.31859,4.233,"C01",7.35235,"C10",1],"S|1.800|1.800|north":[210,5.70235,2.5857,"C01",4.79419,"C10",1],"S|30.000|1.800|north":[210,7.65595,3.8063,"C01",6.68971,"C10",1],"S|42.200|1.800|north":[210,9.27955,4.8518,"C01",8.31331,"C10",1],"S|42.200|10.800|north":[210,8.07835,4.0783,"C01",7.11211,"C10",1],"S|58.200|10.800|north":[210,10.19035,5.4383,"C01",9.22411,"C10",1],"S|1.800|22.500|north":[210,2.96995,0.8262,"C01",2.06179,"C10",1],"S|30.000|22.500|north":[210,4.92355,2.0468,"C01",3.95731,"C10",1],"S|58.200|22.500|north":[210,8.77145,4.4863,"C01",7.80521,"C10",1],"S|1.800|36.200|north":[210,3.07941,0.9299,"C10",2.16333,"C01",1],"S|30.000|36.200|north":[210,5.02509,2.1505,"C05",4.05885,"C06",1],"S|58.200|36.200|north":[210,8.74749,4.5475,"C05",7.78125,"C06",1],"S|51.600|36.200|north":[210,7.87629,3.9865,"C05",6.91005,"C06",1],"S|51.600|31.500|north":[210,7.94635,4.1395,"C05",7.20715,"C07",1],"S|36.100|22.500|north":[210,5.72875,2.5653,"C01",4.76251,"C10",1],"S|40.800|22.500|north":[210,6.34915,2.9648,"C01",5.38291,"C10",1],"S|40.800|36.200|north":[210,6.45069,3.0685,"C05",5.48445,"C06",1],"S|47.480|30.300|north":[210,7.33387,3.8913,"C05",6.82171,"C08",1],"S|8.720|22.500|north":[210,2.05509,0.2431,"C01",1.09677,"C10",1],"S|8.720|36.200|north":[210,2.21613,0.3468,"C05",1.25781,"C06",1],"S|3.900|5.600|east":[210,4.8938,2.0842,"C01",3.98564,"C10",1],"S|4.000|9.800|east":[210,4.3262,1.7187,"C01",3.41804,"C10",1],"S|3.750|20.050|east":[210,3.0062,0.8687,"C01",2.09804,"C10",1],"S|0.870|26.650|east":[210,2.51516,0.6987,"C02",1.83404,"C10",1],"S|3.300|31.950|east":[210,2.34224,0.48025,"C05",1.4948,"C06",1],"S|55.150|20.100|east":[210,8.5304,4.38855,"C01",7.56416,"C10",1],"S|59.120|18.050|east":[210,9.35936,4.92235,"C01",8.39312,"C10",1],"S|59.120|23.900|east":[210,8.86984,4.5305,"C01",7.9036,"C10",1],"S|59.120|29.050|east":[210,9.03992,4.86625,"C01",8.425,"C08",1],"S|59.120|33.100|east":[210,8.9594,4.6648,"C05",7.99316,"C06",1],"S|59.120|37.100|east":[210,9.01748,4.7022,"C05",8.05124,"C06",1],"S|7.100|37.120|east":[210,2.52308,0.5576,"C05",1.61492,"C06",1],"S|15.200|37.120|east":[210,3.22268,0.9707,"C05",2.25644,"C06",1],"S|18.100|37.120|east":[210,3.60548,1.2172,"C05",2.63924,"C06",1],"S|21.100|37.120|east":[210,4.00148,1.4722,"C05",3.03524,"C06",1],"S|26.300|37.120|east":[210,4.68788,1.9142,"C05",3.72164,"C06",1],"S|33.050|37.120|east":[210,5.57888,2.48795,"C05",4.61264,"C06",1],"S|36.100|37.120|east":[210,5.98148,2.7472,"C05",5.01524,"C06",1],"S|42.800|37.120|east":[210,6.86588,3.3167,"C05",5.89964,"C06",1],"S|48.400|37.120|east":[210,7.60508,3.7927,"C05",6.63884,"C06",1],"S|52.150|37.120|east":[210,8.10008,4.11145,"C05",7.13384,"C06",1],"S|55.250|37.120|east":[210,8.50928,4.37495,"C05",7.54304,"C06",1],"S|8.000|7.000|east":[210,5.0193,2.1267,"C01",4.11114,"C10",1],"S|13.000|7.000|east":[210,5.6793,2.5517,"C01",4.77114,"C10",1],"S|17.000|7.000|east":[210,6.2073,2.8917,"C01",5.29914,"C10",1],"S|8.000|10.200|east":[210,4.5969,1.8547,"C01",3.68874,"C10",1],"S|13.000|10.200|east":[210,5.2569,2.2797,"C01",4.34874,"C10",1],"S|17.000|10.200|east":[210,5.7849,2.6197,"C01",4.87674,"C10",1],"S|10.000|13.400|east":[210,4.4385,1.7527,"C01",3.53034,"C10",1],"S|17.000|13.400|east":[210,5.3625,2.3477,"C01",4.45434,"C10",1],"S|10.000|16.600|east":[210,4.0161,1.4807,"C01",3.10794,"C10",1],"S|21.000|20.000|east":[210,4.0358,1.4943,"C01",3.06956,"C10",1],"S|35.700|6.200|east":[210,7.811,3.9253,"C01",6.84476,"C10",1],"S|39.000|6.200|east":[210,8.2334,4.1973,"C01",7.26716,"C10",1],"S|35.700|8.600|east":[210,7.4942,3.7213,"C01",6.52796,"C10",1],"S|39.000|8.600|east":[210,7.9166,3.9933,"C01",6.95036,"C10",1],"S|35.700|11.000|east":[210,7.1774,3.5173,"C01",6.21116,"C10",1],"S|39.000|11.000|east":[210,7.5998,3.7893,"C01",6.63356,"C10",1],"S|35.700|13.400|east":[210,6.8606,3.3133,"C01",5.89436,"C10",1],"S|39.000|13.400|east":[210,7.283,3.5853,"C01",6.31676,"C10",1],"S|50.600|13.750|east":[210,8.8275,4.54155,"C01",7.86126,"C10",1],"S|52.600|13.750|east":[210,9.0915,4.71155,"C01",8.12526,"C10",1],"S|54.600|13.750|east":[210,9.3555,4.88155,"C01",8.38926,"C10",1],"S|50.600|17.150|east":[210,8.3787,4.25255,"C01",7.41246,"C10",1],"S|52.600|17.150|east":[210,8.6427,4.42255,"C01",7.67646,"C10",1],"S|54.600|17.150|east":[210,8.9067,4.59255,"C01",7.94046,"C10",1],"S|48.000|20.100|east":[210,7.5866,3.7808,"C01",6.62036,"C10",1],"S|52.000|20.100|east":[210,8.1146,4.1208,"C01",7.14836,"C10",1],"S|16.000|27.300|east":[210,2.4122,0.6426,"C02",1.74692,"C10",1],"S|19.000|27.300|east":[210,2.8082,0.8976,"C02",2.14292,"C10",1],"S|22.000|27.300|east":[210,3.2042,1.1526,"C02",2.53892,"C10",1],"S|25.000|27.300|east":[210,3.6002,1.4076,"C02",2.93492,"C10",1],"S|16.000|30.500|east":[210,2.45444,0.6222,"C04",1.71524,"C06",1],"S|19.000|30.500|east":[210,2.85044,0.8772,"C04",2.11124,"C06",1],"S|22.000|30.500|east":[210,3.24644,1.1322,"C04",2.50724,"C06",1],"S|25.000|30.500|east":[210,3.64244,1.3872,"C04",2.90324,"C06",1],"S|35.700|25.600|east":[210,5.6661,2.5058,"C01",4.69986,"C10",1],"S|38.950|25.600|east":[210,6.0951,2.78205,"C01",5.12886,"C10",1],"S|35.700|27.900|east":[210,5.78612,2.7013,"C01",5.00346,"C09",1],"S|38.950|27.900|east":[210,6.21512,2.97755,"C01",5.43246,"C09",1],"S|35.700|30.200|east":[210,5.70956,2.8645,"C05",5.1974,"C08",1],"S|38.950|30.200|east":[210,6.13856,3.14075,"C05",5.6264,"C08",1],"S|35.700|32.600|east":[210,5.84684,2.6605,"C05",4.8806,"C06",1],"S|38.950|32.600|east":[210,6.27584,2.93675,"C05",5.3096,"C06",1],"S|42.650|27.100|east":[210,7.87974,3.95505,"C01",7.00996,"C04",1],"S|44.050|27.100|east":[210,7.69494,3.83605,"C01",6.82516,"C04",1],"S|45.450|27.100|east":[210,7.51014,3.71705,"C01",6.64036,"C04",1],"S|42.650|33.550|east":[210,6.71804,3.2215,"C05",5.7518,"C06",1],"S|44.050|33.550|east":[210,6.92924,3.3575,"C05",5.963,"C06",1],"S|45.450|33.550|east":[210,7.07444,3.451,"C05",6.1082,"C06",1],"S|5.575|33.640|east":[210,2.26502,0.391425,"C05",1.35686,"C06",1],"S|32.625|24.700|east":[210,4.9829,2.116925,"C01",4.03646,"C10",1],"S|42.180|19.505|east":[210,6.8969,3.336675,"C01",5.93066,"C10",1],"S|38.960|29.055|east":[210,6.09576,3.074875,"C01",5.5836,"C08",1],"S|46.640|26.375|east":[210,7.2863,3.596775,"C01",6.39408,"C10",1],"S|45.660|15.250|east":[210,7.97742,3.99415,"C01",7.01118,"C10",1],"S|48.470|15.250|east":[210,8.34834,4.233,"C01",7.3821,"C10",1],"S|1.800|1.800|east":[210,5.6726,2.5857,"C01",4.76444,"C10",1],"S|30.000|1.800|east":[210,7.6262,3.8063,"C01",6.65996,"C10",1],"S|42.200|1.800|east":[210,9.2498,4.8518,"C01",8.28356,"C10",1],"S|42.200|10.800|east":[210,8.0618,4.0868,"C01",7.09556,"C10",1],"S|58.200|10.800|east":[210,10.1738,5.4468,"C01",9.20756,"C10",1],"S|1.800|22.500|east":[210,2.9402,0.8262,"C01",2.03204,"C10",1],"S|30.000|22.500|east":[210,4.8938,2.0468,"C01",3.92756,"C10",1],"S|58.200|22.500|east":[210,8.8012,4.4863,"C01",7.83496,"C10",1],"S|1.800|36.200|east":[210,3.10124,0.9299,"C05",2.19308,"C06",1],"S|30.000|36.200|east":[210,5.05484,2.1505,"C05",4.0886,"C06",1],"S|58.200|36.200|east":[210,8.77724,4.5475,"C05",7.811,"C06",1],"S|51.600|36.200|east":[210,7.90604,3.9865,"C05",6.9398,"C06",1],"S|51.600|31.500|east":[210,8.18324,4.165,"C05",7.217,"C06",1],"S|36.100|22.500|east":[210,5.7585,2.5653,"C01",4.79226,"C10",1],"S|40.800|22.500|east":[210,6.3789,2.9648,"C01",5.41266,"C10",1],"S|40.800|36.200|east":[210,6.48044,3.0685,"C05",5.5142,"C06",1],"S|47.480|30.300|east":[210,7.53644,3.8947,"C05",6.79724,"C07",1],"S|8.720|22.500|east":[210,2.03468,0.2431,"C01",1.06702,"C10",1],"S|8.720|36.200|east":[210,2.19572,0.3468,"C05",1.22806,"C06",1],"S|3.900|5.600|south":[210,5.02915,2.1522,"C01",4.12099,"C10",1],"S|4.000|9.800|south":[210,4.29645,1.7187,"C01",3.38829,"C10",1],"S|3.750|20.050|south":[210,2.97645,0.8687,"C01",2.06829,"C10",1],"S|0.870|26.650|south":[210,2.49333,0.6987,"C02",1.80429,"C05",1],"S|3.300|31.950|south":[210,2.33361,0.48025,"C05",1.46505,"C01",1],"S|55.150|20.100|south":[210,8.50065,4.38855,"C01",7.53441,"C10",1],"S|59.120|18.050|south":[210,9.35479,4.90025,"C01",8.38855,"C10",1],"S|59.120|23.900|south":[210,8.84009,4.5305,"C01",7.87385,"C10",1],"S|59.120|29.050|south":[210,9.03535,4.90025,"C01",8.44805,"C08",1],"S|59.120|33.100|south":[210,8.95483,4.6427,"C05",7.98859,"C06",1],"S|59.120|37.100|south":[210,9.02733,4.7277,"C05",8.06109,"C06",1],"S|7.100|37.120|south":[210,2.53557,0.5797,"C10",1.61949,"C01",1],"S|15.200|37.120|south":[210,3.22725,0.9928,"C05",2.26101,"C06",1],"S|18.100|37.120|south":[210,3.61005,1.2393,"C05",2.64381,"C06",1],"S|21.100|37.120|south":[210,4.00605,1.4943,"C05",3.03981,"C06",1],"S|26.300|37.120|south":[210,4.69245,1.9363,"C05",3.72621,"C06",1],"S|33.050|37.120|south":[210,5.58345,2.51005,"C05",4.61721,"C06",1],"S|36.100|37.120|south":[210,5.98605,2.7693,"C05",5.01981,"C06",1],"S|42.800|37.120|south":[210,6.87045,3.3388,"C05",5.90421,"C06",1],"S|48.400|37.120|south":[210,7.60965,3.8148,"C05",6.64341,"C06",1],"S|52.150|37.120|south":[210,8.10465,4.13355,"C05",7.13841,"C06",1],"S|55.250|37.120|south":[210,8.51385,4.39705,"C05",7.54761,"C06",1],"S|8.000|7.000|south":[210,4.98955,2.1267,"C01",4.08139,"C10",1],"S|13.000|7.000|south":[210,5.64955,2.5517,"C01",4.74139,"C10",1],"S|17.000|7.000|south":[210,6.17755,2.8917,"C01",5.26939,"C10",1],"S|8.000|10.200|south":[210,4.56715,1.8547,"C01",3.65899,"C10",1],"S|13.000|10.200|south":[210,5.22715,2.2797,"C01",4.31899,"C10",1],"S|17.000|10.200|south":[210,5.75515,2.6197,"C01",4.84699,"C10",1],"S|10.000|13.400|south":[210,4.40875,1.7527,"C01",3.50059,"C10",1],"S|17.000|13.400|south":[210,5.33275,2.3477,"C01",4.42459,"C10",1],"S|10.000|16.600|south":[210,3.98635,1.4807,"C01",3.07819,"C10",1],"S|21.000|20.000|south":[210,4.00605,1.4943,"C01",3.03981,"C10",1],"S|35.700|6.200|south":[210,7.82755,3.9168,"C01",6.86131,"C10",1],"S|39.000|6.200|south":[210,8.20365,4.1973,"C01",7.23741,"C10",1],"S|35.700|8.600|south":[210,7.51075,3.7128,"C01",6.54451,"C10",1],"S|39.000|8.600|south":[210,7.88685,3.9933,"C01",6.92061,"C10",1],"S|35.700|11.000|south":[210,7.19395,3.5088,"C01",6.22771,"C10",1],"S|39.000|11.000|south":[210,7.57005,3.7893,"C01",6.60381,"C10",1],"S|35.700|13.400|south":[210,6.87715,3.3048,"C01",5.91091,"C10",1],"S|39.000|13.400|south":[210,7.25325,3.5853,"C01",6.28701,"C10",1],"S|50.600|13.750|south":[210,8.79775,4.54155,"C01",7.83151,"C10",1],"S|52.600|13.750|south":[210,9.06175,4.71155,"C01",8.09551,"C10",1],"S|54.600|13.750|south":[210,9.32575,4.88155,"C01",8.35951,"C10",1],"S|50.600|17.150|south":[210,8.34895,4.25255,"C01",7.38271,"C10",1],"S|52.600|17.150|south":[210,8.61295,4.42255,"C01",7.64671,"C10",1],"S|54.600|17.150|south":[210,8.87695,4.59255,"C01",7.91071,"C10",1],"S|48.000|20.100|south":[210,7.55685,3.7808,"C01",6.59061,"C10",1],"S|52.000|20.100|south":[210,8.08485,4.1208,"C01",7.11861,"C10",1],"S|16.000|27.300|south":[210,2.38245,0.6766,"C02",1.76997,"C10",1],"S|19.000|27.300|south":[210,2.77845,0.9316,"C02",2.16597,"C10",1],"S|22.000|27.300|south":[210,3.17445,1.1866,"C02",2.56197,"C10",1],"S|25.000|27.300|south":[210,3.57045,1.4416,"C02",2.95797,"C10",1],"S|16.000|30.500|south":[210,2.42469,0.6222,"C04",1.68549,"C06",1],"S|19.000|30.500|south":[210,2.82069,0.8772,"C04",2.08149,"C06",1],"S|22.000|30.500|south":[210,3.21669,1.1322,"C04",2.47749,"C06",1],"S|25.000|30.500|south":[210,3.61269,1.3872,"C04",2.87349,"C06",1],"S|35.700|25.600|south":[210,5.68265,2.4973,"C01",4.71641,"C10",1],"S|38.950|25.600|south":[210,6.11165,2.77355,"C01",5.14541,"C10",1],"S|35.700|27.900|south":[210,5.80267,2.6928,"C01",5.02001,"C09",1],"S|38.950|27.900|south":[210,6.23167,2.96905,"C01",5.44901,"C09",1],"S|35.700|30.200|south":[210,5.72611,2.856,"C05",5.21395,"C08",1],"S|38.950|30.200|south":[210,6.15511,3.13225,"C05",5.64295,"C08",1],"S|35.700|32.600|south":[210,5.86339,2.652,"C05",4.89715,"C06",1],"S|38.950|32.600|south":[210,6.29239,2.92825,"C05",5.32615,"C06",1],"S|42.650|27.100|south":[210,7.84999,3.98055,"C01",7.01981,"C04",1],"S|44.050|27.100|south":[210,7.66519,3.86155,"C01",6.83501,"C04",1],"S|45.450|27.100|south":[210,7.48039,3.74255,"C01",6.65021,"C04",1],"S|42.650|33.550|south":[210,6.72139,3.2045,"C05",5.75515,"C06",1],"S|44.050|33.550|south":[210,6.90619,3.3235,"C05",5.93995,"C06",1],"S|45.450|33.550|south":[210,7.09099,3.4425,"C05",6.12475,"C06",1],"S|5.575|33.640|south":[210,2.27223,0.410125,"C10",1.35615,"C01",1],"S|32.625|24.700|south":[210,4.97965,2.116925,"C01",4.06621,"C10",1],"S|42.180|19.505|south":[210,6.86715,3.336675,"C01",5.90091,"C10",1],"S|38.960|29.055|south":[210,6.11495,3.068075,"C01",5.60279,"C08",1],"S|46.640|26.375|south":[210,7.28701,3.578075,"C01",6.39479,"C10",1],"S|45.660|15.250|south":[210,7.94767,3.99415,"C01",6.98143,"C10",1],"S|48.470|15.250|south":[210,8.31859,4.233,"C01",7.35235,"C10",1],"S|1.800|1.800|south":[210,5.70235,2.5857,"C01",4.79419,"C10",1],"S|30.000|1.800|south":[210,7.59645,3.8063,"C01",6.63021,"C10",1],"S|42.200|1.800|south":[210,9.26635,4.8433,"C01",8.30011,"C10",1],"S|42.200|10.800|south":[210,8.07835,4.0783,"C01",7.11211,"C10",1],"S|58.200|10.800|south":[210,10.19035,5.4383,"C01",9.22411,"C10",1],"S|1.800|22.500|south":[210,2.96995,0.8262,"C01",2.06179,"C10",1],"S|30.000|22.500|south":[210,4.86405,2.0468,"C01",3.89781,"C10",1],"S|58.200|22.500|south":[210,8.83095,4.4863,"C01",7.86471,"C10",1],"S|1.800|36.200|south":[210,3.09261,0.9384,"C10",2.17653,"C01",1],"S|30.000|36.200|south":[210,5.03829,2.159,"C05",4.07205,"C06",1],"S|58.200|36.200|south":[210,8.76069,4.556,"C05",7.79445,"C06",1],"S|51.600|36.200|south":[210,7.88949,3.995,"C05",6.92325,"C06",1],"S|51.600|31.500|south":[210,7.94635,4.1395,"C05",7.20715,"C07",1],"S|36.100|22.500|south":[210,5.72875,2.5653,"C01",4.76251,"C10",1],"S|40.800|22.500|south":[210,6.34915,2.9648,"C01",5.38291,"C10",1],"S|40.800|36.200|south":[210,6.46389,3.077,"C05",5.49765,"C06",1],"S|47.480|30.300|south":[210,7.33387,3.8913,"C05",6.82171,"C08",1],"S|8.720|22.500|south":[210,2.05509,0.2431,"C01",1.09677,"C10",1],"S|8.720|36.200|south":[210,2.21613,0.3468,"C05",1.25781,"C06",1],"S|3.900|5.600|west":[210,4.9994,2.1522,"C01",4.09124,"C10",1],"S|4.000|9.800|west":[210,4.4582,1.8037,"C01",3.55004,"C10",1],"S|3.750|20.050|west":[210,3.0722,0.9112,"C01",2.16404,"C10",1],"S|0.870|26.650|west":[210,2.52308,0.6987,"C02",1.83404,"C05",1],"S|3.300|31.950|west":[210,2.35016,0.48025,"C05",1.4948,"C01",1],"S|55.150|20.100|west":[210,8.5304,4.38855,"C01",7.56416,"C10",1],"S|59.120|18.050|west":[210,9.32504,4.90025,"C01",8.3588,"C10",1],"S|59.120|23.900|west":[210,9.23132,4.5305,"C01",7.9036,"C10",1],"S|59.120|29.050|west":[210,9.0056,4.86625,"C01",8.425,"C08",1],"S|59.120|33.100|west":[210,8.92508,4.6427,"C05",7.95884,"C06",1],"S|59.120|37.100|west":[210,9.01748,4.7022,"C05",8.05124,"C06",1],"S|7.100|37.120|west":[210,2.531,0.5576,"C10",1.61492,"C01",1],"S|15.200|37.120|west":[210,3.22268,0.9707,"C05",2.25644,"C06",1],"S|18.100|37.120|west":[210,3.60548,1.2172,"C05",2.63924,"C06",1],"S|21.100|37.120|west":[210,4.00148,1.4722,"C05",3.03524,"C06",1],"S|26.300|37.120|west":[210,4.68788,1.9142,"C05",3.72164,"C06",1],"S|33.050|37.120|west":[210,5.57888,2.48795,"C05",4.61264,"C06",1],"S|36.100|37.120|west":[210,5.98148,2.7472,"C05",5.01524,"C06",1],"S|42.800|37.120|west":[210,6.86588,3.3167,"C05",5.89964,"C06",1],"S|48.400|37.120|west":[210,7.60508,3.7927,"C05",6.63884,"C06",1],"S|52.150|37.120|west":[210,8.10008,4.11145,"C05",7.13384,"C06",1],"S|55.250|37.120|west":[210,8.50928,4.37495,"C05",7.54304,"C06",1],"S|8.000|7.000|west":[210,4.9598,2.1267,"C01",4.05164,"C10",1],"S|13.000|7.000|west":[210,5.6198,2.5517,"C01",4.71164,"C10",1],"S|17.000|7.000|west":[210,6.1478,2.8917,"C01",5.23964,"C10",1],"S|8.000|10.200|west":[210,4.5969,1.8547,"C01",3.68874,"C10",1],"S|13.000|10.200|west":[210,5.2569,2.2797,"C01",4.34874,"C10",1],"S|17.000|10.200|west":[210,5.7849,2.6197,"C01",4.87674,"C10",1],"S|10.000|13.400|west":[210,4.4385,1.7527,"C01",3.53034,"C10",1],"S|17.000|13.400|west":[210,5.3625,2.3477,"C01",4.45434,"C10",1],"S|10.000|16.600|west":[210,4.0161,1.4807,"C01",3.10794,"C10",1],"S|21.000|20.000|west":[210,3.9763,1.4943,"C01",3.01006,"C10",1],"S|35.700|6.200|west":[210,7.7978,3.9168,"C01",6.83156,"C10",1],"S|39.000|6.200|west":[210,8.2334,4.1973,"C01",7.26716,"C10",1],"S|35.700|8.600|west":[210,7.481,3.7128,"C01",6.51476,"C10",1],"S|39.000|8.600|west":[210,7.9166,3.9933,"C01",6.95036,"C10",1],"S|35.700|11.000|west":[210,7.1642,3.5088,"C01",6.19796,"C10",1],"S|39.000|11.000|west":[210,7.5998,3.7893,"C01",6.63356,"C10",1],"S|35.700|13.400|west":[210,6.8474,3.3048,"C01",5.88116,"C10",1],"S|39.000|13.400|west":[210,7.283,3.5853,"C01",6.31676,"C10",1],"S|50.600|13.750|west":[210,8.768,4.54155,"C01",7.80176,"C10",1],"S|52.600|13.750|west":[210,9.032,4.71155,"C01",8.06576,"C10",1],"S|54.600|13.750|west":[210,9.296,4.88155,"C01",8.32976,"C10",1],"S|50.600|17.150|west":[210,8.3787,4.25255,"C01",7.41246,"C10",1],"S|52.600|17.150|west":[210,8.6427,4.42255,"C01",7.67646,"C10",1],"S|54.600|17.150|west":[210,8.9067,4.59255,"C01",7.94046,"C10",1],"S|48.000|20.100|west":[210,7.5866,3.7808,"C01",6.62036,"C10",1],"S|52.000|20.100|west":[210,8.1146,4.1208,"C01",7.14836,"C10",1],"S|16.000|27.300|west":[210,2.4122,0.6426,"C02",1.74692,"C10",1],"S|19.000|27.300|west":[210,2.8082,0.8976,"C02",2.14292,"C10",1],"S|22.000|27.300|west":[210,3.2042,1.1526,"C02",2.53892,"C10",1],"S|25.000|27.300|west":[210,3.6002,1.4076,"C02",2.93492,"C10",1],"S|16.000|30.500|west":[210,2.39494,0.6222,"C04",1.65574,"C06",1],"S|19.000|30.500|west":[210,2.79094,0.8772,"C04",2.05174,"C06",1],"S|22.000|30.500|west":[210,3.18694,1.1322,"C04",2.44774,"C06",1],"S|25.000|30.500|west":[210,3.58294,1.3872,"C04",2.84374,"C06",1],"S|35.700|25.600|west":[210,5.6529,2.4973,"C01",4.68666,"C10",1],"S|38.950|25.600|west":[210,6.0819,2.77355,"C01",5.11566,"C10",1],"S|35.700|27.900|west":[210,5.77292,2.6928,"C01",4.99026,"C09",1],"S|38.950|27.900|west":[210,6.20192,2.96905,"C01",5.41926,"C09",1],"S|35.700|30.200|west":[210,5.69636,2.856,"C05",5.1842,"C08",1],"S|38.950|30.200|west":[210,6.12536,3.13225,"C05",5.6132,"C08",1],"S|35.700|32.600|west":[210,5.83364,2.652,"C05",4.8674,"C06",1],"S|38.950|32.600|west":[210,6.26264,2.92825,"C05",5.2964,"C06",1],"S|42.650|27.100|west":[210,7.87974,3.95505,"C01",7.00996,"C04",1],"S|44.050|27.100|west":[210,7.69494,3.83605,"C01",6.82516,"C04",1],"S|45.450|27.100|west":[210,7.51014,3.71705,"C01",6.64036,"C04",1],"S|42.650|33.550|west":[210,6.69164,3.2045,"C05",5.7254,"C06",1],"S|44.050|33.550|west":[210,6.87644,3.3235,"C05",5.9102,"C06",1],"S|45.450|33.550|west":[210,7.06124,3.4425,"C05",6.095,"C06",1],"S|5.575|33.640|west":[210,2.27294,0.391425,"C10",1.35686,"C01",1],"S|32.625|24.700|west":[210,4.9499,2.116925,"C01",4.03646,"C10",1],"S|42.180|19.505|west":[210,6.8969,3.336675,"C01",5.93066,"C10",1],"S|38.960|29.055|west":[210,6.0852,3.068075,"C01",5.57304,"C08",1],"S|46.640|26.375|west":[210,7.25726,3.578075,"C01",6.36504,"C10",1],"S|45.660|15.250|west":[210,7.91792,3.99415,"C01",6.95168,"C10",1],"S|48.470|15.250|west":[210,8.28884,4.233,"C01",7.3226,"C10",1],"S|1.800|1.800|west":[210,5.6858,2.5942,"C01",4.77764,"C10",1],"S|30.000|1.800|west":[210,7.6262,3.8063,"C01",6.65996,"C10",1],"S|42.200|1.800|west":[210,9.2366,4.8433,"C01",8.27036,"C10",1],"S|42.200|10.800|west":[210,8.0486,4.0783,"C01",7.08236,"C10",1],"S|58.200|10.800|west":[210,10.1606,5.4383,"C01",9.19436,"C10",1],"S|1.800|22.500|west":[210,2.9534,0.8347,"C01",2.04524,"C10",1],"S|30.000|22.500|west":[210,4.8938,2.0468,"C01",3.92756,"C10",1],"S|58.200|22.500|west":[210,8.8012,4.4863,"C01",7.83496,"C10",1],"S|1.800|36.200|west":[210,3.10916,0.9299,"C10",2.19308,"C01",1],"S|30.000|36.200|west":[210,5.05484,2.1505,"C05",4.0886,"C06",1],"S|58.200|36.200|west":[210,8.77724,4.5475,"C05",7.811,"C06",1],"S|51.600|36.200|west":[210,7.90604,3.9865,"C05",6.9398,"C06",1],"S|51.600|31.500|west":[210,7.9166,4.1395,"C05",7.1774,"C07",1],"S|36.100|22.500|west":[210,5.699,2.5653,"C01",4.73276,"C10",1],"S|40.800|22.500|west":[210,6.3194,2.9648,"C01",5.35316,"C10",1],"S|40.800|36.200|west":[210,6.48044,3.0685,"C05",5.5142,"C06",1],"S|47.480|30.300|west":[210,7.30412,3.8913,"C05",6.79196,"C08",1],"S|8.720|22.500|west":[210,2.03468,0.2431,"C06",1.11718,"C05",1],"S|8.720|36.200|west":[210,2.19572,0.3468,"C10",1.27822,"C01",1],"M|3.900|5.600|north":[210,5.0404,2.1522,"C01",4.13224,"C10",1],"M|4.000|9.800|north":[210,4.4992,1.8037,"C01",3.59104,"C10",1],"M|3.750|20.050|north":[210,3.00432,0.8772,"C06",2.08824,"C05",1],"M|0.870|26.650|north":[210,2.53968,0.7242,"C02",1.85064,"C05",1],"M|3.300|31.950|north":[210,2.32716,0.51425,"C05",1.5246,"C01",1],"M|55.150|20.100|north":[210,8.5338,4.40555,"C01",7.56756,"C10",1],"M|59.120|18.050|north":[210,9.36604,4.90025,"C01",8.3998,"C10",1],"M|59.120|23.900|north":[210,9.33832,4.8008,"C02",8.37336,"C10",1],"M|59.120|29.050|north":[210,9.1126,5.02945,"C05",8.60044,"C08",1],"M|59.120|33.100|north":[210,9.03208,4.6852,"C05",8.06584,"C06",1],"M|59.120|37.100|north":[210,8.99448,4.7022,"C05",8.02824,"C06",1],"M|7.100|37.120|north":[210,2.508,0.5576,"C10",1.59192,"C01",1],"M|15.200|37.120|north":[210,3.19968,0.9707,"C05",2.23344,"C06",1],"M|18.100|37.120|north":[210,3.58248,1.2172,"C05",2.61624,"C06",1],"M|21.100|37.120|north":[210,3.97848,1.4722,"C05",3.01224,"C06",1],"M|26.300|37.120|north":[210,4.66488,1.9142,"C05",3.69864,"C06",1],"M|33.050|37.120|north":[210,5.55588,2.48795,"C05",4.58964,"C06",1],"M|36.100|37.120|north":[210,5.95848,2.7472,"C05",4.99224,"C06",1],"M|42.800|37.120|north":[210,6.84288,3.3167,"C05",5.87664,"C06",1],"M|48.400|37.120|north":[210,7.58208,3.7927,"C05",6.61584,"C06",1],"M|52.150|37.120|north":[210,8.07708,4.11145,"C05",7.11084,"C06",1],"M|55.250|37.120|north":[210,8.48628,4.37495,"C05",7.52004,"C06",1],"M|8.000|7.000|north":[210,5.0008,2.1267,"C01",4.09264,"C10",1],"M|13.000|7.000|north":[210,5.6608,2.5517,"C01",4.75264,"C10",1],"M|17.000|7.000|north":[210,6.1888,2.8917,"C01",5.28064,"C10",1],"M|8.000|10.200|north":[210,4.6312,1.8887,"C01",3.72304,"C10",1],"M|13.000|10.200|north":[210,5.2912,2.3137,"C01",4.38304,"C10",1],"M|17.000|10.200|north":[210,5.8192,2.6537,"C01",4.91104,"C10",1],"M|10.000|13.400|north":[210,4.4596,1.7782,"C01",3.55144,"C10",1],"M|17.000|13.400|north":[210,5.3836,2.3732,"C01",4.47544,"C10",1],"M|10.000|16.600|north":[210,4.024,1.4977,"C01",3.11584,"C10",1],"M|21.000|20.000|north":[210,4.0128,1.4943,"C01",3.04656,"C10",1],"M|35.700|6.200|north":[210,7.8388,3.9168,"C01",6.87256,"C10",1],"M|39.000|6.200|north":[210,8.2744,4.1973,"C01",7.30816,"C10",1],"M|35.700|8.600|north":[210,7.522,3.7128,"C01",6.55576,"C10",1],"M|39.000|8.600|north":[210,7.9576,3.9933,"C01",6.99136,"C10",1],"M|35.700|11.000|north":[210,7.2052,3.5088,"C01",6.23896,"C10",1],"M|39.000|11.000|north":[210,7.6408,3.7893,"C01",6.67456,"C10",1],"M|35.700|13.400|north":[210,6.8884,3.3048,"C01",5.92216,"C10",1],"M|39.000|13.400|north":[210,7.324,3.5853,"C01",6.35776,"C10",1],"M|50.600|13.750|north":[210,8.809,4.54155,"C01",7.84276,"C10",1],"M|52.600|13.750|north":[210,9.073,4.71155,"C01",8.10676,"C10",1],"M|54.600|13.750|north":[210,9.337,4.88155,"C01",8.37076,"C10",1],"M|50.600|17.150|north":[210,8.3998,4.27805,"C01",7.43356,"C10",1],"M|52.600|17.150|north":[210,8.6638,4.44805,"C01",7.69756,"C10",1],"M|54.600|17.150|north":[210,8.9278,4.61805,"C01",7.96156,"C10",1],"M|48.000|20.100|north":[210,7.59,3.7978,"C01",6.62376,"C10",1],"M|52.000|20.100|north":[210,8.118,4.1378,"C01",7.15176,"C10",1],"M|16.000|27.300|north":[210,2.4024,0.6426,"C02",1.72392,"C10",1],"M|19.000|27.300|north":[210,2.7984,0.8976,"C02",2.11992,"C10",1],"M|22.000|27.300|north":[210,3.1944,1.1526,"C02",2.51592,"C10",1],"M|25.000|27.300|north":[210,3.5904,1.4076,"C02",2.91192,"C10",1],"M|16.000|30.500|north":[210,2.43144,0.6222,"C04",1.69224,"C06",1],"M|19.000|30.500|north":[210,2.82744,0.8772,"C04",2.08824,"C06",1],"M|22.000|30.500|north":[210,3.22344,1.1322,"C04",2.48424,"C06",1],"M|25.000|30.500|north":[210,3.61944,1.3872,"C04",2.88024,"C06",1],"M|35.700|25.600|north":[210,5.89048,2.7251,"C02",5.08592,"C10",1],"M|38.950|25.600|north":[210,6.31948,3.00135,"C02",5.51492,"C10",1],"M|35.700|27.900|north":[210,5.81392,2.9206,"C02",5.38952,"C09",1],"M|38.950|27.900|north":[210,6.24292,3.19685,"C02",5.81852,"C09",1],"M|35.700|30.200|north":[210,5.85944,2.856,"C05",5.2252,"C06",1],"M|38.950|30.200|north":[210,6.28844,3.13225,"C05",5.6542,"C06",1],"M|35.700|32.600|north":[210,5.87464,2.652,"C05",4.9084,"C06",1],"M|38.950|32.600|north":[210,6.30364,2.92825,"C05",5.3374,"C06",1],"M|42.650|27.100|north":[210,7.78468,4.18285,"C02",7.34972,"C10",1],"M|44.050|27.100|north":[210,7.59988,4.06385,"C02",7.16492,"C10",1],"M|45.450|27.100|north":[210,7.41508,3.94485,"C02",6.98012,"C10",1],"M|42.650|33.550|north":[210,6.79864,3.247,"C05",5.8324,"C06",1],"M|44.050|33.550|north":[210,6.98344,3.366,"C05",6.0172,"C06",1],"M|45.450|33.550|north":[210,7.16824,3.485,"C05",6.202,"C06",1],"M|5.575|33.640|north":[210,2.24994,0.391425,"C10",1.33386,"C01",1],"M|32.625|24.700|north":[210,4.9909,2.268225,"C02",4.31242,"C10",1],"M|42.180|19.505|north":[210,6.93922,3.336675,"C01",5.97166,"C10",1],"M|38.960|29.055|north":[210,6.31882,3.230425,"C05",5.80666,"C08",1],"M|46.640|26.375|north":[210,7.36426,3.805875,"C02",6.7643,"C10",1],"M|45.660|15.250|north":[210,7.95892,3.99415,"C01",6.99268,"C10",1],"M|48.470|15.250|north":[210,8.32984,4.233,"C01",7.3636,"C10",1],"M|1.800|1.800|north":[210,5.7136,2.5857,"C01",4.80544,"C10",1],"M|30.000|1.800|north":[210,7.6672,3.8063,"C01",6.70096,"C10",1],"M|42.200|1.800|north":[210,9.2908,4.8433,"C01",8.31136,"C10",1],"M|42.200|10.800|north":[210,8.0896,4.0783,"C01",7.12336,"C10",1],"M|58.200|10.800|north":[210,10.2016,5.4383,"C01",9.23536,"C10",1],"M|1.800|22.500|north":[210,2.9812,0.8262,"C01",2.07304,"C10",1],"M|30.000|22.500|north":[210,4.9348,2.0468,"C01",3.96856,"C10",1],"M|58.200|22.500|north":[210,8.8532,4.7141,"C02",8.17472,"C10",1],"M|1.800|36.200|north":[210,3.08616,0.9299,"C10",2.17008,"C01",1],"M|30.000|36.200|north":[210,5.03184,2.1505,"C05",4.0656,"C06",1],"M|58.200|36.200|north":[210,8.75424,4.5475,"C05",7.788,"C06",1],"M|51.600|36.200|north":[210,7.88304,3.9865,"C05",6.9168,"C06",1],"M|51.600|31.500|north":[210,8.25064,4.182,"C05",7.2844,"C06",1],"M|36.100|22.500|north":[210,5.74,2.5653,"C01",4.77376,"C10",1],"M|40.800|22.500|north":[210,6.3604,2.9648,"C01",5.39416,"C10",1],"M|40.800|36.200|north":[210,6.45744,3.0685,"C05",5.4912,"C06",1],"M|47.480|30.300|north":[210,7.58008,3.9338,"C05",6.89896,"C02",1],"M|8.720|22.500|north":[210,2.06184,0.2431,"C01",1.10352,"C10",1],"M|8.720|36.200|north":[210,2.22288,0.3468,"C05",1.26456,"C06",1],"M|3.900|5.600|east":[210,4.9028,2.0842,"C01",3.99464,"C10",1],"M|4.000|9.800|east":[210,4.3352,1.7187,"C01",3.42704,"C10",1],"M|3.750|20.050|east":[210,3.0152,0.8687,"C01",2.10704,"C10",1],"M|0.870|26.650|east":[210,2.52416,0.6987,"C02",1.84304,"C10",1],"M|3.300|31.950|east":[210,2.35124,0.48025,"C05",1.5038,"C06",1],"M|55.150|20.100|east":[210,8.5394,4.38855,"C01",7.57316,"C10",1],"M|59.120|18.050|east":[210,9.36836,4.92235,"C01",8.40212,"C10",1],"M|59.120|23.900|east":[210,9.34064,4.8229,"C02",8.37568,"C10",1],"M|59.120|29.050|east":[210,9.11492,5.05155,"C05",8.60276,"C08",1],"M|59.120|33.100|east":[210,9.0344,4.7073,"C05",8.06816,"C06",1],"M|59.120|37.100|east":[210,9.02648,4.7022,"C05",8.06024,"C06",1],"M|7.100|37.120|east":[210,2.53208,0.5576,"C05",1.62392,"C06",1],"M|15.200|37.120|east":[210,3.23168,0.9707,"C05",2.26544,"C06",1],"M|18.100|37.120|east":[210,3.61448,1.2172,"C05",2.64824,"C06",1],"M|21.100|37.120|east":[210,4.01048,1.4722,"C05",3.04424,"C06",1],"M|26.300|37.120|east":[210,4.69688,1.9142,"C05",3.73064,"C06",1],"M|33.050|37.120|east":[210,5.58788,2.48795,"C05",4.62164,"C06",1],"M|36.100|37.120|east":[210,5.99048,2.7472,"C05",5.02424,"C06",1],"M|42.800|37.120|east":[210,6.87488,3.3167,"C05",5.90864,"C06",1],"M|48.400|37.120|east":[210,7.61408,3.7927,"C05",6.64784,"C06",1],"M|52.150|37.120|east":[210,8.10908,4.11145,"C05",7.14284,"C06",1],"M|55.250|37.120|east":[210,8.51828,4.37495,"C05",7.55204,"C06",1],"M|8.000|7.000|east":[210,5.0328,2.1267,"C01",4.12464,"C10",1],"M|13.000|7.000|east":[210,5.6928,2.5517,"C01",4.78464,"C10",1],"M|17.000|7.000|east":[210,6.2208,2.8917,"C01",5.31264,"C10",1],"M|8.000|10.200|east":[210,4.6104,1.8547,"C01",3.70224,"C10",1],"M|13.000|10.200|east":[210,5.2704,2.2797,"C01",4.36224,"C10",1],"M|17.000|10.200|east":[210,5.7984,2.6197,"C01",4.89024,"C10",1],"M|10.000|13.400|east":[210,4.452,1.7527,"C01",3.54384,"C10",1],"M|17.000|13.400|east":[210,5.376,2.3477,"C01",4.46784,"C10",1],"M|10.000|16.600|east":[210,4.0296,1.4807,"C01",3.12144,"C10",1],"M|21.000|20.000|east":[210,4.0448,1.4943,"C01",3.07856,"C10",1],"M|35.700|6.200|east":[210,7.82,3.9253,"C01",6.85376,"C10",1],"M|39.000|6.200|east":[210,8.2424,4.1973,"C01",7.27616,"C10",1],"M|35.700|8.600|east":[210,7.5032,3.7213,"C01",6.53696,"C10",1],"M|39.000|8.600|east":[210,7.9256,3.9933,"C01",6.95936,"C10",1],"M|35.700|11.000|east":[210,7.1864,3.5173,"C01",6.22016,"C10",1],"M|39.000|11.000|east":[210,7.6088,3.7893,"C01",6.64256,"C10",1],"M|35.700|13.400|east":[210,6.8696,3.3133,"C01",5.90336,"C10",1],"M|39.000|13.400|east":[210,7.292,3.5853,"C01",6.32576,"C10",1],"M|50.600|13.750|east":[210,8.841,4.54155,"C01",7.87476,"C10",1],"M|52.600|13.750|east":[210,9.105,4.71155,"C01",8.13876,"C10",1],"M|54.600|13.750|east":[210,9.369,4.88155,"C01",8.40276,"C10",1],"M|50.600|17.150|east":[210,8.3922,4.25255,"C01",7.42596,"C10",1],"M|52.600|17.150|east":[210,8.6562,4.42255,"C01",7.68996,"C10",1],"M|54.600|17.150|east":[210,8.9202,4.59255,"C01",7.95396,"C10",1],"M|48.000|20.100|east":[210,7.5956,3.7808,"C01",6.62936,"C10",1],"M|52.000|20.100|east":[210,8.1236,4.1208,"C01",7.15736,"C10",1],"M|16.000|27.300|east":[210,2.4212,0.6426,"C02",1.75592,"C10",1],"M|19.000|27.300|east":[210,2.8172,0.8976,"C02",2.15192,"C10",1],"M|22.000|27.300|east":[210,3.2132,1.1526,"C02",2.54792,"C10",1],"M|25.000|27.300|east":[210,3.6092,1.4076,"C02",2.94392,"C10",1],"M|16.000|30.500|east":[210,2.46344,0.6222,"C04",1.72424,"C06",1],"M|19.000|30.500|east":[210,2.85944,0.8772,"C04",2.12024,"C06",1],"M|22.000|30.500|east":[210,3.25544,1.1322,"C04",2.51624,"C06",1],"M|25.000|30.500|east":[210,3.65144,1.3872,"C04",2.91224,"C06",1],"M|35.700|25.600|east":[210,5.87168,2.7336,"C02",5.06712,"C10",1],"M|38.950|25.600|east":[210,6.30068,3.00985,"C02",5.49612,"C10",1],"M|35.700|27.900|east":[210,5.79512,2.9291,"C02",5.37072,"C09",1],"M|38.950|27.900|east":[210,6.22412,3.20535,"C02",5.79972,"C09",1],"M|35.700|30.200|east":[210,5.84064,2.8645,"C05",5.2064,"C06",1],"M|38.950|30.200|east":[210,6.26964,3.14075,"C05",5.6354,"C06",1],"M|35.700|32.600|east":[210,5.85584,2.6605,"C05",4.8896,"C06",1],"M|38.950|32.600|east":[210,6.28484,2.93675,"C05",5.3186,"C06",1],"M|42.650|27.100|east":[210,7.95924,4.18285,"C02",7.38172,"C04",1],"M|44.050|27.100|east":[210,7.77444,4.06385,"C02",7.19692,"C04",1],"M|45.450|27.100|east":[210,7.58964,3.94485,"C02",7.01212,"C04",1],"M|42.650|33.550|east":[210,6.79304,3.264,"C05",5.8268,"C06",1],"M|44.050|33.550|east":[210,7.00424,3.4,"C05",6.038,"C06",1],"M|45.450|33.550|east":[210,7.14944,3.4935,"C05",6.1832,"C06",1],"M|5.575|33.640|east":[210,2.27402,0.391425,"C05",1.36586,"C06",1],"M|32.625|24.700|east":[210,4.9919,2.289475,"C02",4.31342,"C10",1],"M|42.180|19.505|east":[210,6.9059,3.336675,"C01",5.93966,"C10",1],"M|38.960|29.055|east":[210,6.29738,3.237225,"C05",5.78522,"C08",1],"M|46.640|26.375|east":[210,7.3613,3.824575,"C02",6.76134,"C10",1],"M|45.660|15.250|east":[210,7.99092,3.99415,"C01",7.02468,"C10",1],"M|48.470|15.250|east":[210,8.36184,4.233,"C01",7.3956,"C10",1],"M|1.800|1.800|east":[210,5.6816,2.5857,"C01",4.77344,"C10",1],"M|30.000|1.800|east":[210,7.6352,3.8063,"C01",6.66896,"C10",1],"M|42.200|1.800|east":[210,9.2588,4.8518,"C01",8.29256,"C10",1],"M|42.200|10.800|east":[210,8.0708,4.0868,"C01",7.10456,"C10",1],"M|58.200|10.800|east":[210,10.1828,5.4468,"C01",9.21656,"C10",1],"M|1.800|22.500|east":[210,2.9492,0.8262,"C01",2.04104,"C10",1],"M|30.000|22.500|east":[210,4.9028,2.0468,"C01",4.00056,"C10",1],"M|58.200|22.500|east":[210,8.8852,4.7141,"C02",8.20672,"C10",1],"M|1.800|36.200|east":[210,3.11024,0.9299,"C05",2.20208,"C06",1],"M|30.000|36.200|east":[210,5.06384,2.1505,"C05",4.0976,"C06",1],"M|58.200|36.200|east":[210,8.78624,4.5475,"C05",7.82,"C06",1],"M|51.600|36.200|east":[210,7.91504,3.9865,"C05",6.9488,"C06",1],"M|51.600|31.500|east":[210,8.25824,4.2075,"C05",7.292,"C06",1],"M|36.100|22.500|east":[210,5.772,2.5653,"C01",4.80576,"C10",1],"M|40.800|22.500|east":[210,6.3924,2.9648,"C01",5.42616,"C10",1],"M|40.800|36.200|east":[210,6.48944,3.0685,"C05",5.5232,"C06",1],"M|47.480|30.300|east":[210,7.61144,3.9372,"C05",6.87224,"C07",1],"M|8.720|22.500|east":[210,2.04368,0.2431,"C01",1.07152,"C10",1],"M|8.720|36.200|east":[210,2.20472,0.3468,"C05",1.23256,"C06",1],"M|3.900|5.600|south":[210,5.0404,2.1522,"C01",4.13224,"C10",1],"M|4.000|9.800|south":[210,4.3032,1.7187,"C01",3.39504,"C10",1],"M|3.750|20.050|south":[210,2.9832,0.8687,"C01",2.07504,"C10",1],"M|0.870|26.650|south":[210,2.50008,0.6987,"C02",1.81104,"C05",1],"M|3.300|31.950|south":[210,2.34036,0.48025,"C05",1.4718,"C01",1],"M|55.150|20.100|south":[210,8.5074,4.38855,"C01",7.54116,"C10",1],"M|59.120|18.050|south":[210,9.36604,4.90025,"C01",8.3998,"C10",1],"M|59.120|23.900|south":[210,9.33832,4.8008,"C02",8.37336,"C10",1],"M|59.120|29.050|south":[210,9.1126,5.02945,"C05",8.60044,"C08",1],"M|59.120|33.100|south":[210,9.03208,4.6852,"C05",8.06584,"C06",1],"M|59.120|37.100|south":[210,9.03408,4.7277,"C05",8.06784,"C06",1],"M|7.100|37.120|south":[210,2.54232,0.5797,"C10",1.62624,"C01",1],"M|15.200|37.120|south":[210,3.234,0.9928,"C05",2.26776,"C06",1],"M|18.100|37.120|south":[210,3.6168,1.2393,"C05",2.65056,"C06",1],"M|21.100|37.120|south":[210,4.0128,1.4943,"C05",3.04656,"C06",1],"M|26.300|37.120|south":[210,4.6992,1.9363,"C05",3.73296,"C06",1],"M|33.050|37.120|south":[210,5.5902,2.51005,"C05",4.62396,"C06",1],"M|36.100|37.120|south":[210,5.9928,2.7693,"C05",5.02656,"C06",1],"M|42.800|37.120|south":[210,6.8772,3.3388,"C05",5.91096,"C06",1],"M|48.400|37.120|south":[210,7.6164,3.8148,"C05",6.65016,"C06",1],"M|52.150|37.120|south":[210,8.1114,4.13355,"C05",7.14516,"C06",1],"M|55.250|37.120|south":[210,8.5206,4.39705,"C05",7.55436,"C06",1],"M|8.000|7.000|south":[210,5.0008,2.1267,"C01",4.09264,"C10",1],"M|13.000|7.000|south":[210,5.6608,2.5517,"C01",4.75264,"C10",1],"M|17.000|7.000|south":[210,6.1888,2.8917,"C01",5.28064,"C10",1],"M|8.000|10.200|south":[210,4.5784,1.8547,"C01",3.67024,"C10",1],"M|13.000|10.200|south":[210,5.2384,2.2797,"C01",4.33024,"C10",1],"M|17.000|10.200|south":[210,5.7664,2.6197,"C01",4.85824,"C10",1],"M|10.000|13.400|south":[210,4.42,1.7527,"C01",3.51184,"C10",1],"M|17.000|13.400|south":[210,5.344,2.3477,"C01",4.43584,"C10",1],"M|10.000|16.600|south":[210,3.9976,1.4807,"C01",3.08944,"C10",1],"M|21.000|20.000|south":[210,4.0128,1.4943,"C01",3.04656,"C10",1],"M|35.700|6.200|south":[210,7.8388,3.9168,"C01",6.87256,"C10",1],"M|39.000|6.200|south":[210,8.2104,4.1973,"C01",7.24416,"C10",1],"M|35.700|8.600|south":[210,7.522,3.7128,"C01",6.55576,"C10",1],"M|39.000|8.600|south":[210,7.8936,3.9933,"C01",6.92736,"C10",1],"M|35.700|11.000|south":[210,7.2052,3.5088,"C01",6.23896,"C10",1],"M|39.000|11.000|south":[210,7.5768,3.7893,"C01",6.61056,"C10",1],"M|35.700|13.400|south":[210,6.8884,3.3048,"C01",5.92216,"C10",1],"M|39.000|13.400|south":[210,7.26,3.5853,"C01",6.29376,"C10",1],"M|50.600|13.750|south":[210,8.809,4.54155,"C01",7.84276,"C10",1],"M|52.600|13.750|south":[210,9.073,4.71155,"C01",8.10676,"C10",1],"M|54.600|13.750|south":[210,9.337,4.88155,"C01",8.37076,"C10",1],"M|50.600|17.150|south":[210,8.3602,4.25255,"C01",7.39396,"C10",1],"M|52.600|17.150|south":[210,8.6242,4.42255,"C01",7.65796,"C10",1],"M|54.600|17.150|south":[210,8.8882,4.59255,"C01",7.92196,"C10",1],"M|48.000|20.100|south":[210,7.5636,3.7808,"C01",6.59736,"C10",1],"M|52.000|20.100|south":[210,8.0916,4.1208,"C01",7.12536,"C10",1],"M|16.000|27.300|south":[210,2.3892,0.6766,"C02",1.77672,"C10",1],"M|19.000|27.300|south":[210,2.7852,0.9316,"C02",2.17272,"C10",1],"M|22.000|27.300|south":[210,3.1812,1.1866,"C02",2.56872,"C10",1],"M|25.000|27.300|south":[210,3.5772,1.4416,"C02",2.96472,"C10",1],"M|16.000|30.500|south":[210,2.43144,0.6222,"C04",1.69224,"C06",1],"M|19.000|30.500|south":[210,2.82744,0.8772,"C04",2.08824,"C06",1],"M|22.000|30.500|south":[210,3.22344,1.1322,"C04",2.48424,"C06",1],"M|25.000|30.500|south":[210,3.61944,1.3872,"C04",2.88024,"C06",1],"M|35.700|25.600|south":[210,5.89048,2.7251,"C02",5.08592,"C10",1],"M|38.950|25.600|south":[210,6.31948,3.00135,"C02",5.51492,"C10",1],"M|35.700|27.900|south":[210,5.81392,2.9206,"C02",5.38952,"C09",1],"M|38.950|27.900|south":[210,6.24292,3.19685,"C02",5.81852,"C09",1],"M|35.700|30.200|south":[210,5.85944,2.856,"C05",5.2252,"C06",1],"M|38.950|30.200|south":[210,6.28844,3.13225,"C05",5.6542,"C06",1],"M|35.700|32.600|south":[210,5.87464,2.652,"C05",4.9084,"C06",1],"M|38.950|32.600|south":[210,6.30364,2.92825,"C05",5.3374,"C06",1],"M|42.650|27.100|south":[210,7.92724,4.20835,"C02",7.38932,"C04",1],"M|44.050|27.100|south":[210,7.74244,4.08935,"C02",7.20452,"C04",1],"M|45.450|27.100|south":[210,7.55764,3.97035,"C02",7.01972,"C04",1],"M|42.650|33.550|south":[210,6.79864,3.247,"C05",5.8324,"C06",1],"M|44.050|33.550|south":[210,6.98344,3.366,"C05",6.0172,"C06",1],"M|45.450|33.550|south":[210,7.16824,3.485,"C05",6.202,"C06",1],"M|5.575|33.640|south":[210,2.27898,0.410125,"C10",1.3629,"C01",1],"M|32.625|24.700|south":[210,4.9909,2.268225,"C02",4.31242,"C10",1],"M|42.180|19.505|south":[210,6.8739,3.336675,"C01",5.90766,"C10",1],"M|38.960|29.055|south":[210,6.31882,3.230425,"C05",5.80666,"C08",1],"M|46.640|26.375|south":[210,7.36426,3.805875,"C02",6.7643,"C10",1],"M|45.660|15.250|south":[210,7.95892,3.99415,"C01",6.99268,"C10",1],"M|48.470|15.250|south":[210,8.32984,4.233,"C01",7.3636,"C10",1],"M|1.800|1.800|south":[210,5.7136,2.5857,"C01",4.80544,"C10",1],"M|30.000|1.800|south":[210,7.6032,3.8063,"C01",6.63696,"C10",1],"M|42.200|1.800|south":[210,9.2776,4.8433,"C01",8.31136,"C10",1],"M|42.200|10.800|south":[210,8.0896,4.0783,"C01",7.12336,"C10",1],"M|58.200|10.800|south":[210,10.2016,5.4383,"C01",9.23536,"C10",1],"M|1.800|22.500|south":[210,2.9812,0.8262,"C01",2.07304,"C10",1],"M|30.000|22.500|south":[210,4.8708,2.0468,"C01",3.96856,"C10",1],"M|58.200|22.500|south":[210,8.9172,4.7141,"C02",8.23872,"C10",1],"M|1.800|36.200|south":[210,3.09936,0.9384,"C10",2.18328,"C01",1],"M|30.000|36.200|south":[210,5.04504,2.159,"C05",4.0788,"C06",1],"M|58.200|36.200|south":[210,8.76744,4.556,"C05",7.8012,"C06",1],"M|51.600|36.200|south":[210,7.89624,3.995,"C05",6.93,"C06",1],"M|51.600|31.500|south":[210,8.25064,4.182,"C05",7.2844,"C06",1],"M|36.100|22.500|south":[210,5.74,2.5653,"C01",4.77376,"C10",1],"M|40.800|22.500|south":[210,6.3604,2.9648,"C01",5.39416,"C10",1],"M|40.800|36.200|south":[210,6.47064,3.077,"C05",5.5044,"C06",1],"M|47.480|30.300|south":[210,7.58008,3.9338,"C05",6.89896,"C02",1],"M|8.720|22.500|south":[210,2.06184,0.2431,"C01",1.10352,"C10",1],"M|8.720|36.200|south":[210,2.22288,0.3468,"C05",1.26456,"C06",1],"M|3.900|5.600|west":[210,5.0084,2.1522,"C01",4.10024,"C10",1],"M|4.000|9.800|west":[210,4.4672,1.8037,"C01",3.55904,"C10",1],"M|3.750|20.050|west":[210,3.0812,0.9112,"C01",2.17304,"C10",1],"M|0.870|26.650|west":[210,2.53208,0.6987,"C02",1.84304,"C05",1],"M|3.300|31.950|west":[210,2.35916,0.48025,"C05",1.5038,"C01",1],"M|55.150|20.100|west":[210,8.5394,4.38855,"C01",7.57316,"C10",1],"M|59.120|18.050|west":[210,9.33404,4.90025,"C01",8.3678,"C10",1],"M|59.120|23.900|west":[210,9.30632,4.8008,"C02",8.34136,"C10",1],"M|59.120|29.050|west":[210,9.08188,5.02945,"C05",8.56844,"C06",1],"M|59.120|33.100|west":[210,9.00008,4.6852,"C05",8.03384,"C06",1],"M|59.120|37.100|west":[210,9.02648,4.7022,"C05",8.06024,"C06",1],"M|7.100|37.120|west":[210,2.54,0.5576,"C10",1.62392,"C01",1],"M|15.200|37.120|west":[210,3.23168,0.9707,"C05",2.26544,"C06",1],"M|18.100|37.120|west":[210,3.61448,1.2172,"C05",2.64824,"C06",1],"M|21.100|37.120|west":[210,4.01048,1.4722,"C05",3.04424,"C06",1],"M|26.300|37.120|west":[210,4.69688,1.9142,"C05",3.73064,"C06",1],"M|33.050|37.120|west":[210,5.58788,2.48795,"C05",4.62164,"C06",1],"M|36.100|37.120|west":[210,5.99048,2.7472,"C05",5.02424,"C06",1],"M|42.800|37.120|west":[210,6.87488,3.3167,"C05",5.90864,"C06",1],"M|48.400|37.120|west":[210,7.61408,3.7927,"C05",6.64784,"C06",1],"M|52.150|37.120|west":[210,8.10908,4.11145,"C05",7.14284,"C06",1],"M|55.250|37.120|west":[210,8.51828,4.37495,"C05",7.55204,"C06",1],"M|8.000|7.000|west":[210,4.9688,2.1267,"C01",4.06064,"C10",1],"M|13.000|7.000|west":[210,5.6288,2.5517,"C01",4.72064,"C10",1],"M|17.000|7.000|west":[210,6.1568,2.8917,"C01",5.24864,"C10",1],"M|8.000|10.200|west":[210,4.6104,1.8547,"C01",3.70224,"C10",1],"M|13.000|10.200|west":[210,5.2704,2.2797,"C01",4.36224,"C10",1],"M|17.000|10.200|west":[210,5.7984,2.6197,"C01",4.89024,"C10",1],"M|10.000|13.400|west":[210,4.452,1.7527,"C01",3.54384,"C10",1],"M|17.000|13.400|west":[210,5.376,2.3477,"C01",4.46784,"C10",1],"M|10.000|16.600|west":[210,4.0296,1.4807,"C01",3.12144,"C10",1],"M|21.000|20.000|west":[210,3.9808,1.4943,"C01",3.01456,"C10",1],"M|35.700|6.200|west":[210,7.8068,3.9168,"C01",6.84056,"C10",1],"M|39.000|6.200|west":[210,8.2424,4.1973,"C01",7.27616,"C10",1],"M|35.700|8.600|west":[210,7.49,3.7128,"C01",6.52376,"C10",1],"M|39.000|8.600|west":[210,7.9256,3.9933,"C01",6.95936,"C10",1],"M|35.700|11.000|west":[210,7.1732,3.5088,"C01",6.20696,"C10",1],"M|39.000|11.000|west":[210,7.6088,3.7893,"C01",6.64256,"C10",1],"M|35.700|13.400|west":[210,6.8564,3.3048,"C01",5.89016,"C10",1],"M|39.000|13.400|west":[210,7.292,3.5853,"C01",6.32576,"C10",1],"M|50.600|13.750|west":[210,8.777,4.54155,"C01",7.81076,"C10",1],"M|52.600|13.750|west":[210,9.041,4.71155,"C01",8.07476,"C10",1],"M|54.600|13.750|west":[210,9.305,4.88155,"C01",8.33876,"C10",1],"M|50.600|17.150|west":[210,8.3922,4.25255,"C01",7.42596,"C10",1],"M|52.600|17.150|west":[210,8.6562,4.42255,"C01",7.68996,"C10",1],"M|54.600|17.150|west":[210,8.9202,4.59255,"C01",7.95396,"C10",1],"M|48.000|20.100|west":[210,7.5956,3.7808,"C01",6.62936,"C10",1],"M|52.000|20.100|west":[210,8.1236,4.1208,"C01",7.15736,"C10",1],"M|16.000|27.300|west":[210,2.4212,0.6426,"C02",1.75592,"C10",1],"M|19.000|27.300|west":[210,2.8172,0.8976,"C02",2.15192,"C10",1],"M|22.000|27.300|west":[210,3.2132,1.1526,"C02",2.54792,"C10",1],"M|25.000|27.300|west":[210,3.6092,1.4076,"C02",2.94392,"C10",1],"M|16.000|30.500|west":[210,2.39944,0.6222,"C04",1.66024,"C06",1],"M|19.000|30.500|west":[210,2.79544,0.8772,"C04",2.05624,"C06",1],"M|22.000|30.500|west":[210,3.19144,1.1322,"C04",2.45224,"C06",1],"M|25.000|30.500|west":[210,3.58744,1.3872,"C04",2.84824,"C06",1],"M|35.700|25.600|west":[210,5.85848,2.7251,"C02",5.05392,"C10",1],"M|38.950|25.600|west":[210,6.28748,3.00135,"C02",5.48292,"C10",1],"M|35.700|27.900|west":[210,5.78192,2.9206,"C02",5.35752,"C09",1],"M|38.950|27.900|west":[210,6.21092,3.19685,"C02",5.78652,"C09",1],"M|35.700|30.200|west":[210,5.82744,2.856,"C05",5.1932,"C06",1],"M|38.950|30.200|west":[210,6.25644,3.13225,"C05",5.6222,"C06",1],"M|35.700|32.600|west":[210,5.84264,2.652,"C05",4.8764,"C06",1],"M|38.950|32.600|west":[210,6.27164,2.92825,"C05",5.3054,"C06",1],"M|42.650|27.100|west":[210,7.95924,4.18285,"C02",7.38172,"C04",1],"M|44.050|27.100|west":[210,7.77444,4.06385,"C02",7.19692,"C04",1],"M|45.450|27.100|west":[210,7.58964,3.94485,"C02",7.01212,"C04",1],"M|42.650|33.550|west":[210,6.76664,3.247,"C05",5.8004,"C06",1],"M|44.050|33.550|west":[210,6.95144,3.366,"C05",5.9852,"C06",1],"M|45.450|33.550|west":[210,7.13624,3.485,"C05",6.17,"C06",1],"M|5.575|33.640|west":[210,2.28194,0.391425,"C10",1.36586,"C01",1],"M|32.625|24.700|west":[210,4.9589,2.268225,"C02",4.28042,"C10",1],"M|42.180|19.505|west":[210,6.9059,3.336675,"C01",5.93966,"C10",1],"M|38.960|29.055|west":[210,6.28682,3.230425,"C05",5.77466,"C08",1],"M|46.640|26.375|west":[210,7.33226,3.805875,"C02",6.7323,"C10",1],"M|45.660|15.250|west":[210,7.92692,3.99415,"C01",6.96068,"C10",1],"M|48.470|15.250|west":[210,8.29784,4.233,"C01",7.3316,"C10",1],"M|1.800|1.800|west":[210,5.6948,2.5942,"C01",4.78664,"C10",1],"M|30.000|1.800|west":[210,7.6352,3.8063,"C01",6.66896,"C10",1],"M|42.200|1.800|west":[210,9.2456,4.8433,"C01",8.27936,"C10",1],"M|42.200|10.800|west":[210,8.0576,4.0783,"C01",7.09136,"C10",1],"M|58.200|10.800|west":[210,10.1696,5.4383,"C01",9.20336,"C10",1],"M|1.800|22.500|west":[210,2.9624,0.8347,"C01",2.05424,"C10",1],"M|30.000|22.500|west":[210,4.9028,2.0468,"C01",3.93656,"C10",1],"M|58.200|22.500|west":[210,8.8852,4.7141,"C02",8.20672,"C10",1],"M|1.800|36.200|west":[210,3.11816,0.9299,"C10",2.20208,"C01",1],"M|30.000|36.200|west":[210,5.06384,2.1505,"C05",4.0976,"C06",1],"M|58.200|36.200|west":[210,8.78624,4.5475,"C05",7.82,"C06",1],"M|51.600|36.200|west":[210,7.91504,3.9865,"C05",6.9488,"C06",1],"M|51.600|31.500|west":[210,8.21864,4.182,"C05",7.2524,"C06",1],"M|36.100|22.500|west":[210,5.708,2.5653,"C01",4.74176,"C10",1],"M|40.800|22.500|west":[210,6.3284,2.9648,"C01",5.36216,"C10",1],"M|40.800|36.200|west":[210,6.48944,3.0685,"C05",5.5232,"C06",1],"M|47.480|30.300|west":[210,7.8332,3.9338,"C05",6.86696,"C06",1],"M|8.720|22.500|west":[210,2.04368,0.2431,"C06",1.12168,"C05",1],"M|8.720|36.200|west":[210,2.20472,0.3468,"C10",1.28272,"C01",1],"L|3.900|5.600|north":[210,5.05915,2.1522,"C01",4.15099,"C10",1],"L|4.000|9.800|north":[210,4.51795,1.8037,"C01",3.60979,"C10",1],"L|3.750|20.050|north":[210,3.01557,0.8772,"C06",2.09949,"C05",1],"L|0.870|26.650|north":[210,2.55093,0.7242,"C02",1.86189,"C05",1],"L|3.300|31.950|north":[210,2.33841,0.51425,"C05",1.53585,"C01",1],"L|55.150|20.100|north":[210,8.54505,4.40555,"C01",7.57881,"C10",1],"L|59.120|18.050|north":[210,9.38479,4.90025,"C01",8.41855,"C10",1],"L|59.120|23.900|north":[210,9.35707,4.9113,"C02",8.57871,"C10",1],"L|59.120|29.050|north":[210,9.35839,5.02945,"C05",8.61919,"C07",1],"L|59.120|33.100|north":[210,9.05083,4.6852,"C05",8.08459,"C06",1],"L|59.120|37.100|north":[210,9.00573,4.7022,"C05",8.03949,"C06",1],"L|7.100|37.120|north":[210,2.51925,0.5576,"C10",1.60317,"C01",1],"L|15.200|37.120|north":[210,3.21093,0.9707,"C05",2.24469,"C06",1],"L|18.100|37.120|north":[210,3.59373,1.2172,"C05",2.62749,"C06",1],"L|21.100|37.120|north":[210,3.98973,1.4722,"C05",3.02349,"C06",1],"L|26.300|37.120|north":[210,4.67613,1.9142,"C05",3.70989,"C06",1],"L|33.050|37.120|north":[210,5.56713,2.48795,"C05",4.60089,"C06",1],"L|36.100|37.120|north":[210,5.96973,2.7472,"C05",5.00349,"C06",1],"L|42.800|37.120|north":[210,6.85413,3.3167,"C05",5.88789,"C06",1],"L|48.400|37.120|north":[210,7.59333,3.7927,"C05",6.62709,"C06",1],"L|52.150|37.120|north":[210,8.08833,4.11145,"C05",7.12209,"C06",1],"L|55.250|37.120|north":[210,8.49753,4.37495,"C05",7.53129,"C06",1],"L|8.000|7.000|north":[210,5.08555,2.1692,"C01",4.17739,"C10",1],"L|13.000|7.000|north":[210,5.74555,2.5942,"C01",4.83739,"C10",1],"L|17.000|7.000|north":[210,6.27355,2.9342,"C01",5.36539,"C10",1],"L|8.000|10.200|north":[210,4.73465,1.8972,"C01",3.82649,"C10",1],"L|13.000|10.200|north":[210,5.39465,2.3222,"C01",4.48649,"C10",1],"L|17.000|10.200|north":[210,5.92265,2.6622,"C01",5.01449,"C10",1],"L|21.000|20.000|north":[210,4.02405,1.4943,"C01",3.05781,"C10",1],"L|35.700|6.200|north":[210,7.87075,3.9253,"C01",6.90451,"C10",1],"L|39.000|6.200|north":[210,8.29315,4.1973,"C01",7.32691,"C10",1],"L|35.700|8.600|north":[210,7.55395,3.7213,"C01",6.58771,"C10",1],"L|39.000|8.600|north":[210,7.97635,3.9933,"C01",7.01011,"C10",1],"L|35.700|11.000|north":[210,7.23715,3.5173,"C01",6.27091,"C10",1],"L|39.000|11.000|north":[210,7.65955,3.7893,"C01",6.69331,"C10",1],"L|35.700|13.400|north":[210,6.92035,3.3133,"C01",5.95411,"C10",1],"L|39.000|13.400|north":[210,7.34275,3.5853,"C01",6.37651,"C10",1],"L|50.600|13.750|north":[210,8.82775,4.54155,"C01",7.86151,"C10",1],"L|52.600|13.750|north":[210,9.09175,4.71155,"C01",8.12551,"C10",1],"L|54.600|13.750|north":[210,9.35575,4.88155,"C01",8.38951,"C10",1],"L|48.000|20.100|north":[210,7.60125,3.7978,"C01",6.63501,"C10",1],"L|52.000|20.100|north":[210,8.12925,4.1378,"C01",7.16301,"C10",1],"L|16.000|27.300|north":[210,2.41365,0.6426,"C02",1.73517,"C10",1],"L|19.000|27.300|north":[210,2.80965,0.8976,"C02",2.13117,"C10",1],"L|22.000|27.300|north":[210,3.20565,1.1526,"C02",2.52717,"C10",1],"L|25.000|27.300|north":[210,3.60165,1.4076,"C02",2.92317,"C10",1],"L|16.000|30.500|north":[210,2.44269,0.6222,"C04",1.70349,"C06",1],"L|19.000|30.500|north":[210,2.83869,0.8772,"C04",2.09949,"C06",1],"L|22.000|30.500|north":[210,3.23469,1.1322,"C04",2.49549,"C06",1],"L|25.000|30.500|north":[210,3.63069,1.3872,"C04",2.89149,"C06",1],"L|35.700|25.600|north":[210,5.98843,2.7761,"C02",5.19137,"C10",1],"L|35.700|27.900|north":[210,5.91187,2.9716,"C02",5.49497,"C09",1],"L|35.700|30.200|north":[210,6.08369,2.907,"C05",5.32315,"C06",1],"L|35.700|32.600|north":[210,5.97259,2.703,"C05",5.00635,"C06",1],"L|42.650|33.550|north":[210,6.84379,3.264,"C05",5.87755,"C06",1],"L|44.050|33.550|north":[210,7.00219,3.366,"C05",6.03595,"C06",1],"L|45.450|33.550|north":[210,7.18699,3.485,"C05",6.22075,"C06",1],"L|5.575|33.640|north":[210,2.26119,0.391425,"C10",1.34511,"C01",1],"L|42.180|19.505|north":[210,6.95797,3.336675,"C01",5.99041,"C10",1],"L|46.640|26.375|north":[210,8.09317,4.214725,"C05",7.35397,"C07",1],"L|45.660|15.250|north":[210,7.97767,3.99415,"C01",7.01143,"C10",1],"L|48.470|15.250|north":[210,8.34859,4.233,"C01",7.38235,"C10",1],"L|1.800|1.800|north":[210,5.73235,2.5857,"C01",4.82419,"C10",1],"L|30.000|1.800|north":[210,7.68595,3.8063,"C01",6.71971,"C10",1],"L|42.200|1.800|north":[210,9.30955,4.8433,"C01",8.33011,"C10",1],"L|42.200|10.800|north":[210,8.10835,4.0783,"C01",7.14211,"C10",1],"L|58.200|10.800|north":[210,10.22035,5.4383,"C01",9.25411,"C10",1],"L|1.800|22.500|north":[210,2.99995,0.8262,"C01",2.09179,"C10",1],"L|30.000|22.500|north":[210,4.95355,2.2321,"C02",4.27507,"C10",1],"L|58.200|22.500|north":[210,8.87945,4.7141,"C02",8.20097,"C10",1],"L|1.800|36.200|north":[210,3.09741,0.9299,"C10",2.18133,"C01",1],"L|30.000|36.200|north":[210,5.04309,2.1505,"C05",4.07685,"C06",1],"L|58.200|36.200|north":[210,8.76549,4.5475,"C05",7.79925,"C06",1],"L|51.600|36.200|north":[210,7.89429,3.9865,"C05",6.92805,"C06",1],"L|51.600|31.500|north":[210,8.26939,4.182,"C05",7.30315,"C06",1],"L|36.100|22.500|north":[210,5.75875,2.7506,"C02",5.08027,"C10",1],"L|40.800|22.500|north":[210,6.37915,3.1501,"C02",5.70067,"C10",1],"L|40.800|36.200|north":[210,6.46869,3.0685,"C05",5.50245,"C06",1],"L|47.480|30.300|north":[210,7.88395,3.9338,"C05",6.91771,"C06",1],"L|8.720|22.500|north":[210,2.07309,0.2431,"C01",1.11477,"C10",1],"L|8.720|36.200|north":[210,2.23413,0.3468,"C05",1.27581,"C06",1],"L|3.900|5.600|east":[210,4.9178,2.0842,"C01",4.00964,"C10",1],"L|4.000|9.800|east":[210,4.3502,1.7187,"C01",3.44204,"C10",1],"L|3.750|20.050|east":[210,3.0302,0.8687,"C01",2.12204,"C10",1],"L|0.870|26.650|east":[210,2.53916,0.6987,"C02",1.85804,"C10",1],"L|3.300|31.950|east":[210,2.36624,0.48025,"C05",1.5188,"C06",1],"L|55.150|20.100|east":[210,8.5544,4.38855,"C01",7.58816,"C10",1],"L|59.120|18.050|east":[210,9.38336,4.92235,"C01",8.41712,"C10",1],"L|59.120|23.900|east":[210,9.35564,4.9334,"C02",8.57728,"C10",1],"L|59.120|29.050|east":[210,9.35696,5.05155,"C05",8.61776,"C07",1],"L|59.120|33.100|east":[210,9.0494,4.7073,"C05",8.08316,"C06",1],"L|59.120|37.100|east":[210,9.04148,4.7022,"C05",8.07524,"C06",1],"L|7.100|37.120|east":[210,2.54708,0.5576,"C05",1.63892,"C06",1],"L|15.200|37.120|east":[210,3.24668,0.9707,"C05",2.28044,"C06",1],"L|18.100|37.120|east":[210,3.62948,1.2172,"C05",2.66324,"C06",1],"L|21.100|37.120|east":[210,4.02548,1.4722,"C05",3.05924,"C06",1],"L|26.300|37.120|east":[210,4.71188,1.9142,"C05",3.74564,"C06",1],"L|33.050|37.120|east":[210,5.60288,2.48795,"C05",4.63664,"C06",1],"L|36.100|37.120|east":[210,6.00548,2.7472,"C05",5.03924,"C06",1],"L|42.800|37.120|east":[210,6.88988,3.3167,"C05",5.92364,"C06",1],"L|48.400|37.120|east":[210,7.62908,3.7927,"C05",6.66284,"C06",1],"L|52.150|37.120|east":[210,8.12408,4.11145,"C05",7.15784,"C06",1],"L|55.250|37.120|east":[210,8.53328,4.37495,"C05",7.56704,"C06",1],"L|8.000|7.000|east":[210,5.1213,2.1692,"C01",4.21314,"C10",1],"L|13.000|7.000|east":[210,5.7813,2.5942,"C01",4.87314,"C10",1],"L|17.000|7.000|east":[210,6.3093,2.9342,"C01",5.40114,"C10",1],"L|8.000|10.200|east":[210,4.6989,1.8972,"C01",3.79074,"C10",1],"L|13.000|10.200|east":[210,5.3589,2.3222,"C01",4.45074,"C10",1],"L|17.000|10.200|east":[210,5.8869,2.6622,"C01",4.97874,"C10",1],"L|21.000|20.000|east":[210,4.0598,1.4943,"C01",3.09356,"C10",1],"L|35.700|6.200|east":[210,7.835,3.9253,"C01",6.86876,"C10",1],"L|39.000|6.200|east":[210,8.2574,4.1973,"C01",7.29116,"C10",1],"L|35.700|8.600|east":[210,7.5182,3.7213,"C01",6.55196,"C10",1],"L|39.000|8.600|east":[210,7.9406,3.9933,"C01",6.97436,"C10",1],"L|35.700|11.000|east":[210,7.2014,3.5173,"C01",6.23516,"C10",1],"L|39.000|11.000|east":[210,7.6238,3.7893,"C01",6.65756,"C10",1],"L|35.700|13.400|east":[210,6.8846,3.3133,"C01",5.91836,"C10",1],"L|39.000|13.400|east":[210,7.307,3.5853,"C01",6.34076,"C10",1],"L|50.600|13.750|east":[210,8.8635,4.54155,"C01",7.89726,"C10",1],"L|52.600|13.750|east":[210,9.1275,4.71155,"C01",8.16126,"C10",1],"L|54.600|13.750|east":[210,9.3915,4.88155,"C01",8.42526,"C10",1],"L|48.000|20.100|east":[210,7.6106,3.7808,"C01",6.64436,"C10",1],"L|52.000|20.100|east":[210,8.1386,4.1208,"C01",7.17236,"C10",1],"L|16.000|27.300|east":[210,2.4494,0.6426,"C02",1.77092,"C10",1],"L|19.000|27.300|east":[210,2.8454,0.8976,"C02",2.16692,"C10",1],"L|22.000|27.300|east":[210,3.2414,1.1526,"C02",2.56292,"C10",1],"L|25.000|27.300|east":[210,3.6374,1.4076,"C02",2.95892,"C10",1],"L|16.000|30.500|east":[210,2.47844,0.6222,"C04",1.73924,"C06",1],"L|19.000|30.500|east":[210,2.87444,0.8772,"C04",2.13524,"C06",1],"L|22.000|30.500|east":[210,3.27044,1.1322,"C04",2.53124,"C06",1],"L|25.000|30.500|east":[210,3.66644,1.3872,"C04",2.92724,"C06",1],"L|35.700|25.600|east":[210,5.95268,2.7761,"C02",5.15562,"C10",1],"L|35.700|27.900|east":[210,5.87612,2.9716,"C02",5.45922,"C09",1],"L|35.700|30.200|east":[210,6.04794,2.907,"C05",5.2874,"C06",1],"L|35.700|32.600|east":[210,5.93684,2.703,"C05",4.9706,"C06",1],"L|42.650|33.550|east":[210,6.80804,3.264,"C05",5.8418,"C06",1],"L|44.050|33.550|east":[210,7.01924,3.4,"C05",6.053,"C06",1],"L|45.450|33.550|east":[210,7.16444,3.4935,"C05",6.1982,"C06",1],"L|5.575|33.640|east":[210,2.28902,0.391425,"C05",1.38086,"C06",1],"L|42.180|19.505|east":[210,6.9209,3.336675,"C01",5.95466,"C10",1],"L|46.640|26.375|east":[210,8.28446,4.214725,"C05",7.31822,"C06",1],"L|45.660|15.250|east":[210,8.01342,3.99415,"C01",7.04718,"C10",1],"L|48.470|15.250|east":[210,8.38434,4.233,"C01",7.4181,"C10",1],"L|1.800|1.800|east":[210,5.6966,2.5857,"C01",4.78844,"C10",1],"L|30.000|1.800|east":[210,7.6502,3.8063,"C01",6.68396,"C10",1],"L|42.200|1.800|east":[210,9.2738,4.8518,"C01",8.30756,"C10",1],"L|42.200|10.800|east":[210,8.0858,4.0868,"C01",7.11956,"C10",1],"L|58.200|10.800|east":[210,10.1978,5.4468,"C01",9.23156,"C10",1],"L|1.800|22.500|east":[210,2.9642,0.8262,"C01",2.05604,"C10",1],"L|30.000|22.500|east":[210,4.9178,2.2321,"C02",4.23932,"C10",1],"L|58.200|22.500|east":[210,8.9152,4.7141,"C02",8.23672,"C10",1],"L|1.800|36.200|east":[210,3.12524,0.9299,"C05",2.21708,"C06",1],"L|30.000|36.200|east":[210,5.07884,2.1505,"C05",4.1126,"C06",1],"L|58.200|36.200|east":[210,8.80124,4.5475,"C05",7.835,"C06",1],"L|51.600|36.200|east":[210,7.93004,3.9865,"C05",6.9638,"C06",1],"L|51.600|31.500|east":[210,8.27324,4.2075,"C05",7.307,"C06",1],"L|36.100|22.500|east":[210,5.7945,2.7506,"C02",5.11602,"C10",1],"L|40.800|22.500|east":[210,6.4149,3.1501,"C02",5.73642,"C10",1],"L|40.800|36.200|east":[210,6.50444,3.0685,"C05",5.5382,"C06",1],"L|47.480|30.300|east":[210,7.85348,3.9372,"C05",6.88724,"C06",1],"L|8.720|22.500|east":[210,2.05868,0.2431,"C01",1.07902,"C10",1],"L|8.720|36.200|east":[210,2.21972,0.3468,"C05",1.24006,"C06",1],"L|3.900|5.600|south":[210,5.05915,2.1522,"C01",4.15099,"C10",1],"L|4.000|9.800|south":[210,4.31445,1.7187,"C01",3.40629,"C10",1],"L|3.750|20.050|south":[210,2.99445,0.8687,"C01",2.08629,"C10",1],"L|0.870|26.650|south":[210,2.51133,0.6987,"C02",1.82229,"C05",1],"L|3.300|31.950|south":[210,2.35161,0.48025,"C05",1.48305,"C01",1],"L|55.150|20.100|south":[210,8.51865,4.38855,"C01",7.55241,"C10",1],"L|59.120|18.050|south":[210,9.38479,4.90025,"C01",8.41855,"C10",1],"L|59.120|23.900|south":[210,9.35707,4.9113,"C02",8.57871,"C10",1],"L|59.120|29.050|south":[210,9.35839,5.02945,"C05",8.61919,"C07",1],"L|59.120|33.100|south":[210,9.05083,4.6852,"C05",8.08459,"C06",1],"L|59.120|37.100|south":[210,9.04533,4.7277,"C05",8.07909,"C06",1],"L|7.100|37.120|south":[210,2.55357,0.5797,"C10",1.63749,"C01",1],"L|15.200|37.120|south":[210,3.24525,0.9928,"C05",2.27901,"C06",1],"L|18.100|37.120|south":[210,3.62805,1.2393,"C05",2.66181,"C06",1],"L|21.100|37.120|south":[210,4.02405,1.4943,"C05",3.05781,"C06",1],"L|26.300|37.120|south":[210,4.71045,1.9363,"C05",3.74421,"C06",1],"L|33.050|37.120|south":[210,5.60145,2.51005,"C05",4.63521,"C06",1],"L|36.100|37.120|south":[210,6.00405,2.7693,"C05",5.03781,"C06",1],"L|42.800|37.120|south":[210,6.88845,3.3388,"C05",5.92221,"C06",1],"L|48.400|37.120|south":[210,7.62765,3.8148,"C05",6.66141,"C06",1],"L|52.150|37.120|south":[210,8.12265,4.13355,"C05",7.15641,"C06",1],"L|55.250|37.120|south":[210,8.53185,4.39705,"C05",7.56561,"C06",1],"L|8.000|7.000|south":[210,5.08555,2.1692,"C01",4.17739,"C10",1],"L|13.000|7.000|south":[210,5.74555,2.5942,"C01",4.83739,"C10",1],"L|17.000|7.000|south":[210,6.27355,2.9342,"C01",5.36539,"C10",1],"L|8.000|10.200|south":[210,4.66315,1.8972,"C01",3.75499,"C10",1],"L|13.000|10.200|south":[210,5.32315,2.3222,"C01",4.41499,"C10",1],"L|17.000|10.200|south":[210,5.85115,2.6622,"C01",4.94299,"C10",1],"L|21.000|20.000|south":[210,4.02405,1.4943,"C01",3.05781,"C10",1],"L|35.700|6.200|south":[210,7.87075,3.9253,"C01",6.90451,"C10",1],"L|39.000|6.200|south":[210,8.22165,4.1973,"C01",7.25541,"C10",1],"L|35.700|8.600|south":[210,7.55395,3.7213,"C01",6.58771,"C10",1],"L|39.000|8.600|south":[210,7.90485,3.9933,"C01",6.93861,"C10",1],"L|35.700|11.000|south":[210,7.23715,3.5173,"C01",6.27091,"C10",1],"L|39.000|11.000|south":[210,7.58805,3.7893,"C01",6.62181,"C10",1],"L|35.700|13.400|south":[210,6.92035,3.3133,"C01",5.95411,"C10",1],"L|39.000|13.400|south":[210,7.27125,3.5853,"C01",6.30501,"C10",1],"L|50.600|13.750|south":[210,8.82775,4.54155,"C01",7.86151,"C10",1],"L|52.600|13.750|south":[210,9.09175,4.71155,"C01",8.12551,"C10",1],"L|54.600|13.750|south":[210,9.35575,4.88155,"C01",8.38951,"C10",1],"L|48.000|20.100|south":[210,7.57485,3.7808,"C01",6.60861,"C10",1],"L|52.000|20.100|south":[210,8.10285,4.1208,"C01",7.13661,"C10",1],"L|16.000|27.300|south":[210,2.48515,0.6426,"C02",1.80667,"C10",1],"L|19.000|27.300|south":[210,2.88115,0.8976,"C02",2.20267,"C10",1],"L|22.000|27.300|south":[210,3.27715,1.1526,"C02",2.59867,"C10",1],"L|25.000|27.300|south":[210,3.67315,1.4076,"C02",2.99467,"C10",1],"L|16.000|30.500|south":[210,2.44269,0.6222,"C04",1.70349,"C06",1],"L|19.000|30.500|south":[210,2.83869,0.8772,"C04",2.09949,"C06",1],"L|22.000|30.500|south":[210,3.23469,1.1322,"C04",2.49549,"C06",1],"L|25.000|30.500|south":[210,3.63069,1.3872,"C04",2.89149,"C06",1],"L|35.700|25.600|south":[210,5.98843,2.7761,"C02",5.19137,"C10",1],"L|35.700|27.900|south":[210,5.91187,2.9716,"C02",5.49497,"C09",1],"L|35.700|30.200|south":[210,6.08369,2.907,"C05",5.32315,"C06",1],"L|35.700|32.600|south":[210,5.97259,2.703,"C05",5.00635,"C06",1],"L|42.650|33.550|south":[210,6.84379,3.264,"C05",5.87755,"C06",1],"L|44.050|33.550|south":[210,7.00219,3.366,"C05",6.03595,"C06",1],"L|45.450|33.550|south":[210,7.18699,3.485,"C05",6.22075,"C06",1],"L|5.575|33.640|south":[210,2.29023,0.410125,"C10",1.37415,"C01",1],"L|42.180|19.505|south":[210,6.88515,3.336675,"C01",5.91891,"C10",1],"L|46.640|26.375|south":[210,8.09317,4.214725,"C05",7.35397,"C07",1],"L|45.660|15.250|south":[210,7.97767,3.99415,"C01",7.01143,"C10",1],"L|48.470|15.250|south":[210,8.34859,4.233,"C01",7.38235,"C10",1],"L|1.800|1.800|south":[210,5.73235,2.5857,"C01",4.82419,"C10",1],"L|30.000|1.800|south":[210,7.61445,3.8063,"C01",6.64821,"C10",1],"L|42.200|1.800|south":[210,9.29635,4.8433,"C01",8.33011,"C10",1],"L|42.200|10.800|south":[210,8.10835,4.0783,"C01",7.14211,"C10",1],"L|58.200|10.800|south":[210,10.22035,5.4383,"C01",9.25411,"C10",1],"L|1.800|22.500|south":[210,2.99995,0.8262,"C01",2.09179,"C10",1],"L|30.000|22.500|south":[210,4.88205,2.2321,"C02",4.20357,"C10",1],"L|58.200|22.500|south":[210,8.95095,4.7141,"C02",8.27247,"C10",1],"L|1.800|36.200|south":[210,3.11061,0.9384,"C10",2.19453,"C01",1],"L|30.000|36.200|south":[210,5.05629,2.159,"C05",4.09005,"C06",1],"L|58.200|36.200|south":[210,8.77869,4.556,"C05",7.81245,"C06",1],"L|51.600|36.200|south":[210,7.90749,3.995,"C05",6.94125,"C06",1],"L|51.600|31.500|south":[210,8.26939,4.182,"C05",7.30315,"C06",1],"L|36.100|22.500|south":[210,5.75875,2.7506,"C02",5.08027,"C10",1],"L|40.800|22.500|south":[210,6.37915,3.1501,"C02",5.70067,"C10",1],"L|40.800|36.200|south":[210,6.48189,3.077,"C05",5.51565,"C06",1],"L|47.480|30.300|south":[210,7.88395,3.9338,"C05",6.91771,"C06",1],"L|8.720|22.500|south":[210,2.07309,0.2431,"C01",1.11477,"C10",1],"L|8.720|36.200|south":[210,2.23413,0.3468,"C05",1.27581,"C06",1],"L|3.900|5.600|west":[210,5.0234,2.1522,"C01",4.11524,"C10",1],"L|4.000|9.800|west":[210,4.4822,1.8037,"C01",3.57404,"C10",1],"L|3.750|20.050|west":[210,3.0962,0.9112,"C01",2.18804,"C10",1],"L|0.870|26.650|west":[210,2.54708,0.6987,"C02",1.85804,"C05",1],"L|3.300|31.950|west":[210,2.37416,0.48025,"C05",1.5188,"C01",1],"L|55.150|20.100|west":[210,8.5544,4.38855,"C01",7.58816,"C10",1],"L|59.120|18.050|west":[210,9.34904,4.90025,"C01",8.3828,"C10",1],"L|59.120|23.900|west":[210,9.32132,4.9113,"C02",8.54296,"C10",1],"L|59.120|29.050|west":[210,9.32264,5.02945,"C05",8.58344,"C07",1],"L|59.120|33.100|west":[210,9.01508,4.6852,"C05",8.04884,"C06",1],"L|59.120|37.100|west":[210,9.04148,4.7022,"C05",8.07524,"C06",1],"L|7.100|37.120|west":[210,2.555,0.5576,"C10",1.63892,"C01",1],"L|15.200|37.120|west":[210,3.24668,0.9707,"C05",2.28044,"C06",1],"L|18.100|37.120|west":[210,3.62948,1.2172,"C05",2.66324,"C06",1],"L|21.100|37.120|west":[210,4.02548,1.4722,"C05",3.05924,"C06",1],"L|26.300|37.120|west":[210,4.71188,1.9142,"C05",3.74564,"C06",1],"L|33.050|37.120|west":[210,5.60288,2.48795,"C05",4.63664,"C06",1],"L|36.100|37.120|west":[210,6.00548,2.7472,"C05",5.03924,"C06",1],"L|42.800|37.120|west":[210,6.88988,3.3167,"C05",5.92364,"C06",1],"L|48.400|37.120|west":[210,7.62908,3.7927,"C05",6.66284,"C06",1],"L|52.150|37.120|west":[210,8.12408,4.11145,"C05",7.15784,"C06",1],"L|55.250|37.120|west":[210,8.53328,4.37495,"C05",7.56704,"C06",1],"L|8.000|7.000|west":[210,5.0498,2.1692,"C01",4.14164,"C10",1],"L|13.000|7.000|west":[210,5.7098,2.5942,"C01",4.80164,"C10",1],"L|17.000|7.000|west":[210,6.2378,2.9342,"C01",5.32964,"C10",1],"L|8.000|10.200|west":[210,4.6989,1.8972,"C01",3.79074,"C10",1],"L|13.000|10.200|west":[210,5.3589,2.3222,"C01",4.45074,"C10",1],"L|17.000|10.200|west":[210,5.8869,2.6622,"C01",4.97874,"C10",1],"L|21.000|20.000|west":[210,3.9883,1.4943,"C01",3.02206,"C10",1],"L|35.700|6.200|west":[210,7.9065,3.9253,"C01",6.94026,"C10",1],"L|39.000|6.200|west":[210,8.2574,4.1973,"C01",7.29116,"C10",1],"L|35.700|8.600|west":[210,7.5897,3.7213,"C01",6.62346,"C10",1],"L|39.000|8.600|west":[210,7.9406,3.9933,"C01",6.97436,"C10",1],"L|35.700|11.000|west":[210,7.2729,3.5173,"C01",6.30666,"C10",1],"L|39.000|11.000|west":[210,7.6238,3.7893,"C01",6.65756,"C10",1],"L|35.700|13.400|west":[210,6.9561,3.3133,"C01",5.98986,"C10",1],"L|39.000|13.400|west":[210,7.307,3.5853,"C01",6.34076,"C10",1],"L|50.600|13.750|west":[210,8.792,4.54155,"C01",7.82576,"C10",1],"L|52.600|13.750|west":[210,9.056,4.71155,"C01",8.08976,"C10",1],"L|54.600|13.750|west":[210,9.32,4.88155,"C01",8.35376,"C10",1],"L|48.000|20.100|west":[210,7.6106,3.7808,"C01",6.64436,"C10",1],"L|52.000|20.100|west":[210,8.1386,4.1208,"C01",7.17236,"C10",1],"L|16.000|27.300|west":[210,2.4494,0.6426,"C02",1.77092,"C10",1],"L|19.000|27.300|west":[210,2.8454,0.8976,"C02",2.16692,"C10",1],"L|22.000|27.300|west":[210,3.2414,1.1526,"C02",2.56292,"C10",1],"L|25.000|27.300|west":[210,3.6374,1.4076,"C02",2.95892,"C10",1],"L|16.000|30.500|west":[210,2.40694,0.6222,"C04",1.66774,"C06",1],"L|19.000|30.500|west":[210,2.80294,0.8772,"C04",2.06374,"C06",1],"L|22.000|30.500|west":[210,3.19894,1.1322,"C04",2.45974,"C06",1],"L|25.000|30.500|west":[210,3.59494,1.3872,"C04",2.85574,"C06",1],"L|35.700|25.600|west":[210,6.02418,2.7761,"C02",5.22712,"C10",1],"L|35.700|27.900|west":[210,5.94762,2.9716,"C02",5.53072,"C09",1],"L|35.700|30.200|west":[210,6.11944,2.907,"C05",5.3589,"C06",1],"L|35.700|32.600|west":[210,6.00834,2.703,"C05",5.0421,"C06",1],"L|42.650|33.550|west":[210,6.87954,3.264,"C05",5.9133,"C06",1],"L|44.050|33.550|west":[210,6.96644,3.366,"C05",6.0002,"C06",1],"L|45.450|33.550|west":[210,7.15124,3.485,"C05",6.185,"C06",1],"L|5.575|33.640|west":[210,2.29694,0.391425,"C10",1.38086,"C01",1],"L|42.180|19.505|west":[210,6.9209,3.336675,"C01",5.95466,"C10",1],"L|46.640|26.375|west":[210,8.12892,4.214725,"C05",7.38972,"C07",1],"L|45.660|15.250|west":[210,7.94192,3.99415,"C01",6.97568,"C10",1],"L|48.470|15.250|west":[210,8.31284,4.233,"C01",7.3466,"C10",1],"L|1.800|1.800|west":[210,5.7098,2.5942,"C01",4.80164,"C10",1],"L|30.000|1.800|west":[210,7.6502,3.8063,"C01",6.68396,"C10",1],"L|42.200|1.800|west":[210,9.2606,4.8433,"C01",8.29436,"C10",1],"L|42.200|10.800|west":[210,8.0726,4.0783,"C01",7.10636,"C10",1],"L|58.200|10.800|west":[210,10.1846,5.4383,"C01",9.21836,"C10",1],"L|1.800|22.500|west":[210,2.9774,0.8347,"C01",2.06924,"C10",1],"L|30.000|22.500|west":[210,4.9178,2.2321,"C02",4.23932,"C10",1],"L|58.200|22.500|west":[210,8.9152,4.7141,"C02",8.23672,"C10",1],"L|1.800|36.200|west":[210,3.13316,0.9299,"C10",2.21708,"C01",1],"L|30.000|36.200|west":[210,5.07884,2.1505,"C05",4.1126,"C06",1],"L|58.200|36.200|west":[210,8.80124,4.5475,"C05",7.835,"C06",1],"L|51.600|36.200|west":[210,7.93004,3.9865,"C05",6.9638,"C06",1],"L|51.600|31.500|west":[210,8.23364,4.182,"C05",7.2674,"C06",1],"L|36.100|22.500|west":[210,5.723,2.7506,"C02",5.04452,"C10",1],"L|40.800|22.500|west":[210,6.3434,3.1501,"C02",5.66492,"C10",1],"L|40.800|36.200|west":[210,6.50444,3.0685,"C05",5.5382,"C06",1],"L|47.480|30.300|west":[210,7.8482,3.9338,"C05",6.88196,"C06",1],"L|8.720|22.500|west":[210,2.05868,0.2431,"C06",1.12918,"C05",1],"L|8.720|36.200|west":[210,2.21972,0.3468,"C10",1.29022,"C01",1]}};
 // Match exact map/model/type projections in both a browser Worker and Node.
 // Cache that verdict only during the same world tick, as in the tested hook.
 const installed=load('hook').install({World,mode:'on',table,getStaticRevision:()=> '15a-joint-v1'});
 globalThis.WarehouseSimulation.energyDefer15A={
   get stats(){return installed.stats;},
   statsFor:installed.statsFor,
   resetStats:installed.resetStats
 };
 if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseSimulation;
})();
}
initWarehouseSimulation();
