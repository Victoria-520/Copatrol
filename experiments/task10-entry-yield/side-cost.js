(function(){
"use strict";
// Experimental simulation score only. No dispatch, new start search or live reservation writes.
const M=globalThis.WarehouseMotion,D=globalThis.WarehouseData,E=M.EPS;
const rounds=new WeakMap();
function begin(w){rounds.set(w,{at:w.time,quotes:[]})}
function end(w){rounds.delete(w)}
// Keep references to the event arrays before the native planner replaces the best tail.
// A quote is NOT a commitment. It must still pass the current table and custody checks.
function record(w,v,base,tail,start,limit,path,endPath,parking){
  const s=rounds.get(w);
  if(!s||s.at!==w.time||!base.valid||tail&&!tail.valid||!Number.isFinite(start))return;
  const last=tail||base;
  s.quotes.push({v,start,limit:limit??w.scenario.bookingHorizonS??210,
    prefix:base.events,suffix:tail?.events,type:last.type,point:last.point,
    heading:last.heading,seconds:last.seconds,path,endPath,parking});
}
function penalty(d){
  d=Math.max(0,d);
  return d+Math.max(0,d-10)+Math.max(0,d-15)+2*Math.max(0,d-60)+3*Math.max(0,d-120)
    +10*Math.min(1,Math.max(0,(d-2)/3));
}
function score(o,a,b){
  const line=o.releaseAtS+300,pa=penalty(a-line),pb=penalty(b-line);
  return {id:o.id,release:o.releaseAtS,line,originalOut:a,candidateOut:b,
    originalPenalty:pa,candidatePenalty:pb,saved:pa-pb,lateSaved:Number(a>line)-Number(b>line)};
}
function finalOrders(trip){
  const result=new Map(),picked=new Set();
  for(const e of trip.events){
    const x=e.done;if(!x)continue;
    const o=x.order;
    if(!o||o.leg||o.parcel||!Number.isFinite(o.releaseAtS)||!Number.isFinite(e.t1)||
      !e.resources.includes(x.port)||x.kind!==e.state)return null;
    if(x.kind==="pickup"){
      if(o.pickupPortId!==x.port||picked.has(o))return null;
      picked.add(o);
    }else if(x.kind==="delivery"){
      if(o.deliveryPortId!==x.port||!picked.has(o)||result.has(o.id))return null;
      result.set(o.id,{o,t:e.t1});
    }else return null;
  }
  return result.size&&result.size===picked.size?result:null;
}
function fits(w,v,trip,orders,start){
  const first=trip.events[0];
  return first&&trip.valid&&trip.type===v.type&&start>=w.time-E&&
    M.same(v.at,first.from)&&first.fromHeading===v.heading&&
    orders.every(o=>w.canCarry(o,v))&&D.cargoFits(D.transportProfiles[v.type],orders)&&
    v.energy-w.predictEnergy(trip)-.003*Math.max(0,start-w.time)>=10-E;
}
// Absolute rows include the start hold, all swept boxes and @ locks, and permanent parking.
function rows(w,v,trip,start,booking){
  const out=[];
  if(start>w.time+E)for(const r of w.bookings.blocks([M.footprint(v.type,v.at,v.heading)],[],w.time,start))
    out.push({owner:v.id,kind:"wait",box:r.box,keys:r.keys,t0:r.t0,t1:r.t1});
  const entries=booking?.pathEntries??w.tripEntries(trip);
  let i=0;
  for(const r of entries){
    while(i<trip.events.length-1&&r.t0>=trip.events[i].t1)i++;
    const e=trip.events[i];
    const kind=!r.box?"resource":e.heading!==e.fromHeading?"turn":e.state;
    out.push({owner:v.id,kind,box:r.box,keys:r.keys,t0:start+r.t0,t1:start+r.t1});
  }
  for(const r of booking?.parking??w.tripParking(trip))
    out.push({owner:v.id,kind:"park",box:r.box,keys:r.keys,t0:start+r.t0,t1:Infinity});
  return out;
}
// Subtract the actual covered intervals for each identical box / named resource,
// including coverage supplied by the other participant. Exact intersection below
// handles shifted or partially overlapping boxes without treating grid hits as collisions.
const resource=r=>r.box?r.box.join(","):r.keys[0];
function difference(left,right){
  const groups=new Map(),out=[];
  for(const r of right){
    const k=resource(r);if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(r);
  }
  for(const r of left){
    const covers=groups.get(resource(r));if(!covers){out.push(r);continue}
    let t=r.t0;
    for(const p of covers){
      if(t>=r.t1-E)break;
      if(p.t1<=t+E||p.t0>=r.t1-E)continue;
      if(p.t0>t+E)out.push({...r,t0:t,t1:p.t0});
      t=Math.max(t,p.t1);
    }
    if(t<r.t1-E)out.push(t===r.t0?r:{...r,t0:t});
  }
  return out;
}
// Pure pair geometry for already quoted paths, with no occupancy index.
// Reads the native table only when a published commitment is involved.
function pairHit(left,right){
  for(const a of left)for(const b of right){
    if(a.t1<=b.t0+E||b.t1<=a.t0+E||a.box&&b.box&&!M.intersects(a.box,b.box))continue;
    const key=a.keys.find(k=>b.keys.includes(k));
    if(key!==undefined)return {key,intersection:[Math.max(a.t0,b.t0),Math.min(a.t1,b.t1)],row:a,against:b};
  }
  return null;
}
function firstHit(rs,t,skip){
  for(const e of rs)for(const k of e.keys)for(const r of t.cells.get(k)??[]){
    if(skip?.has(r.owner)||e.t1<=r.t0+E||e.t0>=r.t1-E||
      e.box&&r.box&&!M.intersects(e.box,r.box))continue;
    return {key:k,intersection:[Math.max(e.t0,r.t0),Math.min(e.t1,r.t1)],row:e,against:r};
  }
  return null;
}
function pairRows(w,p){
  const a=w.byId.get(p.A),b=w.byId.get(p.B);
  const old=rows(w,a,p.Atrip,p.Abooking.start,p.Abooking)
    .concat(rows(w,b,p.Btrip,p.bPlan.start)).sort((x,y)=>x.t0-y.t0);
  const next=rows(w,a,p.Atrip,p.aBook.start,p.aBook)
    .concat(rows(w,b,p.Btrip,p.bBook.start,p.bBook)).sort((x,y)=>x.t0-y.t0);
  return {old,next,added:difference(next,old),removed:difference(old,next)};
}
function present(t,r,owner){
  return r.keys.every(k=>t.cells.get(k)?.some(x=>x.owner===owner&&
    x.t0<=r.t0+E&&x.t1>=r.t1-E&&resource(r)===resource(x)));
}
// A live nonparticipant cannot be displaced or borrowed as a fallback vehicle.
function commitment(w,sw,id){
  const v=w.byId.get(id),p=v?.plan,f=p&&finalOrders(p.trip);
  const proof={car:id,orders:[],custody:false,booked:false,clear:false};
  if(!p||!f||p.deliveryPrefix)return proof;
  for(const {o,t} of f.values())if(o.status!=="delivered")
    proof.orders.push({id:o.id,out:p.start+t,carrier:o.carrier,port:o.deliveryPortId});
  proof.custody=proof.orders.length>0&&proof.orders.every(x=>x.carrier===id&&v.orderIds.includes(x.id)&&
    x.out>=w.time-E&&["reserved","onboard"].includes(f.get(x.id).o.status));
  const remaining=rows(w,v,p.trip,p.start).filter(r=>r.t1>w.time+E);
  proof.booked=remaining.every(r=>present(w.bookings,r,id)&&present(sw.bookings,r,id));
  proof.clear=!firstHit(remaining,sw.bookings,new Set([id]));
  proof.ok=proof.custody&&proof.booked&&proof.clear;
  return proof;
}
function candidate(w,q,target){
  const v=q.v;
  if(target.has(v.id)||v.plan||w.byId.get(v.id)!==v||v.phase!=="idle"||
    v.cargo.length||v.orderIds.length||q.start>w.time+q.limit+E)return;
  const trip={type:q.type,point:q.point,heading:q.heading,seconds:q.seconds,valid:true,
    events:q.suffix?q.prefix.concat(q.suffix):q.prefix};
  const f=finalOrders(trip);if(!f)return;
  const orders=Array.from(f.values(),x=>x.o);
  if(orders.some(o=>target.has(o.id)||o.status!=="waiting"||o.carrier!=null||o.releaseAtS>w.time||
      !w.pending.get(o.pickupPortId)?.includes(o))||!fits(w,v,trip,orders,q.start))return;
  const ids=orders.map(o=>o.id).sort();
  const fixed=q.path&&{pathEntries:q.endPath?q.path.concat(q.endPath):q.path,parking:q.parking};
  return {car:v.id,ids,key:JSON.stringify(ids),orders,start:q.start,
    out:Object.fromEntries(Array.from(f,([id,x])=>[id,q.start+x.t])),rows:rows(w,v,trip,q.start,fixed)};
}
const brief=q=>({car:q.car,orders:q.ids,start:q.start,out:q.out});
function evaluate(ctx,sw,p){
  const w=ctx.live,book=rounds.get(w),target=new Set([p.A,p.B,...p.orders.map(o=>o.id)]);
  const log=ctx.audit={time:w.time,scope:"same-round observed opportunities only",net:null,
    targets:[],committed:[],quotesSeen:book?.quotes.length??0,validQuotes:0,affected:[],side:[]};
  function finish(ok,reason,detail){
    Object.assign(log,{ok,reason,detail});return {ok,reason};
  }
  const unknown=why=>finish(false,"SIDE_COST_UNKNOWN",why);
  const timeout=()=>finish(false,"SIDE_COST_UNKNOWN","budget");
  if(!book||book.at!==w.time)return unknown("missing-round");
  if(!ctx.check())return timeout();
  for(const [id,tr,start] of [[p.A,p.Atrip,p.aBook.start],[p.B,p.Btrip,p.bBook.start]]){
    const f=finalOrders(tr);
    if(!f||!fits(w,w.byId.get(id),tr,Array.from(f.values(),x=>x.o),start))
      return finish(false,"TARGET_INVALID",id);
  }
  for(const o of p.orders){
    const a=p.origOut.get(o.id),b=p.candOut.get(o.id);
    if(!Number.isFinite(a)||!Number.isFinite(b))return finish(false,"TARGET_INVALID",o.id);
    log.targets.push(score(o,a,b));
  }
  log.targetSaving=log.targets.reduce((n,x)=>n+x.saved,0);
  const {old,added,removed}=pairRows(w,p);
  log.changed={added:added.length,removed:removed.length};
  const pair=new Set([p.A,p.B]),seen=new Set();
  // Query only changed spacetime keys, not the list of all commitments.
  let scanned=0;
  for(const r of added.concat(removed)){
    if((scanned++&63)===0&&!ctx.check())return timeout();
    for(const k of r.keys)for(const x of w.bookings.cells.get(k)??[]){
      if(pair.has(x.owner)||seen.has(x.owner)||r.t1<=x.t0+E||r.t0>=x.t1-E||
        r.box&&x.box&&!M.intersects(r.box,x.box))continue;
      seen.add(x.owner);
      const proof=commitment(w,sw,x.owner);
      log.committed.push({...proof,change:r,record:x});
      if(!proof.ok)return unknown("commitment-not-preserved");
    }
  }
  if(!ctx.check())return timeout();
  const groups=new Map(),originals=[];
  for(const raw of book.quotes){
    if(!ctx.check())return timeout();
    const q=candidate(w,raw,target);if(!q)continue;
    const self=new Set([q.car]);
    // Only third parties are common to both branches. A's live unlimited hold and
    // B's original path must not veto an option that is valid in one branch.
    if(firstHit(q.rows,w.bookings,new Set([q.car,p.A,p.B])))continue;
    const orig=!pairHit(q.rows,old),hit=pairHit(q.rows,added);
    const safe=!firstHit(q.rows,sw.bookings,self);
    if(!orig&&!safe)continue;
    log.validQuotes++;
    let g=groups.get(q.key);
    if(!g)groups.set(q.key,g={ids:q.ids,original:[],lost:[],fallbacks:[]});
    if(orig){g.original.push(q);originals.push(q)}
    if(orig&&!safe){
      if(!hit)return unknown("unexplained-window-change");
      g.lost.push({quote:brief(q),hit});
    }
    if(safe)g.fallbacks.push(q);
  }
  const affected=Array.from(groups.values()).filter(g=>g.lost.length);
  log.affected=affected.map(g=>({orders:g.ids,original:g.original.map(brief),
    lost:g.lost,alternatives:g.fallbacks.map(brief)}));
  const charged=new Set(),taken=new Set(),selected=[];
  // Fixed, deterministic single pass. Only use alternatives that can all be honored.
  // No start shifts, combinations, further path probes, or credit for speculative gains.
  for(const [i,g] of affected.entries()){
    if(!ctx.check())return timeout();
    if(g.ids.some(id=>charged.has(id)))return unknown("overlapping-batches");
    for(const id of g.ids)charged.add(id);
    const report=log.affected[i];report.excluded=[];
    let chosen;
    for(const q of g.fallbacks){
      if(!ctx.check())return timeout();
      if(taken.has(q.car)){report.excluded.push({quote:brief(q),reason:"vehicle-in-use"});continue}
      let hit;
      for(const prior of selected){hit=pairHit(q.rows,prior.rows);if(hit)break;}
      if(hit){report.excluded.push({quote:brief(q),reason:"shared-window",hit});continue}
      // Do not certify a fallback by displacing an otherwise unaffected existing chance.
      let displaced;
      for(const x of originals){
        if(!ctx.check())return timeout();
        if(x.key===q.key||groups.get(x.key).lost.length)continue;
        if(x.car===q.car||x.ids.some(id=>q.ids.includes(id))||pairHit(x.rows,q.rows)){
          displaced=x;break;
        }
      }
      if(displaced){report.excluded.push({quote:brief(q),reason:"other-opportunity",other:brief(displaced)});continue}
      if(q.ids.some(id=>q.out[id]>p.stopS+E)){
        report.excluded.push({quote:brief(q),reason:"out-beyond-stop"});continue;
      }
      chosen=q;break;
    }
    if(!chosen)return unknown("no-joint-fallback");
    taken.add(chosen.car);selected.push(chosen);report.used=brief(chosen);
    for(const o of chosen.orders){
      // Earliest original OUT per ID gives an upper bound on lost opportunity.
      const a=Math.min(...g.original.map(x=>x.out[o.id])),b=chosen.out[o.id];
      log.side.push(score(o,a,Math.max(a,b)));
    }
  }
  if(!ctx.check())return timeout();
  const all=log.targets.concat(log.side),sum=(arr,k)=>arr.reduce((n,x)=>n+x[k],0);
  const saved=sum(all,"saved"),late=sum(all,"lateSaved"),newLate=all.filter(x=>x.lateSaved<0).length;
  const count=all.reduce((n,x)=>n+Number(x.candidateOut<=p.stopS+E)-Number(x.originalOut<=p.stopS+E),0);
  log.net={targetSaving:log.targetSaving,sideCostUpper:Math.max(0,-sum(log.side,"saved")),
    savingLower:saved,fewerLateLower:late,newLateUpper:newLate,outCountChange:count};
  if(all.some(x=>x.originalOut>p.stopS+E||x.candidateOut>p.stopS+E))
    return finish(false,"OUT_BEYOND_STOP","uncertain actual completion");
  if(late>0&&saved>E)return finish(true,"NET_RESCUE");
  if(late===0&&!newLate&&count>=0&&saved>E)return finish(true,"NET_PENALTY_REDUCTION");
  return finish(false,"NO_NET_BENEFIT");
}
globalThis.WarehouseSideCost={begin,end,record,evaluate,_internal:{pairRows,firstHit,pairHit,penalty}};
})();

