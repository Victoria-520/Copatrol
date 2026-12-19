"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const run=require("../cli/experiment-runner.cjs");
run.loadEngine();

test("S01 bypass preserves custody of onboard freight and still collects the reserved parcel",()=>{
  const {prototype:p}=WarehouseSimulation.World;
  const loaded={id:"loaded",deliveryPortId:"OUT01",status:"onboard",carrier:"R01"};
  const reserved={id:"pending",deliveryPortId:"OUT02",status:"reserved",carrier:"R01"};
  const v={id:"R01",cargo:[loaded],energy:100};
  let probes=0,commits=0;
  const world={scenario:{},time:0,orders:[loaded,reserved],planDeliveryEnd:p.planDeliveryEnd,
    withExtraAvoidBoxes:(_boxes,fn)=>fn(),predictEnergy:()=>1,note(){},
    buildDeliveryOnboard(car,cargo,pending){
      assert.equal(v,car);assert.deepEqual(cargo,[loaded]);assert.deepEqual(pending,[reserved]);
      return {valid:true,events:[{resources:["S01"]}],seconds:10,pending};
    },
    buildDelivery(){assert.fail("Tried to pick up onboard cargo again")},
    _planDeliveryEndCore(car,trip){
      return {trip,booking:{start:probes++?0:20,pathEntries:[{keys:["@S01"]}]}};
    },
    commitBooking(car,trip){
      assert(trip._corridorBypass);assert.deepEqual(trip.pending,[reserved]);commits++;
    }};
  assert(p.dispatchOnboard.call(world,v));
  assert.equal(probes,2);assert.equal(commits,1);
});

test("Shrinking intervals is conservative even when PARKED is stale; compare against exhaustive overlap",()=>{
  const M=WarehouseMotion,r=new M.Reservations(),box=M.footprint("S",[7,6],"east");
  const entries=r.blocks([box],["test"],0,Infinity),records=[];
  for(let i=0;i<125;i++){
    const added=r.add(entries,2*i,"R"+i);
    r.trimTail(added,2*i+1);
    records.push(...added);
  }
  for(let i=0;i<1000;i++){
    const t=i/4;
    const brute=new Set(records.filter(x=>x.t0<t+.14-M.EPS&&x.t1>t+M.EPS).map(x=>x.owner));
    assert.deepEqual(r.overlappingOwners(r.blocks([box],["test"],0,.14),t,"other"),brute);
  }
  assert.deepEqual(r.parkedBoxes(300),[]);r.cleanup(300);assert.equal(r.cells.size,0);
});

test("Native and synthetic input agree, including initial backlog and the 85-340s surge",()=>{
  for(const name of ["normal","double11","sustained_peak"]){
    for(let seed=20261111;seed<=20261115;seed++){
      const scenario=run.loadScenario(name),durationS=scenario.durationS;
      const tape=run.buildOrders({scenario,synthetic:true,seed,durationS});
      const w=new WarehouseSimulation.World({...scenario,seed});
      assert.deepEqual(tape.orders,w.orders.map(({status,carrier,...record})=>record));
      if(name==="double11"&&seed===20261111){
        assert.equal(tape.orders.length,235);assert.equal(tape.orders.filter(o=>o.releaseAtS===0).length,26);
      }
      if(name==="sustained_peak")assert.equal(tape.inputRate,30);
    }
  }
  const scenario=run.loadScenario("normal");
  assert.equal(run.buildOrders({scenario,durationS:1800,seed:scenario.seed}).source,"synthetic");
  assert.equal(run.buildOrders({scenario,durationS:600,seed:scenario.seed+1}).source,"synthetic");
});

test("Wall scheduling is excluded from formal CLI and programmatic experiments",()=>{
  const scenario=run.loadScenario("normal"),arm=run.parseArmSpec("baseline");
  for(const argv of [["--track=wall"],["--abba"],["--sequence=A,B,B,A"],["--post-audit"]]){
    assert.throws(()=>run.main(argv),/require logical clock/i);
  }
  assert.throws(()=>run.runTrackWallABBA({scenario,orders:[],seed:2,durationS:2,drainS:0,rate:12,
    armAConfig:arm,armBConfig:arm,postAudit:true}),/require logical clock/i);
  assert.throws(()=>run.runSingleExperiment({track:"wall",scenario,orders:[],durationS:1,seed:1,armConfig:arm}),/require logical clock/i);
});

