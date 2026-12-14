'use strict';
// Run serially in a fresh Chrome instance. No external network, no user profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),hash=require('node:crypto');
process.chdir(__dirname);
const {boot,cases,plain}=require('./cases.cjs');
const {chromium}=require(require.resolve('playwright',{paths:[__dirname,path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node')]}));
const sha=x=>hash.createHash('sha256').update(x).digest('hex');
const target=process.argv[2]||'local-run.json';
if(fs.existsSync(target))throw Error('Choose a new result filename');
const check=require('./checks.cjs');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
 try{
  const page=await browser.newPage();
  const result={chrome:browser.version(),node:process.version,os:os.platform(),arch:os.arch(),
   start:new Date().toISOString(),source:sha(boot),base:sha(plain.boot),mode:'serial fixed browser Worker, no warehouse benchmark',cases:{}};
  for(const [group,src,suite] of [['combined',boot,cases],['base',plain.boot,plain.cases]]){
   const rows=await page.evaluate(async ({src,suite})=>{
    const uri=URL.createObjectURL(new Blob([src,'\nself.onmessage=e=>{try{self.postMessage((0,eval)(e.data))}catch(err){self.postMessage({error:String(err)})}};'],{type:'text/javascript'}));
    const w=new Worker(uri),rows={};
    try{
     for(const [k,s] of Object.entries(suite)){
      const t=performance.now();
      const r=await new Promise((resolve,reject)=>{
       const timer=setTimeout(()=>reject(Error('Worker watchdog '+k)),15000);
       w.onmessage=e=>{clearTimeout(timer);resolve(e.data)};
       w.onerror=e=>{clearTimeout(timer);reject(Error(e.message))};w.postMessage(s);
      });
      rows[k]={...r,elapsedMs:performance.now()-t};
     }
    }finally{w.terminate();URL.revokeObjectURL(uri)}
    return rows;
   },{src,suite});
   for(const [k,r] of Object.entries(rows)){
    if(r.booking){r.bookingDigest=sha(r.booking);delete r.booking;}
    r.caseDigest=sha(suite[k]);result.cases[group==='base'?'base_'+k:k]=r;
   }
  }
  result.end=new Date().toISOString();
  result.checks=check(result.cases);
  fs.writeFileSync(target,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  const bad=result.checks.filter(x=>x.status!=='PASS');
  console.log({scenarios:Object.keys(result.cases).length,checks:result.checks.length,bad});
  if(bad.length)process.exitCode=1;
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
