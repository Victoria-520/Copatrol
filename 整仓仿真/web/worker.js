"use strict";
function runWarehouseWorker(configure04=null){
  let world=null;
  const M=WarehouseMotion;
  function sample(){
    const cars=world.vehicles.map(v=>{
      const pose=world.pose(v);
      let kg=0,litres=0;
      for(const order of v.cargo){kg+=order.weightKg;litres+=order.volumeM3*1000}
      return {at:pose.at,angle:pose.angle,phase:pose.phase,speed:pose.speed,energy:world.energyAt(v),meters:v.meters,
        delivered:v.delivered,task:v.destination,orders:v.orderIds,load:v.cargo.length,kg,litres,
        start:v.plan?.start??null};
    });
    const stats=world.summary();
    if(world.pickupSummary)stats.firstPickup=world.pickupSummary();
    return {time:world.time,stats,cars,burst:world.burstPhase,
      faultId:world.fault?.v.id??null};
  }
  function inspect(id){
    const car=world.byId.get(id);
    const plan=car.plan;
    let route=null;
    if(plan){
      const events=plan.trip.events.slice(plan.index,plan.committedTo);
      const points=events.length?[events[0].from,...events.map(event=>event.to)]:[];
      const unique=points.filter((p,i)=>!i||!M.same(p,points[i-1]));
      route=unique.filter((p,i)=>i===0||i===unique.length-1||M.direction(unique[i-1],p)!==M.direction(p,unique[i+1]));
    }
    return {id,history:car.history,logs:world.logs,route,start:plan?.start??null};
  }
  self.onmessage=event=>{
    const {type,config,until,selected}=event.data;
    try{
      if(type==="init"){
        if(configure04&&config.coordinationVariant==="combined"&&config.lateRecovery04!==false&&config.eta2b===undefined)config.eta2b=true;
        if(configure04&&config.coordinationVariant==="combined"&&config.lateRecovery04!==false&&
          config.eta2b===true&&config.eta2bPreTailReject===undefined)config.eta2bPreTailReject=true;
        if(config.budgetMode!==undefined&&config.budgetMode!=="logical")throw Error("Only logical experiment budget is supported");
        configure04?.(config);
        // This Worker clamps every advance to durationS; plain World does not.
        // Only the native GUI mode can enable the same-OUT stop safeguard.
        const fixedNativeStop=configure04&&config.coordinationVariant==="baseline"&&config.commitWindowS==null;
        world=new WarehouseSimulation.World(fixedNativeStop
          ?{...config,etaSameOutRespectFixedStop:config.etaSameOutRespectFixedStop??true}:config);
        const parcels=world.orders.map(({id,classId,dimensionsM,weightKg,volumeM3})=>
          ({id,classId,dimensionsM,weightKg,volumeM3}));
        self.postMessage({type:"ready",budget:world.budgetClock?.snapshot()??null,spatialVariant:world.spatialVariant,
          revisedKeys:["experimentalSinglePendingPickupEta","directTwoOrderSwap","old5SecondPenQuote","legalChargeHold",
            "coordinationSafeTakeSend","experimentalUrgentSlot","coordinationStableStraight",
            "coordinationKnownBlockerMemo","burstQueuePriority"].filter(key=>Boolean(world.scenario[key])),
          coordinationVariant:world.coordinationVariant??"baseline",prefixHorizonS:world.coordination?.horizonS??null,
          coordinationLocalGuidance:world.coordinationMetrics?.localGuidance??null,
          coordinationTraffic:world.coordinationMetrics?.traffic??null,
          coordinationBatchPriority:world.coordinationMetrics?.batchPriority??null,
          coordinationJointTree:world.coordinationMetrics?world.coordinationMetrics.jointTreeLimit>0:null,
          coordinationCommitAnchors:world.coordinationMetrics?.jointCommitAnchors??null,
          coordinationCertifiedHomes:world.coordinationMetrics?.certifiedHomes??null,
          commitWindowS:Number.isFinite(world.windowS)?world.windowS:null,frames:[sample()],info:inspect(selected),parcels});
      }else if(type==="advance"){
        const begin=world.time, end=Math.min(world.scenario.durationS,until);
        const count=Math.ceil((end-begin)/.20);
        const frames=[];
        for(let i=1;i<=count;i++){
          world.advance(begin+(end-begin)*i/count,false);
          frames.push(sample());
        }
        self.postMessage({type:"frames",budget:world.budgetClock?.snapshot()??null,frames,info:inspect(selected)});
      }else if(type==="inspect"){
        self.postMessage({type:"details",info:inspect(selected)});
      }
    }catch(error){
      self.postMessage({type:"error",message:error.message});
    }
  };
}
function createWarehouseWorker(useLegacy=false){
  // Keep file:// launches offline by using the same modules in a local blob rather than fetching them.
  const motion=useLegacy?legacyWarehouseMotion:initWarehouseMotion;
  const simulation=useLegacy?legacyWarehouseSimulation:initWarehouseSimulation;
  const dependencies=useLegacy?[]:[initWarehouseBudgetClock,initWarehouseCoordination,initWarehouseCoordinationParking,
    initWarehouseCoordinationScore,initWarehouseCoordinationDispatch,initWarehouseRelay,initWarehouseCoordinationWorld];
  const parking=useLegacy?"":"globalThis.initPrefixParking="+initPrefixParking.toString()+";\n";
  const program=parking+[initWarehouseData,motion,...dependencies,simulation]
    .map(module=>"("+module.toString()+")();").join("\n")+"\n"+(
      useLegacy?"("+runWarehouseWorker.toString()+")();":
      "("+runWarehouseWorker.toString()+")("+function configure04(active,stockMotion,stockSearch,stockWorld,stockSimulation){
        return config=>{
          if(config.coordinationVariant==="combined"&&config.lateRecovery04!==false)active();
          else {stockMotion();stockSearch();stockWorld();}
          stockSimulation();
        };
      }.toString()+"("+[initWarehouse04,motion,initWarehouseCoordination,initWarehouseCoordinationWorld,simulation]
        .map(f=>"("+f.toString()+")").join(",")+"));"
    );
  const href=URL.createObjectURL(new Blob([program],{type:"text/javascript"}));
  try{return new Worker(href)}finally{URL.revokeObjectURL(href)}
}

