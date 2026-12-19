'use strict';
// Paired 1,800-second browser benchmark. Launch from the current checkout.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require(require.resolve('playwright',{paths:[process.cwd()]}));
const base=path.resolve(process.argv[2]||'.'),out=path.resolve(process.argv[3]);
const {createServer,ROOT_DIR}=require(path.join(base,'整仓仿真/scripts/serve-web.cjs'));
const server=createServer(ROOT_DIR);
const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:base,encoding:'utf8'}).trim();
const head=git("rev-parse","HEAD");
assert.equal(git('status','--porcelain'),'','profile must run on a clean checkout');
assert(!fs.existsSync(out),"output already exists");
(async()=>{
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',()=>ok(undefined))});
const browser=await chromium.launch({executablePath:process.env.COPATROL_CHROMIUM||undefined});
try {
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const cdp=await page.context().newCDPSession(page),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  globalThis.totalBytes=0;globalThis.count=0;
  globalThis.Worker=class Probe extends globalThis.Worker{
   constructor(url,options){super(url,options);this.addEventListener('message',({data})=>{
     if(data.frames){globalThis.totalBytes+=new TextEncoder().encode(JSON.stringify(data.frames)).length;globalThis.count+=data.frames.length;}
   })}
  };
 });
 await page.route('**/view.js',async route=>{
  const response=await route.fetch();
  const source=await response.text();
  const hook=`globalThis.probe={
   advance(t){stepUntil=t;requestFrames()},
   read(){return {frameCount:count,jsonBytes:totalBytes, history:ringBuffer.length,first:ringBuffer.get(0)?.time,last:ringBuffer.latest()?.time,mode:config.coordinationVariant,rate:config.inputRate,seed:config.seed,delivered:timeline.at(-1)?.stats.delivered,orders:timeline.at(-1)?.stats.released}}
  };\n`;
  await route.fulfill({response,body:source.replace('globalThis.CoPatrolView=',hook+'globalThis.CoPatrolView=')});
 });
 await page.goto('http://127.0.0.1:'+server.address().port+'/web/index.html');
 await page.waitForFunction(()=>globalThis.CoPatrolView?.ready);
 const data={browser:browser.version(),head,gitDirty:false,wallTrack:false,probe:"5 Hz serialized frame bytes; main page CDP Runtime.getHeapUsage after GC",samples:[],errors};
 for(let t=0;t<=1800;t+=10){
   if(t){await page.evaluate(x=>globalThis.probe.advance(x),t);await page.waitForFunction(x=>CoPatrolView.time>=x-1e-7,t,{timeout:90000})}
   if(t%300===0){
     await cdp.send('HeapProfiler.collectGarbage');
     const sample={...await page.evaluate(()=>globalThis.probe.read()),rendererHeapBytes:(await cdp.send('Runtime.getHeapUsage')).usedSize};
     data.samples.push(sample);console.log(t,JSON.stringify(sample));fs.writeFileSync(out,JSON.stringify(data,null,2));
   }
 }
 const final=data.samples.at(-1);
 assert.equal(data.samples.length,7);
 assert.equal(final.frameCount,9001);
 assert.equal(final.last,1800);
 assert.equal(final.orders,386);
 assert.equal(final.seed,20261111);
 assert.equal(final.mode,"baseline");
 if(process.argv.includes("--screenshot")){
   await page.screenshot({path:out+".png",fullPage:true});
 }
 if(errors.length)throw Error(JSON.stringify(errors));
 assert.equal(git("rev-parse","HEAD"),head);
 assert.equal(git("status","--porcelain"),"");
 data.completed=true;
 fs.writeFileSync(out,JSON.stringify(data,null,2)+"\n");
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
