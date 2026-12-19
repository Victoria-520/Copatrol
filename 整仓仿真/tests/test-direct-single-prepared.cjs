'use strict';
const fs=require('node:fs'),vm=require('node:vm'),A=require('node:assert/strict'),P=require('node:path'),test=require('node:test');
const root=P.resolve(process.env.DIRECT_THREE_RULES_SOURCE||P.join(__dirname,'..'));
const names=['warehouse-data','budget-clock','motion','coordination','coordination-parking','coordination-score','coordination-dispatch','coordination-relay','coordination-world','simulation'];
const originalCall='if(planned)best=chooseOld5Prepared(this,v,best,planned,this.scenario.old5OutLimitS??300);';
function context(trace=false,constClock=false){
 const t={performance:constClock?{now:()=>0}:performance,A};
 const c=vm.createContext(t);
 const src=names.map(n=>fs.readFileSync(P.join(root,'engine',n+'.js'),'utf8')).join('\n');
 if(trace)A.equal(src.split(originalCall).length,2);
 vm.runInContext(trace?src.replace(originalCall,
  'if(planned){this.fixtureTrace.push(["old5",v.id,planned.length]);best=chooseOld5Prepared(this,v,best,planned,this.scenario.old5OutLimitS??300);}'
 ):src,c);
 return c;
}
test('sole identical quote only writes legacy prepared-keep audit; it never reads route events',()=>{
 const c=context(false,true);
 vm.runInContext(`
 const fn=WarehouseSimulation.World.prototype.chooseBurstFirstLoad600;
 for(const audit of [false,true]){
  let reads=0; const buckets=[];
  const original={booking:{start:590},batch:[{}],trip:{get events(){reads++;return []}}};
  const budget={checkMs:.1};
  const row={scenario:{burst:{to:340},burstFirstLoadGateAudit:audit},
   recordBurstFirstLoadGate:(s)=>buckets.push(s)};
  A.equal(fn.call(row,original,[original],budget),original);
  A.equal(reads,0);A.equal(budget.checkMs,.1);
  A.equal(JSON.stringify(buckets),JSON.stringify(audit?['prepared-keep']:[]));
 }
 `,c);
});
test('one different quote can still rescue at strict 600 without worsening original orders',()=>{
 const c=context(false,true);
 vm.runInContext(`
 const fn=WarehouseSimulation.World.prototype.chooseBurstFirstLoad600;
 const o={id:'O',status:'waiting',releaseAtS:0,deliveryPortId:'OUT07'};
 const p=load=>({booking:{start:590},batch:[o],trip:{events:[
  {t1:load-590,done:{kind:'pickup',order:o}},{t1:630-590,done:{kind:'delivery',order:o,port:'OUT07'}}
 ]}});
 const a=p(601),b=p(600), buckets=[];
 const row={scenario:{burst:{to:340},burstFirstLoadGateAudit:true},
  recordBurstFirstLoadGate:(s)=>buckets.push(s)};
 A.equal(fn.call(row,a,[b],{checkMs:0}),b);
 A.equal(JSON.stringify(buckets),'["prepared-strict-selected"]');
 `,c);
});
test('real direct dispatcher preserves native old5/600 order and assignments with one shared prepared quote',()=>{
 const out=vm.runInContext(`
 const D=WarehouseData,W=WarehouseSimulation.World;
 D.fleet.splice(0,D.fleet.length,{id:'Q0',type:'S',x:4,y:7.4,heading:'east'},{id:'Q1',type:'S',x:4,y:9.8,heading:'east'});
 D.towHomes.splice(0,D.towHomes.length);
 function run(burst,old5){
  const tape=[['A',60,'IN04','OUT07'],['B',61,'IN04','OUT08'],['C',73,'IN04','OUT07'],['D',74,'IN04','OUT08']]
  .map(([id,releaseAtS,pickupPortId,deliveryPortId])=>({id,releaseAtS,pickupPortId,deliveryPortId,pickupS:2,
   dropoffS:60/9,eligibleTypes:['S'],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1}));
  const w=new W({id:burst?'double11':'normal',inputRate:12,durationS:1000,coordinationVariant:'baseline',firstRound:false,nearbyDispatch:true,
   ...(burst?{burst:{from:85,to:340}}:{}),orderRecords:tape,old5SecondPenQuote:old5});
  w.fixtureTrace=[];w.time=595;w.nextSchedule=Infinity;w.releaseOrders();
  if(burst){w.burstPhase=2;w.freezeBurstFirstLoadLedger(340);}
  const invoke=w.chooseBurstFirstLoad600;
  w.chooseBurstFirstLoad600=function(original,quotes,budget){
   this.fixtureTrace.push(['600',original.batch[0].id,quotes.length,quotes.length===1&&quotes[0]===original]);
   return invoke.apply(this,arguments);
  };
  w.schedule();
  const assigned=w.robots.map(v=>({id:v.id,orders:v.orderIds,legal:v.plan?
   !w.bookings.overlappingOwners([...w.tripEntries(v.plan.trip),...w.tripParking(v.plan.trip)],v.plan.start,v.id).size:false}));
  return {burst,old5,trace:w.fixtureTrace,assigned};
 }
 JSON.stringify([run(false,true),run(true,true),run(true,false)]);
 `,context(true));
 const states=JSON.parse(out);
 A.deepEqual(states.map(r=>r.trace.map(x=>x[0])),[['old5'],['600','old5','600'],['600','600']]);
 A.deepEqual(states[1].trace.at(-1),['600','B',1,true]);
 for(const r of states)A.deepEqual(r.assigned,[{id:'Q0',orders:['A','C'],legal:true},{id:'Q1',orders:['B','D'],legal:true}]);
});
