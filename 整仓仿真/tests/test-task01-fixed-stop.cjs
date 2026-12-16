'use strict';
const fs=require('node:fs'),vm=require('node:vm'),P=require('node:path'),A=require('node:assert/strict'),test=require('node:test');
const base=P.resolve(process.env.TASK01_RELEASE_SOURCE||P.join(__dirname,'..')),web=P.join(base,'web');
const first=511.4247603720446,last=518.0914270387112;
const rows=[first-309,last-305].map((releaseAtS,i)=>({id:'A'+i,releaseAtS,pickupPortId:'IN04',deliveryPortId:'OUT07',
  pickupS:2,dropoffS:60/9,eligibleTypes:['S'],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1}));
const config=durationS=>({id:'normal',inputRate:12,warmupS:0,durationS,nearbyDispatch:true,prefixHorizonS:40,
  coordinationVariant:'baseline',commitWindowS:null,orderRecords:rows});
const small=`WarehouseData.fleet.splice(0,WarehouseData.fleet.length,
  {id:'Q0',type:'S',x:4,y:7.4,heading:'east'},{id:'Q1',type:'S',x:4,y:9.8,heading:'east'});
WarehouseData.towHomes.splice(0,WarehouseData.towHomes.length);`;
function makePage(){
 let blob;
 const page=vm.createContext({performance,Blob,URL:{createObjectURL(x){blob=x;return 'fixture:page-worker'},revokeObjectURL(){}},Worker:class{}});
 for(const m of fs.readFileSync(P.join(web,'index.html'),'utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
  const f=m[1].match(/src="([^"]+)"/)?.[1];if(f==='view.js')break;
  if(f?.endsWith('prefix-trial-ui.js'))continue;
  vm.runInContext(f?fs.readFileSync(P.join(web,f),'utf8'):m[2],page);
 }
 return {page,workerBlob:()=>{vm.runInContext('createWarehouseWorker(false)',page);return blob;}};
}
function before(w){
 w.time=480;w.nextSchedule=Infinity;w.releaseOrders();w.schedule();
 const trip=w.robots[0].plan.trip, start=w.robots[0].plan.start;
 const ends=trip.events.filter(e=>e.done?.kind==='delivery').map(e=>start+e.t1);
 A(Math.abs(ends[0]-first)<1e-7);A(Math.abs(ends[1]-last)<1e-7);
 return {trip,geometry:JSON.stringify(trip.events.map(({done,...x})=>x)),
  bookings:JSON.stringify([...w.bookings.cells.values()])};
}
function after(w,b){
 A.equal(JSON.stringify(b.trip.events.map(({done,...x})=>x)),b.geometry);
 A.equal(JSON.stringify([...w.bookings.cells.values()]),b.bookings);
 return {out:[...w.orders].sort((a,b)=>(a.deliveredAtS??Infinity)-(b.deliveredAtS??Infinity))
  .filter(o=>o.status==='delivered').map(o=>o.id),time:w.time};
}
async function workerRun(cfg,until){
 const blob=await makePage().workerBlob().text();
 // Inspect the actual World initialized and advanced by the released Worker
 // handler. The injected getter reads it; the fixture supplies two real fleet
 // poses then calls native schedule with its original route/booking planner.
 const needle='  self.onmessage=event=>{';
 A.equal(blob.split(needle).length,2);
 const self={postMessage:x=>{if(x.type==='error')throw Error(x.message);}};
 const env=vm.createContext({performance,self});
 vm.runInContext(blob.replace(needle,'  self.fixtureWorld=()=>world;\n'+needle),env);
 vm.runInContext(small,env);
 self.onmessage({data:{type:'init',config:cfg,selected:'Q0'}});
 const w=self.fixtureWorld(),b=before(w);
 for(const end of [].concat(until))self.onmessage({data:{type:'advance',until:end,selected:'Q0'}});
 return after(w,b);
}
test('native HTML Worker stops at its fixed stop and preserves an incomplete batch',async()=>{
 const yes=await workerRun(config(514),550);
 A.deepEqual(yes.out,['A0']);A.equal(yes.time,514);
 const disabled=await workerRun({...config(514),etaSameOutRespectFixedStop:false},550);
 A.deepEqual(disabled.out,['A1']);A.equal(disabled.time,514);
});
test('end exactly on GUI stop and full batch can both use penalty-first switch',async()=>{
 for(const stop of [last,525]){
  const r=await workerRun(config(stop),550);
  A.deepEqual(r.out,['A1','A0']);A.equal(r.time,stop);
 }
});
test('earlier GUI transport chunk and plain World advance checkpoints are not fixed stops',async()=>{
 const chunked=await workerRun(config(525),[514,525]);
 A.deepEqual(chunked.out,['A1','A0']);
 const {page}=makePage();vm.runInContext(small,page);page.cfg=config(514);
 const w=vm.runInContext('new WarehouseSimulation.World(cfg)',page),b=before(w);
 w.advance(514,false);A.deepEqual(after(w,b).out,['A1']);
 w.advance(525,false);A.deepEqual(after(w,b).out,['A1','A0']);
});
