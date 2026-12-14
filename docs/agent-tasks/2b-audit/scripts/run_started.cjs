'use strict';
// Variant of the packaged fixture (实现/ETA2B/scheduler-fixture.js): the owner has
// "started loading" (firstPickupStartS set) before the measured round. Expect: no 2B, stock unloads.
const {boot,src,ROOT}=require('./harness.cjs');const V=require('node:vm'),P=require('node:path');
const raw=src(P.join(ROOT,'ETA2B/scheduler-fixture.js')),anchor='w.pending.set(o.pickupPortId,[]);';
if(raw.split(anchor).length!==2)throw Error('fixture anchor not unique');
const rig=raw.replace(anchor,anchor+'\nif(globalThis.fixtureStarted2b)o.firstPickupStartS=w.time;');
const ctx=boot('simLast');const out={};
for(const [k,started] of [['actual-baseline',false],['actual-started',true]]){
 ctx.fixtureWarm2b=true;ctx.fixtureMutate2b=false;ctx.fixtureStarted2b=started;
 try{const r=V.runInContext(rig,ctx);out[k]={writer:r.writer,staged:r.staged,out:r.out,stock:r.stockPhysicallyDelivered,backup:r.backupPhysicallyDelivered,seal:r.observed.filter(x=>x.event==='seal').map(x=>x.ready)};}
 catch(e){out[k]={error:String(e.stack).split('\n').slice(0,3).join(' | ')};}
}
console.log(JSON.stringify(out,null,1));
