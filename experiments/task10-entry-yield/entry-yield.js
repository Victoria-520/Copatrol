(function(){
"use strict";
// Narrow, switchable direct-dispatch rule. The only transaction mechanism is
// engine/atomic-yield.js: both complete two-car candidates are staged and
// tested on the native calendar. Trial edits are reverted before the final
// publication decision and only a valid group is committed.
if(typeof module==="object"&&module.exports){
  if(!globalThis.WarehouseData)require("./warehouse-data.js");
  if(!globalThis.WarehouseMotion)require("./motion.js");
  if(!globalThis.WarehouseAtomicYield)require("./atomic-yield.js");
  if(!globalThis.WarehouseSideCost)require("./side-cost.js");
}
const D=globalThis.WarehouseData,M=globalThis.WarehouseMotion;
const ATOMIC=globalThis.WarehouseAtomicYield;
const RULE_VERSION="entry-yield-v2-phase-entry-review";
const EPS=1e-7;
const statsByWorld=new WeakMap();
function statsFor(world){
  let s=statsByWorld.get(world);
  if(!s){
    s={version:RULE_VERSION,calls:0,eligible:0,attempts:0,feasible:0,noBenefit:0,
      infeasible:0,budgetExpired:0,publishFailed:0,applied:0,rejected:0,triggers:[]};
    statsByWorld.set(world,s);
  }
  return s;
}
function getStats(world){return statsFor(world);}
function sha(x){
  const C=globalThis.crypto||null;
  // No network/crypto dependency in simulation runtime: use a stable string
  // hash only for local third-party comparison, not for evidence hashes.
  let h=2166136261>>>0;
  const s=typeof x==="string"?x:JSON.stringify(x);
  for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}
  return h.toString(16);
}
function removeOwner(bookings,owner){
  const rows=new Set();
  for(const list of bookings.cells.values())for(const r of list)if(r.owner===owner)rows.add(r);
  bookings.removeRecords(rows);
}
function thirdPartyHash(world,exclude){
  // Cheap order-independent fingerprint over every nonparticipant record. It
  // covers owner, resource keys, time interval and box without building/sorting
  // large JSON strings. The fixed test additionally checks a cryptographic
  // full-state hash and third-party hashes.
  let h1=2166136261>>>0,h2=0x9e3779b9>>>0,count=0;
  const seen=new Set(),buf=new ArrayBuffer(8),f64=new Float64Array(buf),u32=new Uint32Array(buf);
  const mix=x=>{h1=Math.imul(h1^(x>>>0),16777619)>>>0;h2=(Math.imul(h2^(x>>>0),2246822519)+0x9e3779b9)>>>0;};
  const mixStr=s=>{for(let i=0;i<s.length;i++)mix(s.charCodeAt(i));mix(s.length);};
  const mixNum=x=>{f64[0]=x;mix(u32[0]);mix(u32[1]);};
  for(const arr of world.bookings.cells.values())for(const r of arr){
    if(exclude.has(r.owner)||seen.has(r))continue;
    seen.add(r);count++;
    mixStr(String(r.owner));
    for(const k of r.keys)mixStr(k);
    mixNum(r.t0);mixNum(r.t1);
    if(r.box)for(const v of r.box)mixNum(v);
  }
  return count+":"+h1.toString(16)+":"+h2.toString(16);
}
function tripOrders(trip){
  const out=[];
  for(const e of trip.events)if(e.done?.kind==="delivery"&&e.done.order)out.push(e.done.order);
  return out;
}
function tripFinalOut(trip,start){
  const m=new Map();
  for(const e of trip.events)if(e.done?.kind==="delivery"&&e.done.order)m.set(e.done.order.id,start+e.t1);
  return m;
}
function pairOrders(Atrip,Btrip){
  const a=tripOrders(Atrip),b=tripOrders(Btrip),ids=new Set();
  for(const o of [...a,...b]){if(ids.has(o.id))return null;ids.add(o.id);}
  return {orders:[...a,...b],aIds:new Set(a.map(o=>o.id)),bIds:new Set(b.map(o=>o.id))};
}
function metrics(outMap,orders,stopS,oldCutoff){
  const all={count:0,sum:0},old={count:0,sum:0};
  for(const o of orders){
    const out=outMap.get(o.id);if(out===undefined)return null;
    const delivered=out<=stopS+EPS;
    if(delivered){all.count++;all.sum+=out;}
    if(oldCutoff!==null&&oldCutoff!==undefined&&o.releaseAtS<oldCutoff&&delivered){old.count++;old.sum+=out;}
  }
  return {all,old,oldCutoff:oldCutoff??null,stopS};
}
function improved(orig,cand){
  if(cand.count<orig.count)return false;
  if(cand.count>orig.count)return true;
  return cand.sum<orig.sum-EPS;
}
// Local OUT trade guard for old backlog. With no business deadline, OUT
// seconds are used as the conservative local cost/benefit unit: total positive
// old-order delay must be traded at >=5x for <=10 s, >=8x for >10..15 s, and is
// never traded above 15 s. B's complete order list is still scored through the
// all-order count/sum gate below.
function orderTrade(origOut,candOut,orders,oldCutoff){
  const all={delay:0,gain:0,delayOrders:0,gainOrders:0},old={delay:0,gain:0,delayOrders:0,gainOrders:0};
  for(const order of orders){
    const o=origOut.get(order.id),c=candOut.get(order.id);
    if(o===undefined||c===undefined)continue;
    const d=c-o;
    if(d>EPS){all.delay+=d;all.delayOrders++;}
    else if(d<-EPS){all.gain-=d;all.gainOrders++;}
    if(oldCutoff!==null&&oldCutoff!==undefined&&order.releaseAtS<oldCutoff){
      if(d>EPS){old.delay+=d;old.delayOrders++;}
      else if(d<-EPS){old.gain-=d;old.gainOrders++;}
    }
  }
  all.ratio=all.delay>EPS?all.gain/all.delay:null;
  old.ratio=old.delay>EPS?old.gain/old.delay:null;
  return {all,old,oldCutoff:oldCutoff??null};
}
function tradeClear(trade,orig,cand,oldCutoff){
  const allCountGain=cand.all.count-orig.all.count;
  const oldCountGain=cand.old.count-orig.old.count;
  const allAllowed=trade.all.delay<=15+EPS&&(allCountGain>=0)&&(trade.all.delay<=EPS
    ?(trade.all.gain>EPS||allCountGain>0)
    :trade.all.gain>=(trade.all.delay<=10+EPS?5:8)*trade.all.delay-EPS);
  if(!allAllowed)return {ok:false,reason:"all-orders-trade-unclear"};
  if(oldCutoff!==null&&oldCutoff!==undefined){
    if(oldCountGain<0)return {ok:false,reason:"old-orders-unsent-increase"};
    if(trade.old.delay>15+EPS)return {ok:false,reason:"old-orders-delay-over-15s"};
    if(trade.old.delay>EPS&&trade.old.gain<(trade.old.delay<=10+EPS?5:8)*trade.old.delay-EPS)
      return {ok:false,reason:"old-orders-trade-under-ratio"};
    if(trade.old.delay<=EPS&&trade.old.gain<=EPS&&oldCountGain<=0)
      return {ok:false,reason:"old-orders-no-clear-gain"};
  }
  return {ok:true,reason:"local-old-trade-clear"};
}
function benefitClear(orig,cand,oldCutoff,oldCount,trade){
  if(!orig||!cand)return {ok:false,reason:"no-score"};
  if(!improved(orig.all,cand.all))return {ok:false,reason:"all-orders-not-better"};
  if(oldCutoff!==null&&oldCutoff!==undefined&&oldCount===0)return {ok:false,reason:"no-old-order-in-pair"};
  if(oldCount>0&&!improved(orig.old,cand.old))return {ok:false,reason:"old-orders-not-better"};
  const tc=tradeClear(trade,orig,cand,oldCutoff);
  if(!tc.ok)return tc;
  return {ok:true,reason:"old-trade-clear"};
}

// Both tentative routes use the same native calendar. The booking
// journal rolls back their rows before a final commit is considered.
function recoveryEligible(w){const b=w.scenario.burst; return !b||(Number.isFinite(b.to)&&w.burstPhase===2&&w.time>=b.to);}
function entrySpan(rows,start,entry){
  if(!Number.isFinite(start)||!Array.isArray(rows)||typeof entry!=="string")return null;
  const iv=rows.filter(r=>r.keys?.includes("@"+entry)).map(r=>[start+r.t0,start+r.t1]);
  if(!iv.length||iv.some(([a,b])=>!Number.isFinite(a)||!Number.isFinite(b)||b<=a))return null;
  iv.sort((a,b)=>a[0]-b[0]);let lo=iv[0][0],hi=iv[0][1];
  for(const [a,b] of iv.slice(1)){if(a>hi+EPS)return null;hi=Math.max(hi,b);}return {lo,hi};
}
function firstAtEntry(a,b){return !!(a&&b&&a.lo<b.lo-EPS&&a.hi<=b.lo+EPS);}
function stagePair(args){
  const {world:w,A,B,aBatch,bBatch,Atrip,Btrip,Abooking,aLabel,bLabel}=args;
  const mode=args.mode==="keep"?"keep":"swap";
  const now=w.time,bPlan=B.plan;
  if(A.plan)return {ok:false,reason:"A-already-has-plan"};
  if(!bPlan||bPlan.index!==0||!(bPlan.start>now+EPS))return {ok:false,reason:"B-not-unstarted"};
  if(B.id===A.id)return {ok:false,reason:"same-car"};
  const orders=pairOrders(Atrip,Btrip);
  if(!orders)return {ok:false,reason:"overlapping-order"};
  if(!recoveryEligible(w))return {ok:false,reason:"not-in-recovery-phase"};
  const entry=aBatch[0]?.pickupPortId;
  if(!firstAtEntry(entrySpan(w.tripEntries(Btrip),bPlan.start,entry),entrySpan(Abooking.pathEntries,Abooking.start,entry)))return {ok:false,reason:"B-not-first-at-entry"};
  const bStartOrig=bPlan.start,bLabelOrig=bPlan.label;
  const oldCutoff=w.scenario.burst?.to??null;
  const stopS=w.scenario.stopS??w.scenario.durationS;
  const oldCount=oldCutoff===null?0:orders.orders.filter(o=>o.releaseAtS<oldCutoff).length;
  const origOut=new Map([...tripFinalOut(Atrip,Abooking.start),...tripFinalOut(Btrip,bStartOrig)]);
  const origM=metrics(origOut,orders.orders,stopS,oldCutoff);
  if(!origM)return {ok:false,reason:"original-out-coverage"};
  const exclude=new Set([A.id,B.id]);
  // With zero original target penalty, a debit-only side ledger cannot win.
  // Still calculate the candidate and its opportunity report, but this branch
  // is unconditionally non-publishable. Avoid two write-only whole-table passes.
  const reportOnly=args.side&&orders.orders.every(o=>origOut.get(o.id)<=o.releaseAtS+300);
  const preThird=reportOnly?null:thirdPartyHash(w,exclude);

  // Stage the pair in the live booking journal, with a private vehicle state.
  removeOwner(w.bookings,B.id);
  B.plan=null;B.destination=null;B.hold=w.stationary(B,[...B.at],B.heading,now);
  let aBook=null,bBook=null;
  try{
    if(mode==="swap"){
      aBook=w.findBooking(A,Atrip);
      if(!aBook)return {ok:false,reason:"A-alt-no-booking"};
      if(!(aBook.start<Abooking.start-EPS))return {ok:false,reason:"A-not-earlier"};
      w.commitBooking(A,Atrip,aLabel,aBook);
      for(const o of aBatch){o.status="reserved";o.carrier=A.id}
      A.orderIds=aBatch.map(o=>o.id);
      const ain=aBatch[0].pickupPortId;
      w.pending.set(ain,w.pending.get(ain).filter(o=>!aBatch.includes(o)));
      w.metrics.dispatched.add(A.id);
      bBook=w.findBooking(B,Btrip);
      if(!bBook)return {ok:false,reason:"B-alt-no-booking"};
      if(!(bBook.start>bStartOrig+EPS))return {ok:false,reason:"B-not-yielding"};

      w.commitBooking(B,Btrip,bLabel,bBook);
      for(const o of bBatch){o.status="reserved";o.carrier=B.id}
      B.orderIds=bBatch.map(o=>o.id);
      const bin=bBatch[0].pickupPortId;
      w.pending.set(bin,w.pending.get(bin).filter(o=>!bBatch.includes(o)));
      w.metrics.dispatched.add(B.id);
    }else{
      bBook=w.findBooking(B,Btrip);
      if(!bBook)return {ok:false,reason:"B-keep-no-booking"};
      w.commitBooking(B,Btrip,bLabel,bBook);
      for(const o of bBatch){o.status="reserved";o.carrier=B.id}
      B.orderIds=bBatch.map(o=>o.id);
      const bin=bBatch[0].pickupPortId;
      w.pending.set(bin,w.pending.get(bin).filter(o=>!bBatch.includes(o)));
      w.metrics.dispatched.add(B.id);
      aBook=w.findBooking(A,Atrip);
      if(!aBook)return {ok:false,reason:"A-keep-no-booking"};
      w.commitBooking(A,Atrip,aLabel,aBook);
      for(const o of aBatch){o.status="reserved";o.carrier=A.id}
      A.orderIds=aBatch.map(o=>o.id);
      const ain=aBatch[0].pickupPortId;
      w.pending.set(ain,w.pending.get(ain).filter(o=>!aBatch.includes(o)));
      w.metrics.dispatched.add(A.id);
    }
  }catch(error){
    return {ok:false,reason:"shadow-write-exception",detail:String(error&&error.message||error)};
  }
  w.note(A,"接单",aBatch.length+" 件 · "+aLabel);
  w.note(B,"接单",bBatch.length+" 件 · "+bLabel);
  const aVisit=entrySpan(aBook.pathEntries,aBook.start,entry),bVisit=entrySpan(bBook.pathEntries,bBook.start,entry);
  if(!(mode==="swap"?firstAtEntry(aVisit,bVisit):firstAtEntry(bVisit,aVisit)))return {ok:false,reason:"entry-order-not-proven"};
  const candOut=new Map([...tripFinalOut(Atrip,aBook.start),...tripFinalOut(Btrip,bBook.start)]);
  if(candOut.size!==orders.orders.length)return {ok:false,reason:"candidate-out-coverage"};
  const candM=metrics(candOut,orders.orders,stopS,oldCutoff);
  if(!candM)return {ok:false,reason:"candidate-metrics"};
  const trade=orderTrade(origOut,candOut,orders.orders,oldCutoff);
  // Compare untouched third parties to the staged pair. Old pair geometry
  // comes from bPlan and Abooking, never a second calendar.
  const benefit=args.side
    ?globalThis.WarehouseSideCost.evaluate(args.side,w,{Atrip,Btrip,Abooking,bPlan,aBook,bBook,
       A:A.id,B:B.id,orders:orders.orders,origOut,candOut,stopS})
    :benefitClear(origM,candM,oldCutoff,oldCount,trade);
  if(args.side&&(!benefit.ok||reportOnly)){
    return {ok:false,reason:benefit.ok?"NO_NET_BENEFIT":benefit.reason,benefit,
      aBooking:aBook,bBooking:bBook};
  }
  const postThird=thirdPartyHash(w,exclude);
  return {ok:true,reason:"staged-"+mode,thirdPartyUnchanged:preThird===postThird,
    mode,orders:orders.orders.map(o=>o.id),aOrders:[...orders.aIds],bOrders:[...orders.bIds],
    oldOrderIds:oldCutoff===null?[]:orders.orders.filter(o=>o.releaseAtS<oldCutoff).map(o=>o.id),
    oldCutoff,stopS,A_original_start:Abooking.start,B_original_start:bStartOrig,
    A_candidate_start:aBook.start,B_candidate_start:bBook.start,
    originalMetrics:origM,candidateMetrics:candM,trade,benefit,
    aBookingHash:sha(aBook),bBookingHash:sha(bBook),
    aBooking:aBook,bBooking:bBook,A_trip:Atrip,B_trip:Btrip,aLabel,bLabel:aLabel,
    bLabelOriginal:bLabelOrig};
}

// Rank only. One target-path scan, no new booking, path search or B replay.
// (lo,hi) is a forbidden start of A, as in motion.js / forbiddenStarts.
// If B shifts by d the same overlap forbids d in (t-hi,t-lo) for A starting at t.
function blockingFirst(w,A,booking,batch,entry,aVisit,candidates,check,trace){
  const now=w.time, base=booking.start;
  if(candidates.length<2||!(base>now+EPS))return;
  const limit=now+(w.scenario.bookingHorizonS??210);
  const rows=booking.pathEntries.concat(booking.parking);
  const spans=[], byOwner=new Map(candidates.map(c=>[c.B.id,[]])), seen=new Map();
  for(let i=0;i<rows.length;i++){
    if(!check())return;
    const e=rows[i];
    for(const key of e.keys)for(const r of w.bookings.cells.get(key)??[]){
      if(!check())return;
      if(r.owner===A.id||seen.get(r)===i)continue;
      seen.set(r,i);
      const lo=r.t0-e.t1+M.EPS,hi=r.t1-e.t0-M.EPS;
      if(lo>=base||hi<=now-15-M.EPS||(e.box&&r.box&&!M.intersects(e.box,r.box)))continue;
      const f={lo,hi,owner:r.owner};
      if(trace)f.source={i,key,offset:[e.t0,e.t1],occupied:[r.t0,r.t1]};
      if(hi>now)spans.push(f);
      byOwner.get(r.owner)?.push(f);
    }
  }
  spans.sort((x,y)=>x.lo-y.lo||y.hi-x.hi);
  let best=null;
  for(let i=0;i<candidates.length;i++){
    if(!check())return;
    const {B,bOrders,visit}=candidates[i], own=byOwner.get(B.id);
    let t=now;
    for(const f of spans){
      if(f.lo>=t||t>=base-EPS||t>limit)break;
      if(f.owner!==B.id&&f.hi>t)t=f.hi+M.EPS+.025; // native separation
    }
    if(t>=base-EPS||t>limit||!own.some(f=>f.lo<t&&t<f.hi))continue;
    // stagePair restores B's stationary hold before scheduling A.
    const hold=w.bookings.blocks([M.footprint(B.type,B.at,B.heading)],[],0,Infinity);
    if(hold.some(p=>rows.some(e=>p.box?e.box&&M.intersects(e.box,p.box):e.keys.includes(p.keys[0]))))continue;
    const advance=base-t;
    let delay=Math.max(0,aVisit.hi-advance-visit.lo-EPS);
    const moves=own.map(f=>[t-f.hi,t-f.lo]);
    for(const r of w.bookings.cells.get("@"+entry)??[]){
      if(r.owner!==B.id)moves.push([r.t0-visit.hi+M.EPS,r.t1-visit.lo-M.EPS]);
    }
    moves.sort((x,y)=>x[0]-y[0]);
    for(const [lo,hi] of moves){
      if(lo>=delay||delay>15+EPS)break;
      if(hi>delay)delay=hi;
    }
    // Optimistic hints only. B's other conflicts, actual order, old/all
    // benefits and publication still require the single original transaction.
    const loss=delay*bOrders.length;
    const plausible=Number(B.plan.start+delay<=limit+EPS&&loss<=15+EPS&&
      advance*batch.length+EPS>=(loss<=10+EPS?5:8)*loss);
    if(trace)trace.push({id:B.id,start:t,advance,delayLower:delay,plausible,
      hits:own.filter(f=>f.lo<t&&t<f.hi).map(f=>f.source)});
    if(!best||plausible>best.plausible||(plausible===best.plausible&&
       (advance>best.advance+EPS||(Math.abs(advance-best.advance)<=EPS&&delay<best.delay-EPS))))
      best={i,advance,delay,plausible};
  }
  if(best&&best.i!==0)[candidates[0],candidates[best.i]]=[candidates[best.i],candidates[0]];
}

function tryDecision(world,A,Atrip,Abooking,batchA,labelA,options={}){
  if(world.scenario.entryYield!==true)return false;
  if(options.check!==undefined)throw Error("外部时钟不可作为入口换序的预算门");
  const clocks=globalThis.WarehouseBudgetClock;
  if(!clocks)throw Error("入口换序试验需要逻辑预算模块");
  const clock=clocks.createBudgetClock({budgetMode:"logical"});
  return clocks.withClock(clock,()=>decideWithClock(world,A,Atrip,Abooking,batchA,labelA,options,clock));
}
function decideWithClock(world,A,Atrip,Abooking,batchA,labelA,options,clock){
  const cfg=world.scenario;
  if(cfg.entryYield!==true||!recoveryEligible(world))return false;
  const stats=statsFor(world);stats.calls++;
  const sideOn=cfg.entryYieldSideCost===true;
  if(sideOn){
    stats.lastSideCost=null;
    if(!globalThis.WarehouseSideCost||!cfg.burst||cfg.entryYieldBlockingFirst!==true||
       (cfg.entryYieldMaxAttempts??1)!==1||(cfg.entryYieldBudgetMs??60)>60)return false;
  }
  if(!ATOMIC||typeof ATOMIC.atomicYield!=="function")return false;
  const now=world.time;
  const started=performance.now();
  const budgetMs=Number.isFinite(cfg.entryYieldBudgetMs)?cfg.entryYieldBudgetMs:60;
  const deadline=clock.now()+budgetMs;
  const check=()=>{clock.tick(1);return clock.now()<=deadline;};
  const maxAttempts=Number.isInteger(cfg.entryYieldMaxAttempts)&&cfg.entryYieldMaxAttempts>0?cfg.entryYieldMaxAttempts:1;
  const entry=batchA[0]?.pickupPortId;
  if(!entry||!batchA.length)return false;
  const aVisit=entrySpan(Abooking.pathEntries,Abooking.start,entry);
  if(!aVisit)return false;
  const candidates=[];
  for(const B of world.robots){
    if(!check()){stats.budgetExpired++;return false;}
    if(B.id===A.id||!B.plan||B.plan.index!==0||!(B.plan.start>now+EPS))continue;
    const Btrip=B.plan.trip;
    const bOrders=tripOrders(Btrip);
    if(!bOrders.length||!bOrders.every(o=>o.pickupPortId===entry))continue;
    const visit=entrySpan(world.tripEntries(Btrip),B.plan.start,entry);
    if(!firstAtEntry(visit,aVisit))continue;
    const aSet=new Set(tripOrders(Atrip).map(o=>o.id));
    if(bOrders.some(o=>aSet.has(o.id)))continue;
    candidates.push({B,Btrip,bOrders,visit});
  }
  candidates.sort((x,y)=>String(x.B.id).localeCompare(String(y.B.id)));
  if(!candidates.length)return false;
  if(cfg.entryYieldBlockingFirst===true&&cfg.burst&&maxAttempts===1&&candidates.length>1)
    blockingFirst(world,A,Abooking,batchA,entry,aVisit,candidates,check);
  stats.eligible++;
  const accept=sideOn?r=>r.benefit?.ok===true:options.accept??(r=>r.benefit?.ok===true);
  for(let i=0;i<candidates.length&&i<maxAttempts;i++){
    if(!check()){stats.budgetExpired++;return false}
    const {B,Btrip,bOrders}=candidates[i];
    stats.attempts++;
    const args={world,A,B,aBatch:batchA,bBatch:bOrders,Atrip,Btrip,Abooking,
      aLabel:labelA,bLabel:B.plan.label,mode:"swap",oldCutoff:world.scenario.burst?.to??null,
      stopS:world.scenario.stopS??world.scenario.durationS};
    if(sideOn)args.side={live:world,check};
    const result=ATOMIC.atomicYield(args,stagePair,{check,accept});
    if(sideOn)stats.lastSideCost={A:A.id,B:B.id,applied:result.ok,
      reason:result.ok?args.side.audit?.reason:result.reason,atomic:result.reason,audit:args.side.audit};
    if(result.ok){
      stats.applied++;
      stats.feasible++;
      stats.triggers.push({time:now,A:A.id,B:B.id,entry,
        A_batch:batchA.map(o=>o.id),B_batch:bOrders.map(o=>o.id),oldOrderIds:result.oldOrderIds,
        oldCutoff:result.oldCutoff,stopS:result.stopS,mode:result.mode,
        A_original_start:result.A_original_start,A_candidate_start:result.A_candidate_start,
        B_original_start:result.B_original_start,B_candidate_start:result.B_candidate_start,
        originalMetrics:result.originalMetrics,candidateMetrics:result.candidateMetrics,
        trade:result.trade,benefit:result.benefit,attempts:i+1,budgetMs,budgetMode:"logical",logicalUnits:clock.snapshot().units,spentMs:performance.now()-started});
      return true;
    }
    if(sideOn&&args.side.audit?.ok===false){
      stats.rejected++;
      if(args.side.audit.detail==="budget")stats.budgetExpired++;
      if(result.reason==="NO_NET_BENEFIT")stats.noBenefit++;
    }else if(result.reason==="staged-result-rejected"){
      stats.rejected++;
      if(result.detail?.benefit?.ok)stats.noBenefit++;
    }else if(result.reason==="budget-during-stage"||result.reason==="expired-or-stale"){
      stats.budgetExpired++;
    }else if(result.reason==="candidate-exception"||result.reason==="A-alt-commit-receipt"||
      result.reason==="B-alt-commit-receipt"||result.reason==="shadow-write-exception"){
      stats.publishFailed++;
    }else{
      stats.infeasible++;
    }
  }
  return false;
}

globalThis.WarehouseEntryYield={
  version:RULE_VERSION,
  tryDecision,getStats,
  // Stage/metering helpers used by the fixed wiring test and the keep/swap
  // attribution experiment. The release path always goes through atomicYield.
  _internal:{recoveryEligible,entrySpan,firstAtEntry,stagePair,thirdPartyHash,tripOrders,tripFinalOut,pairOrders,metrics,improved,benefitClear,blockingFirst}
};
})();
