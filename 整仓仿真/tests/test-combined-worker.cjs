"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {test} = require("node:test");

test("offline page builds a self-contained worker and advances 50 delivery vehicles", async () => {
  const web = path.join(__dirname,"../web");
  const html = fs.readFileSync(path.join(web,"index.html"),"utf8");
  let source;
  const page = vm.createContext({performance,Blob,URL:{
    createObjectURL(blob){ source=blob; return "test:worker"; },
    revokeObjectURL(){}
  },Worker:class {}});
  for (const [ ,attributes,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const file = attributes.match(/src="([^"]+)"/)?.[1];
    if (file === "view.js") break;
    if (file?.endsWith("prefix-trial-ui.js")) continue;
    vm.runInContext(file?fs.readFileSync(path.join(web,file),"utf8"):body,page);
  }
  const scenario = vm.runInContext("CoPatrolScenarios.find(s=>s.id==='normal')",page);
  vm.runInContext("createWarehouseWorker(false)",page);
  const messages = [];
  const worker = vm.createContext({performance,self:{postMessage:data=>messages.push(data)}});
  vm.runInContext(await source.text(),worker);
  worker.self.onmessage({data:{type:"init",config:{...scenario,coordinationVariant:"combined",
    prefixHorizonS:40,coordinationLocalGuidance:false,coordinationTraffic:true,coordinationCertifiedHomes:true,coordinationJointTree:true,coordinationBatchPriority:true},selected:"R01"}});
  assert.equal(messages[0].type,"ready",messages[0].message);
  assert.equal(messages[0].coordinationVariant,"combined");
  assert.equal(messages[0].coordinationLocalGuidance,false);
  assert.equal(messages[0].coordinationTraffic,true);
  assert.equal(messages[0].prefixHorizonS,40);
  assert.equal(messages[0].coordinationCertifiedHomes,true);
  assert.equal(messages[0].coordinationJointTree,true);
  assert.equal(messages[0].coordinationBatchPriority,true);
  assert.equal(messages[0].frames[0].cars.length,52);
  worker.self.onmessage({data:{type:"advance",until:2,selected:"R01"}});
  assert.equal(messages.at(-1).type,"frames",messages.at(-1).message);
  assert(Math.abs(messages.at(-1).frames.at(-1).time-2)<1e-7);
});
