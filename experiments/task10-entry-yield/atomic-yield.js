'use strict';
/* Reversible two-car edits on the native calendar. The vehicle and order
   fields remain private until approval. Not qualified for online RT timing. */
function atomicYield(args, apply, {check=()=>true, accept=()=>true}={}) {
  const {world:w,A,B,aBatch,bBatch}=args;
  if(!A||!B||A===B)return {ok:false,reason:'invalid-participants'};
  const batch=[...aBatch,...bBatch];
  const saved={time:w.time,cells:w.bookings.cells,ap:A.plan,bp:B.plan,states:batch.map(o=>[o,o.status,o.carrier])};
  const cal=w.bookings,sw=Object.create(w);
  const sa={...A,hold:A.hold.slice(),orderIds:[...A.orderIds],history:[...A.history]};
  const sb={...B,hold:B.hold.slice(),orderIds:[...B.orderIds],history:[...B.history]};
  const orderCopies=new Map(batch.map(o=>[o,{...o}]));
  const originalOf=new Map([...orderCopies].map(([o,c])=>[c,o]));
  const inlets=new Set(batch.map(o=>o.pickupPortId));
  sw.pending=new Map(w.pending);
  for(const inlet of inlets)if(w.pending.has(inlet))sw.pending.set(inlet,w.pending.get(inlet).map(o=>orderCopies.get(o)??o));
  sw.metrics={...w.metrics,dispatched:new Set(w.metrics.dispatched)};
  sw.logs=[...w.logs];
  if(!check())return {ok:false,reason:'budget-during-stage'};
  let result;
  const delta=cal.beginDraft();
  try{result=apply({...args,world:sw,A:sa,B:sb,aBatch:aBatch.map(o=>orderCopies.get(o)),bBatch:bBatch.map(o=>orderCopies.get(o))});}
  catch(error){return {ok:false,reason:'candidate-exception',detail:String(error)};}
  finally{delta.rollback();}
  if(!result?.ok)return {ok:false,reason:result?.reason??'candidate-rejected'};
  if(!result.thirdPartyUnchanged||!accept(result))return {ok:false,reason:'staged-result-rejected'};
  if(!check()||w.time!==saved.time||w.bookings.cells!==saved.cells||A.plan!==saved.ap||B.plan!==saved.bp||
     saved.states.some(([o,s,c])=>o.status!==s||o.carrier!==c))return {ok:false,reason:'expired-or-stale'};
  const pending=new Map([...inlets].filter(i=>sw.pending.has(i)).map(i=>[i,sw.pending.get(i).map(o=>originalOf.get(o)??o)]));
  // Synchronous publication on plain native objects. No callbacks/native
  // booking calls after the first live write.
  if(w.bookings!==cal||!delta.publish(check))return {ok:false,reason:'stale-calendar'};
  for(const [live,draft] of [[A,sa],[B,sb]])for(const k of ['hold','plan','destination','orderIds','history'])live[k]=draft[k];
  for(const [o,c] of orderCopies){o.status=c.status;o.carrier=c.carrier;}
  for(const [i,orders] of pending)w.pending.set(i,orders);
  w.metrics.dispatched=sw.metrics.dispatched;
  w.logs=sw.logs;
  return {...result,reason:'atomic-yield-committed'};
}
if(typeof module==="object"&&module.exports)module.exports={atomicYield};
if(typeof globalThis!=="undefined")globalThis.WarehouseAtomicYield={atomicYield};
