// @ts-check
function initWarehouseSimulation(){
"use strict";
if(typeof module==="object"&&module.exports){
  if(!globalThis.WarehouseBudgetClock)require("./budget-clock.js");
  require("./coordination.js");
  require("./coordination-parking.js");
  require("./coordination-score.js");
  require("./coordination-relay.js");
  require("./coordination-world.js");
}
const D=globalThis.WarehouseData, M=globalThis.WarehouseMotion;
const clockFor=world=>world?.budgetClock??globalThis.WarehouseBudgetClock?.activeClock?.()??null;
const budgetNow=world=>clockFor(world)?.now()??performance.now();
const budgetTick=(world,cost=1)=>{clockFor(world)?.tick(cost);};
const wallNow=world=>clockFor(world)?.wallNow()??globalThis.WarehouseBudgetClock?.wallNow?.()??performance.now();
const withWorldClock=(world,fn)=>{
  const B=globalThis.WarehouseBudgetClock;
  return B&&world?.budgetClock?B.withClock(world.budgetClock,fn):fn();
};
const WAIT_TICK=1.5, METER_ENERGY=.085, SERVICE_ENERGY=.015, IDLE_ENERGY=.003, RESERVE=10;
const CHARGE_RATE=1.1, MAX_CHARGE_BOOKING_ATTEMPTS=6;
const getS01Box=()=>{
  const areas=globalThis.WarehouseMotion?.narrowAreas??M.narrowAreas;
  const area=areas.find(a=>a.id==="S01");
  return area?area.box:null;
};
const CORRIDOR_BYPASS_WAIT_S=3.5;
const CORRIDOR_BYPASS_GAIN_S=1.0;
const entriesUseS01=entries=>Array.isArray(entries)&&entries.some(e=>!e.box&&e.keys[0]==="@S01");
const tripUsesS01=trip=>{
  const s01Box=getS01Box();
  return Boolean(s01Box&&trip?.events?.some(e=>
    e.resources?.includes("S01")||e.boxes?.some(b=>M.intersects(b,s01Box))));
};
const waitingEnergy=(from,to)=>IDLE_ENERGY*Math.max(0,to-from);
const idleStates=new Set(["wait","idle","waiting","awaitingPrefix","planned"]);
// In-plan stationary waits use the same rate as the pre-departure wait.
// Loading, turning, slow movement and charging are never idle intervals.
const eventRate=e=>idleStates.has(e.state)&&!e.done&&!e.car&&e.heading===e.fromHeading&&
  M.same(e.from,e.to)?IDLE_ENERGY:SERVICE_ENERGY;

// Rule 1 read-only live queue wait at a port/dock resource from world.bookings.
function portLiveTailWait(world,portId,estArrival,excludeOwner=null){
  const records=world?.bookings?.cells?.get("@"+portId);
  if(!records||!records.length||!Number.isFinite(estArrival))return 0;
  let cursor=estArrival;
  for(let i=0;i<records.length;i++){
    const r=records[i];
    if(excludeOwner&&r.owner===excludeOwner)continue;
    if(!Number.isFinite(r.t1)||r.t1<=cursor+M.EPS)continue;
    if(r.t0<=cursor+0.1+M.EPS){
      if(r.t1>cursor)cursor=r.t1;
    }else break;
  }
  return Math.max(0,cursor-estArrival);
}

// 09: Causal rolling residual port wait estimator (AGENTS.md:44,45).
// Strictly for s_guide dispatch ranking — NEVER injected into h_lb, Trip, Reservations, or energy.
class PortEtaTracker{
  constructor(world,{perKeyMax=12,globalMax=50}={}){
    this.world=world;
    this.perKeyMax=perKeyMax;
    this.globalMax=globalMax;
    this.byKey=new Map();
    this.global=[];
    this.observations=0;
    this.nominalPickup=new WeakMap();
    this.nominalDelivery=new WeakMap();
    this.nominalCharge=new WeakMap();
  }
  rushRegime(){
    return this.world?.burstPhase===1?1:0;
  }
  bias(portId,rushRegime=this.rushRegime()){
    const key=portId+"|"+rushRegime;
    const list=this.byKey.get(key);
    const src=list&&list.length?list:this.global;
    if(!src.length)return 0;
    let sum=0;
    for(let i=0;i<src.length;i++)sum+=src[i];
    return sum/src.length;
  }
  liveQueueWait(portId,estArrival,excludeOwner=null){
    return portLiveTailWait(this.world,portId,estArrival,excludeOwner);
  }
  estimateWait(portId,estArrival,excludeOwner=null){
    const live=this.liveQueueWait(portId,estArrival,excludeOwner);
    const b=this.bias(portId);
    return Math.max(0,live+b);
  }
  recordBooking(v,trip,dispatchTime){
    const world=this.world;
    if(!v||!trip?.events?.length||!Number.isFinite(dispatchTime)||!profile(v))return;
    let cursorAt=v.at, cursorT=dispatchTime, prevPort=null;
    const cargo=[...v.cargo];
    for(let i=0;i<trip.events.length;i++){
      const done=trip.events[i].done;
      if(!done)continue;
      if(done.kind==="pickup"||done.kind==="delivery"){
        const order=done.order, portId=done.port;
        if(!order||!portId)continue;
        const port=world.portMap.get(portId);
        if(!port)continue;
        const approach=M.portApproach(port);
        let nominalBeginS;
        if(portId!==prevPort){
          const speed=D.movementSpeed(v.type,cargo);
          const rawDist=M.staticRouteDistance(v.type,cursorAt,approach);
          const dist=Number.isFinite(rawDist)?rawDist:M.distance(cursorAt,approach);
          const estArrival=cursorT+dist/speed;
          const liveWait=portLiveTailWait(world,portId,estArrival,v.id);
          nominalBeginS=estArrival+liveWait;
          cursorAt=approach;
          prevPort=portId;
          cursorT=nominalBeginS;
        }else{
          nominalBeginS=cursorT;
        }
        const workS=done.kind==="pickup"?(order.pickupS||0):(order.dropoffS||0);
        cursorT+=workS;
        if(done.kind==="pickup"){
          this.nominalPickup.set(order,nominalBeginS);
          if(!cargo.includes(order))cargo.push(order);
        }else{
          this.nominalDelivery.set(order,nominalBeginS);
          const ci=cargo.indexOf(order);
          if(ci>=0)cargo.splice(ci,1);
        }
      }else if(done.kind==="charge"&&done.dock){
        const dock=D.charges.find(d=>d.id===done.dock);
        if(!dock)continue;
        const speed=D.movementSpeed(v.type,cargo);
        const rawDist=M.staticRouteDistance(v.type,cursorAt,dock.approach);
        const dist=Number.isFinite(rawDist)?rawDist:M.distance(cursorAt,dock.approach);
        const estArrival=cursorT+dist/speed;
        const nominalBeginS=estArrival+portLiveTailWait(world,dock.id,estArrival,v.id);
        this.nominalCharge.set(v,{dockId:dock.id,nominalBeginS});
      }
    }
  }
  observeComplete(v,done,actualStartS){
    if(!done||!Number.isFinite(actualStartS))return;
    let portId=null, nominalBeginS;
    if(done.kind==="pickup"&&done.order){
      portId=done.port??done.order.pickupPortId;
      nominalBeginS=this.nominalPickup.get(done.order);
      this.nominalPickup.delete(done.order);
    }else if(done.kind==="delivery"&&done.order){
      portId=done.port??done.order.deliveryPortId;
      nominalBeginS=this.nominalDelivery.get(done.order);
      this.nominalDelivery.delete(done.order);
    }else if(done.kind==="charge"&&done.dock){
      portId=done.dock;
      const rec=this.nominalCharge.get(v);
      if(rec&&rec.dockId===done.dock){
        nominalBeginS=rec.nominalBeginS;
        this.nominalCharge.delete(v);
      }
    }
    if(!portId||!Number.isFinite(nominalBeginS))return;
    const residual=Math.max(-15,Math.min(60,actualStartS-nominalBeginS));
    const key=portId+"|"+this.rushRegime();
    let list=this.byKey.get(key);
    if(!list){list=[];this.byKey.set(key,list);}
    list.push(residual);
    if(list.length>this.perKeyMax)list.shift();
    this.global.push(residual);
    if(this.global.length>this.globalMax)this.global.shift();
    this.observations++;
  }
}

// 06: Event-driven Branch-and-Bound charging calendar scheduler (AGENTS.md Rule 1 & L39).
// Read locked intervals directly and try branch choices in the same calendar.
function calendarExactSchedule(requests,world,budgetMs=8){
  const assignments=new Map();
  if(!Array.isArray(requests)||!requests.length){
    return {assignments,stats:{accepted:0,pending:0,totalWait:0,nodes:0,budgetHit:false}};
  }
  const GAP=0.03;
  const MAX_NODES=512;
  const dockById=new Map();
  const calendar=world.bookings;
  const normalized=[];
  for(const req of requests){
    const v=req.vehicle;
    if(!v||!req.docks?.length||!Number.isFinite(req.duration)||!Number.isFinite(req.latestClear))continue;
    const exitTail=Number.isFinite(req.exitTail)?req.exitTail:4;
    const span=req.duration+exitTail;
    const arrivalMap=req.arrivalByDock instanceof Map?req.arrivalByDock:new Map(Object.entries(req.arrivalByDock||{}));
    const dockIds=[];
    let minArrival=Infinity;
    for(const d of req.docks){
      const id=typeof d==="string"?d:d.id;
      const arr=arrivalMap.get(id);
      if(!Number.isFinite(arr))continue;
      if(typeof d==="object")dockById.set(id,d);
      dockIds.push(id);
      if(arr<minArrival)minArrival=arr;
    }
    if(!dockIds.length)continue;
    normalized.push({
      id:v.id,vehicle:v,dockIds,arrivalMap,minArrival,span,
      latestClear:req.latestClear,slack:req.latestClear-minArrival-span
    });
  }
  if(!normalized.length){
    return {assignments,stats:{accepted:0,pending:requests.length,totalWait:0,nodes:0,budgetHit:false}};
  }
  const dockPlacements=(req,dockId)=>{
    const arrival=req.arrivalMap.get(dockId);
    const maxStart=req.latestClear-req.span;
    if(!Number.isFinite(arrival)||arrival>maxStart+M.EPS)return [];
    const intervals=calendar.cells.get("@"+dockId)??[];
    const out=[];
    let cursor=arrival;
    for(const {t0:a,t1:b} of intervals){
      if(b<=cursor-M.EPS)continue;
      if(cursor+req.span<=a-M.EPS){
        if(cursor<=maxStart+M.EPS)out.push({start:cursor,dockId,end:cursor+req.span});
      }
      const next=b+GAP;
      if(next>cursor)cursor=next;
      if(cursor>maxStart+M.EPS)break;
    }
    if(cursor<=maxStart+M.EPS)out.push({start:cursor,dockId,end:cursor+req.span});
    return out;
  };
  const allPlacements=(req,cap)=>{
    const list=[];
    for(let i=0;i<req.dockIds.length;i++){
      const found=dockPlacements(req,req.dockIds[i]);
      for(let j=0;j<found.length;j++)list.push(found[j]);
    }
    list.sort((a,b)=>a.start-b.start||a.dockId.localeCompare(b.dockId));
    return cap&&list.length>cap?list.slice(0,cap):list;
  };
  const trySlot=(id,p)=>calendar.add(calendar.blocks([],[p.dockId],0,p.end-p.start),p.start,id);
  // 1. Warm-start greedy incumbent (earliest arrival first).
  const greedyOrder=normalized.slice().sort((a,b)=>a.minArrival-b.minArrival||a.id.localeCompare(b.id));
  let incumbent=new Map(), bestCount=0, bestWait=0;
  const greedy=calendar.beginDraft();
  try{
    for(const req of greedyOrder){
      const opts=allPlacements(req,0);
      if(!opts.length)continue;
      const pick=opts[0];
      trySlot(req.id,pick);
      const wait=Math.max(0,pick.start-req.minArrival);
      incumbent.set(req.id,{vehicle:req.vehicle,dock:dockById.get(pick.dockId)??null,
        dockId:pick.dockId,start:pick.start,end:pick.end,wait});
      bestCount++;
      bestWait+=wait;
    }
  }finally{greedy.rollback();}
  // 2. Tightest-slack-first DFS Branch-and-Bound under budgetClock & node cap.
  const startMs=budgetNow(world);
  const deadlineMs=startMs+Math.max(0,budgetMs);
  const ordered=normalized.slice().sort((a,b)=>a.slack-b.slack||a.minArrival-b.minArrival||a.id.localeCompare(b.id));
  const current=new Map();
  const branchCap=Math.max(4,Math.min(6,ordered.length+1));
  let nodes=0, stopped=false;
  const search=(index,count,wait)=>{
    nodes++;
    budgetTick(world,1);
    if(nodes>MAX_NODES||budgetNow(world)>=deadlineMs){stopped=true;return;}
    const maxCount=count+(ordered.length-index);
    if(maxCount<bestCount||(maxCount===bestCount&&wait>=bestWait-M.EPS))return;
    if(index===ordered.length){
      if(count>bestCount||(count===bestCount&&wait<bestWait-M.EPS)){
        incumbent=new Map(current);
        bestCount=count;
        bestWait=wait;
      }
      return;
    }
    const req=ordered[index];
    const opts=allPlacements(req,branchCap);
    for(let i=0;i<opts.length;i++){
      const p=opts[i];
      const stepWait=Math.max(0,p.start-req.minArrival);
      if(maxCount===bestCount&&wait+stepWait>=bestWait-M.EPS)continue;
      const rows=trySlot(req.id,p);
      current.set(req.id,{vehicle:req.vehicle,dock:dockById.get(p.dockId)??null,
        dockId:p.dockId,start:p.start,end:p.end,wait:stepWait});
      search(index+1,count+1,wait+stepWait);
      calendar.removeRecords(new Set(rows));
      current.delete(req.id);
      if(stopped)return;
    }
    if(count+(ordered.length-index-1)>=bestCount){
      search(index+1,count,wait);
    }
  };
  if(budgetMs>0){
    const searchDraft=calendar.beginDraft();
    try{search(0,0,0);}finally{searchDraft.rollback();}
  }else stopped=true;
  for(const [k,val] of incumbent)assignments.set(k,val);
  return {
    assignments,
    stats:{accepted:bestCount,pending:requests.length-bestCount,totalWait:bestWait,nodes,budgetHit:stopped}
  };
}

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
const homeStagingOverrides=D.homeStagingOverrides??{};
const rounded=n=>Math.round(n*10)/10;
const profile=v=>D.transportProfiles[v.type];
const pointOf=v=>[v.x,v.y];
// Old 5 consumes only complete candidates that native dispatch has already prepared.
// The default 300 s is a Windows simulation comparison limit, not a business SLA.
const Score=globalThis.WarehouseCoordinationScore||
  (typeof require==="function"?require("./coordination-score.js"):null);
function old5LatePenalty(late){
  return (globalThis.WarehouseCoordinationScore||Score).lateDeliveryPenalty(late);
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
// Isolated replay of the 1214 same-slot case. No re-routing or extra
// reservation. Only swap order labels within an identical stationary visit.
function* equivalentOutQuotes(plan){
  const slots=plan.trip.events.filter(e=>e.done?.kind==="delivery");
  const first=slots[0], items=slots.map(e=>e.done.order);
  if(slots.length<2||slots.length>3||slots.length!==plan.batch.length||
    slots.some((e,i)=>e.state!=="delivery"||e.car||e.done.port!==first.done.port||
      e.resources.length!==1||e.resources[0]!==first.done.port||
      !M.same(e.from,first.from)||!M.same(e.to,first.from)||e.fromHeading!==first.heading||
      e.heading!==first.heading||e.done.order.dropoffS!==first.done.order.dropoffS||
      Math.abs(e.t1-e.t0-e.done.order.dropoffS)>M.EPS||
      (i>0&&Math.abs(e.t0-slots[i-1].t1)>M.EPS)))return;
  for(const order of permutations(items)){
    if(order.every((o,i)=>o===items[i]))continue;
    const events=plan.trip.events.map(e=>{
      const i=slots.indexOf(e);
      return i<0?e:{...e,done:{...e.done,order:order[i]}};
    });
    yield {...plan,trip:Object.assign(Object.create(Object.getPrototypeOf(plan.trip)),plan.trip,{events})};
  }
}
function permutations(xs){
  return xs.length<2?[xs]:xs.flatMap(o=>permutations(xs.filter(x=>x!==o)).map(t=>[o,...t]));
}
function chooseOld5Prepared(world,v,original,planned,limit){
  if(!planned.length||!Number.isFinite(limit)||limit<=0)return original;
  const withSlots=world.scenario.old5EquivalentSlots===true;
  if(!withSlots&&planned.length<2)return original;
  const scope=new Set(original.batch);
  if(!scope.size||scope.size>3||scope.size!==original.batch.length||
    new Set(original.batch.map(o=>o.deliveryPortId)).size>1||
    [...scope].some(o=>o.status!=="waiting"||o.carrier!==null||o.leg!=null||o.parcel!=null||
      !world.pending.get(o.pickupPortId)?.includes(o)))return original;
  const a=old5Quote(original,scope,limit,world.time);
  if(!a||a.penalty<=M.EPS)return original;
  let best=original, lowest=a.penalty;
  const pool=withSlots?[...planned,...equivalentOutQuotes(original)]:planned;
  for(const p of pool){
    if(p===original)continue;
    const b=old5Quote(p,scope,limit,world.time);
    if(!b||b.penalty>=lowest-M.EPS||[...scope].some(o=>
      (a.outs.get(o)<=o.releaseAtS+limit+M.EPS&&b.outs.get(o)>o.releaseAtS+limit+M.EPS)||
      b.loads.get(o)>o.releaseAtS+600+M.EPS&&b.loads.get(o)>a.loads.get(o)+M.EPS))continue;
    best=p; lowest=b.penalty;
  }
  if(best===original)return original;
  // Only recheck the single selected prepared route using the native reservation probe.
  // Do not replan, and do not accept a moved reservation.
  const booking=world.findBooking(v,best.trip,{searchSeconds:best.old5WaitLimit});
  return booking&&Math.abs(booking.start-best.booking.start)<=M.EPS?{...best,booking}:original;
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
  return {...data,home:at,at,heading:data.heading,energy:100,plan:null,queuedPlan:null,hold:[],orderIds:[],cargo:[],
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
  return D.makeScenarioOrders(s,D.makeOrders).map(o=>({...o,status:"unreleased",carrier:null}));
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
    if(world.etaTracker&&world.etaTracker.world===world){
      world.etaTracker.recordBooking(v,trip,world.time);
    }
    if(trip?._corridorBypass&&world.metrics)world.metrics.corridorBypasses=(world.metrics.corridorBypasses||0)+1;
    if(world._queuedBooking){
      const hold=world.bookings.add(parking,start,v.id);
      const pathRecords=world.bookings.add(pathEntries,start,v.id);
      // Retain the real (possibly shortened) wait until the next departure,
      // so fault cancellation and the auditor can both find this reservation.
      const prevHold=start>v.plan.until+M.EPS?v.hold:[];
      v.hold=hold;
      v.queuedPlan={trip,start,until:start+trip.seconds,index:0,committedTo:trip.events.length,label,pathRecords,hold,prevHold,deliveryPrefix:true};
      return start;
    }
    const prevHold=v.hold;
    world.bookings.endHolds(prevHold,start);
    v.hold=world.bookings.add(parking,start,v.id);
    const pathRecords=world.bookings.add(pathEntries,start,v.id);
    v.plan={trip,start,until:start+trip.seconds,index:0,committedTo:trip.events.length,label,pathRecords,prevHold};
    v.queuedPlan=null;
    v.destination=label;
    return start;
}
class World{
  constructor(scenario){
    // Optional coordination, audit and energy hooks. Do not shadow inherited hook methods.
    /** @type {number | undefined} */ this.burstQueueRecoveryAtS;
    /** @type {Record<string,number> | undefined} */ this.burstFirstLoadGateCounts;
    /** @type {string[] | null | undefined} */ this.coordinationPathExclusions;
    /** @type {object | undefined} */ this.futureBlocker;
    /** @type {Map<string,object> | undefined} */ this.directPairPathContexts;
    /** @type {((vehicle:object,prefix:object,branch:number,end:number,wait:number)=>boolean) | undefined} */
    this._checkStaticRechargeBudget;
    // Official Task 10 policy: native burst mode only; explicit opt-out remains supported.
    // Keep ordinary and combined scenarios byte-for-byte unchanged.
    if(scenario.burst&&(scenario.coordinationVariant??"baseline")==="baseline"&&scenario.commitWindowS==null){
      scenario={...scenario,burstFirstLoad600:scenario.burstFirstLoad600??true,
        burstFirstLoadExit:scenario.burstFirstLoadExit??true,burstFirstLoadGraceS:scenario.burstFirstLoadGraceS??3};
    }
    if(!globalThis.WarehouseBudgetClock)throw new Error("Budget clock missing; refusing to run native simulation");
    this.budgetClock=globalThis.WarehouseBudgetClock.createBudgetClock(scenario);
    this.scenario={...scenario,budgetMode:this.budgetClock.mode==="wall"?"wall":"logical"};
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
    const stagingOverrides=D.homeStagingOverrides??homeStagingOverrides;
    this.robots=D.fleet.map(data=>{
      const bay=scenario.fault?.robotId===data.id?null:stagingOverrides[data.id];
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
    this._extraAvoidBoxes=null;
    this.metrics={released:0,delivered:0,dispatched:new Set(),checkout:new Set(),peakMoving:0,charges:0,repairs:0,corridorBypasses:0,faultReleasedOrders:0,singletonHolds:0,multiOutBatches:0};
    this.etaTracker=scenario.etaRolling!==false?new PortEtaTracker(this):null;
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
    /** @type {Record<string,any> | undefined} */ this.energyDefer15AStats;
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
  withExtraAvoidBoxes(boxes,fn){
    const prev=this._extraAvoidBoxes;
    this._extraAvoidBoxes=boxes&&boxes.length?boxes:null;
    try{return fn();}
    finally{this._extraAvoidBoxes=prev;}
  }
  /** @param {object & Record<string,any>} trip @param {number[]} to @param {string[]} excluded
   * @param {{speed:number,turn90S:number,goalHeading?:string,avoidFutureParking?:boolean,candidateBoxes?:any[]}} options */
  path(trip,to,excluded,{speed,turn90S,goalHeading,avoidFutureParking=false,candidateBoxes=[]}){
    if(this.coordinationPathExclusions)excluded=[...excluded,...this.coordinationPathExclusions];
    const parked=this.bookings.parkedBoxes(this.time+trip.seconds,excluded,avoidFutureParking,this.futureBlocker);
    const avoid=this._extraAvoidBoxes;
    const extra=(candidateBoxes.length||avoid?.length)
      ?[...parked,...candidateBoxes,...(avoid??[])]
      :parked;
    const baseKey=[trip.type,trip.heading,speed,turn90S,goalHeading,trip.point[0],trip.point[1],to[0],to[1]].join("|");
    const key=avoid?.length?baseKey+"|avoid:"+avoid.map(b=>b.join(",")).join(";"):baseKey;
    const cached=this.pathMemo.get(key);
    if(cached!==undefined){
      let valid=true;
      // 1. Closure check: any parked/candidate obstacle intersecting the inflated swept path invalidates.
      if(cached.sweptBbox){
        const bb=cached.sweptBbox, segs=cached.sweptBoxes;
        const bb0=bb[0], bb1=bb[1], bb2=bb[2], bb3=bb[3];
        for(let i=0;i<extra.length;i++){
          const b=extra[i];
          if(b[0]<bb2&&b[2]>bb0&&b[1]<bb3&&b[3]>bb1){
            for(let s=0;s<segs.length;s++){
              const sb=segs[s];
              if(b[0]<sb[2]&&b[2]>sb[0]&&b[1]<sb[3]&&b[3]>sb[1]){valid=false;break;}
            }
            if(!valid)break;
          }
        }
      }
      // 2. Reopening check (AGENTS.md:46): if this cached result was blocked or detoured,
      // verify every obstacle in its dependency corridor snapshot is still present.
      if(valid&&cached.blockingSnapshot){
        const snap=cached.blockingSnapshot;
        for(let i=0;i<snap.length;i++){
          const sb=snap[i];
          let present=false;
          for(let j=0;j<extra.length;j++){
            const b=extra[j];
            if(b===sb||(b[0]===sb[0]&&b[1]===sb[1]&&b[2]===sb[2]&&b[3]===sb[3])){present=true;break;}
          }
          if(!present){valid=false;break;}
        }
      }
      if(valid){
        if(this.pathMemo instanceof Map){
          this.pathMemo.delete(key);
          this.pathMemo.set(key,cached);
        }
        return cached.path;
      }
    }
    const path=M.findPath(trip.point,to,trip.type,extra,this.spatialVariant,{
      heading:trip.heading,speed,turn90S,goalHeading,contextCache:this.directPairPathContexts
    });
    let entry;
    if(!path){
      entry={path:null,sweptBbox:null,sweptBoxes:null,blockingSnapshot:extra.length?extra.slice():null};
    }else if(path.length<=1){
      entry={path,sweptBbox:null,sweptBoxes:null,blockingSnapshot:null};
    }else{
      const r=M.radius(trip.type)+0.02;
      const sweptBoxes=[];
      let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity;
      let weightedSpan=0;
      for(let i=1;i<path.length;i++){
        const a=path[i-1], b=path[i];
        const x0=(a[0]<b[0]?a[0]:b[0])-r, y0=(a[1]<b[1]?a[1]:b[1])-r;
        const x1=(a[0]>b[0]?a[0]:b[0])+r, y1=(a[1]>b[1]?a[1]:b[1])+r;
        sweptBoxes.push([x0,y0,x1,y1]);
        if(x0<minX)minX=x0; if(y0<minY)minY=y0;
        if(x1>maxX)maxX=x1; if(y1>maxY)maxY=y1;
        const span=M.distance(a,b);
        if(span>=M.EPS){
          const dir=M.direction(a,b), steps=Math.ceil(span/.55), stepLen=span/steps;
          for(let j=0;j<steps;j++)weightedSpan+=stepLen/M.terrainSpeed(M.interpolate(a,b,(j+.5)/steps),dir);
        }
      }
      const sweptBbox=[minX,minY,maxX,maxY];
      let blockingSnapshot=null;
      if(extra.length){
        const graze=0.30;
        const g0=minX-graze, g1=minY-graze, g2=maxX+graze, g3=maxY+graze;
        const isCorridorDetour=weightedSpan>M.staticRouteDistance(trip.type,trip.point,to)+1.60;
        let d0=0, d1=0, d2=0, d3=0;
        if(isCorridorDetour){
          const margin=3.0;
          d0=(trip.point[0]<to[0]?trip.point[0]:to[0])-margin;
          d1=(trip.point[1]<to[1]?trip.point[1]:to[1])-margin;
          d2=(trip.point[0]>to[0]?trip.point[0]:to[0])+margin;
          d3=(trip.point[1]>to[1]?trip.point[1]:to[1])+margin;
        }
        const snap=[];
        for(let i=0;i<extra.length;i++){
          const b=extra[i];
          if(isCorridorDetour&&b[0]<d2&&b[2]>d0&&b[1]<d3&&b[3]>d1){
            snap.push(b);
            continue;
          }
          if(b[0]<g2&&b[2]>g0&&b[1]<g3&&b[3]>g1){
            for(let s=0;s<sweptBoxes.length;s++){
              const sb=sweptBoxes[s];
              if(b[0]<sb[2]+graze&&b[2]>sb[0]-graze&&b[1]<sb[3]+graze&&b[3]>sb[1]-graze){
                snap.push(b);
                break;
              }
            }
          }
        }
        if(snap.length)blockingSnapshot=snap;
      }
      entry={path,sweptBbox,sweptBoxes,blockingSnapshot};
    }
    if(this.pathMemo instanceof Map&&this.pathMemo.has(key))this.pathMemo.delete(key);
    if(this.pathMemo.size>=2048)this.pathMemo.delete(this.pathMemo.keys().next().value);
    this.pathMemo.set(key,entry);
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
  freeIdleRobotCount(){
    let n=0;
    for(let i=0;i<this.robots.length;i++){
      const r=this.robots[i];
      if(!r.plan&&r.phase==="idle"&&!r.prefixOrders&&!r.coordinationHomebound&&
        !r.cargo.length&&!r.orderIds.length&&r.energy>27&&
        (this.scenario.fault?.robotId!==r.id||this.fault?.phase==="done"))n++;
    }
    return n;
  }
  shouldHoldSingleton(order,freeIdleCount){
    if(this.scenario.departBounded!==true||!order)return false;
    if(order._faultReleased===true||order.leg!=null)return false;
    if(this.orders.length<=10||this.time<20)return false;
    if(freeIdleCount>14)return false;
    if(!Number.isFinite(order.releaseAtS)||order.releaseAtS+75<=this.time)return false;
    const holdS=this.scenario.departBoundedHoldS??6.0;
    return this.time-order.releaseAtS<holdS;
  }
  cargoBatch(v,inlet,first,queue=this.pending.get(inlet)){
    const p=profile(v);
    const chosen=[first];
    if(!queue||!p)return chosen;
    let considered=0;
    for(const order of queue){
      if(order===first||order.deliveryPortId!==first.deliveryPortId||!this.canCarry(order,v)||
        order.releaseAtS>this.time+M.EPS)continue;
      if(D.cargoFits(p,[...chosen,order]))chosen.push(order);
      if(++considered===16||chosen.length===3)break;
    }
    if(chosen.length===1&&!first.leg&&this.scenario.multiOutBatch!==false){
      const firstOutPort=this.portMap.get(first.deliveryPortId);
      const inletPort=this.portMap.get(inlet);
      if(firstOutPort&&inletPort){
        const maxOutDist=this.scenario.multiOutMaxDistM??16.0;
        const firstOutApproach=M.portApproach(firstOutPort);
        const inletApproach=M.portApproach(inletPort);
        let bestCand=null, bestDist=Infinity, bestCandApproach=null;
        let scanned=0;
        for(const cand of queue){
          if(cand===first||cand.deliveryPortId===first.deliveryPortId||cand.leg||
            !this.canCarry(cand,v)||cand.releaseAtS>this.time+M.EPS)continue;
          const candOutPort=this.portMap.get(cand.deliveryPortId);
          if(!candOutPort)continue;
          const candOutApproach=M.portApproach(candOutPort);
          const dist=M.staticRouteDistance(v.type,firstOutApproach,candOutApproach);
          if(!Number.isFinite(dist)||dist>maxOutDist+M.EPS)continue;
          if(!D.cargoFits(p,[first,cand]))continue;
          if(dist<bestDist-M.EPS||(Math.abs(dist-bestDist)<=M.EPS&&cand.releaseAtS<(bestCand?.releaseAtS??Infinity))){
            bestCand=cand;
            bestDist=dist;
            bestCandApproach=candOutApproach;
          }
          if(++scanned>=24)break;
        }
        if(bestCand){
          const firstFromInlet=M.staticRouteDistance(v.type,inletApproach,firstOutApproach);
          const candFromInlet=M.staticRouteDistance(v.type,inletApproach,bestCandApproach);
          const keepFirstUrgent=first._faultReleased===true||
            (Number.isFinite(first.releaseAtS)&&Number.isFinite(bestCand.releaseAtS)&&first.releaseAtS+60<bestCand.releaseAtS);
          if(!keepFirstUrgent&&Number.isFinite(candFromInlet)&&Number.isFinite(firstFromInlet)&&
            candFromInlet<firstFromInlet-M.EPS){
            return [bestCand,first];
          }
          chosen.push(bestCand);
        }
      }
    }
    return chosen;
  }
  *deliveryCandidates(v,choices,firstRound=false,holdOpts=null){
    const sisr=this.scenario.faultSisr!==false;
    const faultSeeded=new Set();
    if(sisr){
      for(const [inlet,items] of choices){
        for(const order of items){
          if(order._faultReleased&&order.eligibleTypes.includes(v.type)){
            faultSeeded.add(order.id);
            yield this.cargoBatch(v,inlet,order);
            break;
          }
        }
      }
    }
    const maybeAccept=batch=>{
      if(holdOpts&&batch.length===1&&this.shouldHoldSingleton(batch[0],holdOpts.freeIdleCount)){
        this.metrics.singletonHolds=(this.metrics.singletonHolds||0)+1;
        holdOpts.held=true;
        return false;
      }
      return true;
    };
    const broaden=firstRound&&this.time>=72, alreadyDispatched=this.metrics.dispatched.has(v.id);
    const oldest=choices.slice(0,broaden?choices.length:3).map(([inlet,items])=>
      [inlet,items.find(order=>order.eligibleTypes.includes(v.type))]);
    if(alreadyDispatched)for(const [inlet,order] of oldest){
      if(!faultSeeded.has(order.id)){
        const batch=this.cargoBatch(v,inlet,order);
        if(maybeAccept(batch))yield batch;
      }
    }
    const firsts=new Set([...faultSeeded,...oldest.map(([,order])=>order.id)]);
    const short=[];
    const eta=this.etaTracker;
    const emptySpeed=profile(v).emptyMps;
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
        let span=toPickup+M.distance(pickup,dropOff)+(this.nearbyDispatch?0:M.distance(dropOff,v.home));
        if(eta){
          const estPickArr=this.time+toPickup/emptySpeed;
          const pickWait=eta.estimateWait(inlet,estPickArr,v.id);
          const loadedSpeed=D.movementSpeed(v.type,[order]);
          const estDropArr=estPickArr+pickWait+(order.pickupS||0)+M.distance(pickup,dropOff)/loadedSpeed;
          const dropWait=eta.estimateWait(order.deliveryPortId,estDropArr,v.id);
          span+=(pickWait+dropWait)*emptySpeed;
        }
        const priority=Math.min(30,(this.time-order.releaseAtS)/7);
        short.push({order,inlet,rank:span-priority});
      }
    }
    short.sort((a,b)=>a.rank-b.rank);
    let alternatives=0;
    for(const {inlet,order} of short){
      const batch=this.cargoBatch(v,inlet,order);
      if(!maybeAccept(batch))continue;
      yield batch;
      if(++alternatives===(firstRound?6:2))break;
    }
    if(!alreadyDispatched)for(const [inlet,order] of oldest){
      if(!faultSeeded.has(order.id)){
        const batch=this.cargoBatch(v,inlet,order);
        if(maybeAccept(batch))yield batch;
      }
    }
  }
  buildDeliveryOnboard(v,cargoOrders,reservedOrders=[],avoidHomes=false){
    const t=new M.Trip(v.type,v.at,v.heading);
    const deliver=items=>{
      let remaining=items;
      while(t.valid&&remaining.length){
        const out=remaining[0].deliveryPortId;
        const batch=remaining.filter(o=>o.deliveryPortId===out);
        this.visit(t,v,this.portMap.get(out),batch,false,remaining,avoidHomes);
        remaining=remaining.filter(o=>o.deliveryPortId!==out);
      }
    };
    deliver(cargoOrders);
    // Different sources can survive a suspended mission. Finish one source
    // group at a time, never mark IN05 as picked up during an IN04 visit.
    for(const source of new Set(reservedOrders.map(o=>o.pickupPortId))){
      if(!t.valid)break;
      const group=reservedOrders.filter(o=>o.pickupPortId===source);
      if(!D.cargoFits(profile(v),group)){t.valid=false;break;}
      this.visit(t,v,this.portMap.get(source),group,true,[],avoidHomes);
      deliver(group);
    }
    if(!this.nearbyDispatch)this.drive(t,v.home,v,"returning",[],avoidHomes);
    return t;
  }
  dispatchOnboard(v){
    const cargoOrders=[...v.cargo];
    const reservedOrders=this.orders.filter(o=>o.carrier===v.id&&o.status==="reserved"&&!cargoOrders.includes(o));
    if(!cargoOrders.length&&!reservedOrders.length)return false;
    const base=this.buildDeliveryOnboard(v,cargoOrders,reservedOrders,false);
    if(!base.valid)return false;
    const baseEnergy=this.predictEnergy(base);
    if(baseEnergy>v.energy-RESERVE){
      this.charge(v);
      return false;
    }
    const allOrders=[...cargoOrders,...reservedOrders];
    // Keep the original custody split on every S01 alternative, including mixed loads.
    const plan=this.planDeliveryEnd(v,base,baseEnergy,false,undefined,allOrders,
      ()=>this.buildDeliveryOnboard(v,cargoOrders,reservedOrders,false));
    if(!plan)return false;
    const {trip,booking}=plan;
    const route="返修续送 → "+[...new Set(allOrders.map(o=>o.deliveryPortId))].join(" / ");
    const label=trip.deliveryEnd?.bayId?route+" · 接单点 "+trip.deliveryEnd.bayId:route;
    trip.deliveryMission=true;
    this.commitBooking(v,trip,label,booking);
    v.orderIds=allOrders.map(o=>o.id);
    v.prefixOrders=null;
    this.note(v,"续送车上包裹",allOrders.length+" 件 · "+label);
    return true;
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
  _planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds){
    if(!this.nearbyDispatch){
      const booking=this.findBooking(v,base,{searchSeconds});
      return booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE?{trip:base,booking}:null;
    }
    const occupied=this.bookings.parkedBoxes(this.time+base.seconds,[v.id],true,this.futureBlocker);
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
  planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds,batch=null,rebuild=null){
    const planned=this._planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds);
    const s01Box=getS01Box();
    if(!s01Box||this._extraAvoidBoxes||this.scenario.congestionBypass===false)return planned;
    const origWait=planned?planned.booking.start-this.time:Infinity;
    const usesS01=planned?entriesUseS01(planned.booking.pathEntries):tripUsesS01(base);
    if(!usesS01||origWait<=CORRIDOR_BYPASS_WAIT_S)return planned;
    if(!planned){
      const s01Records=this.bookings.cells.get("@S01");
      if(!s01Records||!s01Records.length)return null;
    }
    const baseUsesS01=tripUsesS01(base);
    const origFinish=planned?planned.booking.start+planned.trip.seconds:Infinity;
    const origFirstUnload=base.events.find(e=>e.done?.kind==="delivery")?.t1;
    const alt=this.withExtraAvoidBoxes([s01Box],()=>{
      let altBase=base, altEnergy=baseEnergy, altSearch=searchSeconds;
      if(baseUsesS01){
        const orders=batch??base.events.filter(e=>e.done?.kind==="pickup").map(e=>e.done.order);
        if(!orders.length)return null;
        altBase=rebuild?rebuild():this.buildDelivery(v,orders,avoidHomes);
        if(!altBase.valid)return null;
        altEnergy=this.predictEnergy(altBase);
        if(altEnergy>v.energy-RESERVE)return null;
        if(searchSeconds!==undefined&&Number.isFinite(origFirstUnload)){
          const altFirstUnload=altBase.events.find(e=>e.done?.kind==="delivery")?.t1;
          if(!Number.isFinite(altFirstUnload))return null;
          altSearch=searchSeconds-Math.max(0,altFirstUnload-origFirstUnload);
          if(altSearch<0)return null;
        }
      }
      return this._planDeliveryEndCore(v,altBase,altEnergy,avoidHomes,altSearch);
    });
    if(!alt)return planned;
    const altFinish=alt.booking.start+alt.trip.seconds;
    if(!planned||altFinish<origFinish-CORRIDOR_BYPASS_GAIN_S){
      alt.trip._corridorBypass=true;
      return alt;
    }
    return planned;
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
    const t=new M.Trip(v.type,v.at,v.heading), p=profile(v), cargo=v.cargo.length?v.cargo:[];
    this.approachCharger(t,v,dock,cargo,avoidHomes);
    if(!t.valid)return t;
    const seconds=(93-v.energy)/CHARGE_RATE+3;
    t.stop(seconds,"charging",[dock.id],{kind:"charge",dock:dock.id});
    t.move(dock.approach,p.dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
    this.drive(t,v.home,v,"returning",cargo,avoidHomes);
    return t;
  }
  predictEnergy(trip,energy=0){
    for(const e of trip.events){
      energy=energy+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*eventRate(e);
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
  deliveryPrefix(v,candidate,actionCount,orders,startState=null){
    if(!(candidate instanceof M.Trip)||candidate.type!==v.type||
      !Number.isInteger(actionCount)||actionCount<1||actionCount>candidate.events.length)return null;
    const startAt=startState?.at??v.at, startHeading=startState?.heading??v.heading;
    const prefix=new M.Trip(v.type,startAt,startHeading);
    const cargo=[...(startState?.cargo??v.cargo)];
    const remaining=new Set(startState?.remaining??orders.filter(order=>order.status!=="delivered"));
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
        const dock=this.portMap.get(expectedPort);
        if(!dock||!Number.isFinite(expectedDuration)||expectedDuration<=0)return null;
        const heading=PORT_DIR[dock.edge];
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
    if(candidate._corridorBypass)prefix._corridorBypass=true;
    return {prefix,cargo};
  }
  canRechargeFrom(v,prefix,cargo,readyAtS,energy,deadlineMs,explain,waitFromS=this.time){
    return withWorldClock(this,()=>{
    const docks=[...D.charges].sort((a,b)=>M.distance(prefix.point,a.approach)-M.distance(prefix.point,b.approach));
    const waitLimit=this.scenario.bookingHorizonS??210;
    // The native argument is route-end energy before departure wait.
    // 15A still receives that original argument and models the wait itself.
    // For a continuation the current action has already been charged in
    // branchEnergy. Only a stationary gap *after* that action is a wait.
    energy-=waitingEnergy(waitFromS,readyAtS-prefix.seconds);
    for(const dock of docks){
      budgetTick(this,5);
      if(budgetNow(this)>=deadlineMs){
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
          ()=>{budgetTick(this,2);return budgetNow(this)<deadlineMs;},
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
    });
  }
  commitDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject}){
    const prepared=this.prepareDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject});
    return prepared?.current()?this.acceptDeliveryPrefix(v,orders,prepared):null;
  }
  orderStamp(order){
    const fields=o=>[o.id,o.pickupPortId,o.deliveryPortId,o.releaseAtS,o.pickupS,o.dropoffS,
      o.weightKg,o.volumeM3,o.dimensionsM,o.eligibleTypes,o.leg,o.status,o.carrier,o.firstPickupStartS,
      o.relay?.feeder,o.relay?.firstCarrier,o.relay?.leg2PickupStartS];
    return JSON.stringify([fields(order),order.parcel&&fields(order.parcel)]);
  }
  // Recheck before publishing. A failed transfer does not validate the
  // incumbent, which may have lost its cargo, battery or service window.
  deliveryWitness(v,orders){
    const now=this.time, table=this.bookings, phase=v.phase, energy=v.energy, type=v.type;
    const at=v.at.slice(),heading=v.heading, mission=v.prefixOrders, holds=v.hold.slice();
    const cargo=v.cargo.slice(), ids=v.orderIds.slice();
    const jobs=orders.map(o=>[o,o.parcel,this.orderStamp(o)]);
    const same=(a,b)=>a.length===b.length&&a.every((x,i)=>b[i]===x);
    return ()=>this.time===now&&this.bookings===table&&this.byId.get(v.id)===v&&!v.plan&&!v.queuedPlan&&
      v.phase===phase&&v.energy===energy&&v.type===type&&M.same(v.at,at)&&v.heading===heading&&
      !(this.scenario.fault?.robotId===v.id&&this.fault?.phase!=="done")&&
      v.prefixOrders===mission&&same(holds,v.hold)&&same(cargo,v.cargo)&&same(ids,v.orderIds)&&
      jobs.length===orders.length&&jobs.every(([o,parcel,stamp],i)=>orders[i]===o&&o.parcel===parcel&&
        this.orderStamp(o)===stamp&&(o.status!=="waiting"||this.pending.get(o.pickupPortId)?.includes(o)));
  }
  /** @param {Record<string,any>} v @param {Record<string,any>} candidate
   * @param {number} actionCount @param {Record<string,any>[]} orders
   * @param {{horizonS:number,deadlineMs?:number,onReject?:Function,exactStart?:number,joint?:boolean,
   * dispatchEdit?:any,chargeExplain?:Record<string,any>}} options */
  prepareDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject,exactStart,joint=false,dispatchEdit,chargeExplain}){
    return withWorldClock(this,()=>{
    const mission=v.prefixOrders, reject=reason=>{onReject?.(reason);return null};
    if(!Number.isFinite(horizonS)||horizonS<=0||!Number.isFinite(deadlineMs))return reject("limits");
    budgetTick(this,5);
    if(budgetNow(this)>=deadlineMs)return reject("budget");
    if(this.byId.get(v.id)!==v||!profile(v)||v.plan||v.queuedPlan||v.phase!==(mission?"awaitingPrefix":"idle")||
      (this.scenario.fault?.robotId===v.id&&this.fault?.phase!=="done"))return reject("vehicleState");
    if((!orders.length&&!joint)||new Set(orders).size!==orders.length||!D.cargoFits(profile(v),orders))return reject("load");
    if(dispatchEdit){
      if(!joint||!this.scenario.coordinationOnlineDispatch||
        !WarehouseCoordinationDispatch.valid(this,v,orders,dispatchEdit))return reject("custody");
    }else if(mission){
      if(orders.length!==mission.length||!v.cargo.every(order=>mission.includes(order)&&order.status==="onboard")||
        orders.some(order=>!mission.includes(order)||order.carrier!==v.id||!v.orderIds.includes(order.id)||
          (order.status==="reserved"&&!this.canCarry(order,v))||
          !["reserved","onboard","delivered"].includes(order.status)||
          (order.status==="onboard"&&!v.cargo.includes(order))))return reject("custody");
    }else if(v.cargo.length||v.orderIds.length||orders.some(order=>!this.canCarry(order,v)||order.status!=="waiting"||order.carrier!==null||
      !this.pending.get(order.pickupPortId)?.includes(order)))return reject("custody");
    const current=this.deliveryWitness(v,orders);
    const validated=this.deliveryPrefix(v,candidate,actionCount,orders);
    if(!validated)return reject("actions");
    if(budgetNow(this)>=deadlineMs)return reject("budget");
    const {prefix,cargo}=validated, energy=v.energy-this.predictEnergy(prefix);
    if(prefix.seconds>horizonS)return reject("horizon");
    if(!Number.isFinite(energy)||energy<RESERVE)return reject("energy");
    const booking=joint?{start:exactStart,pathEntries:this.tripEntries(prefix),parking:this.tripParking(prefix)}:
      this.findBooking(v,prefix,{searchSeconds:horizonS-prefix.seconds});
    if(!booking||!Number.isFinite(booking.start)||booking.start<this.time-M.EPS||
      booking.start+prefix.seconds>this.time+horizonS+M.EPS)return reject("occupied");
    if(prefix.events.some(e=>e.done?.kind==="pickup"&&e.done.order?.leg===2&&
      booking.start+e.t0<e.done.order.releaseAtS-M.EPS))return reject("custody");
    if(energy-waitingEnergy(this.time,booking.start)<RESERVE)return reject("energy");
    this[Symbol.for("copatrol.15a.validated-native-delivery-boundary.v1")]?.(v,prefix,cargo,booking.start+prefix.seconds,energy,deadlineMs,booking.start);
    const canRecharge=this.canRechargeFrom(v,prefix,cargo,booking.start+prefix.seconds,energy,deadlineMs,chargeExplain);
    if(budgetNow(this)>=deadlineMs){
      if(chargeExplain)chargeExplain.budget=true;
      return reject("budget");
    }
    if(!canRecharge){
      if(chargeExplain&&!chargeExplain.budget&&!this.coordinationPathExclusions?.length&&
        this.bookings.parkedBoxes(this.time,[v.id],true,this.futureBlocker).length){
        const inbound=chargeExplain.docks.find(item=>item.kind==="inboundUnavailable");
        if(inbound)chargeExplain.parkingCandidate={dock:inbound.dock,from:prefix.point};
      }
      return reject("chargeUnconfirmed");
    }
    return {prefix,booking,mission,dispatchEdit,current};
    });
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
    if(new Set(orders.map(o=>o.deliveryPortId)).size>1&&this.metrics){
      this.metrics.multiOutBatches=(this.metrics.multiOutBatches||0)+1;
    }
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
  prepareContinuationAt(v,branch,candidate,actionCount,orders,{horizonS,deadlineMs,exactStart}){
    return withWorldClock(this,()=>{
    if(!Number.isFinite(horizonS)||horizonS<=0||!Number.isFinite(deadlineMs)||!Number.isFinite(exactStart))return null;
    budgetTick(this,5);
    if(budgetNow(this)>=deadlineMs)return null;
    if(this.byId.get(v.id)!==v||!profile(v)||!v.plan||!v.plan.deliveryPrefix||v.queuedPlan||
      !v.prefixOrders?.length||v.phase==="fault"||
      (this.scenario.fault?.robotId===v.id&&this.fault?.phase!=="done"))return null;
    const plan=v.plan, events=plan.trip.events, committedTo=plan.committedTo??events.length;
    const branchIdx=branch?.branchIdx;
    if(!Number.isInteger(branchIdx)||branchIdx<=plan.index||branchIdx>committedTo)return null;
    const prevEvent=events[branchIdx-1];
    if(!prevEvent||prevEvent.t1-prevEvent.t0<=1e-5)return null;
    const branchTime=plan.start+prevEvent.t1;
    if(!Number.isFinite(branchTime)||branchTime<this.time+0.5-M.EPS)return null;
    const isSplice=branchIdx<committedTo;
    const branchAt=prevEvent.to, branchHeading=prevEvent.heading;
    if(isSplice){
      if(Math.abs(exactStart-branchTime)>M.EPS)return null;
      for(let k=branchIdx;k<committedTo;k++){
        if(events[k].done||events[k].resources.length)return null;
      }
      const bBody=M.footprint(v.type,branchAt,branchHeading);
      if(M.narrowAreas.some(area=>M.intersects(bBody,area.box)))return null;
    }else{
      if(exactStart<branchTime-M.EPS||exactStart>branchTime+8+M.EPS)return null;
    }
    const mission=v.prefixOrders;
    if(!Array.isArray(orders)||orders.length!==mission.length||new Set(orders).size!==orders.length||
      !D.cargoFits(profile(v),orders)||orders.some(o=>!mission.includes(o)||o.carrier!==v.id))return null;
    let branchEnergy=v.energy;
    if(this.time<plan.start)branchEnergy-=waitingEnergy(this.time,plan.start);
    const branchCargo=[...v.cargo];
    const branchStatus=new Map(mission.map(o=>[o,o.status==="waiting"?"reserved":o.status]));
    for(let i=plan.index;i<branchIdx;i++){
      const e=events[i];
      if(e.done?.kind==="charge")return null;
      branchEnergy-=M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*eventRate(e);
      if(e.done?.kind==="pickup"){
        if(!branchCargo.includes(e.done.order))branchCargo.push(e.done.order);
        branchStatus.set(e.done.order,"onboard");
      }else if(e.done?.kind==="delivery"){
        const ci=branchCargo.indexOf(e.done.order);
        if(ci>=0)branchCargo.splice(ci,1);
        branchStatus.set(e.done.order,"delivered");
      }
    }
    const branchRemaining=mission.filter(o=>branchStatus.get(o)!=="delivered");
    if(!branchRemaining.length)return null;
    const validated=this.deliveryPrefix(v,candidate,actionCount,orders,{
      at:branchAt,heading:branchHeading,cargo:branchCargo,remaining:branchRemaining
    });
    if(!validated||budgetNow(this)>=deadlineMs)return null;
    const {prefix,cargo}=validated;
    if(prefix.seconds>horizonS+M.EPS)return null;
    if(prefix.events.some(e=>e.done?.kind==="pickup"&&e.done.order?.leg===2&&
      exactStart+e.t0<e.done.order.releaseAtS-M.EPS))return null;
    const waitS=Math.max(0,exactStart-branchTime);
    const endEnergyBeforeWait=branchEnergy-this.predictEnergy(prefix);
    const endEnergy=endEnergyBeforeWait-waitingEnergy(branchTime,exactStart);
    if(!Number.isFinite(endEnergy)||endEnergy<RESERVE)return null;
    const pathEntries=this.tripEntries(prefix), parking=this.tripParking(prefix);
    const released=new Set();
    if(plan.pathRecords){
      for(let i=0;i<plan.pathRecords.length;i++){
        const r=plan.pathRecords[i];
        if(r.t0>=branchTime-M.EPS)released.add(r);
      }
    }
    if(isSplice||exactStart<=branchTime+M.EPS){
      for(const r of v.hold)released.add(r);
    }else{
      const waitEntries=this.bookings.blocks([M.footprint(v.type,branchAt,branchHeading)],[],0,waitS);
      if(this.bookings.overlappingOwners(waitEntries,branchTime,v.id,released).size)return null;
    }
    if(this.bookings.overlappingOwners([...pathEntries,...parking],exactStart,v.id,released).size)return null;
    if(budgetNow(this)>=deadlineMs)return null;
    const staticSafe=typeof this._checkStaticRechargeBudget==="function"&&
      this._checkStaticRechargeBudget(v,prefix,branchEnergy,endEnergy,waitS);
    if(!staticSafe){
      const canRecharge=this.canRechargeFrom(v,prefix,cargo,exactStart+prefix.seconds,endEnergyBeforeWait,deadlineMs,undefined,branchTime);
      if(!canRecharge||budgetNow(this)>=deadlineMs)return null;
    }
    return {plan,branchIdx,branchTime,branchAt,branchHeading,isSplice,prefix,
      booking:{start:exactStart,pathEntries,parking},released};
    });
  }
  commitInTransitContinuation(v,prepared){
    if(!prepared||v.plan!==prepared.plan||v.queuedPlan||
      v.plan.index>=prepared.branchIdx||prepared.branchTime<this.time+M.EPS)return false;
    const {booking,branchIdx,branchTime,isSplice,prefix,released}=prepared;
    if(this.bookings.overlappingOwners([...booking.pathEntries,...booking.parking],booking.start,v.id,released).size)return false;
    if(isSplice){
      if(v.plan.pathRecords){
        this.bookings.trimTail(v.plan.pathRecords,branchTime);
        v.plan.pathRecords=v.plan.pathRecords.filter(r=>r.t0<branchTime-M.EPS);
      }
      this.bookings.trimTail(v.hold,branchTime);
    }else if(booking.start<=branchTime+M.EPS){
      this.bookings.trimTail(v.hold,branchTime);
    }else{
      this.bookings.endHolds(v.hold,booking.start);
    }
    v.plan.committedTo=branchIdx;
    v.plan.until=branchTime;
    prefix.deliveryMission=true;
    this._queuedBooking=true;
    try{
      this.commitBooking(v,prefix,v.destination,booking);
    }finally{
      this._queuedBooking=false;
    }
    return true;
  }
  commitRegretDelivery(offers,limits){
    return withWorldClock(this,()=>{
    const {deadlineMs}=limits, byOrder=new Map();
    if(!Number.isFinite(deadlineMs))return null;
    for(const offer of offers){
      budgetTick(this,2);
      if(budgetNow(this)>=deadlineMs)return null;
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
        budgetTick(this,5);
        if(budgetNow(this)>=deadlineMs)return null;
        const start=this.commitDeliveryPrefix(vehicle,trip,actionCount,[order],limits);
        if(start!==null)return {order,vehicle,start};
      }
    }
    return null;
    });
  }
  reserve(v,trip,label,options={}){
    const booking=this.findBooking(v,trip,options);
    return booking?this.commitBooking(v,trip,label,booking):null;
  }
  planBatchCharging(vehicles,budgetMs=8){
    if(this.scenario.calendarExactCharge===false||!Array.isArray(vehicles)||vehicles.length<2)return new Map();
    const now=this.time;
    const waitLimit=this.scenario.bookingHorizonS??210;
    const prioritized=vehicles.slice().sort((a,b)=>a.energy-b.energy||a.id.localeCompare(b.id)).slice(0,6);
    const requests=[];
    for(const v of prioritized){
      if(!profile(v))continue;
      const speed=D.movementSpeed(v.type,v.cargo);
      const arrivalByDock=new Map();
      const candidateDocks=[];
      let bestMinArr=Infinity;
      for(const dock of D.charges){
        const face=M.V[dock.heading];
        const target=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
        const minEnergy=Math.max(0,M.distance(v.at,target)-M.EPS)*METER_ENERGY;
        if(minEnergy>v.energy-2+M.EPS)continue;
        const rawDist=M.staticRouteDistance(v.type,v.at,dock.approach);
        const dist=Number.isFinite(rawDist)?rawDist:M.distance(v.at,dock.approach);
        const estTravelEnergy=dist*METER_ENERGY+(dist/speed)*SERVICE_ENERGY;
        if(estTravelEnergy>v.energy-2+M.EPS)continue;
        const arr=now+dist/speed+2;
        arrivalByDock.set(dock.id,arr);
        candidateDocks.push(dock);
        if(arr<bestMinArr)bestMinArr=arr;
      }
      if(!candidateDocks.length)continue;
      const estEnergyAtDock=Math.max(2,v.energy-(bestMinArr-now)*speed*METER_ENERGY);
      const duration=Math.max(3,(93-estEnergyAtDock)/CHARGE_RATE+3);
      const exitTail=4;
      const maxEnergyWait=Math.max(0,(estEnergyAtDock-2)/IDLE_ENERGY);
      const latestClear=now+Math.min(waitLimit,maxEnergyWait)+(bestMinArr-now)+duration+exitTail;
      requests.push({vehicle:v,arrivalByDock,duration,exitTail,latestClear,docks:candidateDocks});
    }
    if(requests.length<2)return new Map();
    return calendarExactSchedule(requests,this,budgetMs).assignments;
  }
  charge(v,preferredDock=null){
    return withWorldClock(this,()=>{
    let choices;
    if(this.scenario.calendarExactCharge!==false){
      const speed=D.movementSpeed(v.type,v.cargo);
      const dockScore=new Map();
      for(const dock of D.charges){
        const rawDist=M.staticRouteDistance(v.type,v.at,dock.approach);
        const travelS=(Number.isFinite(rawDist)?rawDist:M.distance(v.at,dock.approach))/speed;
        const liveWait=portLiveTailWait(this,dock.id,this.time+travelS,v.id);
        dockScore.set(dock.id,travelS+liveWait);
      }
      choices=[...D.charges].sort((a,b)=>(dockScore.get(a.id)-dockScore.get(b.id))||a.id.localeCompare(b.id));
      if(preferredDock){
        const prefId=typeof preferredDock==="string"?preferredDock:preferredDock.id;
        const idx=choices.findIndex(d=>d.id===prefId);
        if(idx>0){
          const [pref]=choices.splice(idx,1);
          choices.unshift(pref);
        }
      }
    }else{
      choices=[...D.charges].sort((a,b)=>M.distance(v.at,a.approach)-M.distance(v.at,b.approach));
    }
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
          sum+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*eventRate(e),0);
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
    });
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
    return withWorldClock(this,()=>{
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
    let ordered=pickupEtaCandidates;
    let batchChargePlan=null;
    if(this.scenario.calendarExactCharge!==false){
      const lowIndices=[];
      for(let k=0;k<ordered.length&&lowIndices.length<14;k++){
        if(this.robots[ordered[k]].energy<=27)lowIndices.push(ordered[k]);
        else break;
      }
      if(lowIndices.length>=2){
        const lowVehicles=lowIndices.map(i=>this.robots[i]);
        batchChargePlan=this.planBatchCharging(lowVehicles);
        if(batchChargePlan.size){
          const sortedLow=lowIndices.slice().sort((i,j)=>{
            const va=this.robots[i], vb=this.robots[j];
            const sa=batchChargePlan.get(va.id)?.start??Infinity;
            const sb=batchChargePlan.get(vb.id)?.start??Infinity;
            return sa-sb||va.energy-vb.energy||va.id.localeCompare(vb.id);
          });
          ordered=[...sortedLow,...ordered.slice(lowIndices.length)];
        }
      }
    }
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
      const hasOnboard=this.scenario.faultSisr!==false&&v.cargo.length>0;
      const choices=[...this.pending.entries()].filter(([,items])=>items.some(o=>o.eligibleTypes.includes(v.type)));
      if(!hasOnboard&&!choices.length&&v.energy>27)continue;
      attempts++;
      this.nextRobot=(index+1)%count;
      v.nextPlan=this.time+3;
      if(hasOnboard){this.dispatchOnboard(v);continue;}
      if(v.energy<=27){this.charge(v,batchChargePlan?.get(v.id)?.dock??null);continue}
      const speed=profile(v).emptyMps;
      const eta=this.etaTracker;
      const sisr=this.scenario.faultSisr!==false;
      choices.sort((a,b)=>{
        if(sisr){
          const fa=a[1].some(o=>o._faultReleased&&o.eligibleTypes.includes(v.type));
          const fb=b[1].some(o=>o._faultReleased&&o.eligibleTypes.includes(v.type));
          if(fa!==fb)return fa?-1:1;
        }
        const rank=([port,items])=>{
          const dist=M.distance(v.at,this.portMap.get(port).at);
          const waitM=eta?eta.estimateWait(port,this.time+dist/speed,v.id)*speed:0;
          return dist+waitM-Math.min(25,(this.time-items[0].releaseAtS)/6);
        };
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
    });
  }
  // Diagnostic entry point never returns a writable staged plan or publishes either arm.
  prepareDirectTwoOrderPreview(first,second,originalChoice,options){
    return withWorldClock(this,()=>this.#stageDirectTwoOrder(first,second,originalChoice,options));
  }
  /** @param {{id:string,hold:CalendarRow[],[key:string]:any}} first
   * @param {{id:string,hold:CalendarRow[],[key:string]:any}} second @param {Record<string,any>} originalChoice
   * @param {{finalOutLimitS?:number,minSlackS?:number,deadlineMs?:number,firstRound?:boolean,secondFirstRound?:boolean}} [options] */
  #stageDirectTwoOrder(first,second,originalChoice,{
    finalOutLimitS,minSlackS,deadlineMs,firstRound=false,secondFirstRound=firstRound
  }={},includeTransaction=false){
    const last=reason=>({decision:"keep-original",reason});
    budgetTick(this,5);
    if(this.coordination||this.coordinationVariant!=="baseline"||this.relay||
      !Number.isFinite(finalOutLimitS)||finalOutLimitS<=0||!Number.isFinite(minSlackS)||minSlackS<0||
      !Number.isFinite(deadlineMs)||budgetNow(this)>=deadlineMs)return last("scope-or-budget");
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
    const expires=()=>budgetNow(this)>=deadlineMs;
    const ownsAny=Symbol("prove even same-owner future occupancy");
    const originalState={time:this.time,bookings:this.bookings,pending:this.pending,logs:this.logs,
      dispatched:this.metrics.dispatched,firstHold:first.hold,secondHold:second.hold};
    const shadow=()=>{
      const bookings=this.bookings, cars=[first,second].map(v=>({...v,hold:v.hold.slice()}));
      if(cars.some(v=>v.hold.some(r=>r.keys.some(k=>!bookings.cells.get(k)?.includes(r)))))return null;
      return {world:Object.assign(Object.create(Object.getPrototypeOf(this)),{
        bookings,scenario:this.scenario,budgetClock:this.budgetClock,time:this.time,spatialVariant:this.spatialVariant,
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
      budgetTick(this,5);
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
        choice=w.planDeliveryEnd(v,base,energy,early,waitLimit,[o]);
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
      const draft=w.bookings.beginDraft();
      try{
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
          rows,cars,bookings:w.bookings,draft};
      }finally{draft.rollback();}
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
  /** @returns {(() => void) | undefined} */
  reviewDirectPairPublication(_bookings,_rows){ return undefined; }
  reviewEtaPublication(_bookings,_rows){ return undefined; }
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
    if(budgetNow(this)>=options.deadlineMs||!fresh())return false;
    const pending=new Map(s.pending), dispatched=new Set(s.dispatched), logs=s.logs.slice();
    const writes=[[this,"pending",pending],[this,"logs",logs],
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
    const bypassCount=rows.filter(r=>r.trip?._corridorBypass).length;
    if(bypassCount&&this.metrics)writes.push([this.metrics,"corridorBypasses",(this.metrics.corridorBypasses||0)+bypassCount]);
    if(logs.length>80)logs.length=80;
    const ordinaryWrites=()=>writes.every(([target,key])=>Object.getOwnPropertyDescriptor(target,key)?.writable===true);
    if(budgetNow(this)>=options.deadlineMs||!ordinaryWrites())return false;
    /** @type {(() => void) | undefined} */
    let record;
    if(!tx.draft.publish(()=>{
      record=this.reviewDirectPairPublication(bookings,rows.map(({trip,booking},i)=>({vehicle:cars[i],trip,booking})));
      return fresh()&&ordinaryWrites()&&budgetNow(this)<options.deadlineMs;
    }))return false;
    // Native own writable fields only, in one synchronous segment: no setters, callbacks,
    // per-car commit, async boundaries or independent mutation of third-party reservations.
    for(const [target,key,value] of writes)target[key]=value;
    if(this.etaTracker&&this.etaTracker.world===this){
      for(let i=0;i<cars.length;i++)this.etaTracker.recordBooking(cars[i],rows[i].trip,s.time);
    }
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
  chooseOld5Prepared(v,original,planned,limit){
    return chooseOld5Prepared(this,v,original,planned,limit);
  }
  chooseBurstFirstLoad600(original,quotes,budget){
    if(!original||!quotes?.length)return original;
    // The selected plan cannot compete with itself. Preserve the same audit
    // result without reading its events or spending the rescue budget.
    if(quotes.length===1&&quotes[0]===original){
      if(this.scenario.burstFirstLoadGateAudit===true)this.recordBurstFirstLoadGate("prepared-keep");
      return original;
    }
    const clock=budgetNow(this), limit=clock+Math.max(0,1-budget.checkMs);
    const grace=this.scenario.burstFirstLoadGraceS===3?3:0;
    const ebb=this.scenario.burst.to;
    // Only complete quotes prepared by this vehicle in the current dispatch.
    // No queue/fleet scans, extra planned routes, or new reservation searches.
    const read=(quote)=>{
      budgetTick(this,5);
      const events=quote.trip.events;
      if(!Number.isFinite(quote.booking.start)||quote.batch.length>8||events.length>96)return null;
      const facts=new Map(quote.batch.map(o=>[o,{}]));
      for(const e of events){
        if(budgetNow(this)>=limit)return null;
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
        budgetTick(this,5);
        if(budgetNow(this)>=limit)break;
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
    }finally{budget.checkMs+=budgetNow(this)-clock}
  }
  dispatch(v,choices,firstRound,pair,old5Second=false){
    return withWorldClock(this,()=>{
    // Shared by all vehicles in one schedule pass: at most eight full quotes
    // retained from original work. The 1 ms check cutoff is cooperative, not
    // a hard wall time guarantee against synchronous process preemption.
    const rescue=!pair&&this.firstLoadRescuePass?.quotesLeft>0?this.firstLoadRescuePass:null;
    const prepared=rescue?[]:null;
    let best=null, needsEnergy=false;
    const planned=old5Second&&this.scenario.old5SecondPenQuote!==false&&!this.relay&&!this.coordination&&
      this.coordinationVariant==="baseline"?[]:null;
    const holdOpts=!pair?{freeIdleCount:this.freeIdleRobotCount(),held:false}:null;
    for(const batch of this.deliveryCandidates(v,choices,firstRound,holdOpts)){
      const base=this.buildDelivery(v,batch,firstRound);
      if(!base.valid)continue;
      const baseEnergy=this.predictEnergy(base);
      if(baseEnergy>v.energy-RESERVE){needsEnergy=true;continue}
      const firstUnload=base.events.find(e=>e.done?.kind==="delivery").t1;
      const waitLimit=firstRound?Math.min(330,this.scenario.durationS-this.time-firstUnload):undefined;
      if(firstRound&&waitLimit<0)continue;
      const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit,batch);
      if(!plan)continue;
      const {trip,booking}=plan;
      const planUnload=trip.events.find(e=>e.done?.kind==="delivery")?.t1??firstUnload;
      const finish=booking.start+planUnload;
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
    if(!best){if(needsEnergy)this.charge(v);else if(holdOpts?.held)v.nextPlan=this.time;return}
    if(pair&&this.#tryPublishDirectTwoOrder(v,pair.second,best,{...pair,firstRound,deadlineMs:budgetNow(this)+pair.budgetMs}))return true;
    if(planned)best=this.chooseOld5Prepared(v,best,planned,this.scenario.old5OutLimitS??300);
    if(prepared?.length&&rescue.checkMs<1)best=this.chooseBurstFirstLoad600(best,prepared,rescue);
    if(this.burstQueueRecoveryAtS!==undefined)this.preferBurstBacklog(v,best.trip,best.booking);
    this.#publishNativeDelivery(v,best);
    });
  }
  #publishNativeDelivery(v,{trip,booking,batch}){
    const inlet=batch[0].pickupPortId;
    const outPorts=new Set(batch.map(o=>o.deliveryPortId));
    if(outPorts.size>1&&this.metrics)this.metrics.multiOutBatches=(this.metrics.multiOutBatches||0)+1;
    const route=inlet+" → "+[...outPorts].join(" / ");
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
    const sisr=this.scenario.faultSisr!==false;
    if(sisr&&v.plan){
      if(this.time>=v.plan.start-M.EPS){
        const live=this.pose(v);
        v.at=[live.at[0],live.at[1]];
        v.heading=live.heading;
      }
      if(v.plan.pathRecords)this.bookings.trimTail(v.plan.pathRecords,this.time);
      if(v.plan.prevHold)this.bookings.trimTail(v.plan.prevHold,this.time);
      if(v.hold)this.bookings.trimTail(v.hold,this.time);
      v.hold=this.stationary(v,v.at,v.heading,this.time);
      v.plan=null;
      v.destination=null;
    }
    v.phase="fault";
    if(v.queuedPlan){
      this.bookings.trimTail(v.queuedPlan.pathRecords,this.time);
      this.bookings.trimTail(v.queuedPlan.prevHold,this.time);
      this.bookings.trimTail(v.queuedPlan.hold,this.time);
      v.queuedPlan=null;
    }
    if(sisr){
      const candidates=[];
      const seen=new Set();
      for(const o of (v.prefixOrders??[])){
        if(o&&!seen.has(o)){seen.add(o);candidates.push(o);}
      }
      for(const o of this.orders){
        if(o.carrier===v.id&&!seen.has(o)){seen.add(o);candidates.push(o);}
      }
      const released=[];
      for(const o of candidates){
        if(o.status==="reserved"&&!v.cargo.includes(o)&&o.firstPickupStartS==null){
          o.status="waiting";
          o.carrier=null;
          o._faultReleased=true;
          if(o.parcel){
            o.parcel.status="waiting";
            o.parcel.carrier=null;
          }
          const queue=this.pending.get(o.pickupPortId);
          if(queue&&!queue.includes(o)){
            let pos=queue.length;
            while(pos>0&&queue[pos-1].releaseAtS>o.releaseAtS)pos--;
            queue.splice(pos,0,o);
          }
          released.push(o);
        }
      }
      if(released.length){
        const releasedSet=new Set(released);
        const releasedIds=new Set(released.map(o=>o.id));
        if(Array.isArray(v.prefixOrders)){
          const kept=v.prefixOrders.filter(o=>!releasedSet.has(o));
          v.prefixOrders=kept.length?kept:null;
        }
        v.orderIds=v.orderIds.filter(id=>!releasedIds.has(id));
        this.metrics.faultReleasedOrders=(this.metrics.faultReleasedOrders||0)+released.length;
      }
    }
    this.fault={config,v,phase:"waiting",next:this.time};
    this.note(v,"故障停机","保留现场占用，等待小拖车");
  }
  recoveryTow(){
    const id=D.towRecovery?.towId;
    return id?this.tows.find(v=>v.id===id):this.tows.find(v=>v.type==="towSmall")??this.tows[0];
  }
  scheduleTow(){
    const f=this.fault, damaged=f.v;
    const recovery=D.towRecovery??{};
    const tow=this.recoveryTow();
    if(!tow||!D.repairs.length){f.next=this.time+4.5;return;}
    const p=D.towProfiles[tow.type];
    const dock=D.repairs[f.config.repairIndex||0]??D.repairs[0];
    const stageX=Number.isFinite(recovery.stageX)?recovery.stageX:(dock.approach?.[0]??damaged.at[0]+2);
    const stage=[stageX,damaged.at[1]];
    const couplingRes=recovery.couplingResource!==undefined
      ?(recovery.couplingResource?[recovery.couplingResource]:[])
      :(D.narrowLanes.find(l=>l.recovery)?.id?[D.narrowLanes.find(l=>l.recovery).id]:[]);
    const clearY=Number.isFinite(recovery.clearY)?recovery.clearY:
      (Number.isFinite(dock.clearY)?dock.clearY:(dock.approach[1]+(dock.heading==="south"?1.68:-1.68)));
    const offset=(D.nominal[damaged.type].length+D.nominal[tow.type].length)/2+D.nominal.couplerGap;
    const attach=[damaged.at[0]+offset,damaged.at[1]], carAt=[dock.port[0],dock.port[1]+D.nominal[damaged.type].length/2];
    const t=new M.Trip(tow.type,tow.at,tow.heading), id=damaged.id, consist={offset,type:damaged.type,id};
    this.drive(t,stage,tow,"towDrive");
    if(t.valid){
      t.turn("east","towDrive",p.uncoupledTurn90S);
      t.move(attach,p.uncoupledMps,"towDrive",{reverse:true});
      t.stop(f.config.couplingS,"coupling",couplingRes,{kind:"couple",id},[M.footprint(damaged.type,damaged.at,"east")]);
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
      t.move([carAt[0],clearY],p.uncoupledMps,"clearRepair",{resources:[dock.label]});
      const clearedAt=t.seconds;
      const exitPath=this.path(t,tow.home,[id,tow.id],{
        speed:p.uncoupledMps,turn90S:p.uncoupledTurn90S,
        candidateBoxes:[M.footprint(damaged.type,carAt,"south")]
      });
      t.follow(exitPath,p.uncoupledMps,"returning",p.uncoupledTurn90S);
      // The disabled body is stationary from detachment, but the exiting
      // tow exclusively holds the dock until the clearance movement ends.
      const carHold=[
        ...this.bookings.blocks([M.footprint(damaged.type,carAt,"south")],[],repairAt,Infinity),
        ...this.bookings.blocks([],[dock.label],clearedAt,Infinity)
      ];
      const start=this.reserve(tow,t,dock.label,{extra:carHold,searchSeconds:360,ignore:[id]});
      if(start!==null){
        this.bookings.endHolds(damaged.hold,start+coupledAt);
        damaged.hold=this.bookings.add(carHold,start,damaged.id);
        f.tow=tow;f.couplingResources=couplingRes;f.dockClearAt=start+clearedAt;
        f.phase="scheduled";
        this.note(tow,"接到救援任务",id+" → "+dock.label);
        return;
      }
    }
    f.next=this.time+4.5;
  }
  complete(v,done,eventAt=this.time,eventStartAt=null){
    if(!done)return;
    if(done.kind==="pickup"){
      const o=done.order;
      if(o.status!=="reserved"||o.carrier!==v.id||o.pickupPortId!==done.port||
        v.cargo.includes(o)||!v.orderIds.includes(o.id)||!this.canCarry(o,v)||
        !D.cargoFits(profile(v),[...v.cargo,o])||
        (o.parcel&&(o.parcel.status!=="reserved"||o.parcel.carrier!==v.id))){
        throw new Error("订单取货状态异常 "+o.id);
      }
      const actualStartS=eventStartAt??o.firstPickupStartS??(eventAt-(o.pickupS||0));
      if(this.etaTracker&&this.etaTracker.world===this)this.etaTracker.observeComplete(v,done,actualStartS);
      if(o._faultReleased)delete o._faultReleased;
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
      if(o.status!=="onboard"||o.deliveryPortId!==done.port||o.carrier!==v.id||
        !v.cargo.includes(o)||!v.orderIds.includes(o.id)||
        (o.parcel&&(o.parcel.status!=="onboard"||o.parcel.carrier!==v.id))){
        throw new Error("订单交付状态异常 "+o.id);
      }
      const actualStartS=eventStartAt??(eventAt-(o.dropoffS||0));
      if(this.etaTracker&&this.etaTracker.world===this)this.etaTracker.observeComplete(v,done,actualStartS);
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
      const actualStartS=eventStartAt??eventAt;
      if(this.etaTracker&&this.etaTracker.world===this)this.etaTracker.observeComplete(v,done,actualStartS);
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
      this.fault.repairUntil=Math.max(this.time+this.fault.config.repairS,this.fault.dockClearAt);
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
    const limit=plan.committedTo??events.length;
    while(plan.index<limit&&events[plan.index].t1<=elapsed+M.EPS){
      const e=events[plan.index++];
      this.recordPickupStart(plan,e);
      const meters=M.distance(e.from,e.to);
      if(meters>0&&plan.trip.deliveryMission&&!plan.started){
        plan.started=true;
        if(!M.same(e.from,v.home)&&D.stagingBays.some(bay=>M.same(bay.at,e.from)))this.handoffMetrics.departuresFromStaging++;
      }
      v.meters+=meters;
      if(meters>0)v.distanceEvents++;
      if(profile(v))v.energy=Math.max(0,v.energy-meters*METER_ENERGY-(e.t1-e.t0)*eventRate(e));
      v.at=e.to;v.heading=e.heading;
      this.coordination?.recordTraversal(e);
      if(e.car){
        const damaged=this.byId.get(e.car.id);damaged.at=e.car.to;damaged.heading=e.heading;
      }
      this.complete(v,e.done,plan.start+e.t1,plan.start+e.t0);
    }
    if(plan.index<limit){
      const upcomingService=events[plan.index];
      if(upcomingService?.done?.kind==="delivery")tryEtaSameOutAtService(this,v,plan,upcomingService);
      this.recordPickupStart(plan,events[plan.index]);
      return;
    }
    if(v.queuedPlan){
      const next=v.queuedPlan;
      v.queuedPlan=null;
      v.plan=next;
      v.hold=next.hold;
      v.destination=next.label;
      if(next.start<=this.time+M.EPS){
        this.recordPickupStart(next,next.trip.events[0]);
        return this.updateVehicle(v);
      }
      return;
    }
    // A non-delivery lock can temporarily suspend a mission, not release it.
    if(!plan.deliveryPrefix&&!plan.trip.deliveryMission&&v.prefixOrders?.some(o=>o.status!=="delivered")){
      v.plan=null;v.phase="awaitingPrefix";v.destination=v.orderIds.join(" / ");
      return;
    }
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
  releaseOrders(){
    while(this.orderIndex<this.orders.length&&this.orders[this.orderIndex].releaseAtS<=this.time+M.EPS){
      const o=this.orders[this.orderIndex++];
      o.status="waiting";
      const job=this.relay?this.relay.release(o):o;
      this.pending.get(job.pickupPortId).push(job);this.metrics.released++;
    }
  }
  advance(until,includeSummary=true){
    return withWorldClock(this,()=>{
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
        const repaired=this.fault.v;
        this.fault.phase="done";this.metrics.repairs++;
        if(this.scenario.faultSisr!==false){
          const kept=[];
          const seen=new Set();
          for(const o of repaired.cargo){
            if(!seen.has(o)){seen.add(o);kept.push(o);}
          }
          for(const o of (repaired.prefixOrders??[])){
            if(o&&o.status!=="delivered"&&o.carrier===repaired.id&&!seen.has(o)){
              seen.add(o);kept.push(o);
            }
          }
          for(const o of this.orders){
            if(o.carrier===repaired.id&&o.status==="reserved"&&!seen.has(o)){
              seen.add(o);kept.push(o);
            }
          }
          if(kept.length>0){
            repaired.prefixOrders=kept.slice();
            repaired.orderIds=kept.map(o=>o.id);
            repaired.destination=repaired.orderIds.join(" / ");
            repaired.phase=this.coordinationVariant==="combined"?"awaitingPrefix":"idle";
          }else{
            repaired.prefixOrders=null;
            repaired.orderIds=[];
            repaired.destination=null;
            repaired.phase="idle";
          }
          repaired.nextPlan=this.time;
        }else{
          repaired.phase="idle";
        }
        this.note(repaired,"维修完成","已归还调度车队");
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
    });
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
globalThis.WarehouseSimulation={World,LABELS,PortEtaTracker,calendarExactSchedule};
(function(){
 const modules={"public":function(resolveLocal,unit){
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

  if (typeof unit === "object" && unit.exports) unit.exports = API;
  global.WarehousePublicEnergy = API;
})(globalThis);

},
"gate":function(resolveLocal,unit){
"use strict";
/*
 * Two-layer "when to check" gate for 15A.
 *
 * It does not change route, parking, reservation, priority or energy deduction.
 * It only decides whether this candidate may defer the native charge probe.
 */
const PE = resolveLocal("../src/public-energy.js");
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
unit.exports = {
  RESERVE,
  CHARGE_BUFFER,
  CLEAR_MARGIN,
  TRIAL_PERCENT,
  typeUpper,
  roughRound,
  fineCandidate
};

},
"lookup":function(resolveLocal,unit){
"use strict";
/* Runtime lookup only: no path search, no dock reservation, no occupancy claim. */

const V = resolveLocal("./version.cjs");

function round3(value) { return Math.round(value * 1e3) / 1e3; }
function keyFor({ type, endpoint, heading }) {
  return [type, round3(endpoint[0]).toFixed(3), round3(endpoint[1]).toFixed(3), heading].join("|");
}
function lookupBudget(table, input) {
  return lookupWithStale(table, input, () => V.staleReasons(table));
}
/** @param {Record<string,any>} table @param {{type?:string,endpoint?:number[],heading?:string,
 * expectedWaitS?:number,dynamicOccupancy?:boolean,estimated?:boolean}} input */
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

unit.exports = { keyFor, lookupBudget, createTickLookup };

},
"version":function(resolveLocal,unit){
"use strict";
const PE = resolveLocal("../src/public-energy.js");
function digest(value) {return JSON.stringify(value);}
function mapHash() {return digest(globalThis.WarehouseData.getMapPack());}
function typeHash() {return digest(globalThis.WarehouseData.transportProfiles);}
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
  const id = globalThis.WarehouseData.mapId;
  const catalog = globalThis.WarehouseStaticBudgets;
  const trusted = catalog?.get(id);
  if (!trusted || trusted !== table) return ["unverified-table"];
  const current = currentVersions();
  const reasons = [];
  if (table.versions.schema !== current.schema) reasons.push("schema");
  for (const key of ["mapHash", "typeHash", "modelHash"]) {
    if (!table.versions[key] || !catalog.matches(id, key, current[key], table.versions[key])) reasons.push(key);
  }
  return reasons;
}
unit.exports = { currentVersions, mapHash, typeHash, modelHash, staleReasons };

},
"overlay":function(resolveLocal,unit){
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

unit.exports={auditedOrdinary,FENCE,VALIDATED};
},
"dep":function(resolveLocal,unit){
"use strict";
const {auditedOrdinary}=resolveLocal("../overlay.cjs");
const PE=resolveLocal("../src/public-energy.js");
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
    proof.nowS!==world.time || proof.bookings!==world.bookings || budgetNow(world)>=deadlineMs ||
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
unit.exports={resolveDependency};

},
"hook":function(resolveLocal,unit){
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

const {auditedOrdinary, FENCE, VALIDATED} = resolveLocal("../overlay.cjs");
const {resolveDependency} = resolveLocal("./charge-dependency.cjs");

const PE = resolveLocal("src/public-energy.js");
const G = resolveLocal("gate/dual-gate.cjs");
const L = resolveLocal("budget/lookup.cjs");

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
  // Cross-round guard (condition 4). Re-probe natively whenever energy margin
  // above staticBudget + RESERVE is tight (< 5) or static charger coverage is
  // incomplete (< 1). High-battery prefixes landing at a different certified
  // bay whose static table entry already passed with generous margin (>= 5)
  // and full routeCoverage === 1 do not force a redundant 10-dock probe.
  const priorDefer = stats.lastDefer[v.id] || null;
  const key = routeKeyValue;
  const routeChanged = Boolean(priorDefer && priorDefer.routeKey !== key);
  const fullStaticCoverage = lookup.routeCoverage === 1;
  const roughMargin = endEnergy - lookup.budget - RESERVE;

  if (rough.covered) {
    if (priorDefer && roughMargin < 5 - EPS) {
      stats.crossRound.deferThenTightProbe++;
      return {
        ...base, routeKey: key, decision: "probe", layer: "cross-round",
        reasons: ["cross-round-margin-tight"], nativeCalls: 1
      };
    }
    if (routeChanged && !(fullStaticCoverage && roughMargin >= 5 - EPS)) {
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
  if (priorDefer && fine.margin < 5 - EPS) {
    stats.crossRound.deferThenTightProbe++;
    return {
      ...base, fine, decision: "probe", layer: "cross-round",
      reasons: ["cross-round-margin-tight"], nativeCalls: 1
    };
  }
  if (routeChanged && !(fullStaticCoverage && fine.margin >= 5 - EPS)) {
    stats.crossRound.deferThenChangedProbe++;
    return {
      ...base, fine, decision: "probe", layer: "cross-round",
      reasons: ["cross-round-route-changed"], nativeCalls: 1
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
    const gateStart = wallNow(this);
    /** @type {DeferDecision} */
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
    const gateMs = wallNow(this) - gateStart;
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
      const nativeStart = wallNow(this);
      try {
        nativeResult = originalProbe.apply(this, nativeArgs);
      } finally {
        nativeMs = wallNow(this) - nativeStart;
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

unit.exports = { install, evaluate, createStats, routeKey, RESERVE, CLEAR };

}};
 const alias={"../src/public-energy.js":"public","src/public-energy.js":"public","gate/dual-gate.cjs":"gate","budget/lookup.cjs":"lookup","./version.cjs":"version","../overlay.cjs":"overlay","./charge-dependency.cjs":"dep"}, cache=Object.create(null);
 function load(id){if(cache[id])return cache[id].exports; const m={exports:{}};
  cache[id]=m; modules[id](name=>load(alias[name]||name),m);return m.exports;}
 if(!globalThis.WarehouseStaticBudgets&&typeof require==="function"){
  try{require("./static-budget-table.js");}catch(err){if(err.code!=="MODULE_NOT_FOUND")throw err}
 }
 const candidate=globalThis.WarehouseStaticBudgets?.get(D.mapId);
 const versions=load("version");
 const table=candidate&&!versions.staleReasons(candidate).length?candidate:null;
 globalThis.WarehouseStaticBudgetTable=table;
 const validatedRows=new WeakMap();
 function rowsFor(world){
   if(!table||globalThis.WarehouseStaticBudgetTable!==table||globalThis.WarehouseData!==D)return null;
   const prior=validatedRows.get(world);
   if(prior?.time===world.time)return prior.rows;
   const rows=versions.staleReasons(table).length?null:table.rows;
   validatedRows.set(world,{time:world.time,rows});
   return rows;
 }
 // Match exact map/model/type projections in both a browser Worker and Node.
 // Cache that verdict only during the same world tick, as in the tested hook.
 const installed=load('hook').install({World,mode:table?'on':'off',table,getStaticRevision:()=> '15a-joint-v1'});
 const staticTickLookup=table?load('lookup').createTickLookup(table,()=> '15a-joint-v1'):null;
 World.prototype._checkStaticRechargeBudget=function(v,prefix,branchEnergy,endEnergy,waitS){
   if(!staticTickLookup||this.scenario?.energyDefer15A===false||branchEnergy<=27||endEnergy<=27)return false;
   const lookup=staticTickLookup(this,{type:v.type,endpoint:prefix.point,heading:prefix.heading,
     expectedWaitS:Math.max(0,waitS),dynamicOccupancy:false,estimated:true});
   return lookup.status==="static-budget"&&lookup.routeCoverage===1&&endEnergy-lookup.budget-RESERVE>=5+M.EPS;
 };
 globalThis.WarehouseSimulation.energyDefer15A={
   rowsFor,staleReasons:versions.staleReasons,
   get stats(){return installed.stats;},
   statsFor:installed.statsFor,
   resetStats:installed.resetStats
 };
 globalThis.initWarehouseSimulation=initWarehouseSimulation;
 if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseSimulation;
})();
}
initWarehouseSimulation();
