"use strict";
const A=require("node:assert/strict"),F=require("node:fs"),P=require("node:path"),V=require("node:vm");
const {test}=require("node:test");
const web=P.join(__dirname,"../web");
const html=F.readFileSync(P.join(web,"index.html"),"utf8");
const view=F.readFileSync(P.join(web,"view.js"),"utf8");
const opt=view.match(/const revisedOptions=(\[[\s\S]*?\n\]);/);
A(opt,"page revised-option list");
const revisedOptions=V.runInNewContext(opt[1]);
const a=view.indexOf("const expectedRevised="), b=view.indexOf("for(const {id,classId,dimensionsM,weightKg,volumeM3} of data.parcels)",a);
A(a>=0&&b>a,"page startup guard");
const check=new Function("data","config","revisedOptions","next","showError",view.slice(a,b)+"\nreturn true;");
async function boot(rate,old5SecondPenQuote,coordinationVariant){
 let blob;
 const page=V.createContext({performance,Blob,URL:{createObjectURL(b){blob=b;return "test:worker";},revokeObjectURL(){}},Worker:class{}});
 for(const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
  const name=attrs.match(/src="([^"]+)"/)?.[1];
  if(name==="view.js")break;
  if(name?.endsWith("prefix-trial-ui.js"))continue;
  V.runInContext(name?F.readFileSync(P.join(web,name),"utf8"):body,page);
 }
 const scenario=V.runInContext("CoPatrolScenarios.find(s=>s.id==='normal')",page);
 V.runInContext("createWarehouseWorker(false)",page);
 const messages=[], worker=V.createContext({performance,self:{postMessage:x=>messages.push(x)}});
 V.runInContext(await blob.text(),worker);
 const combined=coordinationVariant==="combined";
 const config={...scenario,inputRate:rate,nearbyDispatch:true,spatialVariant:"dstar_lite",coordinationVariant,
  coordinationLocalGuidance:true,coordinationTraffic:true,coordinationBatchPriority:false,coordinationJointTree:false,
  coordinationCertifiedHomes:false,commitWindowS:null,prefixHorizonS:combined?30:null,old5SecondPenQuote};
 worker.self.onmessage({data:{type:"init",config,selected:"R01"}});
 const ready=messages.at(-1);A.equal(ready?.type,"ready",ready?.message);
 A.equal(ready.revisedKeys.includes("old5SecondPenQuote"),old5SecondPenQuote);
 A.equal(check(ready,config,revisedOptions,{terminate(){throw Error("page rejected receipt");}},message=>{throw Error(message);}),true);
 if(old5SecondPenQuote){
   let rejected=false;
   const without={...ready,revisedKeys:ready.revisedKeys.filter(key=>key!=="old5SecondPenQuote")};
   check(without,config,revisedOptions,{terminate(){rejected=true;}},()=>{});
   A(rejected,"regression guard must reject missing option");
 }
 worker.self.onmessage({data:{type:"advance",until:1,selected:"R01"}});
 const frames=messages.at(-1);A.equal(frames?.type,"frames",frames?.message);
 A.equal(frames.frames.at(-1).time,1);
}
for(const [rate,old5,mode] of [[20,true,"baseline"],[8,true,"baseline"],[20,false,"baseline"],[20,false,"combined"]]){
 test(mode+" "+rate+"/min old5="+old5+" satisfies actual page startup guard",()=>boot(rate,old5,mode));
}
