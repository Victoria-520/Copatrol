'use strict';
const {test}=require('node:test'), A=require('node:assert/strict'),P=require('node:path'),F=require('node:fs');
const root=P.resolve(__dirname,'../engine');
for(const f of ['warehouse-data','motion','coordination','coordination-parking','coordination-score','coordination-dispatch','coordination-relay','coordination-world','simulation'])require(P.join(root,f+'.js'));
const {WarehouseSimulation:{World},WarehouseCoordinationWorld:{Controller},WarehouseMotion:M,WarehouseData:D}=globalThis;
function fixture(rivalAt){
 const w=Object.create(World.prototype);
 const v={id:'R01',type:'S',at:[2.92,5.8],heading:'east',home:[2.92,5.8],energy:95,plan:null,phase:'awaitingPrefix',
  cargo:[],orderIds:['A'],nextPlan:0,meters:0,distanceEvents:0,delivered:0,history:[]};
 const o={id:'A',status:'onboard',carrier:v.id,pickupPortId:'IN04',deliveryPortId:'OUT07',
  pickupS:2,dropoffS:2,releaseAtS:215,weightKg:1,volumeM3:.002,dimensionsM:{length:.2,width:.1,height:.1},eligibleTypes:['S']};
 v.prefixOrders=[o];v.cargo=[o];
 const h={at:v.at,heading:'east',vehicleTypes:['S'],owner:v.id};
 Object.assign(w,{time:500,byId:new Map([[v.id,v]]),bookings:new M.Reservations(),pathMemo:new Map(),
  footprintKeys:new WeakMap(),robots:[v],orders:[o],pending:new Map(),spatialVariant:'dstar_lite',
  nearbyDispatch:true,metrics:{dispatched:new Set(),delivered:0},handoffMetrics:{departuresFromStaging:0},
  deliveryTimes:[],logs:[],portMap:new Map([...D.inputs,...D.outputs].map(p=>[p.id,p])),fault:null,
  scenario:{logicalUnitsPerMs:1e9,prefixHorizonS:40,coordinationBudgetMs:200,bookingHorizonS:140,verifiedPrefixHolds:[h]}});
 w.budgetClock=WarehouseBudgetClock.createBudgetClock(w.scenario);
 v.hold=w.stationary(v,v.at,v.heading,w.time);
 const c=new Controller(w);w.coordination=c;c.holds=[h];
 const agent=c.agent(v,[o],100);
 const service=WarehouseBudgetClock.withClock(w.budgetClock,()=>[...c.candidates(agent,agent.state,500,w.budgetClock.now()+135,[])].find(a=>a.trip.events.some(e=>e.done?.order===o)));
 A.ok(service);
 const previous={versionKey:'normal',paths:[{id:agent.id,steps:[{startS:514,action:service}]}]};
 const target=w.portMap.get(o.deliveryPortId);
 const rival=Number.isFinite(rivalAt)?w.bookings.add(w.bookings.blocks([M.footprint('S',M.portApproach(target),'west')],[],0,Infinity),rivalAt,'rival'):[];
 return {c,w,v,o,agent,previous,rival,service};
}
test('future parking recovery only accepts a clear native route; veto, opt-out and stock remain unchanged',()=>{
 const original=globalThis.performance;
 globalThis.performance={now:()=>0};
 try{
  for(const mode of ['late','early','already','no-row','off','native-service','stale']){
   const at={late:517.7901416598953,early:512,already:498,off:517.7901416598953,'native-service':517.7901416598953,stale:517.7901416598953}[mode];
   const {c,w,v,o,agent,previous,rival,service}=fixture(at);
   if(mode==='off')w.scenario.coordinationFutureParkingRecovery=false;
   if(mode==='stale')previous.versionKey='old';
   const read=rs=>rs.map(r=>[r.owner,r.t0,r.t1,r.box]);
   const before=read(rival), own=read(v.hold);
   const stock=mode==='native-service'?[service]:[];
   const got=WarehouseBudgetClock.withClock(w.budgetClock,()=>c.recoverFutureParking([agent],previous,'normal',()=>stock,w.budgetClock.now()+200));
   A.deepEqual(read(rival),before);
   if(mode==='late'){
    A.equal(got.length,1,mode);
    A.equal(c.metrics.futureParkingRecovery,1);
    const plan=v.plan;
    A.ok(plan.until<at);
    for(const e of plan.trip.events){w.time=plan.start+e.t1;w.updateVehicle(v);}
    A.equal(o.status,'delivered');
    A.equal(w.metrics.delivered,1);
    A.deepEqual(v.at,[2.92,5.8]);A.equal(v.plan,null);
   }else{
    A.equal(got.length,0,mode);A.equal(v.plan,null,mode);
    A.deepEqual(read(v.hold),own,mode);A.equal(o.status,'onboard');
   }
  }
 }finally{globalThis.performance=original;}
});

test('ordinary schedule invokes the default fallback only after stock exits',()=>{
 const original=globalThis.performance;
 globalThis.performance={now:()=>0};
 try{
  const {c,v,agent,previous}=fixture(517.7901416598953);
  c.search.previous=previous;
  c.probeBlockers=()=>[];
  c.selectAgents=()=>[agent];c.continueGroup=a=>a;
  const nativeCandidates=c.candidates;
  c.candidates=function(...args){return this===c?[]:nativeCandidates.apply(this,args);};
  let stockFinished=false;
  c.search.plan=()=>{stockFinished=true;return {paths:[],stats:{}};};
  const commit=c.commit;
  c.commit=function(...args){A.equal(stockFinished,true);return commit.apply(this,args);};
  c.schedule();
  A.equal(c.metrics.futureParkingRecovery,1);
  A.ok(v.plan);
 }finally{globalThis.performance=original;}
});