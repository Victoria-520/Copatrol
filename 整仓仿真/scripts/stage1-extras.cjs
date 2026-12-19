#!/usr/bin/env node
"use strict";
const fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process"),assert=require("node:assert/strict");
const helper=path.join(__dirname,"stage1-pairs.cjs");
const {cases,arms,seeds}=require(fs.existsSync(helper)?helper:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs"));
const [root,out]=process.argv.slice(2);
if(!out)throw Error("From tested checkout: node stage1-extras.cjs <paired receipts root> <new output folder>");
if(fs.existsSync(out))throw Error("Choose a new output directory");
fs.mkdirSync(out,{recursive:true});
async function run(){
  const jobs=[],fail=[];
  for(const seed of seeds)for(const key of Object.keys(cases)){
    for(const arm of arms)jobs.push(["stage1-observe.cjs",path.join(root,"post"),path.join(out,"observer"),key,String(seed),arm]);
    jobs.push(["stage1-ablation.cjs",root,path.join(out,"reverse-rank"),key,String(seed)]);
  }
  async function work(){
    while(jobs.length){
      const [driver,...args]=jobs.shift();
      const rc=await new Promise((resolve,reject)=>{
        const p=cp.spawn(process.execPath,[path.join(__dirname,driver),...args],{stdio:"inherit"});
        p.on("error",reject);p.on("exit",resolve);
      });
      if(rc!==0)fail.push([driver,...args]);
    }
  }
  // No wall runs. Separate Node processes have no shared global engine state.
  await Promise.all(Array.from({length:3},work));
  assert.deepEqual(fail,[]);
}
run().catch(err=>{console.error(err);process.exitCode=1});
