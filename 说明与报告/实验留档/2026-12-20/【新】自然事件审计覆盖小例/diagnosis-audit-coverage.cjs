"use strict";
const A=require("node:assert/strict"),fs=require("node:fs"),P=require("node:path"),C=require("node:crypto");
const root=__dirname,orig=P.join(root,"program"),iso=P.join(root,"program-natural-audit-isolated"),sim=P.join(iso,"整仓仿真");
const pin=JSON.parse(fs.readFileSync(P.join(root,"inputs/natural-audit-isolated.json"))),manifest=JSON.parse(fs.readFileSync(P.join(root,"program_git_blobs.json")));
const digest=(b,h="sha256")=>C.createHash(h).update(b).digest("hex");
function pinned(){for(const [p,id] of manifest){const a=fs.readFileSync(P.join(orig,p)),b=fs.readFileSync(P.join(iso,p));A.equal(digest(Buffer.concat([Buffer.from("blob "+a.length+"\0"),a]),"sha1"),id,p);if(p===pin.changedOnly){A.equal(digest(a),pin.originalEngineSha256);A.equal(digest(b),pin.isolatedEngineSha256);}else A.ok(a.equals(b),p);}}
pinned();
const R=require(P.join(sim,"cli/experiment-runner.cjs")),map=R.reloadEngineForMap("warehouse-l60x38");
const snap=require(P.join(sim,"cli/scenario-checks.cjs")).auditWorldSnapshot,audit=require(P.join(sim,"cli/scenario-audit.cjs")).auditScenario;
const D=WarehouseData,M=WarehouseMotion,W=WarehouseSimulation.World;
D.fleet.splice(0,D.fleet.length,{id:"Q0",type:"S",x:4,y:7.4,heading:"east"},{id:"Q1",type:"S",x:4,y:9.8,heading:"east"});D.towHomes.splice(0);
const order={id:"O",releaseAtS:.75,pickupPortId:"IN04",deliveryPortId:"OUT07",pickupS:2,dropoffS:60/9,eligibleTypes:["S"],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1};
const cfg=(orders,until=6)=>({...R.loadScenario("normal"),durationS:until,orderCutoffS:until,orderRecords:orders,burstFirstLoadAudit:true,firstRound:false,budgetMode:"logical",inputRate:12});
const info=q=>q.violations.map(x=>({kind:x.kind,code:x.code??x.subtype,time:x.timeS,key:x.key??null}));
function observed(stop,orders,run) {
 const proto={samples:[],allNative:[],units:0};let next=0,last=null;
 globalThis.__copatrolObserveNaturalAudit=w=>{
   const before=w.budgetClock.snapshot().units;
   // Dense snapshot is a separate diagnostic oracle: never inserted as an advance boundary.
   proto.allNative.push({t:w.time,issues:info(snap(w,orders,{collect:true}))});
   if((w.time+M.EPS>=next||w.time+M.EPS>=stop)&&w.time!==last){
     last=w.time;while(next<=last+M.EPS)next+=2;
     proto.samples.push({t:w.time,issues:info(snap(w,orders,{collect:true}))});
   }
   proto.units+=w.budgetClock.snapshot().units-before;
 };
 try{const out=audit(()=>({value:run()}));return {...proto,...out};}
 finally{delete globalThis.__copatrolObserveNaturalAudit;}
}
function calendarFixture(kind){
 const orders=[order], stop=6, schedule=W.prototype.schedule, pose=W.prototype.pose;
 const ev={raw:[],writes:[]};
 // Synthetic faults only. Schedule suppressed to keep the injected examples isolated.
 W.prototype.schedule=function(){
   if(this.time!==1.5||kind==="pose"||kind==="clear")return;
   const [a,b]=this.robots, end=kind==="persistent"?4:2.1, resource="AUDIT_FIXTURE";
   const newRows=[];
   for(const v of [a,b]) {
     newRows.push(...this.bookings.add(this.bookings.blocks([],[resource],0,end-this.time),this.time,v.id));
     ev.writes.push({id:v.id,t:this.time});
   }
   ev.raw=info(snap(this,orders,{collect:true}));
   if(kind==="intra")this.bookings.removeRecords(new Set(newRows));
 };
 if(kind==="pose")W.prototype.pose=function(v){
   if(v.id==="Q1"&&this.time>.7&&this.time<.8)return pose.call(this,this.robots[0]);
   return pose.call(this,v);
 };
 try{return {...observed(stop,orders,()=>{const w=new W(cfg(orders));w.advance(stop,false);return {last:w.time,final:info(snap(w,orders,{collect:true}))};}),...ev};}
 finally{W.prototype.schedule=schedule;W.prototype.pose=pose;}
}
const fixtures=Object.fromEntries(["clear","pose","short","intra","persistent"].map(k=>[k,calendarFixture(k)]));
const has=(rows,code)=>rows.some(x=>x.issues.some(q=>q.code===code));
A.equal(fixtures.clear.samples.flatMap(x=>x.issues).length,0);
A.deepEqual(fixtures.clear.samples.map(x=>x.t),[0,3,4.5,6]);
A.ok(has(fixtures.pose.allNative,"vehicleOverlap"));A.ok(!has(fixtures.pose.samples,"vehicleOverlap"));
A.ok(has(fixtures.short.allNative,"overlapping_reservations"));A.ok(!has(fixtures.short.samples,"overlapping_reservations"));
A.ok(fixtures.intra.raw.some(x=>x.code==="overlapping_reservations"));A.ok(!has(fixtures.intra.allNative,"overlapping_reservations"));
A.ok(has(fixtures.persistent.samples,"overlapping_reservations"));
for(const f of Object.values(fixtures)){A.equal(f.units,0);A.equal(f.value.last,6);}
function nativeBooking(mode){
 const w=new W(cfg([])), [a,b]=w.robots;
 const make=(v,key)=>{ const p=new M.Trip(v.type,v.at,v.heading);p.stop(.5,"waiting",[key]);return {prefix:p,booking:{start:w.time,pathEntries:w.tripEntries(p),parking:w.tripParking(p)},current:()=>true};};
 const control=new WarehouseCoordinationWorld.Controller(w);
 const left=make(a,"AUDIT_FIXTURE"), right=make(b,mode==="legal"?"AUDIT_OTHER":"AUDIT_FIXTURE");
 const agent=v=>({id:v.id,vehicle:v,orders:[],state:{remaining:[]},visitedPoses:new Set(),homebound:false});
 const fields=()=>w.robots.map(v=>({id:v.id,plan:!!v.plan}));
 if(mode==="bypass"){
   let caught;
   const out=audit(()=>{w.acceptDeliveryPrefix(a,[],left);try{w.acceptDeliveryPrefix(b,[],right);}catch(e){caught=String(e.message);}return {state:fields()};});
   A.match(caught,/Conflicting reservation @AUDIT_FIXTURE/);A.equal(out.audit.commits,1);A.deepEqual(out.state.map(v=>v.plan),[true,false]);return {...out,caught};
 }
 const out=audit(()=>{const accepted=control.commit([{agent:agent(a),prepared:left},{agent:agent(b),prepared:right}],Infinity);return {accepted:accepted.length,state:fields(),after:info(snap(w,[],{collect:true}))};});
 const count=mode==="legal"?2:0;A.equal(out.accepted,count);A.equal(out.audit.commits,count);A.deepEqual(out.state.map(v=>v.plan),[!!count,!!count]);A.equal(out.after.length,0);return out;
}
const publications=Object.fromEntries(["legal","conflict","bypass"].map(k=>[k,nativeBooking(k)]));
function nativeDraft(method, mode) {
 const w=new W(cfg([])), [a,b]=w.robots, cal=w.bookings;
 const make=(v,key)=>{const trip=new M.Trip(v.type,v.at,v.heading);trip.stop(.5,"waiting",[key]);return {vehicle:v,trip,booking:{start:w.time,pathEntries:w.tripEntries(trip),parking:w.tripParking(trip)}};};
 const rows=[make(a,"AUDIT_FIXTURE"),make(b,mode==="conflict"?"AUDIT_FIXTURE":"AUDIT_OTHER")];
 const before=cal.revision, tx=cal.beginDraft();
 for(const {vehicle,booking} of rows)for(const entries of [booking.pathEntries,booking.parking])cal.add(entries,booking.start,vehicle.id);
 tx.rollback();
 A.equal(cal.revision,before);A.ok(!cal.cells.has("@AUDIT_FIXTURE"));
 const out=audit(()=>{
   let record,caught,published=false;
   try{published=tx.publish(()=>{record=w[method](cal,rows);return mode!=="guard-reject";});}
   catch(e){caught=String(e.message);}
   if(published)record?.();
   return {published,caught:caught??null,writes:cal.cells.has("@AUDIT_FIXTURE"),unchangedRevision:cal.revision===before,after:info(snap(w,[],{collect:true}))};
 });
 const yes=mode==="legal";
 A.equal(out.published,yes);A.equal(out.writes,yes);A.equal(out.unchangedRevision,!yes);
 A.equal(out.audit.commits,yes?2:0);A.equal(out.after.length,0);
 if(mode==="conflict")A.match(out.caught,/Conflicting reservation @AUDIT_FIXTURE/);else A.equal(out.caught,null);
 return out;
}
const draft={};
for(const method of ["reviewDirectPairPublication","reviewEtaPublication"])draft[method]=Object.fromEntries(["legal","conflict","guard-reject"].map(k=>[k,nativeDraft(method,k)]));
const realOrders=[{...order,releaseAtS:1}],duration=120;
function normal(){
 const w=new W(cfg(realOrders,duration));w.advance(duration,false);
 return {orders:w.orders.map(o=>[o.id,o.status,o.firstPickupStartS,w.burstFirstLoadLedger.firstComplete.get(o.id)?.completedAt??null,o.deliveredAtS]),delivered:w.metrics.delivered,work:w.budgetClock.snapshot().units,time:w.time};
}
const plain=normal(), observedNormal=observed(duration,realOrders,normal);
A.deepEqual(plain,observedNormal.value);A.equal(plain.delivered,1);A.ok(plain.orders[0][3]>plain.orders[0][2]);A.equal(observedNormal.units,0);A.equal(observedNormal.audit.deliveries,1);
A.equal(observedNormal.allNative.flatMap(x=>x.issues).length,0);
pinned();
const ret={schema:"copatrol-audit-coverage-targeted-v1",source:pin.pinnedSource,map,isolated:pin,runnerSha256:digest(fs.readFileSync(__filename)),fixtures,publications,draft,legitimate:{plain,observed:observedNormal.value,sampled:observedNormal.samples.length,native:observedNormal.allNative.length,addedUnits:observedNormal.units,actionAudit:observedNormal.audit}};
process.stdout.write(JSON.stringify(ret,null,2)+"\n");
