"use strict";
const P=require("node:path"),A=require("node:assert/strict"),{test}=require("node:test");
const sourcePath=process.env.COPATROL_LTM_SOURCE||P.join(__dirname,"../web/view.js");
const {loadLtmPreference,saveLtmPreference,LTM_STORAGE_KEY}=require(sourcePath);

function makeStorage(initial){
 const map=new Map();
 if(initial!==undefined){
  map.set(LTM_STORAGE_KEY,typeof initial==="string"?initial:JSON.stringify(initial));
 }
 const writes=[];
 return {
  getItem(key){return map.has(key)?map.get(key):null;},
  setItem(key,value){
   A.equal(key,LTM_STORAGE_KEY,"must write under LTM_STORAGE_KEY");
   map.set(key,value);
   writes.push(JSON.parse(value));
  },
  read(){return map.has(LTM_STORAGE_KEY)?JSON.parse(map.get(LTM_STORAGE_KEY)):undefined;},
  writes
 };
}

test("LTM preference defaults to enabled=true when unset, malformed, or legacy",()=>{
 A.equal(LTM_STORAGE_KEY,"copatrol.algorithmCandidates");
 const empty=loadLtmPreference(makeStorage());
 A.equal(empty.enabled,true);
 A.equal(empty.persisted,undefined);
 A.equal(empty.fromUrl,false);
 A.equal(empty.batchPriority,false);

 const malformed=loadLtmPreference(makeStorage("{bad json"));
 A.equal(malformed.enabled,true);
 A.equal(malformed.persisted,undefined);
 A.equal(malformed.fromUrl,false);

 const legacy=loadLtmPreference(makeStorage({enableLtm:true}));
 A.equal(legacy.enabled,true);
 A.equal(legacy.persisted,undefined);
 A.equal(legacy.fromUrl,false);
});

test("URL overrides ?ltm=0 and ?ltm=1 take precedence over persisted combinedLtm",()=>{
 const sFalse=makeStorage({combinedLtm:false});
 const forceOn=loadLtmPreference(sFalse,"?ltm=1");
 A.equal(forceOn.enabled,true);
 A.equal(forceOn.persisted,false);
 A.equal(forceOn.fromUrl,true);

 const sTrue=makeStorage({combinedLtm:true});
 const forceOff=loadLtmPreference(sTrue,"?ltm=0");
 A.equal(forceOff.enabled,false);
 A.equal(forceOff.persisted,true);
 A.equal(forceOff.fromUrl,true);

 const fromParams=loadLtmPreference(sFalse,new URLSearchParams("ltm=1&batchPriority=1"));
 A.equal(fromParams.enabled,true);
 A.equal(fromParams.batchPriority,true);
 A.equal(fromParams.fromUrl,true);
});

test("combined mode persists LTM and batchPriority changes under LTM_STORAGE_KEY",()=>{
 const storage=makeStorage({combinedLtm:true});
 const savedOff=saveLtmPreference(storage,{mode:"combined",enabled:false,batchPriority:true});
 A.deepEqual(savedOff,{combinedLtm:false,enableBatchPriority:true});
 A.deepEqual(storage.read(),{combinedLtm:false,enableBatchPriority:true});
 const reopened=loadLtmPreference(storage);
 A.equal(reopened.enabled,false);
 A.equal(reopened.persisted,false);
 A.equal(reopened.batchPriority,true);
 A.equal(reopened.fromUrl,false);

 const savedOn=saveLtmPreference(storage,{mode:"combined",enabled:true,batchPriority:false});
 A.deepEqual(savedOn,{combinedLtm:true,enableBatchPriority:false});
 const reopenedOn=loadLtmPreference(storage);
 A.equal(reopenedOn.enabled,true);
 A.equal(reopenedOn.persisted,true);
 A.equal(reopenedOn.batchPriority,false);
});

test("saving in baseline mode never persists a temporary URL override or overwrites combinedLtm",()=>{
 for(const persisted of [false,true]){
  const opposite=persisted?"?ltm=0":"?ltm=1";
  const storage=makeStorage({combinedLtm:persisted,enableBatchPriority:true});
  const loaded=loadLtmPreference(storage,opposite);
  A.equal(loaded.enabled,!persisted);
  A.equal(loaded.fromUrl,true);
  const next=saveLtmPreference(storage,{
   mode:"baseline",
   enabled:loaded.enabled,
   batchPriority:false,
   stored:loaded.stored
  });
  A.equal(next.combinedLtm,persisted);
  A.equal(next.enableBatchPriority,true);
  const reloaded=loadLtmPreference(storage);
  A.equal(reloaded.enabled,persisted);
  A.equal(reloaded.persisted,persisted);
  A.equal(reloaded.batchPriority,true);
 }
 const untouchedStorage=makeStorage({enableLtm:true});
 const untouched=loadLtmPreference(untouchedStorage,"?ltm=0");
 A.equal(untouched.enabled,false);
 A.equal(untouched.fromUrl,true);
 const nextUntouched=saveLtmPreference(untouchedStorage,{
  mode:"baseline",
  enabled:untouched.enabled,
  stored:untouched.stored
 });
 A.equal(Object.hasOwn(nextUntouched,"combinedLtm"),false);
 A.equal(Object.hasOwn(untouchedStorage.read(),"combinedLtm"),false);
 A.equal(loadLtmPreference(untouchedStorage).enabled,true);
});
