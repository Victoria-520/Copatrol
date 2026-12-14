'use strict';
const {boot,src,ROOT}=require('./harness.cjs');const V=require('node:vm'),P=require('node:path');
const order=process.argv[2]||'simLast';
const ctx=boot(order);
const rig=src(P.join(ROOT,'ETA2B/scheduler-fixture.js'));
const out={};
for(const [k,warm,mut] of [['cold',false,false],['actual',true,false],['changed',true,true]]){
  ctx.fixtureWarm2b=warm;ctx.fixtureMutate2b=mut;
  try{const r=V.runInContext(rig,ctx);out[k]={writer:r.writer,staged:r.staged,out:r.out,stock:r.stockPhysicallyDelivered,backup:r.backupPhysicallyDelivered,seal:r.observed.filter(x=>x.event==='seal')};}
  catch(e){out[k]={error:String(e.stack).split('\n').slice(0,4).join(' | ')};}
}
console.log(order,JSON.stringify(out,null,1));
