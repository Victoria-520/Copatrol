#!/usr/bin/env node
"use strict";
const fs=require("node:fs"), p=require("node:path"), assert=require("node:assert/strict"), os=require("node:os"), cp=require("node:child_process");
// Copies current formal engine to a fresh scratch directory. Never patches the source.
const argv=process.argv.slice(2), opt=argv.filter(x=>x.startsWith("--")), args=argv.filter(x=>!x.startsWith("--"));
const prepareOnly=opt.includes("--prepare-only"), mode=opt.filter(x=>x!=="--prepare-only");
assert(opt.length===new Set(opt).size && mode.length<=1 && mode.every(x=>x==="--on"||x==="--off") &&
  (prepareOnly?args.length===1:args.length===2),
  "usage: node stage.cjs <formal engine directory> <local fixture directory> [--on|--off], or node stage.cjs <formal engine directory> --prepare-only");
const enabled=mode[0]==="--on", engine=p.resolve(args[0]);
const fixtureFile=prepareOnly?null:p.resolve(args[1],"cases","positive.json");
if(fixtureFile&&!fs.existsSync(fixtureFile))throw Error("历史固定例未随包发布；未启动该试验。可用 --prepare-only 检查本机接线。");
const scratchTrace=message=>fs.writeSync(2,`[stage ${process.version}] ${message}\n`);
scratchTrace("before mkdtemp");
const target=fs.mkdtempSync(p.join(os.tmpdir(),"copatrol-task10-entry-")), dest=p.join(target,"engine");
scratchTrace("before copy");
fs.cpSync(engine,dest,{recursive:true,errorOnExist:true,force:false});
scratchTrace("copied engine");
for(const name of ["atomic-yield.js","entry-yield.js","side-cost.js"])fs.copyFileSync(p.join(__dirname,name),p.join(dest,name));
const file=p.join(dest,"simulation.js");
let code=fs.readFileSync(file,"utf8").replace(/\r\n/g,"\n");
function splice(s,a,b) {
  const i=s.indexOf(a);
  assert(i>=0 && s.indexOf(a,i+a.length)<0,"unsupported base: "+a.slice(0,90));
  return s.slice(0,i)+b+s.slice(i+a.length);
}
code=splice(code,'  require("./coordination-world.js");','  require("./coordination-world.js");\n  require("./atomic-yield.js");\n  require("./entry-yield.js");');
// Keep the formal in-transit batch and rebuild callback intact.
for(const [src,dst] of [
  ["_planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds){","_planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds,observe=false){"],
  ["planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds,batch=null,rebuild=null){",
    "planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds,batch=null,rebuild=null,observe=false){"],
  ["this._planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds);",
    "this._planDeliveryEndCore(v,base,baseEnergy,avoidHomes,searchSeconds,observe);"],
  ["this._planDeliveryEndCore(v,altBase,altEnergy,avoidHomes,altSearch);",
    "this._planDeliveryEndCore(v,altBase,altEnergy,avoidHomes,altSearch,observe);"]
])code=splice(code,src,dst);
code=splice(code,'      return booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE?{trip:base,booking}:null;',`      const ok=booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE;
      if(ok&&observe)globalThis.WarehouseSideCost.record(this,v,base,null,booking.start,searchSeconds,
        booking.pathEntries,null,booking.parking);
      return ok?{trip:base,booking}:null;`);
code=splice(code,'      if(start===null||tailEnergy+waitingEnergy(this.time,start)>v.energy-RESERVE)continue;\n      const readyAt=start+trip.seconds;',`      if(start===null||tailEnergy+waitingEnergy(this.time,start)>v.energy-RESERVE)continue;
      if(observe)globalThis.WarehouseSideCost.record(this,v,base,trip,start,waitLimit,prefix,tail,parking);
      const readyAt=start+trip.seconds;`);