test("Resume refuses stale workload, code, flags and edited results without overwriting evidence",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"copatrol-resume-"));
  try{
    const out=path.join(dir,"r.json");
    const argv=["--track=logical","--scenario=normal","--synthetic","--seed=1","--duration=1","--out="+out];
    assert.equal(run.main(argv).passed,true);
    const original=fs.readFileSync(out,"utf8");
    for(const change of ["--seed=2","--map=warehouse-compact","--drain=2","--mode=combined"]){
      const key=change.split("=")[0]+"=";
      assert.throws(()=>run.main([...argv.filter(s=>!s.startsWith(key)),change,"--resume"]),/Refusing --resume/);
      assert.equal(fs.readFileSync(out,"utf8"),original);
    }
    for(const edit of [r=>r.provenance.engineSha256["motion.js"]="tampered",r=>r.workload.orderSha256="bad",
      r=>r.runs[0].windows.hardConstraints.passed=false,r=>r.runs.push(r.runs[0])]){
      const report=JSON.parse(original);edit(report);fs.writeFileSync(out,JSON.stringify(report));
      assert.throws(()=>run.main([...argv,"--resume"]),/Refusing --resume/);
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test("empty evidence never passes and invalid counts cannot cancel a violation",()=>{
  const {summarizeWindows}=require("../cli/warehouse-score.cjs");
  const h=hardConstraints=>summarizeWindows([],null,{timeS:10,hardConstraints}).hardConstraints;
  const all={collisions:0,overload:0,illegalReservations:0,lostCargo:0,energyViolations:0,narrowLaneViolations:0};
  for(const x of [{},{collisions:0},{...all,energyViolations:null},{...all,audited:false},
    {...all,passed:null},{...all,audited:null},{...all,totalViolations:null},{...all,auditScope:"none"}]){
    assert.equal(h(x).passed,null);
    assert.equal(h(x).audited,false);
    assert.equal(h(x).totalViolations,null);
  }
  for(const x of [{collisions:1},{...all,collisions:-1,overload:1},{...all,lostCargo:NaN},
    {...all,totalViolations:1},{...all,overloadViolations:1},{...all,lostOrDuplicatedCargo:1},
    {...all,passed:false},{...all,violations:[{kind:"error"}]}])assert.equal(h(x).passed,false);
  assert.equal(h(all).passed,true);
});

test("snapshot rejects identity substitutions, lost calendar rows and conflicting future resources",()=>{
  const {auditWorldSnapshot}=require("../cli/scenario-checks.cjs");
  const world=new WarehouseSimulation.World({...run.loadScenario("normal"),budgetMode:"logical",inputRate:12});
  const expected=run.cloneOrders(world.orders);
  const check=()=>auditWorldSnapshot(world,expected,{collect:true});
  assert.equal(check().passed,true);
  const last=world.orders.at(-1);
  last.id=world.orders[0].id;
  assert(check().violations.some(v=>v.code==="duplicate_id"));
  last.id="replacement";
  assert(check().violations.some(v=>v.code==="unknown_order"));
  last.id=expected.at(-1).id;
  const cal=world.bookings;
  const entries=cal.blocks([],["test"],800,801);
  cal.add(entries,0,world.robots[0].id);
  const duplicate=cal.add(entries,0,world.robots[1].id);
  assert(check().illegalReservations>0);
  cal.removeRecords(new Set(duplicate));
  assert.equal(check().passed,true);
  const car=world.vehicles.find(v=>v.plan?.pathRecords?.length);
  const row=car.plan.pathRecords.find(r=>r.t1>world.time+.1);
  cal.removeRecords(new Set([row]));
  assert(check().violations.some(v=>v.code==="missing_reservation"));
});

test("repair dock has one owner throughout handoff even for a very short repair",()=>{
  const {auditScenario}=require("../cli/scenario-audit.cjs");
  const {auditWorldSnapshot}=require("../cli/scenario-checks.cjs");
  const seed=20261111, durationS=150;
  const orders=WarehouseData.makeOrders("normal",seed,durationS,12);
  const res=auditScenario(()=>{
    const w=new WarehouseSimulation.World({id:"normal",seed,durationS,orderCutoffS:durationS,inputRate:12,
      nearbyDispatch:true,budgetMode:"logical",coordinationVariant:"baseline",orderRecords:orders,
      fault:{robotId:"R46",atS:6,couplingS:10,repairS:1,repairIndex:0}});
    w.advance(6,false);
    const {tow,v:damaged,dockClearAt}=w.fault;
    const repair=tow.plan.trip.events.find(e=>e.done?.kind==="repair");
    const drop=tow.plan.start+repair.t1;
    assert(dockClearAt>drop+1);
    const records=w.bookings.cells.get("@"+repair.done.dock);
    const t=records.filter(r=>r.owner===tow.id), b=records.filter(r=>r.owner===damaged.id);
    assert.equal(t.at(-1).t1,dockClearAt);
    assert.equal(b[0].t0,dockClearAt);
    assert(damaged.hold.some(r=>r.box&&r.t0===drop&&r.t1===Infinity));
    for(const time of [drop+.1,drop+1.1,dockClearAt-.01,dockClearAt+.01]){
      w.advance(time,false);
      const snap=auditWorldSnapshot(w,orders,{collect:true});
      assert.equal(snap.passed,true,JSON.stringify(snap.violations.slice(0,2)));
      assert.equal(w.fault.phase,time<dockClearAt?"repair":"done");
    }
    return {};
  });
  assert.equal(res.audit.towCommits,1);
});

test("The first checkpoint cannot overwrite the input map or the CSV order tape",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"copatrol-read-only-"));
  try{
    const map=path.join(dir,"map.json");
    const tape=path.join(dir,"orders.csv");
    const data=path.join(__dirname,"../数据/CoPatrol_日常600秒包裹明细.csv");
    fs.writeFileSync(map,JSON.stringify(WarehouseMapPacks.get("warehouse-l60x38")));
    fs.copyFileSync(data,tape);
    for(const [arg,target] of [["--out=",map],["--csv=",tape]]){
      const before=fs.readFileSync(target);
      assert.throws(()=>run.main(["--duration=1","--map="+map,"--orders-csv="+tape,arg+target]),/overwrite/);
      assert.deepEqual(fs.readFileSync(target),before);
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});


test("Blocked S01 on the standard map: deliver each onboard parcel exactly once, collect only at the right inlet",()=>{
  const {auditScenario}=require("../cli/scenario-audit.cjs");
  const {auditWorldSnapshot}=require("../cli/scenario-checks.cjs");
  const parcel=(id,pick,drop)=>({id,releaseAtS:1,pickupPortId:pick,deliveryPortId:drop,pickupS:2,dropoffS:2,
    eligibleTypes:["S","M","L"],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1});
  // Seed the *state*, including an already carried order and a real lane
  // closure. All subsequent routing, booking, service and execution are native.
  for(const [id,out] of [["R36","OUT09"],["R37","OUT04"],["R43","OUT04"],["R49","OUT04"]]){
    const tape=[parcel("loaded","IN04",out),parcel("other","IN04","OUT07")];
    const result=auditScenario(()=>{
      const w=new WarehouseSimulation.World({id:"normal",inputRate:0,warmupS:0,durationS:420,
        orderRecords:tape,budgetMode:"logical",nearbyDispatch:false});
      const v=w.byId.get(id);
      w.time=4;w.nextSchedule=Infinity;w.releaseOrders();w.pending.set("IN04",[]);
      const [o,u]=w.orders;
      o.status="onboard";o.carrier=id;o.firstPickupStartS=1;u.status="reserved";u.carrier=id;
      v.cargo=[o];v.orderIds=[o.id,u.id];
      const base=w.buildDeliveryOnboard(v,[o],[u],false);
      assert.ok(base.valid&&w.tripEntries(base).some(r=>r.keys.includes("@S01")));
      w.bookings.add(w.bookings.blocks([],["S01"],0,205),w.time,"R01");
      assert.ok(w.dispatchOnboard(v));assert.ok(v.plan.trip._corridorBypass);
      assert.ok(!w.tripEntries(v.plan.trip).some(r=>r.keys.includes("@S01")));
      const services=v.plan.trip.events.filter(e=>e.done).map(e=>[e.done.kind,e.done.order.id,e.done.port]);
      assert.deepEqual(services,[["delivery","loaded",out],["pickup","other","IN04"],["delivery","other","OUT07"]]);
      const end=v.plan.until;
      for(let t=4;t<end+2;t+=2){
        w.advance(Math.min(t,end),false);
        const snap=auditWorldSnapshot(w,tape,{collect:true});
        assert.ok(snap.passed,JSON.stringify(snap.violations.slice(0,1)));
      }
      assert.equal(w.summary().delivered,2);assert.equal(v.cargo.length,0);
      assert.equal(o.firstPickupStartS,1);
      return {};
    });
    assert.equal(result.audit.pickups,1);assert.equal(result.audit.deliveries,2);
  }
});

test("Recovery with reserved orders at different inlets never invents a pickup at the first IN",()=>{
  const w=new WarehouseSimulation.World({id:"normal",inputRate:0,warmupS:0,durationS:420,
    orderRecords:[],budgetMode:"logical",nearbyDispatch:false});
  const orders=["IN04","IN05"].map((pickupPortId,i)=>({id:"a"+i,pickupPortId,
    deliveryPortId:"OUT07",pickupS:2,dropoffS:2,eligibleTypes:["S","M","L"],
    dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1}));
  const t=w.buildDeliveryOnboard(w.byId.get("R36"),[],orders,false);
  assert.ok(t.valid);
  const acts=t.events.filter(e=>e.done?.kind==="pickup").map(e=>e.done);
  assert.deepEqual(acts.map(e=>e.port),["IN04","IN05"]);
  for(const k of acts)assert.equal(k.order.pickupPortId,k.port);
});