// CO-PATROL 04 BROWSER BOOTSTRAP
function initWarehouse04(){
"use strict";
// Synchronous SHA-256 for existing 04 internal equality proofs. Build never
// substitutes this for Node's source-file pin validation.
const primes=[];
for(let n=2;primes.length<64;n++)if(!primes.some(p=>p*p<=n&&n%p===0))primes.push(n);
const frac=n=>(n-Math.floor(n))*4294967296>>>0;
const K=primes.map(p=>frac(Math.cbrt(p)));
const IV=primes.slice(0,8).map(p=>frac(Math.sqrt(p)));
const rotate=(v,n)=>(v>>>n)|(v<<(32-n));
const shaFacade={createHash(algorithm){
 if(algorithm!=='sha256')throw Error('04 proof algorithm');
 let input;
 return {
  update(value){if(input!==undefined||typeof value!=='string')throw Error('04 proof input');input=value;return this;},
  digest(format){
   if(format!=='hex'||input===undefined)throw Error('04 proof format');
   const bytes=new TextEncoder().encode(input), length=Math.ceil((bytes.length+9)/64)*64;
   const block=new Uint8Array(length);block.set(bytes);block[bytes.length]=128;
   const view=new DataView(block.buffer), bits=bytes.length*8;
   view.setUint32(length-8,Math.floor(bits/4294967296));view.setUint32(length-4,bits>>>0);
   const h=IV.slice(), w=new Uint32Array(64);
   for(let start=0;start<length;start+=64){
    for(let i=0;i<16;i++)w[i]=view.getUint32(start+i*4);
    for(let i=16;i<64;i++){
     const x=w[i-15],y=w[i-2];
     w[i]=w[i-16]+(rotate(x,7)^rotate(x,18)^(x>>>3))+w[i-7]+(rotate(y,17)^rotate(y,19)^(y>>>10));
    }
    let [a,b,c,d,e,f,g,j]=h;
    for(let i=0;i<64;i++){
     const t1=(j+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+K[i]+w[i])>>>0;
     const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
     j=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    [a,b,c,d,e,f,g,j].forEach((v,i)=>h[i]=(h[i]+v)>>>0);
   }
   return h.map(v=>v.toString(16).padStart(8,'0')).join('');
  }
 };
}};
const modules=[(module,load)=>{'use strict';

const {createHash}=shaFacade;
const Recovery=load(1);
const {compactCalendar}=load(2);
const LateBound=load(3);
const {reservedNoPickup}=load(5);
const {METHOD}=load(6);
const {intent}=load(7);
const {openNativeRound}=load(8);
const {beforePickup,finalOutCost}=load(9);
const KEY=Symbol.for('copatrol.review04.aligned-active-native-round.v1');
const PIN_SEARCH='1c75fe12e4caa17cbcfe0e26ebe8e158f0d7b72a4d32e09ef7d008adf9fe573d';
const parcel=o=>o?.parcel??o;
const replace=(s,anchor,out)=>{
 const at=s.indexOf(anchor);
 if(at<0||at!==s.lastIndexOf(anchor))throw Error('native 04 anchor changed: '+anchor);
 return s.slice(0,at)+out+s.slice(at+anchor.length);
};

function forkController(controller) {
 const live=controller.world, local=new Map();
 const memo={
  has:k=>local.has(k)||live.pathMemo.has(k),get:k=>local.has(k)?local.get(k):live.pathMemo.get(k),
  set:(k,v)=>local.set(k,v),delete:k=>local.delete(k),keys:()=>local.keys(),get size(){return local.size;}
 };
 const world=Object.assign(Object.create(live),{pathMemo:memo,footprintKeys:new WeakMap(),coordinationPathExclusions:null});
 // Only simulated continuation forecast can extend beyond the stock forecast
 // already unfolded. Native per-action horizon and first prefix are unchanged.
 return Object.assign(Object.create(controller),{world,lookaheadS:Infinity,nextTripKey:0,
  tripKeys:new WeakMap(),metrics:{...controller.metrics,jointTreeLimit:0}});
}

function ownOrderOut(path,order){
 const p=parcel(order);
 return Boolean(path.steps.some(step=>step.action.trip?.events.some(e=>
  e.done?.kind==='delivery'&&parcel(e.done.order)===p&&e.done.order.leg!==1&&e.done.port===p.deliveryPortId)));
}

function armTask({controller,seed,subject,takeFirst,deadlineMs,guard,count,initialAction=null,rejectPartial=null}){
 const {agent,alpha,beta,target}=subject;
 const base=seed.paths.find(p=>p.agent===agent);
 if(!base)return null;
 const path=takeFirst?base:{...base,steps:[],state:agent.state,readyAtS:base.initialReadyAtS};
 const initial=initialAction?{path:{...path,state:initialAction.state,
   readyAtS:path.readyAtS+initialAction.durationS,steps:[{action:initialAction,priorState:path.state,
   startS:path.readyAtS,endS:path.readyAtS+initialAction.durationS}]}}:null;
 const fresh=initial?{path}:null;
 let freshHeld=!!fresh, carryTurns=0, parked=null, freshTried=false, resumed=false;
 const queue=initial?[initial]:[{path}];
 const startFresh=(reason)=>{
  if(!freshHeld)return false;
  freshHeld=false;
  if(reason==='probe-limit'){
   const i=queue.findIndex(n=>n.path!==initial.path&&n.path.steps.length<=8&&
      ownOrderOut(n.path,alpha)&&!ownOrderOut(n.path,beta)&&n.path.state.remaining.length===1);
   if(i>=0){parked={path:queue.splice(i,1)[0].path};count('carry-parked');}
  }
  queue.unshift(fresh);count('carry-fresh-'+reason);
  return true;
 };
 const deferFresh=()=>freshHeld;
 const initialService=initialAction?.trip.events.find(e=>e.done?.kind==='delivery'&&e.done?.order===alpha);
 let alphaServiceAt=initialService?path.readyAtS+initialService.t1:Infinity;
 function advance(within){
  if(!within())return {done:!queue.length&&!freshHeld};
  const head=queue[0]?.path;
  if(freshHeld&&head&&ownOrderOut(head,alpha)&&ownOrderOut(head,beta)&&!head.state.remaining.length){
   queue.shift();return {candidate:head}; // read completed result; no additional search
  }
  if(freshHeld&&(!queue.length||carryTurns>=1))startFresh(queue.length?'probe-limit':'exhausted');
  if(parked&&freshTried&&!resumed){
   const freshHasResult=queue.some(n=>ownOrderOut(n.path,alpha)&&ownOrderOut(n.path,beta));
   const freshAlsoNear=queue.some(n=>ownOrderOut(n.path,alpha)&&n.path.state.remaining.length===1);
   if(!freshHasResult&&!freshAlsoNear){
    const old=parked;parked=null;resumed=true;queue.unshift(old);count('carry-unparked');
   }
  }
  if(!queue.length)return {done:true};
  if(freshHeld){carryTurns++;count('carry-priority-turn');}
  if(queue[0]===fresh){freshTried=true;count('carry-fresh-turn');}
  const node=queue.shift(), {path}=node;
  const {state,readyAtS}=path;
  // For a complete path, leave search open for further legal alternatives;
  // no fixed "one candidate" admission rule.
  if(ownOrderOut(path,alpha)&&ownOrderOut(path,beta)&&!state.remaining.length)return {candidate:path};
  if(!takeFirst&&rejectPartial?.(path)===true){
   count('partial-out-bound-cannot-win');
   return {done:!queue.length&&!freshHeld&&!parked};
  }
  const goal=takeFirst||ownOrderOut(path,alpha)?undefined:target;
  if(!node.it){
   node.it=controller.candidates(agent,state,readyAtS,deadlineMs,[],{target:goal});
  }
  const next=guard(within,()=>node.it.next());
  if(!next.completed){count('substep-cutoff');queue.length=0;return {done:true};}
  if(next.value.done)return {};
  const action=next.value.value;
  const earlyA=action.trip?.events.find(e=>e.done?.kind==='delivery'&&e.done?.order===alpha);
  if(earlyA)alphaServiceAt=Math.min(alphaServiceAt,readyAtS+earlyA.t1);
  const endS=readyAtS+action.durationS;
  if(action.trip?.valid===true&&Number.isFinite(endS)&&endS>readyAtS)
   queue.push({path:{...path,state:action.state,readyAtS:endS,
     steps:[...path.steps,{action,priorState:state,startS:readyAtS,endS}]}});
  queue.push(node); // allow the native generator to yield more than its first branch
  return {};
 }
 return {advance,startFresh,deferFresh,serviceReady:()=>Number.isFinite(alphaServiceAt),alphaOutAt:()=>alphaServiceAt};
}

function verifyComplete({controller,subjects,seed,stockPath,altPath,within,deadlineMs,finalDueFor,compareAbovePickup,guard}){
 const {alpha,beta,agent,target}=subjects;
 const M=globalThis.WarehouseMotion, world=controller.world, now=world.time;
 const pathsFor=p=>seed.paths.map(path=>path.agent===agent?p:path);
 const paths1=pathsFor(stockPath),paths2=pathsFor(altPath);
 const endS=Math.max(seed.endS,...[...paths1,...paths2].map(p=>p.readyAtS));
 const release=new Set(seed.paths.filter(p=>!p.agent.locked).flatMap(p=>p.agent.vehicle.hold));
 const byId=new Map(seed.paths.map(p=>[p.id,p.agent]));
 const proof=openNativeRound({nowS:now,endS,versionKey:seed.versionKey,searchDeadlineMs:deadlineMs,
  nowMs:()=>globalThis.WarehouseBudgetClock.budgetNow(),sameSnapshot:within,agents:[...byId.values()],alpha,beta,finalDueFor,
  pickupLimitS:globalThis.WarehouseData.pickupLimitS,
  nativeWaitingCustody:({agent:g,order})=>
   g.orders.includes(order)&&g.dispatchEdit?.order===order&&
   world.scenario.coordinationOnlineDispatch===true&&
   globalThis.WarehouseCoordinationDispatch.valid(world,g.vehicle,g.orders,g.dispatchEdit)});
 const stock={...seed,endS,paths:paths1},alt={...seed,endS,paths:paths2};
 for(const [arm,plan] of [['stock',stock],['alternative',alt]]){
  // Native travel energy and reserve bound, not a substitute for an actual
  // unmodeled charge schedule. If unresolved this comparison stays unknown.
  for(const p of plan.paths){
   if(p.agent.locked)continue;
   let energy=p.agent.vehicle.energy;
   for(const s of p.steps){
    const action=s.action;
    if(!within())return {reason:'pair-deadline-or-snapshot-changed'};
    if(action.trip)energy-=world.predictEnergy(action.trip);
   }
   if(!Number.isFinite(energy)||energy<10)return {reason:'downstream-energy-proof-unknown',arm};
  }
 }

 const first=altPath.steps.find(s=>s.action.trip);
 if(!first)return {reason:'no-candidate-first-step'};
 // Evidence associates the first travel prefix with the forced A target. The
 // final OUT service chronology is independently checked inside openNativeRound.
 proof.observeRootOptions({agent,state:agent.state,timeS:now,target,options:[first.action]});
 for(const plan of [stock,alt]){
  const accepted=guard(within,()=>controller[METHOD](plan,{world,now,byId,released:release,still:within}));
  if(!accepted.completed)return {reason:'pair-deadline-or-snapshot-changed'};
  if(!accepted.value)return {reason:'native-group-reservation-conflict'};
  proof.observeNativeValidation(plan,true);
 }
 const evidence=proof.compare({result:stock,compareAbovePickup});
 if(evidence.reason!=='complete-native-forecast-pair')return {reason:evidence.reason,evidence};
 const charged=new Set();
 for(const plan of [stock,alt])for(const path of plan.paths){
  if(!within())return {reason:'pair-deadline-or-snapshot-changed',evidence};
  const g=path.agent, s=controller.firstStep(path);
  if(!s||g.locked||charged.has(s.action.trip))continue;
  const prepared=guard(within,()=>controller.world.prepareDeliveryPrefix(g.vehicle,s.action.trip,s.action.trip.events.length,g.orders,{
   horizonS:controller.horizonS,deadlineMs,exactStart:s.startS,joint:true,dispatchEdit:g.dispatchEdit
  }));
  if(!prepared.completed)return {reason:'pair-deadline-or-snapshot-changed',evidence};
  if(!prepared.value)return {reason:'native-first-prefix-prepare-or-charge-rejected',evidence};
  charged.add(s.action.trip);
 }
 return {reason:'active-same-car-pair-native-verified',evidence,
  cost:evidence.alternatives?.filter(row=>row.reason==='complete-native-forecast-pair').map(row=>finalOutCost(row.rows)),activeAlternative:alt};
}

function bind(controller,{finalDueFor,compareRemainingAbovePickup,onReceipt=()=>{}}={}){
 const compareAbovePickup=beforePickup(compareRemainingAbovePickup);
 if(typeof finalDueFor!=='function'||controller[KEY])throw TypeError('04 observer options');
 const M=globalThis.WarehouseMotion, counts=Object.create(null);
 if(typeof M.review04WithDeadline!=='function')throw Error('04 observer requires isolated native cooperative motion overlay');
 const count=k=>counts[k]=(counts[k]??0)+1;
 const hash=x=>createHash('sha256').update(JSON.stringify(x,(_,v)=>v===Infinity?'Infinity':v)).digest('hex');
 const once=new WeakSet();
 const adapter=Recovery.make({M,controller,fork:forkController,count});
 
 const snapshot=(world,agents,within=()=>true)=>{
  const calendar=compactCalendar(world.bookings.cells,within);
  if(!calendar||!within())return null;
  const pending=[...world.pending].map(([id,q])=>[id,q.map(o=>[o.id,o.status,o.carrier])]);
  return hash([world.time,world.fault?.phase,calendar,pending,agents.map(a=>{
   const v=a.vehicle;
   return [a.id,v.at,v.heading,v.energy,v.phase,v.cargo.map(o=>o.id),v.prefixOrders?.map(o=>o.id),v.plan?.start,v.plan?.until,
    a.orders.map(o=>[o.id,o.status,o.carrier,o.firstPickupStartS,(o.parcel??o).firstPickupStartS,o.deliveredAtS])];
  })]);
 };
 const bookingsProof=p=>hash([p.start,p.pathEntries,p.parking]);
 const actionProof=s=>hash([s.startS,s.action.trip.events.map(e=>[e.t0,e.t1,e.from,e.to,e.fromHeading,e.heading,
  e.done?.kind,e.done?.order?.id,e.done?.port])]);
 const decline=(x,reason)=>{count(reason);onReceipt({reason,timeS:x.nowS,vehicle:x.id,publication:'none'});};
 const binding={
 afterCommit:args=>adapter.afterCommit(args),
 prepare(x,{result,deadlineMs,byId,released}){
  const w=controller.world;
  if(!x||once.has(x))return null;
  once.add(x);
  const current=()=>w.time===x.nowS&&w.bookings===x.books&&x.stockResult===result&&
   x.agents.every(a=>w.byId.get(a.id)===a.vehicle)&&reservedNoPickup(x.subject.agent,x.subject.beta)&&snapshot(w,x.agents,()=>globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs)===x.snapshot;
  const still=()=>globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs&&current()&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs;
  if(!still()){decline(x,'active-fresh-native-round-unavailable');return null;}
  const stockPath=result.paths.find(p=>p.id===x.id), altPath=x.alt.paths.find(p=>p.id===x.id);
  const a=controller.firstStep(stockPath),b=controller.firstStep(altPath);
  if(!a||!b||actionProof(a)===actionProof(b)){decline(x,'active-no-distinct-executable-prefix');return null;}
  const shallow=()=>w.time===x.nowS&&w.bookings===x.books&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs;
  const accepted=M.review04WithDeadline(shallow,()=>controller[METHOD](x.alt,{world:w,now:x.nowS,byId,released,still:shallow}));
  if(!accepted.completed||!accepted.value||!still()){decline(x,'active-native-group-revalidation-rejected');return null;}
  const prepared=[];
  for(const p of x.alt.paths){
   const agent=byId.get(p.id), step=controller.firstStep(p);
   if(!step)continue;
   if(!agent||agent!==p.agent||agent.locked||!shallow()){decline(x,'active-group-member-unavailable');return null;}
   const trip=step.action.trip;
   const staged=M.review04WithDeadline(shallow,()=>w.prepareDeliveryPrefix(agent.vehicle,trip,trip.events.length,agent.orders,{
    exactStart:step.startS,joint:true,horizonS:controller.horizonS,deadlineMs,dispatchEdit:agent.dispatchEdit
   }));
   if(!staged.completed||!staged.value){decline(x,'active-required-prefix-or-charge-rejected');return null;}
   prepared.push({agent,prepared:staged.value,action:step.action});
  }
  if(!prepared.some(g=>g.agent.id===x.id)||!still()){decline(x,'active-required-group-not-fully-prepared');return null;}
  const before=actionProof(a), after=actionProof(b), plannedBooking=bookingsProof(prepared.find(g=>g.agent.id===x.id).prepared.booking);
  const stockBooking=bookingsProof({start:a.startS,pathEntries:w.tripEntries(a.action.trip),parking:w.tripParking(a.action.trip)});
  if(plannedBooking===stockBooking){decline(x,'active-booking-not-changed');return null;}
  return {x,still,result:{...x.alt,stats:result.stats},prepared,before,after,stockBooking,plannedBooking};
 },
 declined:decline,
 published(trial,committed){
  const {x,before,after,stockBooking,plannedBooking}=trial;
  if(committed.length!==trial.prepared.length||committed.some((r,i)=>r!==trial.prepared[i]))
    throw Error('active 04 native writer violated all-or-none');
  const chosen=committed.find(r=>r.agent.id===x.id);
  const plan=chosen?.agent.vehicle.plan;
  if(!plan||plan.trip!==chosen.prepared.prefix||plan.start!==chosen.prepared.booking.start||
    actionProof({startS:plan.start,action:{trip:plan.trip}})!==after||
    bookingsProof(chosen.prepared.booking)!==plannedBooking)
    throw Error('active 04 selected prefix was not genuinely installed');
  count('active-native-same-car-submitted');
  onReceipt({reason:'active-native-same-car-submitted',timeS:x.nowS,vehicle:x.id,
   publication:'native-strict-all-or-none',required:trial.prepared.map(r=>r.agent.id),
   committed:committed.map(r=>r.agent.id),before,after,stockBooking,plannedBooking,
   evidence:x.row,cost:x.cost,affected:x.row.rows.map(o=>o.id)});
 },
 open({controller:who,agents,nowS,versionKey,searchDeadline,sameSnapshot}){
  if(who!==controller)return;
  const subjects=agents.map(agent=>({...intent({controller,agent,state:agent.state,timeS:nowS}),agent})).filter(s=>s.target&&reservedNoPickup(s.agent,s.beta)).slice(0,1);
  if(!subjects.length)return;
  count('native-target-round');
  const books=controller.world.bookings;let observed;
  const scratch=forkController(controller), scratchContexts={};
  const guard=(within,work)=>M.review04WithDeadline(within,work,scratchContexts);
  const pending=[], pairs=[];
  let stop=null,protectedPath=null;
  const refusedNativePaths=new WeakSet();
  const scopeRef=agents.map(agent=>{
   const time=Math.max(agent.readyAtS??nowS,nowS);
   return {agent,id:agent.id,steps:[],initialState:agent.state,state:agent.state,readyAtS:time,initialReadyAtS:time};
  });
  for(const s of subjects){
   const pair={s,out:[[],[]],compared:[],stockBest:null};
   pair.carry=adapter.readCarry(s,nowS);
   pair.rejectPartial=path=>pair.outBound?.(path)===true;
   const alt=armTask({controller:scratch,seed:{paths:scopeRef},subject:s,takeFirst:false,rejectPartial:pair.rejectPartial,
    deadlineMs:searchDeadline,guard,count});
   if(!alt)continue;
   pending.push({task:alt,pair,arm:1});pairs.push(pair);
   count('both-lanes-admitted-on-same-round');
  }
  return {advance({stockBest,now,deadlineMs}){
   const beforeNative=()=>sameSnapshot()===true&&now()<searchDeadline;
   if(deadlineMs!==searchDeadline||!beforeNative()||stockBest?.versionKey!==versionKey)return;
   const pair=pairs[0];if(!pair)return;
   const nativePath=stockBest.paths.find(p=>p.agent===pair.s.agent&&controller.firstStep(p));
   if(!nativePath)return;
   if(stop===null)stop=adapter.optimizationStop(searchDeadline,now());
   const within=()=>beforeNative()&&now()<stop&&globalThis.WarehouseBudgetClock.budgetNow()<stop;
   if(!within()||refusedNativePaths.has(nativePath))return;
   if(nativePath!==protectedPath){
    const step=controller.firstStep(nativePath), g=pair.s.agent;
    const prepared=guard(within,()=>controller.world.prepareDeliveryPrefix(g.vehicle,step.action.trip,
      step.action.trip.events.length,g.orders,{exactStart:step.startS,joint:true,horizonS:controller.horizonS,deadlineMs:stop}));
    if(!prepared.completed||!prepared.value||!within()){refusedNativePaths.add(nativePath);count('original-not-prepared-within-optional-budget');return;}
    if(observed===undefined)observed=snapshot(controller.world,agents,within);
    if(!observed||!within()){refusedNativePaths.add(nativePath);count('observation-cutoff');return;}
    protectedPath=nativePath;count('original-prepare-witness-before-optimization');
   }
   if(pair.outBoundPath!==nativePath){
    pair.outBoundPath=nativePath;
    try{pair.outBound=LateBound.prepare(pair.s,nativePath,finalDueFor);}
    catch{pair.outBound=null;count('partial-out-bound-unavailable');}
   }
   if(pair.carry){
    const action=adapter.seed(pair.carry,pair.s,scratch,nowS,within);
    pair.carry=null;
    if(action){
     const step=controller.firstStep(nativePath);
     if(Math.abs(step.startS-nowS)<=M.EPS&&adapter.commonStep(step.action.trip.events,action.trip.events)){
      count('known-common-native-step-no-compete');pending.length=0;pair.common=true;return;
     }
     const alt=armTask({controller:scratch,seed:{paths:scopeRef},subject:pair.s,takeFirst:false,
        deadlineMs:stop,guard,count,initialAction:action,rejectPartial:pair.rejectPartial});
     const leg=pending.find(l=>l.arm===1);
     if(leg&&alt){leg.task=alt;pair.reused=true;}
    }
   }
   if(pair.common||!within())return;
   const releaseUnqualifiedCarry=proof=>{
    const leg=pending.find(l=>l.arm===1&&l.pair===pair);
    if(!leg?.task.deferFresh())return;
    const better=proof.reason==='active-same-car-pair-native-verified'&&
      proof.evidence?.alternatives?.some(r=>r.reason==='complete-native-forecast-pair'&&r.preference==='alternative');
    if(better){count('carry-qualified-without-fresh');return;}
    if(within()&&leg.task.startFresh('not-qualified')){
     pair.out[1]=[];pair.comparisonSeed=undefined;pair.deepArm=1;
    }
   };
   try{
    for(const pair of pairs){
     if(pair.stockBest?.paths===stockBest?.paths||stockBest?.versionKey!==versionKey)continue;
     const base=stockBest.paths.find(p=>p.agent===pair.s.agent&&controller.firstStep(p));
     if(!base)continue;
     const task=armTask({controller:scratch,seed:stockBest,subject:pair.s,takeFirst:true,
      deadlineMs,guard,count});
     if(!task)continue;
     pair.stockBest=stockBest;
     pair.out[0]=ownOrderOut(base,pair.s.alpha)&&ownOrderOut(base,pair.s.beta)&&!base.state.remaining.length?[base]:[];
     if(pair.out[0].length)count('stock-complete-from-native-incumbent');
     for(let i=pending.length-1;i>=0;i--)if(pending[i].arm===0&&pending[i].pair===pair)pending.splice(i,1);
     if(!pair.out[0].length)pending.push({task,pair,arm:0});
     count('stock-lane-seeded-from-verified-native-prefix');
    }
    if(pair.out[0].length&&pair.out[1].length&&pair.comparisonSeed!==pair.stockBest.paths){
     const proof=verifyComplete({controller:scratch,subjects:pair.s,seed:pair.stockBest,stockPath:pair.out[0][0],altPath:pair.out[1][0],
       within,deadlineMs:stop,finalDueFor,compareAbovePickup,guard});
     count(proof.reason);pair.compared.push({proof,stockSeedPaths:pair.stockBest.paths});
     pair.comparisonSeed=pair.stockBest.paths;
     releaseUnqualifiedCarry(proof);
    }
    if(!within())return;
    const stockIndex=pending.findIndex(l=>l.arm===0),altIndex=pending.findIndex(l=>l.arm===1);
    let index=-1;
    if(pair.out[0].length&&pair.out[1].length)return;
    if(pair.out[0].length)index=altIndex;
    else if(pair.out[1].length)index=stockIndex;
    else if(!pair.altStarted&&altIndex>=0)index=altIndex; // one cheap probe, not round-robin
    else{
     if(pair.deepArm===undefined){
      const service=pending[altIndex]?.task.serviceReady();
      const existingOut=ownOrderOut(nativePath,pair.s.alpha)||ownOrderOut(nativePath,pair.s.beta);
      const usefulWait=Recovery.usefulWait(controller.world,pair.s,nativePath,pending[altIndex]?.task.alphaOutAt(),M);
      if(usefulWait)count('known-pickup-wait-usable-by-alternate');
      pair.deepArm=service&&(!existingOut||usefulWait)?1:0;
      count(pair.deepArm?'optimize-alt-focus':'optimize-stock-focus');
     }
     index=pair.deepArm===1?altIndex:stockIndex;
    }
    const leg=index>=0?pending.splice(index,1)[0]:null;
    if(!leg)return;
    if(leg.arm===1&&!leg.pair.altStarted){
     if(!leg.pair.stockBest||
        !ownOrderOut(leg.pair.stockBest.paths.find(p=>p.agent===leg.pair.s.agent),leg.pair.s.beta)||
        !ownOrderOut(leg.pair.stockBest.paths.find(p=>p.agent===leg.pair.s.agent),leg.pair.s.alpha))
      count('alternate-started-before-stock-complete-out');
     if(!leg.pair.stockBest)count('alternate-started-before-stock-prefix');
     leg.pair.altStarted=true;
    }
    count(leg.arm===0?'stock-continuation-turn':'alt-continuation-turn');
    const next=leg.task.advance(within);
    if(!next.done)pending.push(leg);
    if(!next.candidate||!within())return;
    count(leg.arm===0?'stock-complete-forecast':'alt-complete-forecast');

    pair.out[leg.arm].push(next.candidate);
    for(const other of pair.out[1-leg.arm]){
     if(!within())return;
     const [stockPath,altPath]=leg.arm===0?[next.candidate,other]:[other,next.candidate];
     const proof=verifyComplete({controller:scratch,subjects:pair.s,seed:pair.stockBest,stockPath,altPath,within,deadlineMs,
       finalDueFor,compareAbovePickup,guard});
     count(proof.reason);
     pair.compared.push({proof,stockSeedPaths:pair.stockBest.paths});
     pair.comparisonSeed=pair.stockBest.paths;
     releaseUnqualifiedCarry(proof);
    }
   }catch(error){
    // Never leak a failed detached probe into the stock run.
    count('observer-internal-error');
    onReceipt({reason:'observer-internal-error',message:String(error)});
    pending.length=0;
   }
  },finish(result){
   const proofs=[];
   let candidate;
   for(const pair of pairs)for(const {proof,stockSeedPaths} of pair.compared){
    const {activeAlternative,...log}=proof;
    const final=stockSeedPaths===result?.paths;
    proofs.push({...log,seedIsFinalNativeResult:final});
    if(candidate||!final||!activeAlternative||proof.reason!=='active-same-car-pair-native-verified')continue;
    const row=proof.evidence.alternatives.find(r=>r.reason==='complete-native-forecast-pair'&&r.preference==='alternative');
    if(row)candidate={id:pair.s.agent.id,nowS,books,agents,subject:pair.s,snapshot:observed,stockResult:result,alt:activeAlternative,
     row,cost:finalOutCost(row.rows)};
   }
   const observedRelease=pairs.map(p=>({vehicle:p.s.agent.id,original:Recovery.releaseForecast(p.out[0][0]),
     alternate:Recovery.releaseForecast(p.out[1][0])})); // observation, never scoring
   onReceipt({reason:'same-budget-active-probe',proofs,chosen:!!candidate,observedRelease,
    originalCutoffReached:globalThis.WarehouseBudgetClock.budgetNow()>=searchDeadline,
    originalSearchReportedTimeout:result?.stats?.timedOut===true,
    scope:'late-recovery-same-car-only',publication:'none'});
   pending.length=0;
   return candidate;
  }};
 }};
 Object.defineProperty(controller,KEY,{value:binding,configurable:true});
 return Object.freeze({view:()=>({...counts}),unbind:()=>{if(controller[KEY]===binding)delete controller[KEY];}});
}
module.exports=Object.freeze({bind});

},
(module,load)=>{'use strict';
// A carry is only relative native geometry, never an accepted plan, reservation or ETA.
const finite=Number.isFinite;
function eligible(world,v){
 const p=v?.plan, orders=v?.prefixOrders;
 if(!p?.deliveryPrefix||!p.trip?.valid||!finite(p.until)||!finite(p.start)
   ||!(p.start<world.time&&world.time<p.until)||orders?.length!==2||v.cargo?.length!==1)return null;
 const a=v.cargo[0], b=orders.find(o=>o!==a);
 if(!orders.includes(a)||a.status!=='onboard'||a.carrier!==v.id||a.leg===1||
    b?.status!=='reserved'||b.carrier!==v.id||b.firstPickupStartS!=null||
    (b.parcel??b).firstPickupStartS!=null||!world.portMap.has(a.deliveryPortId)||
    a.deliveryPortId!==(a.parcel??a).deliveryPortId)return null;
 if(world.scenario?.fault?.robotId===v.id&&world.fault?.phase!=='done')return null;
 if(!Number.isInteger(p.index)||!Array.isArray(p.trip.events)||p.index>=p.trip.events.length) return null;
 const tail=p.trip.events.slice(p.index);
 if(tail.some(e=>e.done||e.car)||!p.trip.point||!finite(v.energy))return null;
 const energy=v.energy-world.predictEnergy({events:tail});
 if(!finite(energy)||energy<10)return null;
 return {v,p,a,b,energy,at:p.trip.point,heading:p.trip.heading,until:p.until,version:world.fault?.phase??'normal'};
}
function samePose(M,x,y){return x&&y&&M.same(x.at,y.at)&&x.heading===y.heading;}
function tripMatches(t,f,m){return t.valid&&t.events.length&&samePose(m,{at:t.events[0].from,heading:t.events[0].fromHeading},f);}
// This is only an expiry-path receipt check; seed() always performs native action
// reconstruction and the full current calendar overlap check.
function boundedProduced(act,f,M){
 const t=act?.trip, rows=t?.events;
 if(!Array.isArray(rows)||rows.length===0||rows.length>96||!rows[0]||!tripMatches(t,f,M)||
    !Array.isArray(act.entries)||!Array.isArray(act.parking)||
    !finite(t.seconds)||t.seconds<=0||!t.point||typeof t.heading!=='string')return false;
 return rows.every(e=>e&&!e.car&&finite(e.t0)&&finite(e.t1)&&e.t1>e.t0&&
   (!e.done||(e.done.kind==='delivery'&&e.done.order===f.a&&e.done.port===f.a.deliveryPortId)));
}
function commonStep(M,a,b){
 if(!a||!b||a.length!==b.length||!a.length)return false;
 return a.every((x,i)=>{const y=b[i];return !x.done&&!y.done&&x.state===y.state&&M.same(x.from,y.from)&&M.same(x.to,y.to)&&
  x.fromHeading===y.fromHeading&&x.heading===y.heading&&Math.abs(x.t0-y.t0)<=M.EPS&&Math.abs(x.t1-y.t1)<=M.EPS&&
  JSON.stringify(x.resources??[])===JSON.stringify(y.resources??[]);});
}
function make({M,controller,fork,maxPrefetchMs=1.5,maxOptimizeMs=5,count=()=>{}}){
 // At most two cross-boundary Trip fragments globally, not a route history.
 const carries=new Map(), attempted=new WeakSet(); let cursor=0;
 function sweep(w){
  for(const [v,f] of carries)if(w.time>f.until+1.5+M.EPS||
    (w.fault?.phase??'normal')!==f.version||(v.plan&&v.plan!==f.p)||
    f.a.status!=='onboard'||f.a.carrier!==v.id||f.b.status!=='reserved'||f.b.carrier!==v.id||
    f.b.firstPickupStartS!=null||(f.b.parcel??f.b).firstPickupStartS!=null||
    !v.cargo.includes(f.a)||!v.prefixOrders?.includes(f.b)){
   carries.delete(v);count('carry-expired-or-invalid');
  }
 }
 const bounds=(now,deadline,cap)=>Math.min(deadline,now+cap);
 // Called after a real native commit, not in updateVehicle/pickup or a new loop.
 function afterCommit({committed,deadlineMs}){
  sweep(controller.world); // existing scheduler checkpoint, even with no accepted plan
  if(!committed?.length||!finite(deadlineMs)||!controller.holds)return;
  const w=controller.world, now=globalThis.WarehouseBudgetClock.budgetNow(), stop=bounds(now,deadlineMs,maxPrefetchMs);
  const books=w.bookings, frameTime=w.time, version=w.fault?.phase??'normal';
  const within=()=>globalThis.WarehouseBudgetClock.budgetNow()<stop&&controller.world===w&&w.time===frameTime&&w.bookings===books&&(w.fault?.phase??'normal')===version;
  if(stop-now<.4||!within())return;
  for(let n=0;n<Math.min(w.robots.length,8)&&within();n++){
   const f=eligible(w,w.robots[cursor++%w.robots.length]);
   if(!f||attempted.has(f.p))continue;
   attempted.add(f.p);count('in-motion-attempt');
   try{
    const {id}=f.v, {index,trip}=f.p, ownerMap=w.byId;
    const sameAttempt=()=>controller.world===w&&w.time===frameTime&&w.bookings===books&&
      (w.fault?.phase??'normal')===version&&w.byId===ownerMap&&
      (!ownerMap||ownerMap.get(id)===f.v)&&f.v.id===id&&f.v.plan===f.p&&f.p.index===index&&f.p.trip===trip&&
      f.p.until===f.until&&f.p.trip.point===f.at&&f.p.trip.heading===f.heading&&
      f.v.prefixOrders?.length===2&&f.v.prefixOrders.includes(f.a)&&f.v.prefixOrders.includes(f.b)&&
      f.v.cargo?.length===1&&f.v.cargo[0]===f.a&&f.a.status==='onboard'&&f.a.carrier===id&&
      f.b.status==='reserved'&&f.b.carrier===id&&f.b.firstPickupStartS==null&&(f.b.parcel??f.b).firstPickupStartS==null;
    const scratch=fork(controller);
    // The detached state has the projected end pose and non-service cargo
    // roster; no advance(), charge, bookings write or early commit.
    const v={...f.v,at:f.at,heading:f.heading,plan:null,phase:'awaitingPrefix',energy:f.energy};
    scratch.world.time=f.until;
    const g=scratch.agent(v,[f.a,f.b],100);
    const port=w.portMap.get(f.a.deliveryPortId), target={order:f.a,port,pickup:false,approach:M.portApproach(port)};
    const work=M.review04WithDeadline(within,()=>scratch.candidates(g,g.state,f.until,stop,[],{target}).next(),{},
      {retainPostReturn:true});
    const late=!work.completed&&Object.hasOwn(work,'postReturnValue');
    const act=late?work.postReturnValue?.value:work.value?.value;
    if(late){
     // Never read the calendar or generate work after expiry. A literal
     // returned fragment is the only possible carry; it is not approved.
     if(!(globalThis.WarehouseBudgetClock.budgetNow()>=stop)||!sameAttempt()){
      count('in-motion-late-state-changed');return;
     }
     if(work.postReturnValue?.done!==false||!boundedProduced(act,f,M)){
      count('in-motion-late-fragment-invalid');return;
     }
    }else{
     if(!work.completed||!within()||!act?.trip||!tripMatches(act.trip,f,M)){
      count(work.completed?'in-motion-no-fragment':'in-motion-cutoff');return;
     }
     if(act.trip.events.some(e=>e.done&&(e.done.kind!=='delivery'||e.done.order!==f.a)))return;
     if(books.overlappingOwners([...act.entries,...act.parking],f.until,f.v.id).size||!within()){
      count('in-motion-current-booking-conflict');return;
     }
    }
    carries.delete(f.v);
    if(carries.size>=2){carries.delete(carries.keys().next().value);count('carry-capacity-eviction');}
    carries.set(f.v,{...f,trip:act.trip,id:act.id,kind:act.kind,progress:act.progress});
    count('in-motion-fragment-stored');
    if(late)count('in-motion-fragment-stored-post-return-expiry');
   }catch{count('in-motion-detached-error');}
   return; // One prefetch unit per existing native round.
  }
 }
 function readCarry(s,nowS){
  const w=controller.world,v=s.agent.vehicle;
  sweep(w);const f=carries.get(v);
  if(!f)return null;
  carries.delete(v); // no stale retries/blacklist
  if(f.a!==s.alpha||f.b!==s.beta||v.plan||(w.fault?.phase??'normal')!==f.version||
     nowS<f.until-M.EPS||nowS>f.until+1.5+M.EPS||!samePose(M,f,s.agent.state)){
   count('fragment-anchor-stale');return null;
  }
  return f;
 }
 function seed(f,s,scratch,at,within){
  if(!f||!within())return null;
  try{
   const a=scratch.action(s.agent,s.agent.state,f.trip,f.id,f.kind,f.progress);
   if(!a||scratch.world.bookings.overlappingOwners([...a.entries,...a.parking],at,s.agent.id).size||!within()){
    count('fragment-live-bookings-reject');return null;
   }
   count('fragment-rebound-at-legal-boundary');
   return a;
  }catch{count('fragment-rebind-error');return null;}
 }
 function optimizationStop(nativeDeadline,now){
  return bounds(now,nativeDeadline,Math.min(maxOptimizeMs,Math.max(0,(nativeDeadline-now)*.12)));
 }
 return {afterCommit,readCarry,seed,optimizationStop,commonStep:(a,b)=>commonStep(M,a,b)};
}

// A positive only when already-produced stock steps explicitly wait at B's
// approach and a current port row covers that wait. No route or new quote.
function usefulWait(w,s,path,alphaOutAt,M){
 if(!finite(alphaOutAt))return false;
 const port=w.portMap.get(s.beta.pickupPortId);
 if(!port||port.id===s.target.port.id)return false;
 const approach=M.portApproach(port);
 const wait=path.steps.find(step=>step.action.kind==='wait'&&finite(step.startS)&&finite(step.endS)&&
   M.same(step.priorState?.at??step.action.state?.at,approach)&&alphaOutAt>step.startS&&alphaOutAt<=step.endS);
 if(!wait)return false;
 return (w.bookings.cells.get('@'+port.id)??[]).some(row=>row.owner!==s.agent.id&&row.t0<=wait.startS&&row.t1>=wait.endS);
}
function releaseForecast(p){return p&&p.steps.length&&finite(p.readyAtS)&&!p.state.remaining.length?p.readyAtS:null;}
module.exports={make,eligible,commonStep,usefulWait,releaseForecast};

},
(module,load)=>{'use strict';
// Every stamp is rebuilt from current native values, not memoized by the
// Reservation object; mutations of the same referenced entry are detected.
// The ordered cell->row incidence vector plus row contents expands losslessly
// back to the prior ordered snapshot. Alias-topology changes may conservatively
// force fresh validation even if the expanded values happen to match.
function compactCalendar(cells,within=()=>true){
 const index=new Map(),records=[],membership=[];
 for(const [key,rows] of cells){
  if(!within())return null;
  const ids=[];
  for(const r of rows){
   let i=index.get(r);
   if(i===undefined){i=records.length;index.set(r,i);records.push([r.owner,r.t0,r.t1,r.box,r.keys]);}
   ids.push(i);
  }
  membership.push([String(key),ids]);
 }
 return [membership,records];
}
function expandCalendar([cells,rows]){return cells.map(([k,ids])=>[k,ids.map(i=>rows[i])]);}
module.exports={compactCalendar,expandCalendar};

},
(module,load)=>{'use strict';
const {sameOutLatePoints:points}=load(4);
const EPS=1e-7, CLOCK_SLACK=1e-6;
const parcel=o=>o?.parcel??o;
function sameOrders(values,orders,exact=false){
 return Array.isArray(values)&&values.every(o=>orders.includes(o))&&
   (!exact||(values.length===2&&new Set(values).size===2));
}
// Bounded, read-only extraction from already produced paths. No route lookup.
function scan(path,orders){
 if(!Array.isArray(path?.steps)||path.steps.length>16||!Number.isFinite(path.initialReadyAtS)||
    !Number.isFinite(path.readyAtS)||!sameOrders(path.initialState?.remaining??path.agent?.state?.remaining,orders)||
    !sameOrders(path.state?.remaining,orders))return null;
 let last=path.initialReadyAtS, n=0;
 const out=new Map();
 for(const step of path.steps){
  const {action,startS,endS}=step;
  if(![startS,endS,action?.durationS].every(Number.isFinite)||action.durationS<=0||
     Math.abs(startS+action.durationS-endS)>CLOCK_SLACK||startS<last-EPS)return null;
  last=endS;
  if(!action.trip){if(action.kind!=='wait')return null;continue;}
  const trip=action.trip;
  if(trip.valid!==true||!Array.isArray(trip.events)||(n+=trip.events.length)>96)return null;
  for(const e of trip.events){
   if(e.done?.kind!=='delivery')continue;
   const o=e.done.order, i=orders.indexOf(o);
   if(i<0||o.leg===1||e.done.port!==o.deliveryPortId||out.has(o)||
      !Number.isFinite(e.t1)||e.t1<=0||e.t1>action.durationS+EPS)return null;
   out.set(o,startS+e.t1);
  }
 }
 if(Math.abs(path.readyAtS-last)>CLOCK_SLACK||
    orders.some(o=>out.has(o)===path.state.remaining.includes(o)))return null;
 return out;
}
function prepare(subject,stock,dueFor){
 const {agent,alpha,beta}=subject,orders=[alpha,beta];
 // Initial narrow scope: same-car, exactly two direct orders and a complete,
 // actual native incumbent path (enforced by caller, not an optional forecast).
 if(stock?.agent!==agent||alpha===beta||!sameOrders(agent.orders,orders,true)||
    !sameOrders(agent.state?.remaining,orders,true)||
    orders.some(o=>!o?.id||parcel(o)!==o||o.leg===1||o.leg===2||!o.deliveryPortId)||alpha.id===beta.id)return null;
 const original=scan(stock,orders);
 if(!original||original.size!==2)return null;
 const due=orders.map(o=>dueFor(o));
 if(due.some((x,i)=>!Number.isFinite(x)||!Number.isFinite(orders[i].releaseAtS)||x<orders[i].releaseAtS))return null;
 const late=(t,d)=>points(t>d+EPS?t-d:0);
 const stockPoints=orders.reduce((a,o,i)=>a+late(original.get(o),due[i]),0);
 return path=>{
  if(path?.agent!==agent||!path.steps?.length||!path.state?.remaining?.length)return false;
  const out=scan(path,orders);
  if(!out)return false;
  // For unfinished orders, pretend they can unload immediately after the
  // already-generated prefix. Ignore travel, service and waiting thereafter.
  const optimistic=orders.reduce((a,o,i)=>a+late(out.get(o)??(path.readyAtS-CLOCK_SLACK),due[i]),0);
  return Number.isFinite(optimistic)&&optimistic>stockPoints+EPS;
 };
}
module.exports={prepare};

},
(module,load)=>{'use strict';
const SAME_OUT_EPS=1e-7;
function sameOutLatePoints(late){
  return late+Math.max(0,late-10)+Math.max(0,late-15)+2*Math.max(0,late-60)+3*Math.max(0,late-120)
    +10*Math.min(1,Math.max(0,(late-2)/3));
}
function sameOutCompare(left,right){
  const lower=(a,b)=>Math.abs(a-b)<=SAME_OUT_EPS?0:a<b?-1:1;
  return lower(left.points,right.points)
    ||lower(left.worst,right.worst)
    ||lower(left.overdue,right.overdue)
    ||lower(right.minimumOnTimeMargin,left.minimumOnTimeMargin);
}
function chooseSameOut(deadlines,ends){
  if(!Array.isArray(deadlines)||!Array.isArray(ends)||deadlines.length!==ends.length
    ||deadlines.length<2||deadlines.length>3||[...deadlines,...ends].some(t=>!Number.isFinite(t))
    ||ends.some((t,i)=>i&&t<=ends[i-1]))return null;
  const initial=deadlines.map((_,i)=>i);
  const tardy=(seq)=>{const v=[];seq.forEach((x,i)=>{const d=ends[i]-deadlines[x];v[x]=d>SAME_OUT_EPS?d:0});return v};
  const prior=tardy(initial);
  const permute=xs=>xs.length<2?[xs]:xs.flatMap(x=>permute(xs.filter(y=>y!==x)).map(t=>[x,...t]));
  const metric=(seq,late)=>({points:late.reduce((s,d)=>s+sameOutLatePoints(d),0),worst:Math.max(...late),
    overdue:late.filter(d=>d>0).length,
    minimumOnTimeMargin:Math.min(...seq.map((x,i)=>Math.max(0,deadlines[x]-ends[i])))});
  let best=initial,bestMetric=metric(initial,prior);
  for(const seq of permute(initial)){
    if(seq.every((x,i)=>x===i))continue;
    const late=tardy(seq);
    if(late.some((d,i)=>d>0&&prior[i]===0)){
      const added=late.reduce((s,d,i)=>s+Math.max(0,d-prior[i]),0);
      const saved=late.reduce((s,d,i)=>s+Math.max(0,prior[i]-d),0);
      if(added>15+SAME_OUT_EPS||saved+SAME_OUT_EPS<(added<=10+SAME_OUT_EPS?5:8)*added)continue;
    }
    const m=metric(seq,late);
    if(sameOutCompare(m,bestMetric)<0){best=seq;bestMetric=m;}
  }
  return best===initial?null:best;
}
module.exports={chooseSameOut,sameOutLatePoints};

},
(module,load)=>{function reservedNoPickup(agent,beta){
 const v=agent?.vehicle;
 return Boolean(v&&beta&&v.phase==='awaitingPrefix'&&!agent.locked&&!v.plan&&!agent.dispatchEdit&&
  beta.status==='reserved'&&beta.carrier===v.id&&agent.state?.status.get(beta)==='reserved'&&
  v.prefixOrders?.includes(beta)&&!v.cargo.includes(beta)&&
  beta.firstPickupStartS==null&&(beta.parcel??beta).firstPickupStartS==null);
}
module.exports={reservedNoPickup};
},
(module,load)=>{const METHOD='review04NativeValidateForecast';
module.exports={METHOD};
},
(module,load)=>{'use strict';


const STOCK_SHA='e3fadea4cb24f131ae8f3c0b96fac0e0441cd24a65634e4f31d867e91582c388';
const ROOT_TAP='review04ObserveOriginalRootOptions';
const START=`  *candidates(agent,state,time,deadline,excluded){
    const {vehicle}=agent, world=this.world;
    const target=this.target(state,agent), horizon=Math.min(this.horizonS,this.world.time+this.lookaheadS-time);`;
const RANK=`    if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline)return;
    let ranked;`;
const COLLECT=`      this.metrics.candidatePrefixes+=candidates.length;
      return candidates;`;
const MISS=Symbol('native exact path not in same-context memo'), BUDGET=Symbol('native candidate deadline');

function once(source,from,to){
 const first=source.indexOf(from);
 if(first<0||source.indexOf(from,first+from.length)>=0)throw new Error('native overlay anchor unavailable');
 return source.slice(0,first)+to+source.slice(first+from.length);
}
function intent({controller,agent,state,timeS}){
 const world=controller?.world, vehicle=agent?.vehicle;
 if(!world||!vehicle||world.byId?.get(vehicle.id)!==vehicle||vehicle.plan||agent.locked||state!==agent.state||
    timeS!==world.time)return {reason:'not-current-native-boundary'};
 const original=controller.target(state,agent), beta=original?.order;
 if(original?.pickup!==true||!agent.orders.includes(beta))return {reason:'stock-not-beta-first'};
 const alpha=state.remaining.find(o=>state.status.get(o)==='onboard');
 if(!alpha||alpha.status!=='onboard'||alpha.carrier!==vehicle.id||!vehicle.cargo.includes(alpha))
  return {reason:'no-current-onboard-alpha'};
 const reserved=beta.status==='reserved'&&beta.carrier===vehicle.id&&vehicle.prefixOrders?.includes(beta);
 const pending=beta.status==='waiting'&&world.scenario.coordinationOnlineDispatch===true&&agent.dispatchEdit?.kind==='insert'&&
  agent.dispatchEdit.order===beta&&globalThis.WarehouseCoordinationDispatch?.valid(world,vehicle,agent.orders,agent.dispatchEdit)===true;
 if(!reserved&&!pending)return {reason:'stock-beta-custody-not-proved'};
 const port=world.portMap.get(alpha.deliveryPortId);
 // A hub deposit is not evidence of final OUT; only report the alternate
 // final-service seam for this question, not exclusion from stock dispatch.
 if(alpha.leg===1||!port||port.id!==(alpha.parcel??alpha).deliveryPortId)return {reason:'alpha-final-out-unavailable'};
 const target={order:alpha,port,pickup:false,approach:globalThis.WarehouseMotion.portApproach(port)};
 return {reason:'native-target-available',alpha,beta,original,target};
}

// Run ONLY against a scratch controller/fixture. Marker is not a real group
// check, booking promise, or charge witness. Cache-only is a measurement mode
// to expose cold work; neither mode is authorized as a formal engine gate.
// The caller gives the original limit from schedule.options; no second clock.
function probeServiceRoot({controller,agent,state,timeS,limitMs,excluded=[],sameSnapshot,
                           nativePathMemo=controller?.world.pathMemo,fixtureCold=false,evidenceRound}={}){
 const done=(reason,details={})=>({reason,publication:'none',nativePrepared:false,physicalOut:false,...details});
 if(!Number.isFinite(limitMs)||typeof sameSnapshot!=='function')return done('native-budget-or-fence-not-supplied');
 if(sameSnapshot()!==true)return done('snapshot-changed');
 if(globalThis.WarehouseBudgetClock.budgetNow()>=limitMs)return done('original-budget-exhausted');
 const root=intent({controller,agent,state,timeS});
 if(!root.target)return done(root.reason);
 const live=controller.world, metrics={memoHits:0,memoMisses:0};
 let miss;
 const localMemo=new Map();
 const memo={
  has(k){
   if(globalThis.WarehouseBudgetClock.budgetNow()>=limitMs||sameSnapshot()!==true)throw BUDGET;
   if(localMemo.has(k)||nativePathMemo?.has(k)){metrics.memoHits++;return true;}
   metrics.memoMisses++;miss=k;
   if(!fixtureCold)throw MISS;
   return false;
  },
  get(k){return localMemo.has(k)?localMemo.get(k):nativePathMemo?.get(k)},
  get size(){return localMemo.size},set:(...args)=>localMemo.set(...args),
  keys:()=>localMemo.keys(),delete:k=>localMemo.delete(k)
 };
 const world=Object.assign(Object.create(live),{pathMemo:memo,footprintKeys:new WeakMap()});
 const isolated=Object.assign(Object.create(controller),{world,tripKeys:new WeakMap(),nextTripKey:0});
 // Generate native Trip identity, but do not consume stock root-key counters
 // or make isolated keys look valid for native anchors or installation.
 isolated.metrics={...controller.metrics,jointTreeLimit:0};
 const found=[];
 let cutoff=null;
 try{
  for(const action of isolated.candidates(agent,state,timeS,limitMs,excluded,{target:root.target,serviceProofOnly:true})){
   if(globalThis.WarehouseBudgetClock.budgetNow()>=limitMs||sameSnapshot()!==true){cutoff='original-budget-exhausted';break;}
   const service=action.trip?.events.some(e=>e.done?.order===root.alpha&&e.done.kind==='delivery'&&e.done.port===root.target.port.id);
   if(service&&action.state.status.get(root.beta)==='reserved')found.push(action);
  }
 }catch(err){
  if(err===MISS)cutoff='native-path-cache-miss';
  else if(err===BUDGET)cutoff='original-budget-exhausted';
  else throw err;
 }
 if(sameSnapshot()!==true)return done('snapshot-changed',{...metrics,options:[]});
 if(globalThis.WarehouseBudgetClock.budgetNow()>=limitMs||cutoff==='original-budget-exhausted')
  return done('original-budget-exhausted',{...metrics,options:[]});
 const witness={agent,state,timeS,options:found,target:root.target};
 // With no complete roots, deliberately do not say enumeration complete:
 // this pilot didn't enumerate travel roots and may not have cold paths.
 evidenceRound?.observeRootOptions(witness);
 return done(found.length?'native-alpha-out-service-root':cutoff??'no-service-root-in-pilot',
  {...witness,...metrics,cutoff,cacheMode:fixtureCold?'fixture-cold':'existing-native-exact-only',
   ...(fixtureCold?{fixtureMemo:localMemo}:{}),cacheMiss:miss!==undefined,
   originalTarget:root.original.port.id,alternativeTarget:root.target.port.id});
}

module.exports=Object.freeze({intent,probeServiceRoot,STOCK_SHA,ROOT_TAP});

},
(module,load)=>{'use strict';

// Optional, read-only intake at Controller.schedule, not a search/commit adapter.
//  1. openNativeRound after agents are final and before options/search, using the
//     enclosing native round's now/version/searchDeadline and a pre-mutation fence.
//  2. Observe only root options actually generated, and record actual completion
//     or truncation of root enumeration, not merely presence in optionCache.
//  3. In the existing validatePlan callback pass its exact boolean + candidate;
//     RollingSearch copies the wrapper, not the `paths` array, into its result.
//  4. Read synchronously before prepare/commit. Never run validation again just
//     to feed this intake. The stock search doesn't validate every challenger.
// `sameSnapshot` must close before any world/booking mutation in this caller.
// The mutable bookings object itself isn't a revision marker. A quote below is
// native forecast evidence only: it is not energy/charge proof or an actual OUT.
const EPS=1e-7, finite=Number.isFinite;
const parcel=order=>order?.parcel??order;
const realId=order=>parcel(order)?.id;
const at=(a,b)=>finite(a)&&finite(b)&&Math.abs(a-b)<=EPS;
const ownerStepsEqual=(a,b)=>a.length===b.length&&a.every((s,i)=>{
 const t=b[i], x=s?.action,y=t?.action;
 return x&&y&&s.startS===t.startS&&s.endS===t.endS&&s.priorState===t.priorState&&
  (x===y||(x.trip&&x.trip===y.trip&&x.kind===y.kind&&x.state===y.state)||
   (x.kind==='wait'&&y.kind==='wait'&&x.state===y.state));
});

function openNativeRound({nowS,endS,versionKey,searchDeadlineMs,nowMs,sameSnapshot,agents,alpha,beta,
                        finalDueFor,pickupLimitS,nativeWaitingCustody}={}){
 if(!finite(nowS)||!finite(endS)||endS<=nowS||!finite(searchDeadlineMs)||typeof nowMs!=='function'||
    typeof sameSnapshot!=='function'||typeof finalDueFor!=='function'||!finite(pickupLimitS)||pickupLimitS<0||
    !Array.isArray(agents)||!realId(alpha)||!realId(beta)||realId(alpha)===realId(beta))
  throw new TypeError('native round fields required');
 const byId=new Map(agents.map(a=>[a.id,a]));
 if(byId.size!==agents.length)throw new TypeError('duplicate native agent');
 const a=parcel(alpha), b=parcel(beta);
 const owner=agents.find(x=>x.vehicle?.cargo?.some(o=>parcel(o)===a&&o.status==='onboard'&&o.carrier===x.id));
 const observedRoots=new WeakSet(), accepted=new WeakSet(), candidates=[];
 const horizonMatch=p=>p&&p.nowS===nowS&&p.endS===endS&&p.versionKey===versionKey&&Array.isArray(p.paths);
 const nativelyLive=()=>sameSnapshot()===true&&nowMs()<searchDeadlineMs;
 const eligibleRoot=(agent,state,timeS)=>owner&&agent===owner&&!agent.locked&&state===agent.state&&at(timeS,nowS);
 let sawRootEnumeration=false,rootComplete=false,rootCutoff=null,roots=0;
 function observeRootOptions({agent,state,timeS,options,target}){
  if(!eligibleRoot(agent,state,timeS)||!nativelyLive()||!target||target.pickup!==false||parcel(target.order)!==a||
     target.port?.id!==a.deliveryPortId||!Array.isArray(options))return;
  for(const action of options){
   if(!nativelyLive())return;
   if(action?.trip?.valid===true&&!observedRoots.has(action.trip)){
    observedRoots.add(action.trip); roots++;
   }
  }
 }
 function finishRootEnumeration({agent,state,timeS,complete,cutoff}){
  if(!eligibleRoot(agent,state,timeS)||sameSnapshot()!==true)return;
  sawRootEnumeration=true;
  if(complete===true&&nativelyLive()){rootComplete=true;rootCutoff=null;}
  else if(!rootComplete&&(cutoff==='search-budget'||cutoff==='native-generation-budget'||nowMs()>=searchDeadlineMs))
   rootCutoff=cutoff==='native-generation-budget'?cutoff:'search-budget';
 }
 function observeNativeValidation(candidate,valid){
  if(valid===true&&horizonMatch(candidate)&&nativelyLive()&&!accepted.has(candidate.paths)){
   accepted.add(candidate.paths);
   candidates.push(candidate);
  }
  return valid; // may be used as a transparent tap on the existing return value
 }
 function nativeGroup(plan){
  if(!horizonMatch(plan)||plan.paths.length!==byId.size)return null;
  const map=new Map();
  for(const p of plan.paths){
   if(!nativelyLive())return null;
   const agent=byId.get(p?.id);
   if(!agent||p.agent!==agent||p.initialState!==agent.state||map.has(p.id)||!Array.isArray(p.steps))return null;
   map.set(p.id,p);
  }
  return map;
 }
 const firstTravel=p=>p?.steps.find(s=>s.action?.trip);
 function compare({result,externalAffectedOrders=[],compareAbovePickup}={}){
  const cutoff=()=>rootCutoff??(result?.stats?.timedOut===true||nowMs()>=searchDeadlineMs?'search-budget':
   result?.stats?.expansionLimit===true?'native-expansion-limit':null);
  const proof=(reason,data={})=>({reason,rootsObserved:roots,rootEnumerationObserved:sawRootEnumeration,
    rootEnumerationComplete:rootComplete,cutoff:cutoff(),publication:'none',physicalOut:false,...data});
  const interrupted=()=>sameSnapshot()!==true?'snapshot-changed':'search-budget';
  if(!owner||!beta||!['reserved','waiting'].includes(beta.status))return proof('not-observed-04-scope');
  if(sameSnapshot()!==true)return proof('snapshot-changed');
  if(!roots){
   if(rootComplete)return proof('no-alternative-root-generated');
   if(cutoff())return proof('alternative-root-search-incomplete');
   return proof(sawRootEnumeration?'alternative-root-enumeration-incomplete':'alternative-root-not-observed');
  }
  if(!nativelyLive())return proof(interrupted());
  if(!horizonMatch(result)||!accepted.has(result.paths))return proof('stock-native-group-not-observed');
  const stock=nativeGroup(result);
  if(!stock)return proof(nativelyLive()?'invalid-stock-group':interrupted());
  if(!Array.isArray(externalAffectedOrders))return proof('affected-scope-unknown');
  const alternatives=[];
  for(const candidate of candidates){
   if(!nativelyLive())return proof(interrupted(),{alternatives});
   if(candidate.paths===result.paths)continue;
   const p=candidate.paths.find(x=>x.id===owner.id), first=firstTravel(p);
   if(!first||!observedRoots.has(first.action.trip))continue;
   const next=nativeGroup(candidate);
   if(!next)return proof(nativelyLive()?'invalid-alternative-group':interrupted(),{alternatives});
   alternatives.push(comparePair(stock,next,externalAffectedOrders,compareAbovePickup));
  }
  if(!nativelyLive())return proof(interrupted(),{alternatives});
  if(!alternatives.length)return proof(cutoff()?'alternative-group-search-incomplete':'alternative-group-not-natively-validated');
  const reason=alternatives.some(r=>r.reason==='complete-native-forecast-pair')?'complete-native-forecast-pair':
   alternatives.every(r=>r.reason==='missing-final-out')?'missing-final-out':'alternative-comparison-incomplete';
  return proof(reason,{alternatives});
 }

 function comparePair(stock,next,externalAffectedOrders,compareAbovePickup){
  const scope=new Map(), known=new Set(agents.flatMap(g=>g.orders??g.state.remaining??[]));
  function add(order){
   const p=parcel(order);
   if(!realId(p)||scope.has(p.id)&&scope.get(p.id)!==p)return false;
   scope.set(p.id,p);return true;
  }
  if(!known.has(alpha)||!known.has(beta)||!add(a)||!add(b))return {reason:'affected-scope-unknown'};
  for(const order of externalAffectedOrders){
   if(!add(order))return {reason:'affected-scope-unknown'};
   known.add(order);
  }
  const changedOwners=[];
  for(const [id,former] of stock){
   if(!nativelyLive())return {reason:'search-budget-or-snapshot-changed'};
   const other=next.get(id);
   if(!ownerStepsEqual(former.steps,other.steps)){
    changedOwners.push(id);
    for(const order of former.initialState.remaining??[]){
     if(!known.has(order)||!add(order))return {reason:'affected-scope-unknown'};
    }
   }
  }
  if(!changedOwners.includes(owner.id))return {reason:'no-distinct-alternative-action'};
  const old=services(stock,scope,known), alternate=services(next,scope,known);
  if(old.error||alternate.error)return {reason:old.error??alternate.error,stockIssue:old.error??null,alternativeIssue:alternate.error??null,changedOwners};
  const missing=side=>[...scope.keys()].filter(id=>!side.outs.has(id));
  const missingStock=missing(old),missingAlternative=missing(alternate);
  if(missingStock.length||missingAlternative.length)
   return {reason:'missing-final-out',missingStock,missingAlternative,changedOwners};
  // Establish the compared intervention from real service events, not root
  // target labels alone. An already planned independent second car may pick
  // B concurrently; that is not the onboard car diverting to collect B.
  const oldPickup=old.pickups.get(b.id),newPickup=alternate.pickups.get(b.id);
  if(!oldPickup||oldPickup.owner!==owner.id||oldPickup.timeS>=old.outs.get(a.id).timeS-EPS||old.outs.get(a.id).owner!==owner.id)
   return {reason:'stock-beta-before-alpha-service-not-observed',changedOwners};
  if(alternate.outs.get(a.id).owner!==owner.id||newPickup?.owner===owner.id&&newPickup.timeS<alternate.outs.get(a.id).timeS-EPS)
   return {reason:'alternative-alpha-before-beta-service-not-observed',changedOwners};
  const rows=[];
  for(const [id,order] of scope){
   if(!nativelyLive())return {reason:'search-budget-or-snapshot-changed'};
   const due=finalDueFor(order);
   if(!finite(due)||!finite(order.releaseAtS)||due<order.releaseAtS)return {reason:'final-deadline-unknown',id,changedOwners};
   const pickupDueS=order.releaseAtS+pickupLimitS;
   const build=side=>{
    const out=side.outs.get(id), pickup=side.pickups.get(id);
    return Object.freeze({outS:out.timeS,outBy:out.owner,lateS:Math.max(0,out.timeS-due),
     pickupStartS:pickup?.timeS??null,pickupLate:pickup?pickup.timeS>pickupDueS+EPS:null});
   };
   rows.push(Object.freeze({id,dueS:due,pickupDueS,stock:build(old),alternative:build(alternate)}));
  }
  Object.freeze(rows);
  const pickup=Object.freeze({stock:pickupScore(rows,'stock'),alternative:pickupScore(rows,'alternative')});
  // The existing project comparator, if supplied, owns ALL higher tiers. Do
  // not silently use this module's OUT totals in place of the approved cost,
  // capacity or spare-capacity policy; missing higher evidence is not a tie.
  const above=typeof compareAbovePickup==='function'?compareAbovePickup(rows):'unknown';
  if(!nativelyLive())return {reason:'search-budget-or-snapshot-changed'};
  let preference=['stock','alternative'].includes(above)?above:'unknown',decidedBy=preference==='unknown'?null:'higher-tier';
  if(above==='tie'&&pickup.stock!==null&&pickup.alternative!==null){
   preference=pickup.stock===pickup.alternative?'tie':pickup.stock<pickup.alternative?'stock':'alternative';
   decidedBy='pickup-limit-tiebreak';
  }
  return {reason:'complete-native-forecast-pair',rows,changedOwners,pickup,preference,decidedBy};
 }

 function services(group,scope,known){
  const outs=new Map(),pickups=new Map();
  for(const [id,order] of scope){
   if(finite(order.firstPickupStartS)){
    if(order.firstPickupStartS<order.releaseAtS-EPS||order.firstPickupStartS>nowS+EPS)
     return {error:'invalid-recorded-pickup-time'};
    pickups.set(id,{timeS:order.firstPickupStartS});
   }
  }
  for(const [id,path] of group){
   const agent=path.agent;
   let priorEnd=path.initialReadyAtS;
   if(!finite(priorEnd)||priorEnd<nowS-EPS)return {error:'invalid-native-step'};
   for(const step of path.steps){
    if(!nativelyLive())return {error:'search-budget-or-snapshot-changed'};
    const action=step?.action;
    if(!action||!at(step.startS+action.durationS,step.endS)||!finite(action.durationS)||action.durationS<=0||
       step.startS<priorEnd-EPS||step.endS>endS+EPS)return {error:'invalid-native-step'};
    priorEnd=step.endS;
    if(!action.trip){if(action.kind!=='wait')return {error:'invalid-native-step'};continue;}
    const trip=action.trip;
    if(trip.valid!==true||action.actions!==trip.events||!Array.isArray(trip.events)||!at(trip.seconds,action.durationS))
     return {error:'invalid-native-trip'};
    for(const event of trip.events){
     if(!nativelyLive())return {error:'search-budget-or-snapshot-changed'};
     const d=event.done, order=d?.order, p=parcel(order), key=p?.id;
     if(!order||!scope.has(key))continue;
     if(scope.get(key)!==p||!known.has(order)||!agent.orders.includes(order))return {error:'native-order-identity-mismatch'};
     if(!finite(event.t0)||!finite(event.t1)||event.t0<0||event.t1<=event.t0||event.t1>trip.seconds+EPS)
      return {error:'invalid-native-service-time'};
     if(order.status==='waiting'&&nativeWaitingCustody?.({agent,order})!==true)return {error:'native-waiting-custody-unproved'};
     if(d.kind==='pickup'&&d.port===order.pickupPortId&&order.leg!==2){
      if(pickups.has(key))return {error:'duplicate-pickup-evidence'};
      pickups.set(key,{timeS:step.startS+event.t0,owner:id});
     }
     if(d.kind==='delivery'&&order.leg!==1&&d.port===order.deliveryPortId&&d.port===p.deliveryPortId){
      if(outs.has(key))return {error:'duplicate-final-out-evidence'};
      outs.set(key,{timeS:step.startS+event.t1,owner:id});
     }
    }
   }
  }
  return {outs,pickups};
 }
 return Object.freeze({observeRootOptions,finishRootEnumeration,observeNativeValidation,compare});
}

function pickupScore(rows,arm){
 // Already-observed actual first starts count; forecasts use event.t0. Any
 // missing first-start comparison stays unknown, not present nor automatically late.
 if(rows.some(r=>r[arm].pickupLate===null))return null;
 return rows.filter(r=>r[arm].pickupLate).length;
}

module.exports=Object.freeze({openNativeRound});

},
(module,load)=>{'use strict';

// Shared confirmed OUT cost and guard, not the same-station ordering policy.
const {sameOutLatePoints:points}=load(4);
const {RULE}=load(10);
const EPS=1e-7;
const eq=(a,b)=>Math.abs(a-b)<=EPS;
function finalOutCost(rows){
 const unknown=reason=>({preference:'unknown',reason});
 if(!Array.isArray(rows)||!rows.length)return unknown('missing-affected-final-outs');
 const ids=new Set();
 let added=0,saved=0,incumbent=0,alternative=0,newCrossing=false,allSame=true;
 for(const r of rows){
  if(!r?.id||ids.has(r.id)||![r.dueS,r.stock?.outS,r.alternative?.outS].every(Number.isFinite))
   return unknown('missing-affected-final-outs');
  ids.add(r.id);
  const late=key=>r[key].outS>r.dueS+EPS?r[key].outS-r.dueS:0;
  const a=late('stock'), b=late('alternative');
  incumbent+=points(a);alternative+=points(b);
  saved+=Math.max(0,a-b);added+=Math.max(0,b-a);
  newCrossing||=a===0&&b>0;allSame&&=eq(r.stock.outS,r.alternative.outS);
 }
 if(![added,saved,incumbent,alternative].every(Number.isFinite))return unknown('unverified-cost');
 const detail={added,saved,incumbent,alternative};
 const ratio=added<=RULE.throughS+EPS?RULE.lowRatio:RULE.highRatio;
 if(newCrossing&&(added>RULE.hardS+EPS||saved+EPS<ratio*added))
  return {preference:'stock',reason:'confirmed-5-8-and-cap',...detail,ratio};
 if(!eq(incumbent,alternative))return {preference:alternative<incumbent?'alternative':'stock',reason:'confirmed-final-out-cost',...detail};
 // Matching aggregate points do not show equivalent per-order delivery or
 // equal non-OUT tiers. Never use 90 s to break this uncertainty.
 return {preference:'unknown',reason:allSame?'same-out-awaiting-existing-upper-tier-witness':'equal-points-different-out',
  sameOut:allSame,...detail};
}
function beforePickup(compareRemaining){
 return rows=>{
  const f=finalOutCost(rows);
  if(f.preference!=='unknown')return f.preference;
  if(!f.sameOut||typeof compareRemaining!=='function')return 'unknown';
  const result=compareRemaining(rows);
  return ['stock','alternative','tie'].includes(result)?result:'unknown';
 };
}
module.exports=Object.freeze({finalOutCost,beforePickup});

},
(module,load)=>{const RULE=Object.freeze({throughS:10,hardS:15,lowRatio:5,highRatio:8});
module.exports={RULE};
}];
const cache=[];const load=i=>{if(!cache[i]){const m=cache[i]={exports:{}};modules[i](m,load);}return cache[i].exports;};
const {bind}=load(0);
function initWarehouseMotion(){
"use strict";
let review04Frame=null;
const review04Expiry=Symbol('04 native round expired');
function review04Check(immediate=false){
  if(!review04Frame)return;
  if((immediate||(++review04Frame.ticks&63)===0)&&!review04Frame.within())throw review04Expiry;
}
// Same absolute native cutoff from Controller. Running a private fork never
// borrows an extra quote deadline and never shares unfinished D* contexts.
function review04WithDeadline(within,work,key,{retainPostReturn=false}={}){
  if(review04Frame||typeof within!=='function'||typeof work!=='function')throw TypeError('04 native frame');
  const local=key??{};
  review04Frame={within,ticks:0,spatialContexts:local.spatialContexts??=new Map(),
    masks:local.masks??=new Map(),lowerFields:local.lowerFields??=new Map(),local};
  let returned=false,value;
  try{
    review04Check(true);
    value=work();returned=true;
    review04Check(true);
    return {completed:true,value};
  }catch(error){
    // A partially updated native graph must never survive an interrupted fork.
    local.spatialContexts.clear();
    if(error!==review04Expiry)throw error;
    const interrupted={completed:false,reason:'native-round-deadline-or-snapshot-change'};
    // Only an opted-in caller receives the output of an already returned operation.
    // All unfinished spatial contexts are still discarded before returning.
    if(retainPostReturn&&returned)return {...interrupted,postReturnValue:value};
    return interrupted;
  }finally{review04Frame=null;}
}

const D=globalThis.WarehouseData;
const EPS=1e-7;
const V={north:[0,-1],east:[1,0],south:[0,1],west:[-1,0]};
const DIRECTIONS=Object.keys(V);
const ANGLES={east:0,south:90,west:180,north:270};
function turningAngle(from,to,f){
  const delta=(ANGLES[to]-ANGLES[from]+540)%360-180;
  return ANGLES[from]+delta*f;
}
function orientedBody(type,at,degrees){
  const angle=degrees*Math.PI/180;
  const c=Math.cos(angle), s=Math.sin(angle);
  const {length,width}=D.nominal[type];
  const x=Math.abs(c)*length/2+Math.abs(s)*width/2, y=Math.abs(s)*length/2+Math.abs(c)*width/2;
  return {at,uv:[[c,s],[-s,c]],half:[length/2,width/2],box:[at[0]-x,at[1]-y,at[0]+x,at[1]+y]};
}
function bodiesOverlap(a,b){
  if(!intersects(a.box,b.box))return false;
  const delta=[b.at[0]-a.at[0],b.at[1]-a.at[1]];
  const dot=(u,v)=>u[0]*v[0]+u[1]*v[1];
  const projection=(body,axis)=>body.half[0]*Math.abs(dot(body.uv[0],axis))+body.half[1]*Math.abs(dot(body.uv[1],axis));
  return [...a.uv,...b.uv].every(axis=>Math.abs(dot(delta,axis))<projection(a,axis)+projection(b,axis)-EPS);
}
const distance=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const same=(a,b)=>distance(a,b)<EPS;
const direction=(a,b)=>Math.abs(b[0]-a[0])>Math.abs(b[1]-a[1])?(b[0]>a[0]?"east":"west"):(b[1]>a[1]?"south":"north");
const footprint=(type,point,heading,r=0)=>{
  const {length,width}=D.nominal[type];
  const x=r||((heading==="north"||heading==="south"?width:length)/2);
  const y=r||((heading==="north"||heading==="south"?length:width)/2);
  return [point[0]-x,point[1]-y,point[0]+x,point[1]+y];
};
const radius=type=>Math.hypot(D.nominal[type].length,D.nominal[type].width)/2+.008;
const rectangle=r=>[r.x,r.y,r.x+r.w,r.y+r.h];
const intersects=(a,b)=>a[0]<b[2]-EPS&&a[2]>b[0]+EPS&&a[1]<b[3]-EPS&&a[3]>b[1]+EPS;
const union=(a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
const inWarehouse=b=>b[0]>=-EPS&&b[1]>=-EPS&&b[2]<=60+EPS&&b[3]<=38+EPS&&(b[2]<=44+EPS||b[1]>=9-EPS);
const interpolate=(a,b,f)=>[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
const obstacles=[...D.shelves,...D.barriers].map(rectangle);
const narrowAreas=D.narrowLanes.map(r=>({id:r.id,box:rectangle(D.roads.find(x=>x.id===r.road))}));
const terrainSpeed=(p,heading)=>D.terrains.reduce((v,t)=>p[0]>=t.x&&p[0]<t.x+t.w&&p[1]>=t.y&&p[1]<t.y+t.h?
  v*(t.speedFactorByDirection?.[heading]??t.speedFactor??1):v,1);
function boxesClear(boxes,extra=[]){
  return boxes.every(b=>inWarehouse(b)&&!obstacles.some(o=>intersects(o,b))&&!extra.some(o=>intersects(o,b)));
}
class Heap{
  constructor(){this.data=[]}
  push(value){
    const items=this.data;
    let index=items.length;
    items.push(value);
    while(index>0){
      const parent=(index-1)>>1;
      if(!Heap.before(value,items[parent]))break;
      items[index]=items[parent];index=parent;
    }
    items[index]=value;
  }
  pop(){
    const items=this.data, first=items[0], last=items.pop();
    if(items.length){
      let index=0;
      while(index*2+1<items.length){
        let child=index*2+1;
        if(child+1<items.length&&Heap.before(items[child+1],items[child]))child++;
        if(!Heap.before(items[child],last))break;
        items[index]=items[child];index=child;
      }
      items[index]=last;
    }
    return first;
  }
  static before(a,b){return a[0]<b[0]||(a[0]===b[0]&&a[1]<b[1])}
}
const STEP=.25, COLS=241, ROWS=153, COUNT=COLS*ROWS;
const POSES=4*COUNT, VIRTUAL_START=POSES, MICROS=1e6;
const xy=id=>[(id%COLS)*STEP,Math.floor(id/COLS)*STEP];
const neighbors=new Int32Array(POSES);
for(let id=0;id<COUNT;id++){
  const column=id%COLS, row=Math.floor(id/COLS);
  neighbors[id*4]=row>0?id-COLS:-1;
  neighbors[id*4+1]=column<COLS-1?id+1:-1;
  neighbors[id*4+2]=row<ROWS-1?id+COLS:-1;
  neighbors[id*4+3]=column>0?id-1:-1;
}
// Keep the geometric neighbors for symmetric lower bounds and obstacle updates.
const legalNeighbors=neighbors.slice();
for(let index=0;index<legalNeighbors.length;index++){
  const to=legalNeighbors[index];
  if(to>=0&&!D.movementAllowed(xy(index>>2),xy(to)))legalNeighbors[index]=-1;
}
const turnCount=(from,to)=>Math.min(Math.abs(from-to),4-Math.abs(from-to));
const manhattan=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
const freeFlowFactor=D.terrains.reduce((factor,terrain)=>
  factor*Math.max(1,terrain.speedFactor??1,...Object.values(terrain.speedFactorByDirection??{})),1);
const masks=new Map();
// The longest shortest hop count is below COUNT; keep the original cache byte budget.
const LowerFieldArray=COUNT<=0xffff?Uint16Array:Uint32Array;
const UNREACHABLE_HOPS=COUNT;
const logicalCaches=new WeakMap();
function activeCaches(){
  const clock=globalThis.WarehouseBudgetClock.activeClock();
  let cache=logicalCaches.get(clock);
  if(!cache){cache={lowerFields:new Map(),spatialContexts:new Map()};logicalCaches.set(clock,cache);}
  return cache;
}
const MAX_LOWER_FIELDS=36*Uint32Array.BYTES_PER_ELEMENT/LowerFieldArray.BYTES_PER_ELEMENT;
let stepCosts=null;
function gridCosts(){
  if(stepCosts)return stepCosts;
  if(review04Frame?.local.stepCosts)return review04Frame.local.stepCosts;
  const calculated=new Float64Array(POSES);
  for(let id=0;id<COUNT;id++){
    review04Check();
    for(let dir=0;dir<4;dir++){
      const adjacent=neighbors[id*4+dir];
      if(adjacent>=0)calculated[id*4+dir]=STEP/terrainSpeed(interpolate(xy(id),xy(adjacent),.5),DIRECTIONS[dir]);
    }
  }
  if(review04Frame)review04Frame.local.stepCosts=calculated;else stepCosts=calculated;
  return calculated;
}
function mask(type){
  if(masks.has(type))return masks.get(type);
  const out=review04Frame?.masks??masks;
  if(out.has(type))return out.get(type);
  const cached=new Uint8Array(COUNT), r=radius(type);
  for(let i=0;i<COUNT;i++){review04Check();cached[i]=Number(boxesClear([footprint(type,xy(i),"east",r)]));}
  out.set(type,cached);return cached;
}
function available(type,extra){
  const base=mask(type), allowed=base.slice(), blocked=new Set(), r=radius(type);
  for(const b of extra){
    for(let x=Math.max(0,Math.ceil((b[0]-r)/STEP));x<=Math.min(COLS-1,Math.floor((b[2]+r)/STEP));x++)
      for(let y=Math.max(0,Math.ceil((b[1]-r)/STEP));y<=Math.min(ROWS-1,Math.floor((b[3]+r)/STEP));y++){
        review04Check();
        const cell=x+y*COLS;
        if(base[cell])blocked.add(cell);
        allowed[cell]=0;
      }
  }
  return {allowed,blocked};
}
function anchors(point,type,allowed,extra,directionMode){
  const x0=Math.round(point[0]/STEP), y0=Math.round(point[1]/STEP), r=radius(type);
  const found=[];
  for(let x=Math.max(0,x0-2);x<=Math.min(COLS-1,x0+2);x++){
    for(let y=Math.max(0,y0-2);y<=Math.min(ROWS-1,y0+2);y++){
      const id=x+y*COLS, to=xy(id);
      if(!allowed[id])continue;
      const bends=[[to[0],point[1]]];
      if(to[0]!==point[0]&&to[1]!==point[1])bends.push([point[0],to[1]]);
      for(const mid of bends){
        const path=[point,mid,to].filter((p,i,a)=>!i||!same(p,a[i-1]));
        const travel=directionMode==="in"?path.slice().reverse():path;
        if(directionMode&&!travel.slice(1).every((to,i)=>D.movementAllowed(travel[i],to)))continue;
        const swept=path.slice(1).map((p,i)=>union(footprint(type,p,"east",r),footprint(type,path[i],"east",r)));
        if(boxesClear(swept,extra))found.push({id,path});
      }
    }
  }
  return found;
}
// Diagnostic only: prove static inbound connectivity on the planner's exact
// directed inflated grid. Never returns a route or changes live occupancy.
function proveStaticInbound(type,from,to,deadlineMs){
  if(!Number.isFinite(deadlineMs)||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs||!masks.has(type)||same(from,to))return false;
  const allowed=masks.get(type), starts=anchors(from,type,allowed,[],"out"),
    terminals=new Set(anchors(to,type,allowed,[],"in").map(a=>a.id));
  if(!starts.length||!terminals.size||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return false;
  const queue=[], seen=new Set();
  for(const {id} of starts){
    if(!seen.has(id)){seen.add(id);queue.push(id);}
  }
  const limit=4096;
  for(let i=0;i<queue.length&&i<limit;i++){globalThis.WarehouseBudgetClock.tick(1);
    if(i%32===0&&globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return false;
    const cell=queue[i];
    if(terminals.has(cell))return globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs;
    for(let dir=0;dir<4;dir++){
      const next=legalNeighbors[cell*4+dir];
      if(next>=0&&allowed[next]&&!seen.has(next)){seen.add(next);queue.push(next);}
    }
  }
  return false;
}
function lowerField(type,target){
  const lowerFields=activeCaches().lowerFields;
  const key=[type,...target].join(":");
  if(lowerFields.has(key))return lowerFields.get(key);
  const out=review04Frame?.lowerFields??lowerFields;
  if(out.has(key))return out.get(key);
  const base=mask(type), field=new LowerFieldArray(COUNT).fill(UNREACHABLE_HOPS), queue=new LowerFieldArray(COUNT);
  let head=0, tail=0;
  for(const {id} of anchors(target,type,base,[])){
    if(field[id]!==UNREACHABLE_HOPS)continue;
    field[id]=0;
    queue[tail++]=id;
  }
  // A static geometric hop count gives an admissible obstacle-aware lower bound
  // even when temporary occupancy changes the available route.
  while(head<tail){
    review04Check();
    const cell=queue[head++], d=field[cell]+1;
    for(let dir=0;dir<4;dir++){
      const next=neighbors[cell*4+dir];
      if(next>=0&&base[next]&&field[next]===UNREACHABLE_HOPS){
        field[next]=d;
        queue[tail++]=next;
      }
    }
  }
  if(out.size>=MAX_LOWER_FIELDS)out.delete(out.keys().next().value);
  out.set(key,field);
  return field;
}
function startRange(startEdges,field){
  let low=Infinity, high=-Infinity;
  for(const pose of startEdges.keys()){
    const value=field[pose>>2];
    if(value!==UNREACHABLE_HOPS){low=Math.min(low,value);high=Math.max(high,value)}
  }
  return [low,high];
}
// Static grid distance for ranking intermediate parking poses. Executable
// paths are still constructed with turns, terrain and live reservations.
function staticRouteDistance(type,from,to){
  if(same(from,to))return 0;
  const field=lowerField(type,to);
  let best=Infinity;
  for(const {id,path} of anchors(from,type,mask(type),[])){
    if(field[id]===UNREACHABLE_HOPS)continue;
    const length=field[id]*STEP+manhattan(from,path.at(-1));
    best=Math.min(best,length);
  }
  return best;
}
function portApproach(port){
  if(port.approach)return port.approach;
  const heading={N:"north",E:"east",S:"south",W:"west"}[port.edge];
  return port.at.map((coordinate,axis)=>coordinate-1.62*V[heading][axis]);
}
function simplify(points){
  const unique=points.filter((p,i)=>!i||!same(p,points[i-1]));
  return unique.filter((p,i)=>i===0||i===unique.length-1||direction(unique[i-1],p)!==direction(p,unique[i+1]));
}
function connector(path,startingHeading,speed,turn90S,goalHeading=-1){
  let heading=startingHeading, seconds=0;
  for(let i=1;i<path.length;i++){
    const from=path[i-1], to=path[i], dir=direction(from,to), nextHeading=DIRECTIONS.indexOf(dir);
    if(heading>=0)seconds+=turnCount(heading,nextHeading)*turn90S;
    const span=distance(from,to), steps=Math.ceil(span/.55);
    for(let j=0;j<steps;j++)seconds+=(span/steps)/(speed*terrainSpeed(interpolate(from,to,(j+.5)/steps),dir));
    heading=nextHeading;
  }
  if(goalHeading>=0&&heading>=0)seconds+=turnCount(heading,goalHeading)*turn90S;
  return {path,heading,cost:Math.ceil(seconds*MICROS)};
}
function keepBest(edges,pose,edge){
  if(!edges.has(pose)||edge.cost<edges.get(pose).cost)edges.set(pose,edge);
}

// The virtual start connects the continuous vehicle position to legal grid poses.
// Destination connectors are edges from the grid poses to a fixed virtual goal.
class DStarLite{
  constructor(from,heading,speed,turn90S,allowed,blocked,goalEdges,startEdges,field,seedDijkstra,retired){
    this.from=from;
    this.heading=heading;
    this.speedScale=MICROS/speed;
    this.turnScale=MICROS*turn90S;
    this.lowerScale=MICROS/(speed*freeFlowFactor);
    this.field=field;
    this.range=startRange(startEdges,field);
    this.km=0;
    this.allowed=allowed;
    this.blocked=blocked;
    this.goalEdges=goalEdges;
    this.startEdges=startEdges;
    this.g=(retired?.g??new Float64Array(POSES+1)).fill(Infinity);
    this.rhs=(retired?.rhs??new Float64Array(POSES+1)).fill(Infinity);
    this.open=new Heap();
    this.tickets=retired?retired.tickets.fill(0):new Uint32Array(POSES+1);
    this.serial=0;
    this.lastMoveTicket=0;
    this.weights=gridCosts();
    if(seedDijkstra)this.seed();
    else for(const pose of goalEdges.keys())this.update(pose);
  }
  edgeCost(cell,heading,dir){
    return Math.ceil(this.weights[cell*4+dir]*this.speedScale+turnCount(heading,dir)*this.turnScale);
  }
  previousCell(pose){
    const cell=pose>>2, arrivalHeading=pose&3;
    const previous=neighbors[cell*4+((arrivalHeading+2)&3)];
    return previous>=0&&legalNeighbors[previous*4+arrivalHeading]===cell&&
      this.allowed[previous]&&this.allowed[cell]?previous:-1;
  }
  seed(){
    const queue=new Heap();
    for(const [pose,edge] of this.goalEdges){
      this.g[pose]=edge.cost;
      queue.push([edge.cost,0,pose]);
    }
    // Reverse exploration uses the cost of the original predecessor-to-pose edge.
    while(queue.data.length){globalThis.WarehouseBudgetClock.tick(1);
      review04Check();
      const [cost,,pose]=queue.pop();
      if(cost!==this.g[pose])continue;
      const cell=this.previousCell(pose);
      if(cell<0)continue;
      const dir=pose&3;
      for(let heading=0;heading<4;heading++){
        const previous=cell*4+heading, candidate=cost+this.edgeCost(cell,heading,dir);
        if(candidate<this.g[previous]){
          this.g[previous]=candidate;
          queue.push([candidate,0,previous]);
        }
      }
    }
    this.rhs.set(this.g);
  }
  key(pose){
    const best=Math.min(this.g[pose],this.rhs[pose]);
    let h=0;
    if(pose!==VIRTUAL_START){
      const cell=pose>>2, targetDistance=this.field[cell], [low,high]=this.range;
      const projected=targetDistance!==UNREACHABLE_HOPS&&Number.isFinite(low)?STEP*Math.max(0,low-targetDistance,targetDistance-high):0;
      const headCost=this.heading>=0?turnCount(this.heading,pose&3)*this.turnScale:0;
      h=Math.floor(Math.max(projected,manhattan(this.from,xy(cell)))*this.lowerScale+headCost);
    }
    return [best+h+this.km,best,pose,0];
  }
  push(pose,key=this.key(pose)){
    const ticket=++this.serial;
    this.tickets[pose]=ticket;
    key[3]=ticket;
    this.open.push(key);
  }
  top(){
    while(this.open.data.length){
      review04Check();
      const first=this.open.data[0];
      if(this.tickets[first[2]]===first[3])return first;
      this.open.pop();
    }
    return [Infinity,Infinity];
  }
  update(pose){
    let best=Infinity;
    if(pose===VIRTUAL_START){
      for(const [at,edge] of this.startEdges)best=Math.min(best,edge.cost+this.g[at]);
    }else{
      const cell=pose>>2, heading=pose&3;
      if(this.allowed[cell]){
        best=this.goalEdges.get(pose)?.cost??Infinity;
        for(let dir=0;dir<4;dir++){
          const next=legalNeighbors[cell*4+dir];
          if(next>=0&&this.allowed[next]){
            const cost=this.edgeCost(cell,heading,dir)+this.g[next*4+dir];
            if(cost<best)best=cost;
          }
        }
      }
    }
    this.updateRhs(pose,best);
  }
  updateRhs(pose,best){
    const old=this.rhs[pose];
    this.rhs[pose]=best;
    if(old===best&&this.tickets[pose])return;
    if(this.g[pose]!==best)this.push(pose);
    else this.tickets[pose]=0;
  }
  moveStart(from,heading,allowed,blocked,goalEdges,startEdges){
    const range=startRange(startEdges,this.field);
    const shift=Math.max(Math.abs(range[0]-this.range[0]),Math.abs(range[1]-this.range[1]));
    const headShift=this.heading===heading?0:this.heading>=0&&heading>=0?turnCount(this.heading,heading):2;
    this.km+=Math.ceil(Math.max(manhattan(from,this.from),Number.isFinite(shift)?STEP*shift:0)*this.lowerScale+headShift*this.turnScale);
    this.from=from;
    this.heading=heading;
    this.range=range;
    this.lastMoveTicket=this.serial;
    const changed=new Set();
    for(const cell of this.blocked)if(!blocked.has(cell))changed.add(cell);
    for(const cell of blocked)if(!this.blocked.has(cell))changed.add(cell);
    const affected=new Set(changed);
    for(const cell of changed){
      for(let dir=0;dir<4;dir++){
        const neighbor=neighbors[cell*4+dir];
        if(neighbor>=0)affected.add(neighbor);
      }
    }
    const oldGoalEdges=this.goalEdges;
    this.goalEdges=goalEdges;
    this.startEdges=startEdges;
    this.allowed=allowed;
    this.blocked=blocked;
    for(const cell of affected){review04Check();for(let heading=0;heading<4;heading++)this.update(cell*4+heading);}
    for(const [pose,edge] of oldGoalEdges)if(edge.cost!==goalEdges.get(pose)?.cost)this.update(pose);
    for(const [pose,edge] of goalEdges)if(edge.cost!==oldGoalEdges.get(pose)?.cost)this.update(pose);
    this.update(VIRTUAL_START);
  }
  repair(){
    while(true){
      review04Check();
      const top=this.top();
      // A grid pose may attach to the virtual start at zero cost. Repair
      // ties before extracting a path through that pose.
      if(this.g[VIRTUAL_START]===this.rhs[VIRTUAL_START]&&
        (top[0]===Infinity||Heap.before(this.key(VIRTUAL_START),top)))break;
      const pose=top[2];
      if(pose===undefined)throw new Error("Inconsistent D* Lite queue");
      this.open.pop();
      globalThis.WarehouseBudgetClock.tick(1);
      this.tickets[pose]=0;
      // Fresh queue entries already use the updated start and heuristic.
      if(top[3]<=this.lastMoveTicket){
        const key=this.key(pose);
        if(Heap.before(top,key)){
          this.push(pose,key);
          continue;
        }
      }
      const decreased=this.g[pose]>this.rhs[pose];
      if(decreased){
        this.g[pose]=this.rhs[pose];
      }else{
        this.g[pose]=Infinity;
        this.update(pose);
      }
      if(pose===VIRTUAL_START)continue;
      const previous=this.previousCell(pose);
      if(previous>=0){
        const first=previous*4, dir=pose&3;
        for(let heading=0;heading<4;heading++){
          const predecessor=first+heading;
          if(decreased){
            // Only this successor improved, so the other successor costs need no recomputation.
            const candidate=this.edgeCost(previous,heading,dir)+this.g[pose];
            const best=this.rhs[predecessor];
            this.updateRhs(predecessor,candidate<best?candidate:best);
          }else this.update(predecessor);
        }
      }
      if(this.startEdges.has(pose))this.update(VIRTUAL_START);
    }
    if(this.open.data.length>POSES){
      const old=this.open.data;
      this.open=new Heap();
      for(const entry of old){review04Check();if(this.tickets[entry[2]]===entry[3])this.open.push(entry);}
    }
  }
  route(){
    let remaining=this.g[VIRTUAL_START];
    if(remaining===Infinity)return null;
    let pose=-1, start;
    for(const [at,edge] of this.startEdges){
      if(edge.cost+this.g[at]===remaining){pose=at;start=edge;break}
    }
    if(!start)throw new Error("Missing D* Lite start edge");
    const path=start.path.slice();
    remaining=this.g[pose];
    while(true){
      review04Check();
      const terminal=this.goalEdges.get(pose);
      if(terminal?.cost===remaining)return simplify([...path,...terminal.path]);
      const cell=pose>>2, heading=pose&3;
      let nextPose=-1;
      for(let dir=0;dir<4;dir++){
        const next=legalNeighbors[cell*4+dir];
        if(next<0||!this.allowed[next])continue;
        const target=next*4+dir;
        if(this.edgeCost(cell,heading,dir)+this.g[target]===remaining){
          nextPose=target;
          break;
        }
      }
      if(nextPose<0||this.g[nextPose]>=remaining)throw new Error("Invalid D* Lite path reconstruction");
      pose=nextPose;
      path.push(xy(pose>>2));
      remaining=this.g[pose];
    }
  }
}
const MAX_SPATIAL_CONTEXTS=24;
function findPath(from,to,type,extra=[],variant="dstar_lite",options={},reportContext){
  globalThis.WarehouseBudgetClock.tick(10);
  review04Check(true);
  const contexts=review04Frame?.spatialContexts??activeCaches().spatialContexts;
  if(variant!=="dstar_lite"&&variant!=="dijkstra_dstar")throw new RangeError("Unknown spatial planner: "+variant);
  if(same(from,to))return [from];
  const profile=D.transportProfiles[type], tow=D.towProfiles[type];
  const speed=options.speed??(profile?D.movementSpeed(type,[]):tow.uncoupledMps);
  const turn90S=options.turn90S??(profile?.turn90S??tow.uncoupledTurn90S);
  if(!Number.isFinite(speed)||speed<=0||!Number.isFinite(turn90S)||turn90S<0)throw new RangeError("Invalid spatial motion costs");
  const heading=DIRECTIONS.indexOf(options.heading), goalHeading=DIRECTIONS.indexOf(options.goalHeading);
  const {allowed,blocked}=available(type,extra);
  const starts=anchors(from,type,allowed,extra,"out"), goals=anchors(to,type,allowed,extra,"in");
  if(!starts.length||!goals.length)return null;
  const startEdges=new Map(), goalEdges=new Map();
  for(const {id,path} of starts){
    const edge=connector(path,heading,speed,turn90S);
    if(edge.heading>=0)keepBest(startEdges,id*4+edge.heading,edge);
    else for(let dir=0;dir<4;dir++)keepBest(startEdges,id*4+dir,edge);
  }
  for(const {id,path} of goals){
    const reverse=path.slice().reverse();
    for(let dir=0;dir<4;dir++)keepBest(goalEdges,id*4+dir,connector(reverse,dir,speed,turn90S,goalHeading));
  }
  const field=lowerField(type,to);
  if(startRange(startEdges,field)[0]===Infinity)return null;
  const contextKey=[type,...to,speed,turn90S,goalHeading,variant].join(":");
  const contextCache=review04Frame?contexts:(options.contextCache??contexts);
  let context=contextCache.get(contextKey);
  reportContext?.(context?"findPathRepair":"findPathCold");
  if(context)contextCache.delete(contextKey);
  else{
    let retired;
    if(contextCache.size>=MAX_SPATIAL_CONTEXTS){
      const oldest=contextCache.keys().next().value;
      retired=contextCache.get(oldest);
      contextCache.delete(oldest);
    }
    context=new DStarLite(from,heading,speed,turn90S,allowed,blocked,goalEdges,startEdges,field,variant==="dijkstra_dstar",retired);
  }
  contextCache.set(contextKey,context);
  context.moveStart(from,heading,allowed,blocked,goalEdges,startEdges);
  context.repair();
  return context.route();
}
function keys(box){
  const result=[];
  for(let x=Math.floor(box[0]);x<=Math.floor(box[2]-EPS);x++)
    for(let y=Math.floor(box[1]);y<=Math.floor(box[3]-EPS);y++)result.push(x+":"+y);
  return result;
}
function compareForbiddenStarts(a,b){return a[0]-b[0]||b[1]-a[1]}
function forbiddenStarts(cells,entries,earliest,last,owner,ignore){
  const forbidden=[], seen=new Map();
  let stamp=0;
  for(const entry of entries){
    const dedupe=entry.keys.length>1;
    if(dedupe)stamp++;
    for(const key of entry.keys){
      const records=cells.get(key);
      if(!records)continue;
      for(const booked of records){
        review04Check();
        if(booked.owner===owner||ignore.includes(booked.owner))continue;
        // Offsetting the candidate trip by a start time inside this interval causes a conflict.
        const from=booked.t0-entry.t1+EPS, to=booked.t1-entry.t0-EPS;
        if(from>=last||to<=earliest)continue;
        if(dedupe){
          if(seen.get(booked)===stamp)continue;
          seen.set(booked,stamp);
        }
        if(entry.box&&booked.box&&!intersects(entry.box,booked.box))continue;
        if(from<earliest&&to>last)return null;
        forbidden.push([from,to]);
      }
    }
  }
  return forbidden;
}
function earliestUnblocked(forbidden,earliest,last){
  forbidden.sort(compareForbiddenStarts);
  let start=earliest;
  for(const [from,to] of forbidden){
    review04Check();
    if(from>=start)break;
    if(to>start){
      start=to+EPS+.025;
      if(start>last)return null;
    }
  }
  return start;
}
const PARKED=Symbol("parking index");
class Reservations{
  constructor(){this.cells=new Map()}
  blocks(boxes,resources,t0,t1){
    const tagged=boxes.map(box=>({box,keys:keys(box),t0,t1}));
    const narrow=narrowAreas.filter(r=>boxes.some(b=>intersects(r.box,b))).map(r=>r.id);
    for(const id of new Set([...resources,...narrow]))tagged.push({box:null,keys:["@"+id],t0,t1});
    return tagged;
  }
  add(entries,start,owner){
    return entries.map(e=>{
      const record={box:e.box,keys:e.keys,t0:start+e.t0,t1:start+e.t1,owner};
      for(const key of e.keys){
        if(!this.cells.has(key))this.cells.set(key,[]);
        this.cells.get(key).push(record);
      }
      if(record.t1===Infinity&&record.box){
        if(!this.cells.has(PARKED))this.cells.set(PARKED,[]);
        this.cells.get(PARKED).push(record);
      }
      return record;
    });
  }
  parkedBoxes(at,excluded=[],includeFuture=false){
    return (this.cells.get(PARKED)??[]).filter(record=>
      record.t1===Infinity&&(includeFuture||record.t0<=at+EPS)&&!excluded.includes(record.owner))
      .map(record=>record.box);
  }
  earliest(entries,earliest,owner,waitLimit=90,ignore=[]){
    globalThis.WarehouseBudgetClock.tick(2);
    const last=earliest+waitLimit;
    const forbidden=forbiddenStarts(this.cells,entries,earliest,last,owner,ignore);
    return forbidden&&earliestUnblocked(forbidden,earliest,last);
  }
  overlappingOwners(entries,start,owner,release=new Set()){
    globalThis.WarehouseBudgetClock.tick(1);
    const owners=new Set();
    for(const entry of entries){
      const from=start+entry.t0,to=start+entry.t1;
      for(const key of entry.keys){
        for(const record of this.cells.get(key)??[]){
          review04Check();
          if(record.owner===owner||release.has(record)||to<=record.t0+EPS||from>=record.t1-EPS)continue;
          if(entry.box&&record.box&&!intersects(entry.box,record.box))continue;
          owners.add(record.owner);
        }
      }
    }
    return owners;
  }
  prepareEarliest(entries,earliest,owner,waitLimit=90,ignore=[]){
    const last=earliest+waitLimit;
    const prefix=forbiddenStarts(this.cells,entries,earliest,last,owner,ignore);
    if(!prefix)return null;
    prefix.sort(compareForbiddenStarts);
    // An earlier interval already covers every departure blocked by a contained interval.
    let count=0, latestEnd=-Infinity;
    for(const interval of prefix){
      if(interval[1]<=latestEnd)continue;
      latestEnd=interval[1];
      prefix[count++]=interval;
    }
    prefix.length=count;
    // Reuse candidate offsets during this search, before any reservation changes.
    return additions=>{
      const suffix=forbiddenStarts(this.cells,additions,earliest,last,owner,ignore);
      if(!suffix)return null;
      if(!prefix.length)return earliestUnblocked(suffix,earliest,last);
      suffix.sort(compareForbiddenStarts);
      // Prefix is sorted and immutable for this prepared query. Consume only
      // the blocked prefix of the union; do not copy or re-sort both lists.
      let start=earliest,a=0,b=0;
      while(a<prefix.length||b<suffix.length){
        review04Check();
        const usePrefix=b===suffix.length||(a<prefix.length&&compareForbiddenStarts(prefix[a],suffix[b])<=0);
        const [from,to]=usePrefix?prefix[a++]:suffix[b++];
        if(from>=start)break;
        if(to>start){
          start=to+EPS+.025;
          if(start>last)return null;
        }
      }
      return start;
    };
  }
  cleanup(time){
    for(const [key,records] of this.cells){
      const keep=records.filter(r=>key===PARKED?r.t1===Infinity:r.t1>time+EPS);
      if(keep.length)this.cells.set(key,keep);else this.cells.delete(key);
    }
  }
}
class Trip{
  constructor(type,at,heading){
    this.type=type;this.point=at;this.heading=heading;this.seconds=0;this.events=[];this.valid=true;
  }
  add(to,heading,dt,state,boxes,resources=[],done=null,car=null){
    if(!boxesClear(boxes)||!D.movementAllowed(this.point,to)||
      (car&&!car.turn&&!D.movementAllowed(car.from,car.to)))this.valid=false;
    this.events.push({from:this.point,to,fromHeading:this.heading,heading,t0:this.seconds,t1:this.seconds+dt,state,boxes,resources,done,car});
    this.point=to;this.heading=heading;this.seconds+=dt;
  }
  turn(heading,state,seconds90){
    if(heading===this.heading)return;
    const diff=Math.abs(DIRECTIONS.indexOf(heading)-DIRECTIONS.indexOf(this.heading));
    this.add(this.point,heading,seconds90*Math.min(diff,4-diff),state,[footprint(this.type,this.point,heading,radius(this.type))]);
  }
  move(to,speed,state,{reverse=false,resources=[],consist=null}={}){
    const start=this.point, span=distance(start,to);
    if(span<EPS)return;
    const dir=direction(start,to), heading=reverse?this.heading:dir;
    const count=Math.ceil(span/.55);
    for(let i=1;i<=count;i++){
      review04Check();
      const next=interpolate(start,to,i/count), p=this.point;
      const boxes=[union(footprint(this.type,p,heading),footprint(this.type,next,heading))];
      let car=null;
      if(consist){
        const vec=V[heading], offset=consist.offset;
        const from=[p[0]-vec[0]*offset,p[1]-vec[1]*offset], to=[next[0]-vec[0]*offset,next[1]-vec[1]*offset];
        boxes.push(union(footprint(consist.type,from,heading),footprint(consist.type,to,heading)));
        boxes[0]=union(boxes[0],boxes[1]);
        car={from,to,id:consist.id};
      }
      this.add(next,heading,(span/count)/(speed*terrainSpeed(interpolate(p,next,.5),dir)),state,boxes,resources,null,car);
    }
  }
  follow(path,speed,state,turn90S){
    if(!path){this.valid=false;return}
    for(const p of path.slice(1)){
      review04Check();
      if(same(this.point,p))continue;
      this.turn(direction(this.point,p),state,turn90S);
      this.move(p,speed,state);
    }
  }
  stop(dt,state,resources,done,extraBoxes=[]){
    this.add(this.point,this.heading,dt,state,[footprint(this.type,this.point,this.heading),...extraBoxes],resources,done);
  }
}
globalThis.WarehouseMotion={EPS,V,DIRECTIONS,ANGLES,turningAngle,orientedBody,bodiesOverlap,distance,same,direction,footprint,radius,rectangle,intersects,union,
  obstacles,narrowAreas,boxesClear,terrainSpeed,interpolate,findPath,staticRouteDistance,proveStaticInbound,portApproach,Reservations,Trip,review04WithDeadline,review04Check};
}

function initWarehouseCoordination(){
"use strict";

const EPS=1e-7;
const hasOverlap=(a0,a1,b0,b1)=>a0<b1-EPS&&b0<a1-EPS;
const isWait=action=>action.kind==="wait";
const isYield=action=>action.kind==="yield"||action.kind==="relocation";
const progress=action=>action.progress??(isWait(action)||isYield(action)?0:1);
const clock=()=>globalThis.WarehouseBudgetClock.budgetNow();

class TrafficHistory{
  constructor({halfLifeS=30,capacity=4096}={}){
    if(!Number.isFinite(halfLifeS)||halfLifeS<=0||!Number.isInteger(capacity)||capacity<1){
      throw new RangeError("Invalid traffic history limits");
    }
    this.halfLifeS=halfLifeS;
    this.capacity=capacity;
    this.counts=new Map();
  }
  get(key,timeS){
    const history=this.counts.get(key);
    return history?history.count*2**(-Math.max(0,timeS-history.timeS)/this.halfLifeS):0;
  }
  record(keys,timeS){
    if(!Number.isFinite(timeS))throw new RangeError("Invalid traffic sample time");
    for(const key of new Set(keys??[])){
      const prior=this.counts.get(key);
      const stamp=Math.max(timeS,prior?.timeS??timeS);
      const count=this.get(key,stamp)+2**((timeS-stamp)/this.halfLifeS);
      this.counts.delete(key);
      this.counts.set(key,{timeS:stamp,count:Math.min(32,count)});
      if(this.counts.size>this.capacity)this.counts.delete(this.counts.keys().next().value);
    }
  }
  pressure(keys,timeS){
    let total=0,count=0;
    for(const key of new Set(keys??[])){
      total+=Math.log1p(this.get(key,timeS));
      count++;
    }
    return total/Math.max(1,count);
  }
}

function trafficOverlap(action,startS,step){
  if(!hasOverlap(startS,startS+action.durationS,step.startS,step.endS))return 0;
  const keys=new Set(step.action.trafficKeys??[]);
  return (action.trafficKeys??[]).some(key=>keys.has(key))?1:0;
}

function rankGuidance(agent,action,startS,predictions,conflict=trafficOverlap){
  let predictedConflicts=0;
  for(const [id,steps] of predictions){
    if(id===agent.id)continue;
    for(const step of steps){
      if(hasOverlap(startS,startS+action.durationS,step.startS,step.endS)){
        predictedConflicts+=conflict===trafficOverlap?conflict(action,startS,step):conflict(agent,action,startS,id,step);
      }
    }
  }
  return predictedConflicts;
}

function better(a,b){
  for(let i=0;i<a.length;i++){
    if(Math.abs(a[i]-b[i])>EPS)return a[i]>b[i];
  }
  return false;
}

function scorePaths(paths,problem){
  let work=0, completed=0, finish=0, effort=0, estimate=0;
  for(const path of paths){
    let contributed=false;
    for(const {action} of path.steps){
      work+=progress(action);
      effort+=action.durationS;
      contributed||=progress(action)>0;
    }
    if(contributed){
      completed+=Number(Boolean(problem.terminal?.(path.agent,path.state)));
      const remaining=problem.lowerBound?.(path.agent,path.state)??0;
      if(Number.isFinite(remaining)&&remaining>=0)estimate+=remaining;
      finish+=path.readyAtS-path.initialReadyAtS;
    }
  }
  return [completed,work,-estimate,-finish,-effort];
}

class RollingSearch{
  constructor({swap=true,localGuidance=true,traffic=true,transitionReuse=true,anytime=true,maxEvents=24,maxExpansions=1400,jointTreeLimit=0,jointCommitAnchors=false,
    jointParkingRepair=false,waitS=.5,guidanceS=15,maxGuidanceDepth=3,trafficWeight=1,guidanceWeight=1,warmWeight=.5,now=clock}={}){
    if(!Number.isInteger(jointTreeLimit)||jointTreeLimit<0||![maxEvents,maxExpansions,maxGuidanceDepth].every(n=>Number.isInteger(n)&&n>=1)||
      ![waitS,guidanceS].every(n=>Number.isFinite(n)&&n>EPS)||
      ![trafficWeight,guidanceWeight,warmWeight].every(n=>Number.isFinite(n)&&n>=0)){
      throw new RangeError("Invalid coordinator search limits");
    }
    this.options={swap,localGuidance,traffic,transitionReuse,anytime,maxEvents,maxExpansions,waitS,guidanceS,
      maxGuidanceDepth,trafficWeight,guidanceWeight,warmWeight,jointTreeLimit,jointCommitAnchors,jointParkingRepair,now};
    this.traffic=new TrafficHistory();
    this.searchPressure=new TrafficHistory({halfLifeS:12});
    this.previous=null;
    this.transitions=new Map();
    this.transitionVersion=null;
    this.jointTrees=new Map();
  }
  recordTraversal(keys,timeS){
    if(this.options.traffic)this.traffic.record(keys,timeS);
  }
  clearGuidance(){this.previous=null}
  resetTraffic(){
    this.traffic.counts.clear();
    this.searchPressure.counts.clear();
  }
  remember(plan,versionKey){
    if(!this.options.localGuidance||!plan?.paths)return;
    const previous=this.previous?.versionKey===versionKey?this.previous.paths:[];
    const perVehicle=new Map(previous.map(path=>[path.id,path]));
    for(const path of plan.paths)perVehicle.set(path.id,path);
    this.previous={paths:[...perVehicle.values()],versionKey};
  }
  warmPaths(problem,paths,stopS){
    const previous=problem.previousPlan?{paths:problem.previousPlan.paths,versionKey:problem.previousPlan.versionKey}:this.previous;
    const forecasts=new Map();
    if(!problem.stateKey||!previous||previous.versionKey!==problem.versionKey)return forecasts;
    const former=new Map(previous.paths.map(path=>[path.id,path]));
    for(const path of paths){
      const old=former.get(path.id);
      if(!old||old.agent.goalKey!==path.agent.goalKey)continue;
      const key=problem.stateKey(path.agent,path.state);
      const suffix=old.steps.findIndex(({priorState,endS})=>
        endS>problem.nowS+EPS&&problem.stateKey(path.agent,priorState)===key);
      if(suffix>=0){
        const shift=path.readyAtS-old.steps[suffix].startS;
        forecasts.set(path.id,old.steps.slice(suffix).map(step=>({...step,
          startS:step.startS+shift,endS:step.endS+shift})).filter(step=>step.startS<stopS));
      }
    }
    return forecasts;
  }
  prepareGuidance(problem,paths,trafficScore,stopped){
    const {guidanceS,maxGuidanceDepth,guidanceWeight,warmWeight}=this.options;
    const stopS=problem.nowS+guidanceS, warm=this.warmPaths(problem,paths,stopS), forecasts=new Map(warm);
    if(!problem.guidanceCandidates)return {warm,forecasts};
    for(const path of paths){
      const forecast=[];
      let state=path.state,startS=path.readyAtS;
      for(let depth=0;depth<maxGuidanceDepth&&startS<stopS&&!stopped();depth++){
        let chosen=null,best=Infinity;
        for(const action of problem.guidanceCandidates(path.agent,state,startS,{endS:stopS})??[]){
          if(stopped())break;
          if(!validAction(action,startS,stopS))continue;
          const estimated=(action.guide??action.durationS)+trafficScore(action,startS)+
            guidanceWeight*rankGuidance(path.agent,action,startS,forecasts,problem.guidanceConflict)-
            warmWeight*Number(Boolean(warm.get(path.id)?.some(step=>step.action.id===action.id&&Math.abs(step.startS-startS)<EPS)));
          if(estimated<best){best=estimated;chosen=action}
        }
        if(!chosen)break;
        const endS=startS+chosen.durationS;
        forecast.push({action:chosen,priorState:state,startS,endS});
        state=chosen.state;
        startS=endS;
        if(problem.terminal?.(path.agent,state))break;
      }
      if(forecast.length)forecasts.set(path.id,forecast);
    }
    return {warm,forecasts};
  }
  jointGroupKey(agents){
    return JSON.stringify(agents.map(agent=>[agent.id,agent.goalKey]).sort());
  }
  jointStateKey(paths,timeS,stateKey){
    return JSON.stringify(paths.map(path=>{
      const running=path.readyAtS>timeS+EPS;
      const step=path.steps?.at(-1);
      return [path.id,stateKey(path.agent,path.state),running?Math.round(path.readyAtS*1e6):null,
        running?(step?.action.activeActionKey??step?.action.id??path.agent.activeActionKey??null):null,
        running&&this.options.jointCommitAnchors?jointTime(step?.startS??path.agent.activeStartS):null];
    }).sort());
  }
  findJointRoot(tree,key,timeS,versionKey){
    let match=null;
    function visit(node){
      if(node.key===key&&node.timeS<=timeS+EPS&&node.endS>timeS+EPS&&(node.confirmed||node.branches.length)&&
        (!match||node.timeS>match.timeS+EPS||
          (Math.abs(node.timeS-match.timeS)<=EPS&&node.branches.length&&!match.branches.length)))match=node;
    }
    if(tree?.versionKey===versionKey)walkJointTree(tree.root,visit);
    return match;
  }
  saveJointTree(groupKey,versionKey,root){
    this.jointTrees.delete(groupKey);
    this.jointTrees.set(groupKey,{versionKey,root});
    if(this.jointTrees.size>8)this.jointTrees.delete(this.jointTrees.keys().next().value);
  }
  recordCommittedGroup({agents,nowS,endS,versionKey,stateKey,committed}){
    if(!this.options.jointCommitAnchors||!this.options.jointTreeLimit||!committed.length)return null;
    const moves=new Map(committed.map(move=>[move.id,move]));
    const before=agents.map(agent=>({id:agent.id,agent,state:agent.state,readyAtS:agent.readyAtS??nowS}));
    const key=this.jointStateKey(before,nowS,stateKey);
    const groupKey=this.jointGroupKey(agents);
    const stored=this.jointTrees.get(groupKey);
    const root=stored?.versionKey===versionKey&&stored.root.key===key&&stored.root.endS>nowS+EPS?
      stored.root:{key,timeS:nowS,endS,branches:[]};
    const paths=before.map(path=>{
      const move=moves.get(path.id);
      return move?{...path,state:move.action.state,readyAtS:move.endS,steps:[move]}:path;
    });
    const compatible=root.branches.find(branch=>{
      const active=branch.moves.filter(({action})=>!isWait(action));
      return active.length===moves.size&&active.every(({id,action})=>{
        const move=moves.get(id);
        return move&&jointTime(branch.startS)===jointTime(move.startS)&&
          jointTime(branch.startS+action.durationS)===jointTime(move.endS)&&
          (action.activeActionKey??action.id)===(move.action.activeActionKey??move.action.id);
      });
    });
    const events=[nowS,...new Set(paths.map(path=>path.readyAtS).filter(time=>time>nowS+EPS&&time<endS-EPS))];
    events.sort((a,b)=>a-b);
    let previous=root, merged=0;
    for(const timeS of events){
      const checkpointKey=this.jointStateKey(paths,timeS,stateKey);
      const saved=compatible?.child;
      const child=saved?.key===checkpointKey&&Math.abs(saved.timeS-timeS)<=EPS?
        saved:{key:checkpointKey,timeS,endS,branches:[]};
      child.confirmed=true;
      if(child===saved)merged++;
      previous.execution={moves:previous===root?committed:[],child};
      previous=child;
    }
    let count=walkJointTree(root);
    while(count>this.options.jointTreeLimit){
      let discard=null;
      walkJointTree(root,node=>{
        const index=node.branches.findLastIndex(branch=>!branch.child?.confirmed);
        if(index!==-1&&(!discard||node.timeS>=discard.node.timeS))discard={node,index};
      });
      if(!discard)return null;
      discard.node.branches.splice(discard.index,1);
      count=walkJointTree(root);
    }
    this.saveJointTree(groupKey,versionKey,root);
    return {merged,nodes:count};
  }
  canContinueJointGroup(agents,timeS,versionKey,stateKey,allowAnchorOnly=true){
    const tree=this.jointTrees.get(this.jointGroupKey(agents));
    if(!tree)return false;
    const paths=agents.map(agent=>({id:agent.id,agent,state:agent.state,readyAtS:agent.readyAtS??timeS}));
    const node=this.findJointRoot(tree,this.jointStateKey(paths,timeS,stateKey),timeS,versionKey);
    const movable=new Set(agents.filter(agent=>(agent.readyAtS??timeS)<=timeS+EPS).map(agent=>agent.id));
    return Boolean((allowAnchorOnly&&node?.confirmed&&movable.size)||node?.branches.some(branch=>branch.endS>timeS+EPS&&
      branch.moves.some(({id,action})=>movable.has(id)&&!isWait(action))));
  }
  // All validity callbacks inspect the supplied tentative paths and live reservations.
  // Forecasts and traffic counts can only change ordering.
  plan(problem){
    const {nowS,horizonS,deadlineMs,agents}=problem;
    if(!Number.isFinite(nowS)||!Number.isFinite(horizonS)||horizonS<=EPS||!Number.isFinite(deadlineMs)||
      typeof problem.candidates!=="function"||typeof problem.validate!=="function"||typeof problem.validatePlan!=="function"||
      agents.some(agent=>agent.readyAtS!==undefined&&!Number.isFinite(agent.readyAtS))||
      new Set(agents.map(agent=>agent.id)).size!==agents.length){
      throw new RangeError("Invalid coordination problem");
    }
    const {swap,localGuidance,traffic,transitionReuse,anytime,maxEvents,maxExpansions,waitS,guidanceWeight,warmWeight,now}=this.options;
    const endS=nowS+horizonS;
    const stats={expansions:0,events:0,generated:0,invalid:0,rejectedPlans:0,improvements:0,
      inheritances:0,yieldMoves:0,warmPaths:0,forecastPaths:0,reusedTransitions:0,revalidatedTransitions:0,
      timedOut:false,expansionLimit:false,firstPlanMs:null,
      jointRootMatches:0,jointNodesGenerated:0,jointNodesReused:0,jointPendingExpanded:0,
      jointRetainedNodes:0,jointRevalidatedBranches:0,jointRejectedBranches:0,jointAnchorOnlyMatches:0,
      jointEffectiveResumes:0,jointRootPendingExpired:0,jointRootPendingAvailable:0,
      jointRootPendingActionRejected:0,jointRootPendingPlanRejected:0,
      jointRootPendingForecastLiveConflict:0,jointRootPendingForecastPeerConflict:0,
      jointRootPendingCommitLiveConflict:0,jointRootPendingCommitPeerConflict:0,
      jointParkingRepairAttempts:0,jointParkingRepairAccepted:0,
      jointRootPendingExpanded:0,jointRootPendingUnfinished:0,jointRootPendingUnfinishedAtDeadline:0};
    const startedAt=now();
    const stopped=()=>{
      stats.timedOut||=now()>=deadlineMs;
      return stats.timedOut||(!anytime&&best!==null);
    };
    const root=agents.map(agent=>{
      const readyAtS=Math.max(nowS,agent.readyAtS??nowS);
      return {id:agent.id,agent,initialState:agent.state,initialReadyAtS:readyAtS,state:agent.state,readyAtS,steps:[]};
    }).sort((a,b)=>(b.agent.priority??0)-(a.agent.priority??0));
    let best=null;
    const canReuse=transitionReuse&&problem.versionKey!==undefined&&typeof problem.stateKey==="function"&&
      typeof problem.reuseAction==="function";
    const treeLimit=this.options.jointTreeLimit;
    const rememberTree=Boolean(treeLimit&&canReuse);
    const groupKey=rememberTree?this.jointGroupKey(agents):null;
    const stateKey=(paths,timeS)=>this.jointStateKey(paths,timeS,problem.stateKey);
    const stored=this.jointTrees.get(groupKey);
    const oldRoot=stored?this.findJointRoot(stored,stateKey(root,nowS),nowS,problem.versionKey):null;
    if(oldRoot)stats.jointRootMatches++;
    if(oldRoot?.confirmed&&!oldRoot.branches.length)stats.jointAnchorOnlyMatches++;
    const rootPending=new Set();
    if(oldRoot&&this.options.jointCommitAnchors){
      for(const branch of oldRoot.branches){
        if(branch.expanded)continue;
        if(branch.endS<=nowS+EPS)stats.jointRootPendingExpired++;
        else rootPending.add(branch);
      }
      stats.jointRootPendingAvailable=rootPending.size;
    }
    const pendingFromPriorRound=new Set();
    walkJointTree(oldRoot,node=>{
      node.branches=node.branches.filter(branch=>branch.endS>nowS+EPS);
      for(const branch of node.branches)if(!branch.expanded)pendingFromPriorRound.add(branch);
      if(node.execution?.child?.endS<=nowS+EPS)delete node.execution;
    });
    let retained=walkJointTree(oldRoot);
    const transitionKey=path=>JSON.stringify([path.id,path.agent.goalKey,problem.stateKey(path.agent,path.state)]);
    if(this.transitionVersion!==problem.versionKey){
      this.transitions.clear();
      this.transitionVersion=problem.versionKey;
    }
    const previousTransitions=new Map(this.transitions);
    const observedTransitions=this.transitions;
    const trafficScore=traffic?(action,timeS)=>this.options.trafficWeight*(
      this.traffic.pressure(action.trafficKeys,timeS)+.5*this.searchPressure.pressure(action.trafficKeys,nowS)):()=>0;
    const guideDeadlineMs=startedAt+Math.max(0,deadlineMs-startedAt)*.15;
    const {warm,forecasts}=localGuidance?this.prepareGuidance(problem,root,trafficScore,
      ()=>stopped()||now()>=guideDeadlineMs):{warm:new Map(),forecasts:new Map()};
    stats.warmPaths=warm.size;
    stats.forecastPaths=forecasts.size;
    const view=(paths,timeS)=>({paths,nowS,endS,timeS,deadlineMs,stopped});
    const offer=(paths,timeS,revalidating=false,traceRejection,alreadyValidated=false)=>{
      if(stopped())return false;
      const candidate={...view(paths,timeS),versionKey:problem.versionKey};
      if(revalidating&&!problem.validatePlan(candidate,traceRejection)){
        stats.jointRejectedBranches++;
        return false;
      }
      if(!paths.some(path=>path.steps.some(({action})=>progress(action)>0)))return revalidating;
      const score=problem.scorePlan?.(candidate)??scorePaths(paths,problem);
      if(best&&!better(score,best.score))return revalidating;
      if(!revalidating&&!alreadyValidated&&!problem.validatePlan(candidate)){stats.rejectedPlans++;return false}
      if(now()>=deadlineMs){stats.timedOut=true;return false}
      best={paths,nowS,endS,timeS,versionKey:problem.versionKey,score};
      if(!stopped()&&best?.paths?.length)problem.eta2bAdvance?.(best);
      stats.improvements++;
      stats.firstPlanMs??=now()-startedAt;
      return true;
    };
    const searchPressure=this.searchPressure;
    const reuseChecked=new WeakSet();
    const reused=new WeakSet();
    const recordTransition=(path,action)=>{
      if(!canReuse||isWait(action))return;
      const key=transitionKey(path);
      const candidates=(observedTransitions.get(key)??[]).filter(previous=>previous.id!==action.id);
      observedTransitions.delete(key);
      observedTransitions.set(key,[action,...candidates].slice(0,4));
      if(observedTransitions.size>256)observedTransitions.delete(observedTransitions.keys().next().value);
    };
    const rank=(path,action,timeS,askedToYield)=>{
      if(isWait(action))return Infinity;
      const prediction=forecasts.get(path.id)?.some(step=>step.action.id===action.id&&Math.abs(step.startS-timeS)<EPS);
      const urgency=askedToYield&&isYield(action)?-1:0;
      const lowerBound=problem.lowerBound?.(path.agent,action.state)??0;
      const estimate=action.guide??action.durationS+(Number.isFinite(lowerBound)&&lowerBound>=0?lowerBound:0);
      return estimate+trafficScore(action,timeS)+
        guidanceWeight*rankGuidance(path.agent,action,timeS,forecasts,problem.guidanceConflict)-
        warmWeight*Number(Boolean(prediction))+urgency;
    };
    const append=(path,action,startS)=>{
      const readyAtS=startS+action.durationS;
      return {...path,state:action.state,readyAtS,
        steps:[...path.steps,{action,priorState:path.state,startS,endS:readyAtS}]};
    };
    const allowed=(path,action,timeS,context)=>{
      recordTransition(path,action);
      const cached=reused.has(action)&&!reuseChecked.has(action);
      if(cached)reuseChecked.add(action);
      if(!problem.validate(path.agent,action,timeS,path,context)){
        stats.invalid++;
        if(traffic&&!isWait(action))searchPressure.record(action.trafficKeys,nowS);
        return false;
      }
      if(cached)stats.revalidatedTransitions++;
      return true;
    };
    function* combinations(paths,ready,timeS,options,askedToYield=new Set(),inherited=new Set()){
      if(stopped())return;
      if(!ready.length){yield paths;return}
      const [index,...remaining]=ready, path=paths[index];
      const context=view(paths,timeS);
      // Cache candidate sets only for this immutable event state. Validation still sees each branch.
      if(!options.has(index)){
        const actions=[];
        if(canReuse){
          for(const old of previousTransitions.get(transitionKey(path))??[]){
            if(stopped())break;
            const action=problem.reuseAction(path.agent,path.state,timeS,old,context);
            if(!validAction(action,timeS,endS))continue;
            reused.add(action);
            actions.push(action);
            stats.reusedTransitions++;
          }
        }
        // Validate startup alternatives without depending on another agent moving.
        // This supplies a safe incumbent before enumerating joint branches.
        const considerIndependent=action=>{
          if(!anytime||root.length<2||timeS!==nowS||!progress(action)||stopped())return;
          const initial=root[index];
          if(!allowed(initial,action,timeS,view(root,timeS)))return;
          const independent=root.slice();
          independent[index]=append(initial,action,timeS);
          offer(independent,timeS);
        };
        actions.forEach(considerIndependent);
        for(const action of problem.candidates(path.agent,path.state,timeS,context)??[]){globalThis.WarehouseBudgetClock.tick(3);
          if(stopped())break;
          if(validAction(action,timeS,endS)){
            if(actions.includes(action))continue;
            actions.push(action);
            stats.generated++;
            considerIndependent(action);
          }
        }
        options.set(index,actions);
      }
      const candidates=options.get(index).map(action=>({action,rank:rank(path,action,timeS,askedToYield.has(path.id))}));
      candidates.sort((a,b)=>a.rank-b.rank);
      const first=candidates[0]?.action;
      if(swap&&first&&problem.blockers&&!inherited.has(index)){
        const blockers=new Set(problem.blockers(path.agent,first,timeS,path,context)??[]);
        const inheritedIndices=remaining.filter(other=>blockers.has(paths[other].id));
        if(inheritedIndices.length){
          stats.inheritances+=inheritedIndices.length;
          const asked=new Set([...askedToYield,...inheritedIndices.map(other=>paths[other].id)]);
          const bumped=new Set([...inherited,index]);
          const order=[...inheritedIndices,index,...remaining.filter(other=>!blockers.has(paths[other].id))];
          yield* combinations(paths,order,timeS,options,asked,bumped);
          return;
        }
      }
      const running=paths.filter(other=>other.readyAtS>timeS+EPS).map(other=>other.readyAtS);
      const wakeS=Math.min(endS,running.length?Math.min(...running):timeS+waitS);
      const wait=problem.wait?.(path.agent,path.state,timeS,wakeS-timeS,context);
      if(validAction(wait,timeS,endS))candidates.push({action:wait});
      // A dormant agent keeps its terminal hold. Another action completion can wake it.
      const choices=[...candidates.map(({action})=>action),null];
      for(const action of choices){
        if(stopped())return;
        if(stats.expansions>=maxExpansions){stats.expansionLimit=true;return}
        stats.expansions++;
        if(!action){yield* combinations(paths,remaining,timeS,options,askedToYield,inherited);continue}
        if(!allowed(path,action,timeS,context))continue;
        if(stopped())return;
        if(isYield(action))stats.yieldMoves++;
        const next=paths.slice();
        next[index]=append(path,action,timeS);
        yield* combinations(next,remaining,timeS,options,askedToYield,inherited);
      }
    }
    function movesFrom(before,after){
      return after.flatMap((path,index)=>path===before[index]?[]:
        [{id:path.id,action:path.steps.at(-1).action}]);
    }
    const motionIdentities=new WeakMap();
    function signature(moves){
      return JSON.stringify(moves.map(({id,action})=>{
        let motion=motionIdentities.get(action);
        if(motion===undefined){
          motion=action.trip?.events.map(event=>[event.to,event.heading,event.t1])??null;
          motionIdentities.set(action,motion);
        }
        return [id,action.id,action.durationS,motion];
      }));
    }
    function restore(paths,timeS,record){
      if(timeS>=record.endS-EPS)return null;
      const next=paths.slice();
      for(const {id,action:old} of record.moves){
        const index=next.findIndex(path=>path.id===id);
        const path=next[index];
        if(!path||path.readyAtS>timeS+EPS||problem.terminal?.(path.agent,path.state))return null;
        const context=view(next,timeS);
        const action=isWait(old)?problem.wait?.(path.agent,path.state,timeS,old.durationS,context):
          problem.reuseAction(path.agent,path.state,timeS,old,context);
        if(!validAction(action,timeS,Math.min(endS,record.endS))||!allowed(path,action,timeS,context))return null;
        next[index]=append(path,action,timeS);
      }
      return next;
    }
    // Change one participant of the reported conflict. Peers keep their saved
    // action or terminal hold. Check the complete new event against live rules.
    function repairPeerConflict(before,restored,timeS,peerIds){
      const choices=[];
      for(const id of new Set(peerIds)){
        if(stopped())return null;
        const index=before.findIndex(path=>path.id===id);
        const path=before[index];
        if(!path||path.readyAtS>timeS+EPS||problem.terminal?.(path.agent,path.state))continue;
        const baseline=restored.slice();
        baseline[index]=path;
        const old=restored[index]===path?null:restored[index].steps.at(-1).action;
        const oldKey=old&&signature([{id,action:old}]);
        const actions=[];
        for(const action of problem.candidates(path.agent,path.state,timeS,view(baseline,timeS))??[]){
          if(stopped())return null;
          if(validAction(action,timeS,endS)&&signature([{id,action}])!==oldKey)actions.push(action);
          if(actions.length===3)break;
        }
        if(old)actions.push(null);
        choices.push({index,path,baseline,actions});
      }
      // Alternate participants so a long candidate list cannot starve a peer.
      for(let slot=0;slot<4;slot++)for(const {index,path,baseline,actions} of choices){
        if(stopped()||stats.expansions>=maxExpansions)return null;
        if(slot>=actions.length)continue;
        const action=actions[slot];
        const next=baseline.slice();
        if(action)next[index]=append(path,action,timeS);
        if(!next.some((p,i)=>p!==before[i]&&progress(p.steps.at(-1).action)>0))continue;
        stats.expansions++;
        stats.jointParkingRepairAttempts++;
        const context=view(next,timeS);
        const actionsValid=next.every((p,i)=>{
          if(p===before[i])return true;
          if(stopped())return false;
          const peers=next.slice();
          peers[i]=before[i];
          return allowed(before[i],p.steps.at(-1).action,timeS,view(peers,timeS));
        });
        if(!actionsValid)continue;
        if(!stopped()&&problem.validatePlan({...context,versionKey:problem.versionKey})&&!stopped()){
          stats.jointParkingRepairAccepted++;
          return next;
        }
      }
      return null;
    }
    function* alternatives(paths,ready,timeS,node){
      const seen=new Set();
      if(node){
        // Unexamined successors take priority over previously visited branches.
        const saved=node.branches.slice().sort((a,b)=>Number(a.expanded)-Number(b.expanded));
        for(const record of saved){
          if(stopped())return;
          const outcome=restore(paths,timeS,record);
          stats.jointRevalidatedBranches++;
          if(!outcome){
            stats.jointRejectedBranches++;
            if(rootPending.delete(record))stats.jointRootPendingActionRejected++;
            continue;
          }
          seen.add(record.signature);
          yield {paths:outcome,record,inheritedPending:pendingFromPriorRound.has(record)&&!record.expanded};
        }
      }
      for(const outcome of combinations(paths,ready,timeS,new Map())){
        if(!node||outcome===paths){
          yield {paths:outcome};
          continue;
        }
        const moves=movesFrom(paths,outcome);
        const key=signature(moves);
        if(seen.has(key))continue;
        seen.add(key);
        let record;
        if(retained<treeLimit&&moves.some(({action})=>!isWait(action))){
          record={moves,signature:key,startS:timeS,endS,expanded:false,child:null};
          node.branches.push(record);
          stats.jointNodesGenerated++;
          retained++;
        }
        yield {paths:outcome,record};
      }
    }
    function frame(paths,afterS,depth,incoming=null,prior=null){
      while(depth<maxEvents&&!stopped()){globalThis.WarehouseBudgetClock.tick(10);
        // The next event comes from actual action readiness. Held agents can retry at it.
        const timeS=Math.min(...paths.filter(path=>path.readyAtS>afterS+EPS).map(path=>path.readyAtS));
        if(timeS>=endS-EPS)return null;
        const ready=[];
        for(const [index,path] of paths.entries()){
          if(path.readyAtS<=timeS+EPS&&!problem.terminal?.(path.agent,path.state))ready.push(index);
        }
        if(ready.length){
          stats.events++;
          let node=null;
          if(rememberTree&&(incoming||depth===0)){
            const key=stateKey(paths,timeS);
            const known=incoming?.child??prior;
            if(known?.key===key&&timeS<known.endS-EPS){
              node=known;
              node.endS=endS;
              stats.jointNodesReused++;
            }else{
              node={key,timeS,endS,branches:[]};
              if(!incoming)retained=1;
            }
          }
          const iterator=alternatives(paths,ready,timeS,node);
          return {paths,timeS,depth,node,iterator,next:null};
        }
        afterS=timeS;
        depth++;
      }
      return null;
    }
    function prefetch(frame){
      if(frame?.node&&!stopped()&&!stats.expansionLimit&&!frame.next){
        frame.next=frame.iterator.next();
      }
    }
    const initial=frame(root,nowS-2*EPS,0,null,oldRoot);
    const frontier=initial?[initial]:[];
    for(let head=0;head<frontier.length&&!stopped()&&!stats.expansionLimit;head++){globalThis.WarehouseBudgetClock.tick(10);
      const current=frontier[head], next=current.next??current.iterator.next();
      current.next=null;
      if(next.done)continue;
      let {paths,record,inheritedPending}=next.value;
      const revalidating=inheritedPending&&this.options.jointCommitAnchors;
      const rejectedBefore=stats.jointRejectedBranches;
      let peerIds;
      const traceRejection=revalidating&&rootPending.has(record)?(metric,ids)=>{
        stats[metric]++;
        if(metric==="jointRootPendingForecastPeerConflict"||metric==="jointRootPendingCommitPeerConflict")peerIds=ids;
      }:undefined;
      const valid=paths!==current.paths&&offer(paths,current.timeS,revalidating,traceRejection);
      if(typeof problem.aligned04Advance==="function"&&now()<deadlineMs)
        problem.aligned04Advance({stockBest:best,now,deadlineMs});
      if(revalidating&&(!valid||stopped())){
        if(stats.jointRejectedBranches>rejectedBefore&&rootPending.delete(record))stats.jointRootPendingPlanRejected++;
        const repair=this.options.jointParkingRepair&&peerIds&&repairPeerConflict(current.paths,paths,current.timeS,peerIds);
        if(!repair){
          prefetch(current);
          frontier.push(current);
          continue;
        }
        paths=repair;
        record=null;
        offer(paths,current.timeS,false,undefined,true);
      }
      if(record){
        record.expanded=true;
        if(inheritedPending)stats.jointPendingExpanded++;
        if(revalidating){
          stats.jointEffectiveResumes++;
          if(rootPending.delete(record))stats.jointRootPendingExpanded++;
        }
      }
      const successor=frame(paths,current.timeS,current.depth+1,record);
      if(successor){
        if(record&&successor.node)record.child=successor.node;
        prefetch(successor);
        frontier.push(successor);
      }
      // Materialize one first unexamined branch without retaining a generator
      // across calls. The next round will rebuild and validate it.
      prefetch(current);
      frontier.push(current);
    }
    if(initial?.node){
      this.saveJointTree(groupKey,problem.versionKey,initial.node);
      stats.jointRetainedNodes=walkJointTree(initial.node);
    }
    stats.jointRootPendingUnfinished=rootPending.size;
    if(stats.timedOut)stats.jointRootPendingUnfinishedAtDeadline=rootPending.size;
    return {...(best??{paths:[],nowS,endS,timeS:nowS,versionKey:problem.versionKey,score:null}),stats};
  }
}

const jointTime=value=>Number.isFinite(value)?Math.round(value*1e6):null;

function walkJointTree(root,visit=()=>{}){
  const seen=new Set();
  let pending=0;
  function walk(node){
    if(!node||seen.has(node))return;
    seen.add(node);
    visit(node);
    walk(node.execution?.child);
    for(const branch of node.branches){
      if(branch.child)walk(branch.child);
      else pending++;
    }
  }
  walk(root);
  return seen.size+pending;
}

function validAction(action,startS,endS){
  return action&&Number.isFinite(action.durationS)&&action.durationS>EPS&&startS+action.durationS<=endS+EPS&&
    action.state!==undefined;
}

globalThis.WarehouseCoordination={RollingSearch,TrafficHistory,rankGuidance};
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseCoordination;
}

function initWarehouseCoordinationWorld(){
"use strict";
if(typeof module==="object"&&module.exports)require("./coordination-dispatch.js");
const D=WarehouseData, M=WarehouseMotion;
const MAX_AGENTS=6, MAX_NEW_ORDERS=4;
// This is a promotion age, never a minimum time to wait for more freight.
const PRIORITY_WAIT_S=30, PICKUP_MARGIN_S=8;
const metricNames=["rounds","timeouts","committedPlans","committedPrefixes","assignedOrders",
  "continuations","blockerAgents","detourPrefixes","yieldPrefixes","fallbackPrefixes","validationFailures","candidatePrefixes","searchMs","validationMs",
  "batchPrioritySelections","deadlinePrioritySelections","priorityCommittedBatches","priorityCommittedOrders"];
const stateKey=(_agent,state)=>JSON.stringify([keyOf(state),state.cargo.map(order=>order.id),
  state.remaining.map(order=>[order.id,state.status.get(order)])]);
const keyOf=({at,heading})=>at.join(",")+"/"+heading;
const trafficKeys=event=>M.distance(event.from,event.to)<=M.EPS?[]:[
  M.interpolate(event.from,event.to,.5).map(value=>Math.floor(value/2)).join(",")+"/"+M.direction(event.from,event.to)
];

function conflicts(left,right,onConflict){
  for(const a of left.entries)for(const b of right.entries){
    M.review04Check?.();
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
  const started=globalThis.WarehouseBudgetClock.budgetNow();
  if(started+12>=atDeadline)return false;
  const end=Math.min(started+2,atDeadline-10);
  const budget=()=>globalThis.WarehouseBudgetClock.budgetNow()<end;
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
  const deadline=Math.min(limit,globalThis.WarehouseBudgetClock.budgetNow()+12);
  if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline || !M.same(v.at,state.at) || v.heading!==state.heading) return null;
  const port=world.portMap.get(delivery.deliveryPortId);
  if(!port)return null;
  const target={port,approach:M.portApproach(port),pickup:false,order:delivery};
  const choices=controller.candidates(agent,state,now,deadline,[],target,true);
  let action;
  try{const first=choices.next();if(first.done)return null;action=first.value;}
  finally{choices.return?.();}
  if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline||!action?.trip||action.kind!=='service')return null;
  const {trip}=action;
  const start=world.bookings.earliest([...action.entries,...action.parking],now,v.id,controller.horizonS-action.durationS);
  if(!Number.isFinite(start)||globalThis.WarehouseBudgetClock.budgetNow()>=deadline)return null;
  const prepared=world.prepareDeliveryPrefix(v,trip,trip.events.length,agent.orders,{
    exactStart:start,joint:true,horizonS:controller.horizonS,deadlineMs:deadline
  });
  if(!prepared||prepared.booking.start!==start||globalThis.WarehouseBudgetClock.budgetNow()>=deadline)return null;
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
    this.search=new WarehouseCoordination.RollingSearch({
      localGuidance:world.scenario.coordinationLocalGuidance!==false,
      traffic:world.scenario.coordinationTraffic!==false,
      jointTreeLimit:world.scenario.coordinationJointTree===true?256:0,
      jointCommitAnchors:world.scenario.coordinationJointTree===true&&world.scenario.coordinationCommitAnchors===true,
      jointParkingRepair:world.scenario.coordinationJointTree===true&&world.scenario.coordinationCommitAnchors===true&&world.scenario.coordinationJointParkingRepair===true,
      guidanceS:this.horizonS,maxEvents:12,maxExpansions:450
    });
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
    const occupied=this.world.bookings.parkedBoxes(this.world.time,[vehicle.id,...excluded],true);
    return this.holds.filter(hold=>(!hold.owner||hold.owner===vehicle.id)&&hold.vehicleTypes.includes(vehicle.type)&&
      !occupied.some(box=>M.intersects(box,M.footprint(vehicle.type,hold.at,hold.heading))))
      .sort((a,b)=>M.distance(a.at,at)-M.distance(b.at,at));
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
    let yielded=0;
    if(target?.port){
      const stageItems=state.remaining.filter(order=>state.status.get(order)===(target.pickup?"reserved":"onboard"));
      const nextPortIndex=stageItems.findIndex(order=>(target.pickup?order.pickupPortId:order.deliveryPortId)!==target.port.id);
      const items=nextPortIndex<0?stageItems:stageItems.slice(0,nextPortIndex);
      const work=target.pickup?"pickupS":"dropoffS";
      for(let count=items.length;count>=1&&yielded<2&&globalThis.WarehouseBudgetClock.budgetNow()<deadline;count--){
        const batch=items.slice(0,count);
        if(M.distance(state.at,target.approach)/speed+batch.reduce((sum,item)=>sum+item[work],0)+3>horizon)continue;
        const base=start();
        world.visit(base,vehicle,target.port,batch,target.pickup,state.cargo,true);
        if(!fit(base))continue;
        const after=target.pickup?[...state.cargo,...batch]:state.cargo.filter(order=>!batch.includes(order));
        const tailSpeed=D.movementSpeed(vehicle.type,after);
        const targets=available.filter(hold=>base.seconds+M.distance(base.point,hold.at)/tailSpeed<horizon).slice(0,7);
        if(!world.nearbyDispatch&&!target.pickup){
          targets.sort((a,b)=>M.distance(a.at,vehicle.home)-M.distance(b.at,vehicle.home));
        }
        for(const hold of targets){
          if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline||yielded===2)break;
          const trip=Object.assign(new M.Trip(vehicle.type,base.point,base.heading),base,{events:[...base.events]});
          world.drive(trip,hold.at,vehicle,target.pickup?"deliveryDrive":"stagingDrive",after,true,hold.heading);
          trip.turn(hold.heading,"stagingDrive",turn90S);
          if(!fit(trip))continue;
          const action=this.action(agent,state,trip,"service/"+target.port.id+"/"+keyOf(hold)+"/"+count,
            "service",(target.pickup?35:60)*count);
          if(action){yielded++;yield action}
        }
      }
    }
    if(serviceOnly||globalThis.WarehouseBudgetClock.budgetNow()>=deadline)return;
    let ranked;
    if(target){
      const rankingVehicle={...vehicle,at:state.at,heading:state.heading,cargo:state.cargo};
      ranked=WarehouseCoordinationParking.rank(world,rankingVehicle,target.port??target.approach,10);
      if(target.home)ranked=[...available.filter(hold=>M.same(hold.at,vehicle.home)),...ranked];
    }else ranked=agent.yielding?available.slice(0,12):[];
    const visited=new Set();
    const tried=agent.visitedPoses;
    const current=target?M.staticRouteDistance(vehicle.type,state.at,target.approach):0;
    for(const hold of ranked){
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline||yielded>=3)break;
      const key=keyOf(hold);
      if(visited.has(key)||tried.has(hold.at.join(","))||M.distance(state.at,hold.at)<.4||M.distance(state.at,hold.at)/speed>horizon)continue;
      visited.add(key);
      const remaining=target?M.staticRouteDistance(vehicle.type,hold.at,target.approach):0;
      if(target&&remaining>=current-.25)continue;
      const trip=start();
      world.drive(trip,hold.at,vehicle,target?stage:"stagingDrive",state.cargo,true,hold.heading);
      if(!trip.valid)continue;
      trip.turn(hold.heading,stage,turn90S);
      if(!fit(trip))continue;
      const improvement=target?current-remaining:0;
      const action=this.action(agent,state,trip,"hold/"+key,target?"travel":"yield",
        target?Math.max(1,Math.min(20,improvement)):.05);
      if(action){yielded++;yield action}
    }
    // A certified stop that temporarily adds distance can open a new route.
    // Try it only on the actual boundary, and retain the visited stops for this goal.
    if(time!==world.time||!target||!vehicle.prefixOrders||yielded>=2)return;
    for(const hold of available.slice().sort((a,b)=>M.distance(state.at,a.at)-M.distance(state.at,b.at)).slice(0,20)){
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadline||yielded>=3)break;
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
        candidates.push({order,vehicle,batch,tryBy,due,attempts,travelS,
          lastAttempt:this.priorityRetries.get(order)??-Infinity});
      }
    }
    return candidates.sort((a,b)=>Number(b.due)-Number(a.due)||a.lastAttempt-b.lastAttempt||
      a.tryBy-b.tryBy||b.batch.length-a.batch.length||a.travelS-b.travelS||
      a.vehicle.id.localeCompare(b.vehicle.id))[0]??null;
  }
  selectAgents(ready,blockerIds=[],roundDeadline=Infinity){
    const ordinary=this.world.scenario.experimentalUrgentSlot===true?[]:null;
    const world=this.world;
    const waiting=[...world.pending.values()].flat().sort((a,b)=>a.releaseAtS-b.releaseAtS);
    const edit=this.metrics.onlineDispatch?WarehouseCoordinationDispatch.propose(world,ready,waiting,this.onlineRetryAt,
      globalThis.WarehouseBudgetClock.budgetNow()+this.budgetMs*.1):null;
    if(edit){
      this.onlineRetryAt.set(edit.order,world.time+9);
      ready=ready.filter(v=>v!==edit.vehicle&&v!==edit.donor);
    }
    const ongoing=ready.filter(v=>v.prefixOrders||v.coordinationHomebound===true);
    if(ongoing.length)this.fairTurn%=ongoing.length;
    const active=[...ongoing.slice(this.fairTurn),...ongoing.slice(0,this.fairTurn)].slice(0,MAX_AGENTS-2);
    if(ongoing.length)this.fairTurn=(this.fairTurn+active.length)%ongoing.length;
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
    const oldest=waiting.slice(0,MAX_NEW_ORDERS-1);
    const later=waiting.slice(oldest.length);
    const rotation=later.length?Math.floor(world.time/1.5)%later.length:0;
    const tail=[...later.slice(rotation),...later.slice(0,rotation)];
    const ranked=this.metrics.rounds%3===2?[...tail,...oldest]:[...oldest,...tail];
    for(const order of ranked){
      if(agents.length>=MAX_AGENTS-1)break;
      if(dispatched.has(order))continue;
      const inlet=world.portMap.get(order.pickupPortId);
      const options=ready.filter(v=>!v.prefixOrders&&!v.coordinationHomebound&&v.energy>27&&
        (world.canCarry?world.canCarry(order,v):order.eligibleTypes.includes(v.type))&&!agents.some(agent=>agent.vehicle===v));
      options.sort((a,b)=>{
        const eta=v=>M.distance(v.at,inlet.at)/D.transportProfiles[v.type].emptyMps;
        const repeat=v=>world.scenario.firstRound&&world.time<72&&world.metrics.dispatched.has(v.id)?12:0;
        return eta(a)+repeat(a)-eta(b)-repeat(b)||a.id.localeCompare(b.id);
      });
      if(!options.length)continue;
      const attempts=this.retries.get(order)??0;
      const vehicle=options[attempts%Math.min(12,options.length)];
      const hadRetry=ordinary!==null&&this.retries.has(order);
      this.retries.set(order,attempts+1);
      const batch=world.cargoBatch(vehicle,order.pickupPortId,order).filter(item=>!dispatched.has(item));
      for(const item of batch)dispatched.add(item);
      const agent=this.agent(vehicle,batch,50+Math.min(45,world.time-order.releaseAtS));
      agents.push(agent);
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
  schedule(){return globalThis.WarehouseBudgetClock.withClock(this.world.budgetClock,()=>this.scheduleLogicalBody());}
  scheduleLogicalBody(){
    const world=this.world, now=world.time;
    const ready=world.robots.filter(v=>!v.plan&&["idle","awaitingPrefix"].includes(v.phase)&&
      (world.scenario.fault?.robotId!==v.id||world.fault?.phase==="done"));
    for(const v of ready){
      if(v.energy<=27&&v.nextPlan<=now&&!v.prefixOrders){
        v.nextPlan=now+3;
        world.charge(v);
      }
    }
    const available=ready.filter(v=>!v.plan);
    if(!available.length||(!available.some(v=>v.prefixOrders||v.coordinationHomebound)&&
      ![...world.pending.values()].some(queue=>queue.length)))return;
    if(!this.holds)this.holds=WarehouseCoordinationParking.init(world);
    const wallStarted=globalThis.WarehouseBudgetClock.wallNow();
    const started=globalThis.WarehouseBudgetClock.budgetNow(), deadlineMs=started+this.budgetMs;
    const blockers=this.probeBlockers(available,started+this.budgetMs*.17);
    const versionKey=world.fault?.phase??"normal";
    const agents=this.continueGroup(this.selectAgents(available,blockers,deadlineMs),available,versionKey);
    if(!agents.length)return;
    const byId=new Map(agents.map(agent=>[agent.id,agent]));
    const movable=agents.filter(agent=>!agent.locked);
    const released=new Set(movable.flatMap(agent=>agent.vehicle.hold));
    const excluded=movable.map(agent=>agent.id);
    const knownBlocker=this.knownBlocker?.(now,released);
    const searchDeadline=deadlineMs-Math.min(65,this.budgetMs*.35);
    const generationDeadline=started+(searchDeadline-started)*.58;
    const aligned04=this[Symbol.for("copatrol.review04.aligned-active-native-round.v1")];
    let round04, current04=true, proposed04;
    const books04=world.bookings;
    const openNote04=ctx=>{
      if(!aligned04||takeSendTrial?.action||!ctx.stockBest?.paths?.length||ctx.now()>=searchDeadline)return;
      if(round04===undefined)round04=aligned04.open({controller:this,agents,nowS:now,versionKey,searchDeadline,
        sameSnapshot:()=>current04&&world.time===now&&world.bookings===books04})??null;
      round04?.advance(ctx);
    };
    const optionCache=new Map();
    const safeTakeSend=world.scenario.coordinationSafeTakeSend===true;
    let takeSendTrial=null;
    const options=(agent,state,time,limit,allowTakeSend=true)=>{
      const key=[agent.id,keyOf(state),state.remaining.map(order=>state.status.get(order)).join(","),time].join("|");
      if(optionCache.has(key))return optionCache.get(key);
      const safe=[...this.candidates(agent,state,time,limit,[])];
      let candidates=safe;
      // Native route and hold checks already exclude this vehicle.
      // Retrying with only its own ID cannot add a distinct candidate.
      const excludesPeer=excluded.length>1||(excluded.length===1&&excluded[0]!==agent.id);
      if(safe.length<2&&(excludesPeer||world.coordinationPathExclusions?.length)&&globalThis.WarehouseBudgetClock.budgetNow()<limit){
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
      if(safeTakeSend&&allowTakeSend&&!takeSendTrial&&state===agent.state&&time===now&&limit-globalThis.WarehouseBudgetClock.budgetNow()>=5){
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
      if(globalThis.WarehouseBudgetClock.budgetNow()<limit||candidates.length)optionCache.set(key,candidates);
      this.metrics.candidatePrefixes+=candidates.length;
      if(time===now&&state===agent.state&&typeof this.review04ObserveOriginalRootOptions==='function')
        this.review04ObserveOriginalRootOptions({agent,state,timeS:time,limitMs:limit,options:Object.freeze(candidates.slice())});
      return candidates;
    };
    const eta2b=world.scenario.eta2b===true?this[Symbol.for("copatrol.eta2b.closed-pair.v1")]?.(
      {controller:this,available,agents,byId,started,searchDeadline,deadlineMs}):null;
    this.metrics.rounds++;
    const previousForRecovery=this.search.previous;
    let result;
    try{
      for(const agent of movable){
        if(globalThis.WarehouseBudgetClock.budgetNow()>=generationDeadline)break;
        options(agent,agent.state,now,generationDeadline);
      }
      result=this.search.plan({nowS:now,horizonS:this.lookaheadS,deadlineMs:searchDeadline,agents,
        eta2bAdvance:eta2b?.step,
        aligned04Advance:aligned04?openNote04:undefined,
        candidates:(agent,state,time)=>options(agent,state,time,searchDeadline),
        guidanceCandidates:(agent,state,time)=>agent.locked?[]:options(agent,state,time,globalThis.WarehouseBudgetClock.budgetNow()),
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
      this.metrics.searchMs+=globalThis.WarehouseBudgetClock.wallNow()-wallStarted;
    }
    eta2b?.seal(result);
    const validationStarted=globalThis.WarehouseBudgetClock.wallNow();
    if(movable.length<agents.length&&result?.stats.jointRootMatches)this.metrics.jointInFlightRootMatches++;
    if(result?.stats)for(const [key,value] of Object.entries(result.stats)){
      if(key==="jointRetainedNodes")this.metrics.jointTreePeakNodes=Math.max(this.metrics.jointTreePeakNodes,value);
      if(typeof value==="number")this.metrics.search[key]=(this.metrics.search[key]??0)+value;
    }
    const accepted=[];
    const onReject=reason=>{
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
    const recordCommit=()=>{firstCommit??=globalThis.WarehouseBudgetClock.wallNow()-wallStarted};
    let committed=[];
    let stockPrepared2b=false;
    if(!takeSendTrial?.action&&!proposed04&&eta2b?.ready()){prepareStock04();stockPrepared2b=true;}
    const eta2bCommitted=!(takeSendTrial?.action||proposed04)&&eta2b?.publish({result,accepted});
    if(eta2bCommitted){
      recordCommit();
      this.metrics.validationMs+=globalThis.WarehouseBudgetClock.wallNow()-validationStarted;
      const elapsed2b=globalThis.WarehouseBudgetClock.wallNow()-wallStarted;
      this.metrics.roundMs.push(elapsed2b);
      this.metrics.firstCommitMs.push(firstCommit);
      if(globalThis.WarehouseBudgetClock.budgetNow()-started>=this.budgetMs||result?.stats?.timedOut)this.metrics.timeouts++;
      return;
    }
    const optionalCommitDeadline04=Math.min(deadlineMs,searchDeadline+Math.min(12,(deadlineMs-searchDeadline)*.25));
    if(proposed04&&!takeSendTrial?.action&&globalThis.WarehouseBudgetClock.budgetNow()<optionalCommitDeadline04){
      const trial04=aligned04.prepare(proposed04,{result,deadlineMs:optionalCommitDeadline04,byId,released});
      if(trial04){
        const changed04=this.commit(trial04.prepared,optionalCommitDeadline04,recordCommit,{allOrNone:true,still:trial04.still});
        if(changed04.length){
          result=trial04.result;
          committed=changed04;
          aligned04.published(trial04,changed04);
        }else aligned04.declined(proposed04,'native-strict-commit-rejected');
      }
    }
    if(!committed.length){if(!stockPrepared2b)prepareStock04();committed=accepted.length?this.commit(accepted,deadlineMs,recordCommit):[];}
    if(committed.length){
      const paths=result.paths.filter(path=>committed.some(({agent})=>agent.id===path.id));
      this.search.remember({...result,paths},versionKey);
    }
    const missedUnload=attemptedUnload&&!committed.some(({agent})=>agent===takeSendTrial.agent)&&
      !takeSendTrial.agent.vehicle.plan;
    if(missedUnload&&committed.length&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs){
      // Keep the peer bookings just committed; check the stock alternatives
      // against the actual, current table. Never publish the refused OUT plan.
      const stockOptions=()=>takeSendTrial.stock;
      const recovered=this.safeFallback([takeSendTrial.agent],stockOptions,deadlineMs,onReject,recordCommit);
      if(recovered.length)committed=[...committed,...recovered];
    }
    if(!committed.length&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs){
      const fallbackOptions=safeTakeSend?(agent,state,time,limit)=>
        takeSendTrial?.action&&agent===takeSendTrial.agent?takeSendTrial.stock:options(agent,state,time,limit,false):options;
      committed=this.safeFallback(movable,fallbackOptions,deadlineMs,onReject,recordCommit);
    }
    if(!committed.length&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs){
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
    aligned04?.afterCommit({committed,deadlineMs});
    this.metrics.validationMs+=globalThis.WarehouseBudgetClock.wallNow()-validationStarted;
    const elapsed=globalThis.WarehouseBudgetClock.wallNow()-wallStarted;
    this.metrics.roundMs.push(elapsed);
    if(firstCommit!==null)this.metrics.firstCommitMs.push(firstCommit);
    if(globalThis.WarehouseBudgetClock.budgetNow()-started>=this.budgetMs||result?.stats?.timedOut)this.metrics.timeouts++;
  }
  // Last-chance recovery for one onboard order; normal search and commits run first.
  recoverFutureParking(agents,previous,versionKey,cachedRoot,deadlineMs,recordCommit){
    const world=this.world, now=world.time, table=world.bookings;
    if(world.scenario.coordinationFutureParkingRecovery===false||world.coordinationPathExclusions?.length||
      previous?.versionKey!==versionKey||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
    for(const agent of agents){
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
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
      if(!normal||normal.some(hasOut)||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)continue;
      // Require one exact future row that intersects the old service route at its old departure.
      let blocker=null;
      for(const entry of old.action.entries??[]){
        if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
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
      // A private view omits just this exact not-yet-active footprint from
      // candidate geometry. Preparation and commit below use the real table.
      const side=Object.create(world), view=Object.create(table);
      side.bookings=view;side.pathMemo=new Map();side.footprintKeys=new WeakMap();
      side.directPairPathContexts=new Map();
      view.parkedBoxes=(at,excluded,future)=>{
        const boxes=table.parkedBoxes(at,excluded,future);
        if(!future||at+M.EPS>=blocker.t0)return boxes;
        const active=table.parkedBoxes(at,excluded,false);
        if(active.some(box=>M.intersects(box,blocker.box)))return boxes;
        return boxes.filter(box=>box!==blocker.box);
      };
      const fork=Object.assign(Object.create(this),{world:side,tripKeys:new WeakMap(),nextTripKey:this.nextTripKey});
      for(const action of fork.candidates(agent,state,now,deadlineMs,[],target,true)){
        if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
        if(!hasOut(action)||now+action.durationS>blocker.t0+M.EPS||
          !action.entries.some(e=>e.box&&M.intersects(e.box,blocker.box)))continue;
        const trip=action.trip, entries=[...action.entries,...action.parking];
        if(table.overlappingOwners(entries,now,vehicle.id).size)continue;
        const prepared=world.prepareDeliveryPrefix(vehicle,trip,trip.events.length,orders,
          {exactStart:now,joint:true,horizonS:this.horizonS,deadlineMs});
        if(!prepared||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
        if(this.metrics.jointTreeLimit)this.nextTripKey=Math.max(this.nextTripKey,fork.nextTripKey);
        const committed=this.commit([{agent,prepared,action}],deadlineMs,recordCommit);
        if(committed.length)this.metrics.futureParkingRecovery=(this.metrics.futureParkingRecovery??0)+1;
        return committed;
      }
      return [];
    }
    return [];
  }
  probeBlockers(ready,deadline){
    const world=this.world;
    const ongoing=ready.filter(vehicle=>vehicle.prefixOrders||vehicle.coordinationHomebound);
    const vehicle=ongoing[this.fairTurn%ongoing.length];
    if(!vehicle)return [];
    const agent=this.agent(vehicle,vehicle.prefixOrders??[],100);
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
    if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs||world.coordinationPathExclusions?.length||!this.holds||
      orders.some(order=>order.status!=="delivered"&&(!Number.isFinite(order.releaseAtS)||
        world.time+this.horizonS+8>=order.releaseAtS+600||
        (order.status==="reserved"&&world.time+this.horizonS+8>=order.releaseAtS+D.pickupLimitS))))return [];
    const {dock,from}=parkingCandidate;
    // Keep every pickup/delivery already present in this prefix and only trim a
    // travel tail. Find one most recent pre-certified pose; never try another.
    let cut=0;
    for(let i=trip.events.length-2;i>=0;i--){
      const e=trip.events[i];
      if(trip.events[i+1].done||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)break;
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
    if(!checked||checked.booking.start>start+M.EPS||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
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
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)break;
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
      return first>=0?b.score[first]-a.score[first]:a.start-b.start;
    });
    let chargeRetry=null;
    for(const {agent,action,start} of possible){
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)break;
      const {trip}=action, {vehicle,orders}=agent;
      const chargeExplain=!chargeRetry&&world.scenario.legalChargeHold===true&&
        !agent.dispatchEdit&&!agent.dispatchPriority&&!agent.locked&&!agent.yielding&&
        vehicle.phase==="awaitingPrefix"&&vehicle.prefixOrders&&orders.length&&
        ["travel","service"].includes(action.kind)&&trip.events.length>=2?{docks:[]}:undefined;
      const prepared=world.prepareDeliveryPrefix(vehicle,trip,trip.events.length,orders,
        {horizonS:this.horizonS,deadlineMs,onReject,joint:true,exactStart:start,
          dispatchEdit:agent.dispatchEdit,chargeExplain});
      if(!prepared){
        if(chargeExplain?.parkingCandidate)chargeRetry={agent,action,start,parkingCandidate:chargeExplain.parkingCandidate};
        continue;
      }
      const committed=this.commit([{agent,prepared,action}],deadlineMs,recordCommit);
      if(committed.length){this.metrics.fallbackPrefixes++;return committed}
    }
    // All stock fallback alternatives have already had their usual chances.
    const retryClock=legalChargeRetryClock.get(this);
    if(chargeRetry&&retryClock!==now&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs){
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
    while(accepted.length&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs){
      const released=new Set(accepted.flatMap(({agent})=>agent.vehicle.hold));
      const routes=accepted.map(({agent,prepared:{booking}})=>{
        const {vehicle}=agent, {start,pathEntries,parking}=booking;
        const existing=start>now+M.EPS?this.occupied(vehicle.at,vehicle.heading,vehicle,now-start,0):[];
        return {start,entries:[...existing,...pathEntries,...parking]};
      });
      const feasible=accepted.filter(({agent},index)=>{
        const {entries,start}=routes[index];
        if(agent.dispatchEdit&&!WarehouseCoordinationDispatch.valid(world,agent.vehicle,agent.orders,agent.dispatchEdit))return false;
        return !world.bookings.overlappingOwners(entries,start,agent.id,released).size&&
          routes.every((other,otherIndex)=>index===otherIndex||!conflicts(routes[index],other));
      });
      if(feasible.length<accepted.length){if(strict04?.allOrNone)return [];accepted=feasible;continue}
      // Move any optional D* detour metric probe ahead of the first write.
      const detours04=new Set();
      if(strict04){
        for(const {agent,prepared} of accepted){
          if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)return [];
          if((agent.state.remaining.length > 0)&&!prepared.prefix.events.some(event=>event.done)){
            const goal=this.target(agent.state,agent),vehicle=agent.vehicle;
            if(goal&&M.staticRouteDistance(vehicle.type,prepared.prefix.point,goal.approach)>=
              M.staticRouteDistance(vehicle.type,agent.state.at,goal.approach)-.25)detours04.add(agent);
          }
        }
      }
      if(globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs||(strict04&&!strict04.still()))break;
      for(const {agent,prepared} of accepted){
        for(const hold of agent.vehicle.hold)hold.t1=prepared.booking.start;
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
}

initWarehouseMotion();initWarehouseCoordination();initWarehouseCoordinationWorld();
const Controller=globalThis.WarehouseCoordinationWorld.Controller;
const eta2bBind=(()=>{
const KEY=Symbol.for("copatrol.eta2b.closed-pair.v1");
'use strict';
// CoPatrol_通用评价标准.md §0–1. Native stage has verified both
// complete service plans; timing rules are deliberately independent of
// native rolling search's own heuristic/candidate order.
const levels=[[10,1],[15,2],[60,3],[120,5],[Infinity,8]];
function penalty(late){
 if(!Number.isFinite(late)||late<0)return NaN;
 let at=0,out=0;
 for(const [end,rate] of levels){out+=Math.max(0,Math.min(late,end)-at)*rate;if(late<=end)break;at=end;}
 return out+10*Math.min(1,Math.max(0,(late-2)/3));
}
function makeCommonEvaluation({deadlineFor,lowerLayers,onComparison=()=>{},closedSingleOutEpsilonS=0}={}){
 if(typeof deadlineFor!=='function')throw TypeError('verified final OUT deadline source required');
 function record(before,after){
  if(!before.length||before.length!==after.length)return {status:'unknown',reason:'unpaired-affected-scope'};
  const key=r=>r?.order?.id??r?.id;
  const prev=new Map(before.map(x=>[key(x),x])), used=new Set(), rows=[];
  if(prev.size!==before.length)return {status:'unknown',reason:'duplicate-affected-order'};
  for(const b of after){
   const id=key(b),a=prev.get(id),due=deadlineFor(b.order??a?.order,id);
   if(!id||!a||used.has(id)||![a.out,b.out,due].every(Number.isFinite))
    return {status:'unknown',reason:'affected-final-out-or-deadline-unknown'};
   const left=Math.max(a.out-due,0),right=Math.max(b.out-due,0);
   rows.push({id,due,beforeOut:a.out,afterOut:b.out,left,right,oldPoints:penalty(left),newPoints:penalty(right)});
   used.add(id);
  }
  const tally=(field)=>rows.reduce((a,b)=>a+b[field],0),oldPoints=tally('oldPoints'),newPoints=tally('newPoints');
  const introduced=rows.some(x=>x.left===0&&x.right>0);
  const added=rows.reduce((s,x)=>s+Math.max(x.right-x.left,0),0);
  const recovered=rows.reduce((s,x)=>s+Math.max(x.left-x.right,0),0);
  const multiple=added<=10?5:8;
  const metric={rows,oldPoints,newPoints,added,recovered,oldLate:rows.filter(x=>x.left>0).length,newLate:rows.filter(x=>x.right>0).length};
  if(closedSingleOutEpsilonS>0&&rows.length===1&&Math.abs(rows[0].beforeOut-rows[0].afterOut)<=closedSingleOutEpsilonS)return {...metric,status:"equal",reason:"closed-single-out-within-epsilon"};
  if(introduced&&(added>15||recovered<added*multiple))return {...metric,status:'worse',reason:'added-lateness-not-compensated',multiple};
  if(newPoints!==oldPoints)return {...metric,status:newPoints<oldPoints?'better':'worse',reason:'total-final-out-penalty'};
  const worst=side=>rows.map(x=>x[side]).sort((a,b)=>b-a);
  const a=worst('left'),b=worst('right'),index=a.findIndex((x,i)=>x!==b[i]);
  if(index>=0)return {...metric,status:b[index]<a[index]?'better':'worse',reason:'lateness-tail'};
  const status=lowerLayers?.({before,after,metric});
  if(!['better','equal','worse'].includes(status))return {...metric,status:'unknown',reason:'later-layers-not-proven'};
  return {...metric,status,reason:'verified-later-layers'};
 }
 return Object.freeze({record,approvedCompare:(before,after)=>{const r=record(before,after);onComparison(r);return r.status==='better';},
  // Direct OUT price is a component, not itself a full acceptance decision.
  directGain:(order,oldOut,newOut)=>{const due=deadlineFor(order,order?.id);return [due,oldOut,newOut].every(Number.isFinite)?
   penalty(Math.max(0,oldOut-due))-penalty(Math.max(0,newOut-due)):undefined;}});
}

function makeFinalScore({deadlineFor,approvedEarlyOutPoints,onComparison}={}){
 const common=makeCommonEvaluation({deadlineFor,onComparison,closedSingleOutEpsilonS:1e-7,lowerLayers:({metric})=>{
  if(metric.rows.length!==1)return 'unknown';
  const {id,due,beforeOut,afterOut,left,right}=metric.rows[0];
  if(beforeOut===afterOut)return 'equal';
  // Lateness above has already been compared by the common scorer.
  if(left!==0||right!==0||typeof approvedEarlyOutPoints!=='function')return 'unknown';
  const before=approvedEarlyOutPoints({orderId:id,dueS:due,outS:beforeOut});
  const after=approvedEarlyOutPoints({orderId:id,dueS:due,outS:afterOut});
  if(!Number.isFinite(before)||!Number.isFinite(after))return 'unknown';
  return after===before?'equal':after>before?'better':'worse';
 }});
 function record(before,after){
  const same=Array.isArray(before)&&Array.isArray(after)&&before.length===1&&after.length===1&&before[0]?.order===after[0]?.order;
  if(!same||!before[0].order?.id||![before[0].out,after[0].out].every(Number.isFinite))
    return {status:'unknown',reason:'closed-single-order-final-out-required'};
  return common.record(before,after);
 }
 return Object.freeze({record,approvedCompare:(before,after)=>record(before,after).status==='better'});
}

'use strict';
// Native World staging and all-or-nothing publication. Isolated; the stock
// Controller does not call it yet. Caller supplies already validated trigger,
// complete paired scoring and the existing Controller's original deadline.
function makeNativeGroupTransaction({World,M,D,stageController,controllerFresh,weakSet,weakDelete}){
 const txs=new WeakMap(),E=M.EPS,stop=Symbol('2b native deadline');
 const fallback=reason=>({status:'fallback',reason});
 const ready=(v,w)=>v&&w.byId.get(v.id)===v&&!v.plan&&!v.cargo.length&&
  v.phase===(v.prefixOrders?'awaitingPrefix':'idle');
 const writable=(target,key)=>{
  const d=Object.getOwnPropertyDescriptor(target,key);
  return d?.writable===true||(!d&&Object.getPrototypeOf(target)===Object.prototype&&
   !Object.getOwnPropertyDescriptor(Object.prototype,key)&&Object.isExtensible(target));
 };
 const finite=Number.isFinite;
 function stage({world:w,decision,specs,deadlineMs,horizonS,now=()=>globalThis.WarehouseBudgetClock.budgetNow(),controller,startedMs,incumbentProof=false}){
  const check=()=>{if(now()>=deadlineMs||globalThis.WarehouseBudgetClock.budgetNow()>=deadlineMs)throw stop;};
  if(!(w instanceof World)||!finite(deadlineMs)||!finite(horizonS)||horizonS<=0||
   !['worse-final-out','proven-new-opportunity'].includes(decision?.kind)||decision?.status!=='verified'||
   !Array.isArray(decision.rows)||!Array.isArray(specs)||!specs.length)return fallback('no-complete-approved-pair');
  try{
   check();
   const time=w.time,cal=w.bookings,owners=new Map(),byId=new Map(w.byId),oldOrders=new Set(),rows=new Map();
   if(!(cal instanceof M.Reservations))return fallback('native-calendar-required');
   for(const x of decision.rows){
    check();if(!x?.order||rows.has(x.order)||!finite(x.out))return fallback('malformed-pair');
    rows.set(x.order,x);
   }
   for(const [o,r] of rows){
    check();const v=w.byId.get(o.carrier),to=w.byId.get(r.vehicle);
    if(o.status!=='reserved'||o.firstPickupStartS!=null||!ready(v,w)||!ready(to,w)||
      !v.prefixOrders?.includes(o)||!v.orderIds.includes(o.id)||
      !w.canCarry(o,to)||o.parcel&&(o.parcel.status!=='reserved'||o.parcel.carrier!==v.id))
      return fallback('native-custody-unavailable');
    oldOrders.add(o);owners.set(v.id,v);owners.set(to.id,to);
   }
   if(![...rows.keys()].some(o=>o.id===decision.orderId))return fallback('trigger-outside-group');
   const snapV=new Map(),snapO=new Map(),actualSpecs=new Map();
   for(const [id,v] of owners){
    check();const orderlist=v.prefixOrders??[];
    if(orderlist.some(o=>!oldOrders.has(o))||v.orderIds.length!==orderlist.length||
     !orderlist.every(o=>v.orderIds.includes(o.id)))return fallback('outstanding-custody-unproved');
    snapV.set(v,[v.at,v.at.slice(),v.heading,v.energy,v.phase,v.plan,v.cargo,v.hold,v.prefixOrders,
     orderlist.slice(),v.orderIds,v.orderIds.slice(),v.destination,v.hold.slice()]);
    byId.set(id,{...v,prefixOrders:[],orderIds:[],hold:[]});
   }
   for(const o of oldOrders){check();snapO.set(o,[o.status,o.carrier,o.firstPickupStartS,o.parcel,o.parcel?.status,o.parcel?.carrier]);}
   for(const s of specs){
    check();const v=byId.get(s.vehicle?.id);
    if(!v||!owners.has(v.id)||actualSpecs.has(v.id)||!(s.trip instanceof M.Trip)||
      !Array.isArray(s.orders)||!s.orders.length||!finite(s.start)||s.start<time-E)
      return fallback('route-bounds');
    const distinct=new Set(s.orders);
    if(distinct.size!==s.orders.length||s.orders.some(o=>rows.get(o)?.vehicle!==v.id))return fallback('route-custody');
    actualSpecs.set(v.id,s);
   }
   for(const o of oldOrders){
    check();if(!actualSpecs.get(rows.get(o).vehicle)?.orders.includes(o))return fallback('missing-dependent-route');
   }
   if(!incumbentProof&&![...oldOrders].some(o=>rows.get(o).vehicle!==o.carrier))return fallback('no-custody-change');
   // Copy the index, replace aliases only for participants' departing holds.
   // Other records, incl parked Symbol bucket aliases, stay the exact same objects.
   const originalHolds=new Map(),copies=new Map(),shadowCal=new M.Reservations(),entries=[];
   for(const [id,v] of owners){
    check();const spec=actualSpecs.get(id);
    for(const h of v.hold){
     check();if(h.owner!==id||h.t1!==Infinity||!Array.isArray(h.keys)||
      h.keys.some(k=>!cal.cells.get(k)?.includes(h)))return fallback('hold-binding');
     originalHolds.set(h,h.t1);
     if(spec){if(spec.start<h.t0-E)return fallback('hold-release-before-arrival');
      const copy={...h,t1:spec.start};copies.set(h,copy);byId.get(id).hold.push(copy);
     }else byId.get(id).hold.push(h);
    }
   }
   for(const [k,rr] of cal.cells){
    check();const saved=[];
    const ll=rr.map(r=>{check();saved.push([r,r.t0,r.t1,r.owner,r.box,r.box?.slice(),r.keys,r.keys.slice()]);return copies.get(r)??r;});
    entries.push([k,rr,saved]);shadowCal.cells.set(k,ll);
   }
   const shadow=Object.create(w,{bookings:{value:shadowCal},byId:{value:byId},pathMemo:{value:new Map()},
    footprintKeys:{value:new WeakMap()},directPairPathContexts:{value:new Map()}});
   const prepare=World.prototype.prepareDeliveryPrefix,recharge=World.prototype.canRechargeFrom;
   const prepared=new Map();
   for(const [id,s] of actualSpecs){
    check();const v=byId.get(id), orderRefs=s.orders.map(o=>({...o,carrier:id}));
    const refs=new Map(s.orders.map((o,i)=>[o,orderRefs[i]])),live=new Map(orderRefs.map((o,i)=>[o,s.orders[i]]));
    v.phase='awaitingPrefix';v.prefixOrders=orderRefs;v.orderIds=orderRefs.map(o=>o.id);
    const trip=Object.assign(Object.create(Object.getPrototypeOf(s.trip)),s.trip,{events:s.trip.events.map(e=>{
     check();return e.done?.order?{...e,done:{...e.done,order:refs.get(e.done.order)}}:{...e};
    })});
    const certified=prepare.call(shadow,v,trip,trip.events.length,orderRefs,{horizonS,deadlineMs,exactStart:s.start,joint:true});
    check();if(!certified)return fallback('native-prefix-validation');
    const {prefix,booking}=certified;
    for(const t of orderRefs){
     check();const acts=prefix.events.filter(e=>{check();return e.done?.order===t;});
     const [p,d]=acts;
     if(acts.length!==2||p.done.kind!=='pickup'||d.done.kind!=='delivery'||
      (t.leg===1||d.done.port!==(t.parcel?.deliveryPortId??t.deliveryPortId))||
      Math.abs(booking.start+d.t1-rows.get(live.get(t)).out)>E)return fallback('incomplete-native-final-out');
    }
    const wait=s.start>time+E?shadowCal.blocks([M.footprint(v.type,v.at,v.heading)],[],0,s.start-time):[];
    if(shadowCal.overlappingOwners(wait,time,id).size||
       shadowCal.overlappingOwners([...booking.pathEntries,...booking.parking],booking.start,id).size)
      return fallback('native-live-or-peer-conflict');
    if(wait.length)shadowCal.add(wait,time,id);
    shadowCal.add(booking.pathEntries,booking.start,id);
    const hold=shadowCal.add(booking.parking,booking.start,id);
    prefix.events=prefix.events.map(e=>{check();return e.done?.order?
      {...e,done:{...e.done,order:live.get(e.done.order)}}:e;});
    prefix.deliveryMission=true;
    const label=s.orders.map(x=>x.id).join(' / ');
    prepared.set(id,{v,hold,plan:{trip:prefix,start:booking.start,until:booking.start+prefix.seconds,index:0,label,deliveryPrefix:true},
      label,orders:s.orders.slice()});
   }
   // Validate charging after all peer paths/parking are installed in shadow.
   for(const {v,plan} of prepared.values()){
    check();const t=plan.trip,energy=v.energy-shadow.predictEnergy(t);
    if(!recharge.call(shadow,v,t,[],plan.until,energy,deadlineMs))return fallback('joint-charge-unconfirmed');
   }
   check();
   const expected={w,time,cal,entries,snapV,snapO,deadlineMs,now,fault:w.fault,faultPhase:w.fault?.phase};
   const writes=[[w,'bookings',shadowCal]];
   const dispatched=new Set(w.metrics.dispatched);
   for(const [id,v] of owners){
    check();const x=prepared.get(id);
    if(x){dispatched.add(id);writes.push([v,'prefixOrders',x.orders],[v,'orderIds',x.orders.map(o=>o.id)],
     [v,'hold',x.hold],[v,'plan',x.plan],[v,'destination',x.label],[v,'phase','awaitingPrefix']);
     const first=x.plan.trip.events[0];
     if(first.done?.kind==='pickup'&&x.plan.start+first.t0<=time+E)
      writes.push([first.done.order,'firstPickupStartS',x.plan.start+first.t0]);}
    else {writes.push([v,'prefixOrders',null],[v,'orderIds',[]],[v,'destination',null],[v,'phase','idle']);}
   }
   for(const [o,row] of rows){
    check();writes.push([o,'carrier',row.vehicle]);if(o.parcel)writes.push([o.parcel,'carrier',row.vehicle]);
   }
   writes.push([w.metrics,'dispatched',dispatched]);
   expected.metrics=w.metrics;expected.dispatched=w.metrics.dispatched;expected.dispatchedSet=[...w.metrics.dispatched];
   if(incumbentProof)return {status:'fully-validated-incumbent'};
   const bridge=stageController({world:w,controller,startedMs,owners,prepared,rows,check});
   if(!bridge)return fallback('controller-bridge-unverified');
   writes.push(...bridge.writes);
   const newToken={};txs.set(newToken,{expected,writes,bridge});
   return {status:'staged-native-group',token:newToken};
  }catch(err){if(err===stop)return fallback('native-deadline');throw err;}
 }
 function publish(world,token){
  const record=txs.get(token);if(!record)return false;txs.delete(token);
  const {expected:e,writes,bridge}=record,w=world;
  const timeOk=()=>e.now()<e.deadlineMs&&globalThis.WarehouseBudgetClock.budgetNow()<e.deadlineMs;
  const sameArray=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
  if(!timeOk()||w!==e.w||w.time!==e.time||w.bookings!==e.cal||w.metrics!==e.metrics||
   w.fault!==e.fault||w.fault?.phase!==e.faultPhase||w.metrics.dispatched!==e.dispatched||!sameArray([...e.dispatched],e.dispatchedSet)||
   w.bookings.cells.size!==e.entries.length)return false;
  for(const [k,aa,saved] of e.entries){
   if(!timeOk()||w.bookings.cells.get(k)!==aa||aa.length!==saved.length)return false;
   for(let i=0;i<aa.length;i++){
    const r=aa[i],[ref,t0,t1,owner,box,boxContents,keys,keyContents]=saved[i];
    if(!timeOk()||r!==ref||r.t0!==t0||r.t1!==t1||r.owner!==owner||r.box!==box||r.keys!==keys||
     (box&&!sameArray(box,boxContents))||!sameArray(keys,keyContents))return false;
   }
  }
  for(const [v,s] of e.snapV){
   if(!timeOk()||w.byId.get(v.id)!==v||v.at!==s[0]||!sameArray(v.at,s[1])||v.heading!==s[2]||v.energy!==s[3]||
    v.phase!==s[4]||v.plan!==s[5]||v.cargo!==s[6]||v.cargo.length||v.hold!==s[7]||v.prefixOrders!==s[8]||
    !sameArray(v.prefixOrders??[],s[9])||v.orderIds!==s[10]||!sameArray(v.orderIds,s[11])||v.destination!==s[12]||!sameArray(v.hold,s[13]))return false;
  }
  for(const [o,s] of e.snapO){
   if(!timeOk()||o.status!==s[0]||o.carrier!==s[1]||o.firstPickupStartS!==s[2]||o.parcel!==s[3]||
    o.parcel?.status!==s[4]||o.parcel?.carrier!==s[5])return false;
  }
  if(!controllerFresh(bridge,timeOk))return false;
  if(bridge.transitionRefresh){
   const next=prepareLatestTransitions(bridge.transitionRefresh,timeOk);
   if(!next)return false;
   writes.push([bridge.search,'transitions',next]);
  }
  if(writes.some(([o,k])=>!writable(o,k))||!timeOk())return false;
  // No native commit calls, callbacks or accessors between first and last write.
  for(const [o,k,v] of writes)o[k]=v;
  for(const [map,key,,value] of bridge.weak)value===undefined?weakDelete(map,key):weakSet(map,key,value);
  return true;
 }
 return {stage,publish};
}

const weakGet=Function.call.bind(WeakMap.prototype.get),weakSet=Function.call.bind(WeakMap.prototype.set),weakDelete=Function.call.bind(WeakMap.prototype.delete);
const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
function stageController({world,controller:c,startedMs,owners,prepared,rows,check},Controller,M){
 if(!(c instanceof Controller)||c.world!==world||!Number.isFinite(startedMs)||startedMs>globalThis.WarehouseBudgetClock.budgetNow()||
    !(c.poses instanceof WeakMap)||!(c.committedActions instanceof WeakMap)||!(c.tripKeys instanceof WeakMap))return null;
 const search=c.search,metrics=c.metrics,affected=new Set(owners.keys()),writes=[],slots=[],weak=[];
 const put=(o,k,value)=>{check();slots.push([o,k,o[k]]);writes.push([o,k,value]);};
 const setWeak=(map,key,v)=>{check();weak.push([map,key,weakGet(map,key),v]);};
 const mapFresh=[];
 function filtered(map,match){
  const snapshot=[],next=new Map();
  for(const [k,v] of map){check();snapshot.push([k,v]);if(!match(k))next.set(k,v);}
  mapFresh.push([map,snapshot]);return next;
 }
 const previous=search.previous;
 if(previous){
  if(!Array.isArray(previous.paths))return null;
  put(search,'previous',{...previous,paths:previous.paths.filter(path=>{check();return !affected.has(path.id);})});
 }
 const groupKeys=k=>JSON.parse(k).some(([id])=>affected.has(id));
 const transitionKey=k=>affected.has(JSON.parse(k)[0]);
 put(search,'jointTrees',filtered(search.jointTrees,groupKeys));
 // Ordinary search may legitimately refresh this cache after staging 2B.
 // Remember identity now; the immutable replacement is made at publish.
 let transitionRefresh=null;
 if(metrics.jointTreeLimit)put(search,'transitions',filtered(search.transitions,transitionKey));
 else {
  const map=search.transitions;
  if(!(map instanceof Map))return null;
  check();
  slots.push([search,'transitions',map],[metrics,'jointTreeLimit',metrics.jointTreeLimit]);
  transitionRefresh={map,affected};
 }
 let nextKey=c.nextTripKey;
 if(!Number.isSafeInteger(nextKey))return null;
 let continued=0,reassigned=0;
 const traceRows=[];
 for(const [order,row] of rows){
  check();if(order.carrier!==row.vehicle)reassigned++;
  traceRows.push({orderId:order.id,from:order.carrier,to:row.vehicle,outForecast:row.out});
 }
 for(const [id,v] of owners){
  check();const row=prepared.get(id);
  if(!row){
   setWeak(c.poses,v,undefined);setWeak(c.committedActions,v,undefined);
   put(v,'coordinationHomebound',false);continue;
  }
  const agent=Controller.prototype.agent.call(c,v,row.orders,0),plan=row.plan,trip=plan.trip;
  if(v.prefixOrders)continued++;
  put(v,'coordinationHomebound',agent.homebound&&!M.same(trip.point,v.home));
  setWeak(c.poses,v,{goal:agent.poseGoal,visited:new Set([...([...agent.visitedPoses].slice(-5)),v.at.join(',')])});
  if(metrics.jointTreeLimit){
   const activeActionKey=++nextKey,kind='service',id='2b-native:'+agent.goalKey;
   setWeak(c.tripKeys,trip,activeActionKey);
   const action={id,kind,activeActionKey,state:Controller.prototype.actionState.call(c,agent.state,trip,kind)};
   setWeak(c.committedActions,v,{agent,id:agent.id,action,plan,trip,startS:plan.start,endS:plan.until});
  }else setWeak(c.committedActions,v,undefined);
 }
 put(c,'nextTripKey',nextKey);
 for(const [key,delta] of [['committedPlans',1],['committedPrefixes',prepared.size],['reassignedOrders',reassigned],['continuations',continued]]){
  if(!Number.isFinite(metrics[key]))return null;
  put(metrics,key,metrics[key]+delta);
 }
 if(metrics.jointTreeLimit){
  if(!Number.isFinite(metrics.jointCommitGroups))return null;
  put(metrics,'jointCommitGroups',metrics.jointCommitGroups+1);
 }
 // No cache is populated as a falsely remembered search tree. Only proven
 // actual plan/action anchors and an atomic private audit receipt are emitted.
 if(!Array.isArray(c.twoBAudit))return null;
 const audit=c.twoBAudit,priorAudit=audit.slice();
 put(c,'twoBAudit',[...priorAudit,{tick:world.time,startedMs,preparedAfterMs:globalThis.WarehouseBudgetClock.budgetNow()-startedMs,
  orders:traceRows,plans:[...prepared].map(([vehicle,x])=>({vehicle,plan:x.plan,trip:x.plan.trip}))}]);
 return {c,world,search,metrics,slots,writes,mapFresh,transitionRefresh,weak,poses:c.poses,committedActions:c.committedActions,tripKeys:c.tripKeys,
  previousPaths:previous?.paths,previousSnapshot:previous?.paths?.slice(),audit,priorAudit};
}
function prepareLatestTransitions({map,affected},timeOk){
 const next=new Map();
 for(const [key,value] of map){
  if(!timeOk()||typeof key!=='string')return null;
  let parts;
  try{parts=JSON.parse(key);}catch{return null;}
  if(!Array.isArray(parts)||parts.length!==3||typeof parts[0]!=='string')return null;
  if(!affected.has(parts[0]))next.set(key,value);
 }
 return timeOk()?next:null;
}
function controllerFresh(b,timeOk){
 const c=b.c;
 if(!timeOk()||b.world.coordination!==c||c.search!==b.search||c.metrics!==b.metrics||c.poses!==b.poses||
   c.committedActions!==b.committedActions||c.tripKeys!==b.tripKeys||!same(b.audit,b.priorAudit)||
   b.previousPaths&&!same(b.previousPaths,b.previousSnapshot))return false;
 for(const [o,k,v] of b.slots)if(!timeOk()||o[k]!==v)return false;
 for(const [map,prior] of b.mapFresh){
  if(!timeOk()||map.size!==prior.length)return false;let n=0;
  for(const [k,v] of map){if(!timeOk()||k!==prior[n][0]||v!==prior[n++][1])return false;}
 }
 for(const [map,key,old] of b.weak)if(!timeOk()||weakGet(map,key)!==old)return false;
 return timeOk();
}
function createControllerBridge({World,Controller,M,D,consumeStock}){
 const native=makeNativeGroupTransaction({World,M,D,weakSet,weakDelete,controllerFresh,
  stageController:context=>stageController(context,Controller,M)});
 function stage({controller,startedMs,deadlineMs,signal,incumbent,alternative,approvedCompare,now,stockToken}){
  const world=controller?.world, fits=()=>Number.isFinite(deadlineMs)&&
   (now??(()=>globalThis.WarehouseBudgetClock.budgetNow()))()<deadlineMs&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs;
  const fallback=reason=>({status:'fallback',reason});
  if(!fits()||world?.coordination!==controller||signal?.status!=='verified'||
     !['worse-final-out','proven-new-opportunity'].includes(signal.kind)||!signal.nativeEvidence||
     typeof approvedCompare!=='function'||!incumbent?.rows||!alternative?.rows)return fallback('native-paired-trigger-unavailable');
  const a=new Map(incumbent.rows.map(x=>[x.order,x])), b=new Map(alternative.rows.map(x=>[x.order,x]));
  if(a.size!==incumbent.rows.length||b.size!==alternative.rows.length||a.size!==b.size||
     ![...a].every(([order,row])=>b.has(order)&&order.carrier===row.vehicle))return fallback('paired-affected-scope-unavailable');
  const args={world,controller,startedMs,deadlineMs,horizonS:controller.horizonS,now};
  const decision={status:'verified',kind:signal.kind,orderId:signal.orderId};
  if(!consumeStock(stockToken,controller,incumbent,fits))return fallback('native-incumbent-witness-unavailable');
  const proposed=native.stage({...args,decision:{...decision,rows:alternative.rows},specs:alternative.specs});
  if(proposed.status!=='staged-native-group')return proposed;
  // Approved comparison is outside the atomic section. Only emit a token
  // after both native branches and this source policy succeed.
  if(!fits()||approvedCompare(incumbent.rows.map(x=>({...x})),alternative.rows.map(x=>({...x})))!==true||!fits())
   return fallback('stock-preferred-or-native-deadline');
  return proposed;
 }
 return {stage,publish:native.publish};
}

function createReuseBridge({World,Controller,M,D}){
 // Executed only on a verified isolated baseline. Pin is filled from the
 // previously validated bridge; the bridge itself pins the atomic writer.
 const tokens=new WeakMap();
 const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
 const consumeStock=(token,c,incumbent,fits)=>{
  const p=tokens.get(token);if(!p)return false;
  tokens.delete(token);
  return fits()&&p.c===c&&p.incumbent===incumbent&&p.fresh();
 };
 const native=createControllerBridge({World,Controller,M,D,consumeStock});
 function certifyStock(controller,incumbent,deadlineMs,within,frame={}){
  const w=controller?.world, spec=incumbent?.specs?.[0],row=incumbent?.rows?.[0];
  if(!(w instanceof World)||incumbent?.rows?.length!==1||incumbent?.specs?.length!==1||
     spec?.orders?.length!==1||row?.order!==spec.orders[0]||row?.vehicle!==spec.vehicle?.id||!within())return null;
  const {vehicle,trip,start}=spec, order=row.order;
  const cal=w.bookings, now=w.time, holds=vehicle.hold.slice(), at=vehicle.at.slice(), heading=vehicle.heading, energy=vehicle.energy;
  const scope=vehicle.prefixOrders, ids=vehicle.orderIds, holdRef=vehicle.hold, cargo=vehicle.cargo;
  const fault=w.fault, faultPhase=fault?.phase;
  const parcel=order.parcel;
  const fresh=()=>w.coordination===controller&&w.time===now&&w.bookings===cal&&w.fault===fault&&w.fault?.phase===faultPhase&&
    w.byId.get(vehicle.id)===vehicle&&!vehicle.plan&&vehicle.phase==='awaitingPrefix'&&vehicle.energy===energy&&
    same(vehicle.at,at)&&vehicle.heading===heading&&vehicle.hold===holdRef&&same(holds,holdRef)&&
    vehicle.prefixOrders===scope&&same(scope??[],[order])&&vehicle.orderIds===ids&&same(ids,[order.id])&&
    vehicle.cargo===cargo&&!cargo.length&&order.status==='reserved'&&order.carrier===vehicle.id&&order.firstPickupStartS==null&&
    order.parcel===parcel&&(!parcel||parcel.status==='reserved'&&parcel.carrier===vehicle.id&&parcel.firstPickupStartS==null);
  if(!fresh()||!(trip instanceof M.Trip)||!Number.isFinite(row.out))return null;
  const result=M.review04WithDeadline(within,()=>{
    const prepared=World.prototype.prepareDeliveryPrefix.call(w,vehicle,trip,trip.events.length,[order],
     {exactStart:start,joint:true,horizonS:controller.horizonS,deadlineMs,
      [Symbol.for("copatrol.15a.current-route-fence.v2")]:spec.ordinaryFence?"native-group":undefined});
    if(!prepared||!within()||!fresh())return null;
    const acts=prepared.prefix.events.filter(e=>e.done?.order===order);
    if(acts.length!==2||acts[0].done.kind!=='pickup'||acts[1].done.kind!=='delivery'||
       acts[1].done.port!==(parcel??order).deliveryPortId||Math.abs(start+acts[1].t1-row.out)>M.EPS)return null;
    const b=prepared.booking,wait=start>now+M.EPS?cal.blocks([M.footprint(vehicle.type,vehicle.at,heading)],[],0,start-now):[];
    if(cal.overlappingOwners(wait,now,vehicle.id).size||
       cal.overlappingOwners([...b.pathEntries,...b.parking],start,vehicle.id).size)return null;
    return prepared;
  },frame);
  if(!result.completed||!result.value||!within()||!fresh())return null;
  const token={};tokens.set(token,{c:controller,incumbent,fresh});
  return {token,prepared:result.value};
 }
 return {...native,certifyStock};
}

const finite=Number.isFinite;
const held=(v,o)=>v?.phase==='awaitingPrefix'&&!v.plan&&!v.cargo.length&&v.prefixOrders?.length===1&&
 v.prefixOrders[0]===o&&v.orderIds.length===1&&v.orderIds[0]===o.id&&o.status==='reserved'&&
 o.carrier===v.id&&o.firstPickupStartS==null&&(o.parcel??o).firstPickupStartS==null;
const free=v=>v?.phase==='idle'&&!v.plan&&!v.nextPlanPending&&!v.coordinationHomebound&&
 !v.cargo.length&&!v.orderIds.length&&!v.prefixOrders?.length&&v.energy>27;
function finalOut(steps,order){
 let first=null,out=null;
 for(const {action,startS} of steps??[])for(const e of action.trip?.events??[]){
  if(e.done?.order!==order)continue;
  if(e.done.kind==='pickup'&&e.done.port===order.pickupPortId&&first===null)first=startS+e.t1;
  else if(e.done.kind==='delivery'&&e.done.port===(order.parcel??order).deliveryPortId&&first!==null&&out===null)out=startS+e.t1;
  else return null;
 }
 return finite(first)&&finite(out)&&out>first?out:null;
}
function assemble(steps,M,horizonS){
 if(!steps?.length)return null;
 const a=steps.findIndex(x=>x.action.trip),b=steps.findLastIndex(x=>x.action.trip);
 // Explicit waiting before departure is checked by native start booking.
 // Terminal wait is replaced by the same native indefinite terminal hold.
 if(a<0||steps.slice(0,a).some(x=>x.action.kind!=='wait')||steps.slice(b+1).some(x=>x.action.kind!=='wait'))return null;
 steps=steps.slice(a,b+1);
 const first=steps[0],root=first.action.trip,start=first.startS;
 if(!(root instanceof M.Trip)||!root.events.length||!finite(start))return null;
 if(steps.length===1&&root.valid&&root.seconds<=horizonS+M.EPS)return {trip:root,start};
 let tail=null,end=0;
 const joined=new M.Trip(root.type,root.events[0].from,root.events[0].fromHeading);
 for(const step of steps){
  const t=step.action.trip,at=step.startS-start;
  if(!(t instanceof M.Trip)||!t.valid||!t.events.length||t.type!==root.type||Math.abs(at-end)>M.EPS||
   (tail&&(!M.same(t.events[0].from,tail.to)||t.events[0].fromHeading!==tail.heading)))return null;
  for(const e of t.events)joined.events.push({...e,t0:e.t0+at,t1:e.t1+at});
  end=at+t.seconds;
  if(end>horizonS+M.EPS)return null;
  tail=t.events.at(-1);
 }
 joined.point=tail.to;joined.heading=tail.heading;joined.seconds=end;
 return {trip:joined,start};
}
function rank({world,M,D,available,agents,order,owner,within}){
 const input=world.portMap.get(order.pickupPortId)?.at;
 const output=world.portMap.get((order.parcel??order).deliveryPortId)?.at;
 if(!input||!output)return null;
 let best=null;
 for(const v of available){
  if(!within())return null;
  // Do not divert a vehicle already given a role in this native group.
  if(v===owner||!free(v)||agents.some(a=>a.vehicle===v)||!world.canCarry(order,v))continue;
  const empty=D.transportProfiles[v.type]?.emptyMps,load=D.movementSpeed(v.type,[order]);
  if(!(empty>0&&load>0))continue;
  const reach=M.distance(v.at,input)/empty, carry=M.distance(input,output)/load;
  const home=v.home??output;
  const row=[reach+carry,M.distance(output,home)/empty,v.id];
  if(!best||row[0]<best.row[0]||row[0]===best.row[0]&&(row[1]<best.row[1]||row[1]===best.row[1]&&row[2]<best.row[2]))
   best={v,row};
 }
 return best?.v??null;
}
function quote({world,M,vehicle,order,within,horizonS,allowsChargeCheck,rejectOut,frame={}}){
 if(typeof M.review04WithDeadline!=='function'||!within()||!allowsChargeCheck)return null;
 const local=new Map(), seen=world.pathMemo;
 const memo={has:key=>local.has(key)||seen.has(key),get:key=>local.has(key)?local.get(key):seen.get(key),
  set:(key,value)=>local.set(key,value),delete:key=>local.delete(key),keys:()=>local.keys(),get size(){return local.size;}};
 const view=Object.create(world,{pathMemo:{value:memo},footprintKeys:{value:new WeakMap()},
  directPairPathContexts:{value:new Map()},coordinationPathExclusions:{value:null}});
 const result=M.review04WithDeadline(within,()=>{
  const trip=view.buildDelivery(vehicle,[order],false);
  if(!trip.valid||!within()||trip.seconds>horizonS+M.EPS)return null;
  // The accepted booking must start now. Native terminal planning only appends
  // return/parking moves, so it cannot change this single order's final OUT.
  if(rejectOut){
   const earlyOut=finalOut([{action:{trip},startS:world.time}],order);
   if(finite(earlyOut)&&rejectOut(earlyOut)===true)return null;
   if(!within())return null;
  }
  const planned=view.planDeliveryEnd(vehicle,trip,view.predictEnergy(trip),false,0);
  if(!planned||!within()||planned.booking.start!==world.time||planned.trip.seconds>horizonS+M.EPS)return null;
  const out=finalOut([{action:{trip:planned.trip},startS:planned.booking.start}],order);
  if(!finite(out))return null;
  return {rows:[{vehicle:vehicle.id,order,out}],specs:[{vehicle,orders:[order],trip:planned.trip,start:planned.booking.start}]};
 },frame);
 return result.completed&&within()?result.value:null;
}
function open({controller,available,agents,started,searchDeadline,deadlineMs,M,D,bridge,scoring,clock=()=>globalThis.WarehouseBudgetClock.budgetNow(),
 readQuote=quote,select=rank,sliceMs=25}){
 const w=controller.world,epoch=w.bookings,time=w.time;
 const within=()=>clock()<searchDeadline&&globalThis.WarehouseBudgetClock.budgetNow()<searchDeadline&&w.time===time&&w.bookings===epoch;
 const fresh=()=>clock()<deadlineMs&&globalThis.WarehouseBudgetClock.budgetNow()<deadlineMs&&w.time===time&&w.bookings===epoch;
 // Read native custody once before subscribing to the anytime search.
 // An unrepresented owner stays diagnostic-only; never change the stock group.
 if(!within())return null;
 const ownerAgents=new Map(agents.map(a=>[a.vehicle,a]));
 const spare=available.filter(v=>!ownerAgents.has(v)&&free(v));
 if(!spare.length)return null;
 let agent=null,order=null,priority=-Infinity;
 for(const v of available){
  if(!within())return null;
  const o=v.prefixOrders?.[0], a=ownerAgents.get(v);
  if(!o||!held(v,o)||!a||a.locked||a.yielding||a.dispatchEdit||a.orders.length!==1||a.orders[0]!==o)continue;
  const p=a.priority??0;
  if(agent&&p<=priority)continue;
  agent=a;order=o;priority=p;
 }
 if(!agent)return null;
 const owner=agent.vehicle;
 // RollingSearch root sorts by descending priority, stably. Verify the
 // indexed path ID at every read; unfamiliar layouts fail closed.
 let index=0,before=true;
 for(const a of agents){
  if(a===agent){before=false;continue;}
  const p=a.priority??0;
  if(p>priority||before&&p===priority)index++;
 }
 const receiver=select({world:w,M,D,available:spare,agents:[],order,owner,within});
 if(!receiver||!free(receiver)||!spare.includes(receiver)||!within())return null;
 let tried=false,kept=null,sealed=false,token=null,sealOf;
 function step(best){
  if(tried||sealed||!within()||!held(owner,order)||!free(receiver))return;
  const path=best.paths?.[index];
  if(path?.id!==agent.id)return;
  const first=controller.firstStep(path),out=finalOut(path.steps,order);
  if(!first||!finite(out))return;
  const asTrip=assemble(path.steps,M,controller.horizonS);
  if(!asTrip||!within())return;
   tried=true;
   const limit=Math.min(searchDeadline,clock()+Math.min(sliceMs,(searchDeadline-started)*.45));
   const quoteTime=()=>within()&&clock()<limit;
   const base={rows:[{vehicle:owner.id,order,out}],specs:[{vehicle:owner,orders:[order],...asTrip,ordinaryFence:asTrip.trip===first.action.trip}]};
   const frame={};
   const proof=bridge.certifyStock(controller,base,deadlineMs,quoteTime,frame);
   if(!proof||!quoteTime())return;
   const rejectOut=w.scenario?.eta2bPreTailReject===true
    ?out=>scoring.record(base.rows,[{vehicle:receiver.id,order,out}]).status==='worse':undefined;
   const alt=readQuote({world:w,M,vehicle:receiver,order,within:quoteTime,horizonS:controller.horizonS,allowsChargeCheck:true,rejectOut,frame});
   if(!alt||!quoteTime())return;
   if(!scoring.approvedCompare(base.rows,alt.rows)||!quoteTime())return;
   // Stage under the search cutoff as well; only exact token publication may happen later.
   const signal={status:'verified',kind:'proven-new-opportunity',orderId:order.id,nativeEvidence:first.action};
   let staging=true;
   const receipt=M.review04WithDeadline(quoteTime,()=>bridge.stage({controller,startedMs:started,deadlineMs,signal,incumbent:base,
     alternative:alt,stockToken:proof.token,approvedCompare:scoring.approvedCompare,now:()=>!staging||quoteTime()?clock():Infinity}),frame);
   staging=false;
   const staged=receipt.completed?receipt.value:null;
   if(staged?.status==='staged-native-group'&&quoteTime())kept={owner,order,receiver,first,staged,base,alt,path};
 }
 function seal(result){
  if(sealed)return;sealed=true;
  if(!kept||!fresh())return;
  const path=result?.paths?.[index];
  const first=path&&controller.firstStep(path);
  if(path?.id!==agent.id||path!==kept.path||!first||first.action!==kept.first.action||first.startS!==kept.first.startS)return;
  if(result.paths.some(p=>p.id!==kept.owner.id&&p.id!==kept.receiver.id&&controller.firstStep(p)))return;
  token=kept.staged.token;sealOf=result;
 }
 function publish({result,accepted}){
  if(!token||!fresh()||result!==sealOf||!held(kept.owner,kept.order)||!free(kept.receiver)||
   accepted.length!==1||accepted[0].agent.vehicle!==kept.owner||
   accepted[0].action!==kept.first.action)return false;
  const picked=token;token=null;
  return bridge.publish(w,picked)===true;
 }
 return {step,seal,publish,ready:()=>!!token};
}
function bind(controller,{World,Controller,M,D,deadlineFor,approvedEarlyOutPoints}){
 if(controller[KEY]||!World||!Controller||typeof approvedEarlyOutPoints!=='function')
  throw new TypeError('One 2B binding with current full score is required');
 const bridge=createReuseBridge({World,Controller,M,D});
 const scoring=makeFinalScore({deadlineFor,approvedEarlyOutPoints});
 controller.twoBAudit=[];
 const openLane=context=>open({...context,M,D,bridge,scoring});
 Object.defineProperty(controller,KEY,{value:openLane,configurable:true});
}

return bind;
})();
const schedule=Controller.prototype.schedule;const handles=new WeakMap();const eta2bHandles=new WeakSet();
Controller.prototype.schedule=function(){if(!handles.has(this))handles.set(this,bind(this,{finalDueFor:o=>(o.parcel??o).releaseAtS+300}));
 if(this.world.scenario.eta2b===true&&!eta2bHandles.has(this)){
  eta2bHandles.add(this);
  eta2bBind(this,{World:WarehouseSimulation.World,Controller,M:WarehouseMotion,D:WarehouseData,
   deadlineFor:o=>(o.parcel??o).releaseAtS+300,
   approvedEarlyOutPoints:({dueS,outS})=>dueS-outS});
 }
 return schedule.apply(this,arguments);};
}
