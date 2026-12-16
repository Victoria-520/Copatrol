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
const target=fs.mkdtempSync(p.join(os.tmpdir(),"copatrol-task10-entry-")), dest=p.join(target,"engine");
fs.cpSync(engine,dest,{recursive:true,errorOnExist:true,force:false});
for(const name of ["atomic-yield.js","entry-yield.js","side-cost.js"])fs.copyFileSync(p.join(__dirname,name),p.join(dest,name));
const file=p.join(dest,"simulation.js");
let code=fs.readFileSync(file,"utf8").replace(/\r\n/g,"\n");
function splice(s,a,b) {
  const i=s.indexOf(a);
  assert(i>=0 && s.indexOf(a,i+a.length)<0,"unsupported base: "+a.slice(0,90));
  return s.slice(0,i)+b+s.slice(i+a.length);
}
code=splice(code,'  require("./coordination-world.js");','  require("./coordination-world.js");\n  require("./atomic-yield.js");\n  require("./entry-yield.js");');
code=splice(code,'  planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds){','  planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds,observe=false){');
code=splice(code,'      return booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE?{trip:base,booking}:null;',`      const ok=booking&&baseEnergy+waitingEnergy(this.time,booking.start)<=v.energy-RESERVE;
      if(ok&&observe)globalThis.WarehouseSideCost.record(this,v,base,null,booking.start,searchSeconds,
        booking.pathEntries,null,booking.parking);
      return ok?{trip:base,booking}:null;`);
code=splice(code,'      if(start===null||this.predictEnergy(trip,baseEnergy)+waitingEnergy(this.time,start)>v.energy-RESERVE)continue;\n      const readyAt=start+trip.seconds;',`      if(start===null||this.predictEnergy(trip,baseEnergy)+waitingEnergy(this.time,start)>v.energy-RESERVE)continue;
      if(observe)globalThis.WarehouseSideCost.record(this,v,base,trip,start,waitLimit,prefix,tail,parking);
      const readyAt=start+trip.seconds;`);
const task10Pass=code.includes("}finally{this.firstLoadRescuePass=null}");
const startPass='    const side=this.scenario.entryYield===true&&this.scenario.entryYieldSideCost===true&&globalThis.WarehouseSideCost;\n    if(side)side.begin(this);\n';
if(task10Pass){
  const init='    if(this.firstLoadRescueActive())this.firstLoadRescuePass={quotesLeft:8,checkMs:0};';
  code=splice(code,init,init+"\n"+startPass.trimEnd());
  code=splice(code,"}finally{this.firstLoadRescuePass=null}","}finally{if(side)side.end(this);this.firstLoadRescuePass=null}");
}else{
  const loop='    for(let indexInQueue=0;indexInQueue<ordered.length;indexInQueue++){';
  code=splice(code,loop,startPass+"    try{\n"+loop);
}
if(!task10Pass)code=splice(code,`      else if(v.plan?.trip?.deliveryMission)old5Pens++;
    }
  }`,`      else if(v.plan?.trip?.deliveryMission)old5Pens++;
    }
    }finally{if(side)side.end(this)}
  }`);
const start=code.indexOf("  dispatch(v,choices,firstRound,pair,old5Second=false){"), end=code.indexOf("  beginFault(){",start);
assert(start>=0&&end>start,"missing native dispatch block");
let dispatch=code.slice(start,end);
dispatch=splice(dispatch,"      const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit);",`      const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit,
        this.scenario.entryYieldSideCost===true&&this.scenario.entryYield===true&&!!globalThis.WarehouseSideCost);`);
const commit=`    this.commitBooking(v,trip,label,booking);
    for(const order of batch){order.status="reserved";order.carrier=v.id}
    this.pending.set(inlet,this.pending.get(inlet).filter(o=>!batch.includes(o)));
    v.orderIds=batch.map(o=>o.id);
    this.metrics.dispatched.add(v.id);
    this.note(v,"接单",batch.length+" 件 · "+label);`;
dispatch=splice(dispatch,commit,`    if(this.scenario.entryYield===true&&
       globalThis.WarehouseEntryYield?.tryDecision(this,v,trip,booking,batch,label)===true)return;
    this.publishNativeDelivery(v,trip,label,booking,batch);`);
const pub=`  publishNativeDelivery(v,trip,label,booking,batch){
    const inlet=batch[0].pickupPortId;
${commit}
  }
`;
fs.writeFileSync(file,code.slice(0,start)+pub+dispatch+code.slice(end),"utf8");
if(prepareOnly){
  const parsed=cp.spawnSync(process.execPath,["--check",file],{stdio:"inherit"});
  if(parsed.error)throw parsed.error;
  assert.equal(parsed.status,0,"isolated engine syntax");
  console.log("Prepared and syntax-checked isolated engine; no simulation run");
  return;
}
const fixtures=p.resolve(args[1]);
for(const f of ["entry-option.cjs","site.cjs","snapshot-state.cjs"])fs.copyFileSync(p.join(__dirname,f),p.join(target,f));
fs.mkdirSync(p.join(target,"cases"));
fs.copyFileSync(p.join(fixtures,"cases","positive.json"),p.join(target,"cases","positive.json"));
console.log("Isolated scratch:",target,"mode:",enabled?"on":"off");
const ran=cp.spawnSync(process.execPath,[p.join(target,"entry-option.cjs"),enabled?"--on":"--off"],{stdio:"inherit"});
if(ran.error)throw ran.error;process.exitCode=ran.status??1;
