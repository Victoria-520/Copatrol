// @ts-check
"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {createServer,ROOT_DIR}=require("./serve-web.cjs");

async function ready(page){
  await page.waitForFunction(()=>globalThis.CoPatrolView?.ready||
    document.getElementById("engineStatus")?.textContent.includes("未能运行"));
  assert.ok(await page.evaluate(()=>CoPatrolView.ready),await page.locator("#engineStatus").innerText());
}
async function advance(page,seconds){
  for(let n=1;n<=seconds;n++){
    const before=await page.evaluate(()=>CoPatrolView.time);
    await page.click("#step");
    await page.waitForFunction(t=>CoPatrolView.time>=t+1-1e-6,before);
  }
}
async function report(page){
  const [download]=await Promise.all([page.waitForEvent("download"),page.click("#exportReportJson")]);
  const data=JSON.parse(fs.readFileSync(await download.path(),"utf8"));
  delete data.generatedAt;
  assert.equal(data.timeSeries.at(-1).t,data.timeS);
  assert.ok(data.timeSeries.every(row=>row.t<=data.timeS));
  assert.equal(data.orders.length,data.summary.released);
  assert.equal(data.summary.delivered,data.timeSeries.at(-1).delivered);
  assert.equal(data.summary.backlog,data.timeSeries.at(-1).backlog);
  assert.ok(data.orders.every(o=>[o.firstLoadCompleteS,o.deliveredAtS,o.firstPickupStartS]
    .every(t=>t==null||t<=data.timeS+1e-7)));
  return data;
}
async function overlays(page){
  return page.evaluate(()=>{
    const canvas=document.querySelector("#heatmapCanvas");
    if(!(canvas instanceof HTMLCanvasElement))throw Error("Missing heat overlay");
    const ctx=canvas.getContext("2d");
    const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let hash=0,active=0;
    for(const byte of bytes){hash=(31*hash+byte)|0;if(byte)active++}
    return {hash,active,links:document.querySelector("#conflictOverlay").innerHTML,
      route:document.querySelector("#route").innerHTML};
  });
}
async function configure(page,mode){
  await page.click("#openAlgorithmOptions");
  await page.selectOption("#selectCoordination",mode==="combined"?"combined":"baseline");
  if(mode!=="combined")await page.locator("#selectLegacy").setChecked(mode==="legacy");
  if(mode==="legacy"){
    await page.click("#advancedCoordination > summary");
    await page.selectOption("#selectCommit","20");
  }
  await page.click("#algorithmForm button[type=submit]");
  await ready(page);
  assert.deepEqual(await page.evaluate(()=>[CoPatrolView.coordinationVariant,CoPatrolView.commitWindowS]),
    [mode==="combined"?"combined":"baseline",mode==="legacy"?20:null]);
}
async function run(browser,url,deep){
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[],legacy=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",req=>{if(req.url().includes("/engine/legacy/"))legacy.push(req.url())});
  try{
    await page.goto(url);
    await ready(page);
    assert.equal(legacy.length,0);
    assert.equal(await page.evaluate(()=>CoPatrolView.time),0);
    assert.equal(await page.evaluate(()=>CoPatrolView.budgetMode),"logical");
    for(const clock of ["wall","logical"]){
      await page.click("#openAlgorithmOptions");
      await page.selectOption("#selectBudgetMode",clock);
      await page.click("#algorithmForm button[type=submit]");
      await ready(page);
      assert.equal(await page.evaluate(()=>CoPatrolView.budgetMode),clock);
      assert.equal((await report(page)).config.budgetMode,clock);
    }
    await page.evaluate(()=>{globalThis.nativeMotion=WarehouseMotion;globalThis.nativeSim=WarehouseSimulation});
    await page.check("#overlayHeatmap");
    await advance(page,3);
    const early=await report(page), heat=await overlays(page);
    assert.equal(early.timeS,3);
    assert.ok(heat.active>0,"a visible heatmap is needed for this check");
    await advance(page,3);
    assert.notEqual((await overlays(page)).hash,heat.hash);
    await page.click("#timelinePrev");
    await page.locator("#timelineScrub").evaluate(el=>{
      el.value="5";
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.deepEqual(await report(page),early,"future data leaked into replay");
    assert.deepEqual(await overlays(page),heat,"replayed links, route or heat differ at 3s");
    await page.evaluate(()=>CoPatrolView.select("R02"));
    assert.equal((await overlays(page)).links,"","scrub must not reuse another vehicle's inspection");
    await page.click("#timelineLive");
    assert.equal((await report(page)).timeS,6);
    await page.click("#restart");await ready(page);
    assert.equal((await report(page)).timeS,0);
    assert.equal(legacy.length,0);
    console.log("  replay, export and restart OK, 3s heat bytes",heat.active,"overlay markup",heat.links.length);
    if(deep){
      await page.click("#openAlgorithmOptions");
      await page.click("#advancedCoordination > summary");
      await page.locator("#advancedCoordination summary").filter({hasText:"短前缀试验"}).click();
      for(const fixture of ["west","zones","zones-double11","cross"]){
        await page.selectOption("#prefixFixture",fixture);
        await page.click("#runPrefixTrial");
        await page.waitForFunction(()=>document.querySelector("#runPrefixTrial:enabled")!==null,null,{timeout:180000});
        const note=await page.locator("#prefixStatus").textContent();
        console.log(" ",fixture,note);
        assert.match(note,/完成.*送达 \d+\/\d+/);
        assert.ok(await page.locator("#prefixReport").textContent());
      }
      await page.click("#cancelAlgorithmOptions");
    }
    await configure(page,"combined");
    await page.selectOption("#selectMapPack","warehouse-compact");
    await ready(page);
    await advance(page,1);
    assert.equal((await report(page)).mapId,"warehouse-compact");
    await page.selectOption("#selectMapPack","warehouse-l60x38");
    await ready(page);
    assert.equal(legacy.length,0);
    await configure(page,"legacy");
    await advance(page,1);
    assert.equal(legacy.length,2,"load only two scripts on explicit opt-in");
    assert.ok(await page.evaluate(()=>WarehouseMotion===globalThis.nativeMotion&&WarehouseSimulation===globalThis.nativeSim));
    await configure(page,"baseline");
    await advance(page,1);
    await page.click("#play");
    await page.waitForFunction(()=>CoPatrolView.time>=1.5);
    await page.click("#play");
    assert.ok(await page.evaluate(()=>!CoPatrolView.playing&&!CoPatrolView.loopRunning));
    const paused=await report(page);
    const t=await page.evaluate(()=>CoPatrolView.time);
    assert.ok(paused.timeS<=t+1e-7&&paused.timeS>t-.21,"export and displayed sample must agree");
    assert.deepEqual(errors,[]);
    console.log("  compact, combined, lazy legacy, play/pause OK");
  }finally{
    if(errors.length)console.error(errors);
    await page.close();
  }
}
async function main(){
  const browser=await chromium.launch({executablePath:process.env.COPATROL_CHROMIUM||undefined});
  const server=createServer(ROOT_DIR);
  try{
    console.log("Chromium",browser.version(),"file://");
    await run(browser,pathToFileURL(path.join(ROOT_DIR,"web","index.html")).href,true);
    await new Promise((resolve,reject)=>{server.once("error",reject).listen(0,"127.0.0.1",()=>resolve(undefined))});
    console.log("HTTP loopback");
    const address=server.address();
    assert.ok(address&&typeof address==="object");
    await run(browser,"http://127.0.0.1:"+address.port+"/web/index.html",false);
  }finally{
    if(server.listening)server.close();
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
