'use strict';
const A=require('node:assert/strict'),fs=require('node:fs'),P=require('node:path'),vm=require('node:vm'),t=require('node:test');
const base=P.resolve(process.env.TASK10_RELEASE_SOURCE||P.join(__dirname,'..'));
const web=P.join(base,'web');
const page=vm.createContext({performance,Blob,URL:{createObjectURL(blob){return 'audit:worker'},revokeObjectURL(){}},Worker:class{}});
for(const m of fs.readFileSync(P.join(web,'index.html'),'utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
 const f=m[1].match(/src="([^"]+)"/)?.[1];if(f==='view.js')break;
 if(f?.endsWith('prefix-trial-ui.js'))continue;
 vm.runInContext(f?fs.readFileSync(P.join(web,f),'utf8'):m[2],page);
}
const World=vm.runInContext('WarehouseSimulation.World',page),EPS=vm.runInContext('WarehouseMotion.EPS',page);
const mk=(id,releaseAtS)=>({id,releaseAtS,eligibleTypes:[],pickupPortId:'IN01',deliveryPortId:'OUT01'});
const make=rows=>{
 const w=new World({name:'fixed',durationS:1000,burst:{from:85,to:340},orderRecords:rows,
  fault:{robotId:'R45',atS:Infinity}});
 w.schedule=()=>{};w.nextSchedule=Infinity;return w;
};
// Keep the initial order ineligible until the controlled service, then
// bind a legal vehicle and payload exactly as the dispatcher would.
function reserve(w,v,o){
 w.pending.set(o.pickupPortId,[]);
 Object.assign(o,{status:'reserved',carrier:v.id,eligibleTypes:[v.type],volumeM3:.003,weightKg:1,
  dimensionsM:{length:.2,width:.1,height:.15}});
 v.orderIds=[o.id];
}
const ids=w=>Array.from(w.burstFirstLoadExitStatus().remaining);
t('pre-ebb release within EPS is included while release stamped exactly ebb is excluded',()=>{
 const w=make([mk('micro-old',340-EPS/2),mk('new',340)]);
 w.advance(341,false);
 A.equal(w.metrics.released,2);
 A.deepEqual(ids(w),['micro-old']);
 A.equal(w.burstFirstLoadLedger.frozenCount,1);
 A.equal(w.burstFirstLoadLedger.ebbAt,340);
});
t('pickup END exactly at ebb clears frozen reservation; later OUT still delivers normally',()=>{
 const w=make([mk('old-occupied',0),mk('new',340)]), o=w.orders[0], v=w.robots[0];
 reserve(w,v,o);
 v.plan={start:0,index:0,until:341,trip:{events:[
   {from:v.at,to:v.at,heading:v.heading, t0:331,t1:340,done:{kind:'pickup',order:o,port:o.pickupPortId}},
   {from:v.at,to:v.at,heading:v.heading, t0:340,t1:341,done:{kind:'delivery',order:o,port:'OUT01'}}
 ]}};
 w.advance(340,false);
 A.equal(o.status,'onboard');A.equal(w.metrics.delivered,0);
 A.equal(w.burstFirstLoadLedger.frozenCount,1);
 A.equal(w.burstFirstLoadLedger.completeAt,340);
 A.deepEqual(ids(w),[]);
 A.equal(w.burstFirstLoadLedger.firstComplete.get(o.id).completedAt,340);
 A.equal(w.orders[1].status,'waiting');
 w.advance(341,false);
 A.equal(w.metrics.delivered,1);A.equal(o.deliveredAtS,341);A.equal(v.cargo.length,0);
});
t('UI states that 90s is start timing and renders reported limit, not completion',()=>{
 const {renderQueueStatus}=require(P.join(web,'view.js'));
 const elements={queueBreakdown:{textContent:''},handoffBreakdown:{textContent:''}};
 const w=make([mk('start-before-end-after',0)]);
 const o=w.orders[0];o.firstPickupStartS=89;
 reserve(w,w.robots[0],o);
 w.time=97;w.complete(w.robots[0],{kind:'pickup',order:o,port:o.pickupPortId},97);
 const firstPickup=w.pickupSummary();
 A.equal(firstPickup.violations,0);A.equal(w.burstFirstLoadLedger.firstComplete.get(o.id).completedAt,97);
 const stats={...w.summary(),firstPickup};
 const rendered=renderQueueStatus(stats,elements);
 A.match(rendered.queueBreakdown,/首次取货未在 90 秒内开始 0 件/);
 A.equal(elements.queueBreakdown.textContent,rendered.queueBreakdown);
 stats.firstPickup={limitS:87,violations:1};
 const renderedCustom=renderQueueStatus({stats},elements);
 A.match(renderedCustom.queueBreakdown,/首次取货未在 87 秒内开始 1 件/);
 A.equal(elements.queueBreakdown.textContent,renderedCustom.queueBreakdown);
});

t('unordered tied pre-ebb intake is stably frozen exactly once, not stamped-at-ebb or newer intake',()=>{
 const rows=Object.freeze([Object.freeze(mk('after',341)),Object.freeze(mk('exact',340)),
  Object.freeze(mk('old-A',340-EPS/2)),Object.freeze(mk('old-B',340-EPS/2))]);
 const w=make(rows);
 w.advance(340,false);
 A.deepEqual(Array.from(w.pending.get('IN01'),o=>o.id),['old-A','old-B','exact']);
 A.deepEqual(ids(w),['old-A','old-B']);
 A.equal(w.burstFirstLoadLedger.frozenCount,2);
 w.advance(342,false);
 A.deepEqual(ids(w),['old-A','old-B']);
 A.deepEqual(rows.map(o=>o.id),['after','exact','old-A','old-B']);
});
