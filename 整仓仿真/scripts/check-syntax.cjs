// @ts-check
"use strict";
// Check source throughout the export too (e.g. no .git directory in a release zip).
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"../..");
const skip=new Set([".git",".venv","venv","node_modules","__pycache__","playwright-report","test-results"]);
function* sources(dir){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const file=path.join(dir,entry.name);
    if(entry.isDirectory()&&!skip.has(entry.name))yield* sources(file);
    if(entry.isFile())yield file;
  }
}
function run(command,args,input){
  const r=spawnSync(command,args,{cwd:root,input,encoding:"utf8"});
  if(r.error)throw r.error;
  if(r.status!==0)throw new Error(r.stderr||r.stdout||command+" exit "+r.status);
}
const totals={js:0,inline:0,html:0,json:0,py:0},python=[];
const read=file=>fs.readFileSync(file,"utf8").replace(/^\uFEFF/,"");
for(const file of sources(root)){
  const ext=path.extname(file).toLowerCase();
  if([".cjs",".js",".mjs"].includes(ext)){
    run(process.execPath,["--check",file]);totals.js++;
    // Every first-party runtime module gets inferred/JSDoc type checking.
    // AJV's generated validator, static data and retired opt-in engines stay syntax/lint-only.
    const rel=path.relative(path.join(root,"整仓仿真"),file).split(path.sep).join("/");
    if(/^(engine|web|cli|场景)\/[^/]+\.[cm]?js$/.test(rel)&&
        !["engine/map-packs.js","engine/static-budget-table.js"].includes(rel)&&
        !/^\s*\/\/\s*@ts-check\b/m.test(read(file).slice(0,100))){
      throw new Error(rel+": add // @ts-check to runtime sources");
    }
  }else if(ext===".json"){
    try{JSON.parse(read(file))}catch(e){throw new Error(file+": "+e.message)}
    totals.json++;
  }else if(ext===".py"){
    python.push(file);totals.py++;
  }else if(ext===".html"){
    totals.html++;
    for(const [,attrs,body] of read(file).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
      const src=attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1];
      if(src){
        if(!/^(https?:|data:|\/\/)/.test(src)&&!fs.existsSync(path.resolve(path.dirname(file),src.split(/[?#]/)[0]))){
          throw new Error(file+": missing script "+src);
        }
      }else if(body.trim()){
        if(/\btype\s*=\s*["']application\/json["']/i.test(attrs)){
          try{JSON.parse(body)}catch(e){throw new Error(file+": "+String(e))}
        }else if(/\btype=["']module["']/i.test(attrs))run(process.execPath,["--input-type=module","--check"],body);
        else new vm.Script(body,{filename:file+"#inline-"+totals.inline});
        totals.inline++;
      }
    }
  }
}
if(python.length)run(process.env.PYTHON||"python",["-X","utf8","-c",
  "import json, pathlib, sys\nfor p in json.load(sys.stdin): compile(pathlib.Path(p).read_bytes(), p, 'exec')"],JSON.stringify(python));
console.log("Syntax OK",totals);
