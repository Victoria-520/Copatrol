'use strict';
const {test}=require('node:test'),A=require('node:assert/strict'),F=require('node:fs'),P=require('node:path'),V=require('node:vm');
const root=P.resolve(__dirname,'..'), neg=process.env.COPATROL_STOCK_COEXIST;
const read=(r,f)=>F.readFileSync(P.join(r,f),'utf8');
async function entry(r,worker){
 if(!worker){
   const c=V.createContext({performance:{now:()=>0}});
   for(const f of ['warehouse-data','budget-clock','motion','coordination','coordination-parking','coordination-score','coordination-dispatch','coordination-relay','coordination-world','simulation'])
     V.runInContext(read(r,'engine/'+f+'.js'),c);
   return c;
 }
 let blob;
 const page=V.createContext({performance:{now:()=>0},Blob,URL:{createObjectURL(x){blob=x;return 'test'},revokeObjectURL(){}},Worker:class{}});
 for(const [,a,b] of read(r,'web/index.html').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
   const f=a.match(/src="([^"]+)"/)?.[1];
   if(f==='view.js')break;
   if(f?.endsWith('prefix-trial-ui.js'))continue;
   V.runInContext(f?read(r,'web/'+f):b,page);
 }
 V.runInContext('createWarehouseWorker(false)',page);
 const self={postMessage(){}};const raw=await blob.text(),seam='  self.onmessage=event=>{';
 A.equal(raw.split(seam).length,2);
 const c=V.createContext({self,performance:{now:()=>0}});
 V.runInContext(raw.replace(seam,'  self.w=()=>world;\n'+seam),c);
 c.self.onmessage({data:{type:'init',selected:'Q0',config:{name:'real worker',durationS:500,orderRecords:[],coordinationVariant:'combined',prefixHorizonS:40}}});
 return c;
}
const fixture=`((worker,peer)=>{
 const W=WarehouseSimulation.World,D=WarehouseData,M=WarehouseMotion;
 const [r0,r1]=D.fleet;const saved=D.fleet.splice(0,D.fleet.length,
   {...r0,id:'Q0',type:'S',center:undefined,x:2.92,y:5.8,heading:'east'},
   {...r1,id:'Q1',type:'S',center:undefined,x:8,y:7,heading:'east'});
 const tows=D.towHomes.splice(0,D.towHomes.length);
 const w=new W({id:'test',name:'native shortlist',durationS:750,orderRecords:[],nearbyDispatch:true,coordinationVariant:'combined',
  logicalUnitsPerMs:1e9,prefixHorizonS:40,coordinationBudgetMs:200,coordinationFutureParkingRecovery:false});
 D.fleet.splice(0,D.fleet.length,...saved);D.towHomes.splice(0,D.towHomes.length,...tows);
 const [v,b]=w.robots,o={id:'A',status:'onboard',carrier:v.id,pickupPortId:'IN04',deliveryPortId:'OUT07',pickupS:2,dropoffS:2,
  releaseAtS:120,weightKg:1,volumeM3:.002,dimensionsM:{length:.2,width:.1,height:.1},eligibleTypes:['S']};
 w.time=500;w.nextSchedule=Infinity;w.orders=[o];w.orderIndex=1;
 v.prefixOrders=[o];v.cargo=[o];v.orderIds=['A'];v.phase='awaitingPrefix';v.destination='A';
 const hold={at:v.at,heading:v.heading,vehicleTypes:['S'],owner:v.id};
 const c=w.coordination;c.holds=[hold];w.scenario.verifiedPrefixHolds=[hold];
 const leader=c.agent(v,[o],100),other=c.agent(b,[],0);c.selectAgents=()=>peer?[leader,other]:[leader];
 c.continueGroup=x=>x;c.probeBlockers=()=>[];
 const raw=c.candidates,root=[];
 c.candidates=function*(agent,state,t,deadline,excluded,...rest){
   if(agent!==leader||state!==leader.state||t!==500)return;
   root.push(excluded.join(','));
   for(const a of raw.call(this,agent,state,t,deadline,excluded,...rest)){
     if(a.trip.events.some(e=>e.done?.order===o)){yield a;return;}
   }
 };
 // Exact native candidates and prepare/commit; freeze the choice to the first
 // one here so that this regression isolates generation and real release/OUT.
 c.search.plan=problem=>{
   const a=problem.candidates(leader,leader.state,500)[0];
   return a?{paths:[{id:v.id,agent:leader,steps:[{action:a,startS:500,endS:500+a.durationS}]}],stats:{}}:{paths:[],stats:{}};
 };
 c.schedule();
 const plan=v.plan;
 if(plan)for(const e of plan.trip.events){w.time=plan.start+e.t1;w.updateVehicle(v);}
 return {root,out:o.deliveredAtS,port:o.deliveryPortId,delivered:w.metrics.delivered,finalPose:v.at,remaining:v.cargo.length};
})`;
for(const worker of [false,true])test((worker?'actual embedded Worker':'node Controller')+' skips identical self retry but keeps real peer retry',async()=>{
 for(const peer of [false,true]){
   const right=await entry(root,worker);
   const run=c=>JSON.parse(JSON.stringify(V.runInContext(fixture+'('+worker+','+peer+')',c)));
   const b=run(right);
   A.deepEqual(b.root,peer?['','Q0,Q1']:['']);
   A.equal(b.delivered,1);A.equal(b.port,'OUT07');A.equal(b.remaining,0);
   if(neg){
     const a=run(await entry(P.resolve(neg),worker));
     A.deepEqual(a.root,peer?['','Q0,Q1']:['','Q0']);
     const strip=({root,...rest})=>rest;A.deepEqual(strip(a),strip(b));
     console.log(JSON.stringify({worker,peer,scans:[a.root.length,b.root.length],actualOut:b.out}));
   }
 }
});
