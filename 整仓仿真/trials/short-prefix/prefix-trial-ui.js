(() => {
"use strict";
const {policies,fixtures,trialWindows,nonWestPolicies}=CoPatrolPrefixOptions;
const $=id=>document.getElementById(id);
const policy=$("prefixPolicy"), fixture=$("prefixFixture"), horizon=$("prefixHorizon");
const start=$("runPrefixTrial"), stop=$("stopPrefixTrial");
const status=$("prefixStatus"), result=$("prefixResult"), report=$("prefixReport");
let worker=null;
for(const [key,label] of Object.entries(policies))policy.add(new Option(label,key));
for(const [key,{label}] of Object.entries(fixtures))fixture.add(new Option(label,key));
for(const seconds of trialWindows)horizon.add(new Option(seconds+" 秒",seconds));
horizon.value="30";

function showFixture(){
  const needsParking=nonWestPolicies.includes(policy.value);
  fixture.options[0].disabled=needsParking;
  if(needsParking&&fixture.value==="west")fixture.value="cross";
  const {seconds,seed,rate}=fixtures[fixture.value];
  $("prefixFixtureHelp").textContent=seconds+" 仿真秒 · 种子 "+seed+" · 名义供包 "+rate+" 件/分";
}
function setRunning(running){
  for(const control of [policy,fixture,horizon,start])control.disabled=running;
  stop.hidden=!running;
}
function finish(message){
  worker?.terminate();
  worker=null;
  setRunning(false);
  status.textContent=message;
}
function runInWorker(){
  const assert=(condition,message)=>{if(!condition)throw new Error(message??"短前缀试验校验失败")};
  assert.equal=(actual,expected,message)=>assert(actual===expected,message??"短前缀试验结果不一致");
  const {auditParking}=initPrefixParking();
  self.onmessage=({data})=>{
    try{self.postMessage({value:runPrefixTrial(data,{assert,auditParking,transitGuidance})})}
    catch(error){self.postMessage({error:error.message})}
  };
}
policy.addEventListener("change",showFixture);
fixture.addEventListener("change",showFixture);
showFixture();
stop.addEventListener("click",()=>finish("已停止试验。"));
start.addEventListener("click",()=>{
  const {label,seconds,seed,rate,pairs}=fixtures[fixture.value];
  const args=[policy.value,seconds,seed,rate,fixture.value,pairs,".40","--prefix-seconds="+horizon.value].map(String);
  const program=[initWarehouseMapPacks,initWarehouseData,initWarehouseBudgetClock,initWarehouseMotion,
    initWarehouseCoordinationParking,initWarehouseSimulation]
    .map(fn=>"("+fn.toString()+")();");
  program.push(...[initPrefixParking,transitGuidance,runPrefixTrial].map(fn=>fn.toString()),
    "("+runInWorker.toString()+")();");
  const href=URL.createObjectURL(new Blob([program.join("\n")],{type:"text/javascript"}));
  result.hidden=true;
  result.open=false;
  status.textContent="正在运行 "+policies[policy.value]+" · "+label+"…";
  setRunning(true);
  try{
    const next=new Worker(href);
    worker=next;
    next.onmessage=({data})=>{
      if(worker!==next)return;
      if(data.error){finish("试验失败 · "+data.error);return}
      const value=data.value;
      const p95=value.deliveredP95S===null?"无送达样本":value.deliveredP95S.toFixed(1)+" 秒";
      report.textContent=JSON.stringify(value,null,2);
      result.hidden=false;
      finish("完成 · "+policies[value.policy]+" · "+fixtures[value.fixture].label+" · 前缀 "+value.horizonS+
        " 秒 · 送达 "+value.delivered+"/"+value.released+" 件 · 积压 "+value.backlog+" 件 · 送达 P95 "+p95);
    };
    next.onerror=event=>{if(worker===next)finish("试验失败 · "+(event.message||"无法启动试验后台"))};
    next.postMessage(args);
  }catch(error){finish("试验失败 · "+error.message)}
  finally{URL.revokeObjectURL(href)}
});
})();