const init='    if(this.firstLoadRescueActive())this.firstLoadRescuePass={quotesLeft:8,checkMs:0};';
code=splice(code,init,init+`
    const side=this.scenario.entryYield===true&&this.scenario.entryYieldSideCost===true&&globalThis.WarehouseSideCost;
    if(side)side.begin(this);`);
code=splice(code,"}finally{this.firstLoadRescuePass=null}","}finally{if(side)side.end(this);this.firstLoadRescuePass=null}");
code=splice(code,"const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit,batch);",
  `const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit,batch,null,
        this.scenario.entryYieldSideCost===true&&this.scenario.entryYield===true&&!!globalThis.WarehouseSideCost);`);
const header="  #publishNativeDelivery(v,{trip,booking,batch}){";
code=splice(code,header,`  publishNativeDelivery(v,trip,label,booking,batch){
    this.#publishNativeDelivery(v,{trip,booking,batch},label);
  }
  #publishNativeDelivery(v,{trip,booking,batch},fixedLabel){`);
code=splice(code,"    trip.deliveryMission=true;\n    this.commitBooking(v,trip,label,booking);\n    for(const order of batch)",
  `    trip.deliveryMission=true;
    if(fixedLabel===undefined&&this.scenario.entryYield===true&&
       globalThis.WarehouseEntryYield?.tryDecision(this,v,trip,booking,batch,label)===true)return;
    this.commitBooking(v,trip,fixedLabel??label,booking);
    for(const order of batch)`);
fs.writeFileSync(file,code,"utf8");
scratchTrace("wrote staged source");
if(prepareOnly){
  scratchTrace("before nested node --check");
  const parsed=cp.spawnSync(process.execPath,["--check",file],{stdio:"inherit"});
  if(parsed.error)throw parsed.error;
  scratchTrace(`after nested node --check status=${parsed.status} signal=${parsed.signal}`);
  assert.equal(parsed.status,0,"isolated engine syntax");
  // Also load the generated module and run a short synthetic order. Missing
  // private fixtures must never be mistaken for a historical positive case.
  scratchTrace("before require warehouse-data");
  require(p.join(dest,"warehouse-data.js"));
  scratchTrace("before require motion");
  require(p.join(dest,"motion.js"));
  scratchTrace("before require simulation");
  const {World}=require(file);
  scratchTrace("loaded simulation");
  const sample={id:"smoke",releaseAtS:1,pickupPortId:"IN04",deliveryPortId:"OUT07",pickupS:2,dropoffS:2,
    weightKg:1,volumeM3:.003,dimensionsM:{length:.2,width:.1,height:.15},eligibleTypes:["S"]};
  const w=new World({id:"normal",name:"stage smoke",nearbyDispatch:true,orderRecords:[sample],
    durationS:120,budgetMode:"logical",entryYield:enabled,entryYieldSideCost:enabled});
  scratchTrace("constructed World");
  w.advance(120,false);
  scratchTrace("advanced World");
  assert.equal(w.metrics.delivered,1,"staged module must deliver its synthetic order");
  console.log("Isolated synthetic smoke passed",enabled?"on":"off","OUT",w.orders[0].deliveredAtS,"(no historical fixture)");
  scratchTrace("before cleanup");
  fs.rmSync(target,{recursive:true,force:true});
  scratchTrace("after cleanup");
  return;
}
for(const f of ["entry-option.cjs","site.cjs","snapshot-state.cjs"])fs.copyFileSync(p.join(__dirname,f),p.join(target,f));
fs.mkdirSync(p.join(target,"cases"));
fs.copyFileSync(fixtureFile,p.join(target,"cases","positive.json"));
console.log("Isolated scratch:",target,"mode:",enabled?"on":"off");
const ran=cp.spawnSync(process.execPath,[p.join(target,"entry-option.cjs"),enabled?"--on":"--off"],{stdio:"inherit"});
if(ran.error)throw ran.error;process.exitCode=ran.status??1;
