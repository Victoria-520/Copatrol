'use strict';
// Natural-run instrumentation of 2B. Usage: node natural.cjs <label> <seed> <ratePerMin> <durationS> <eta2b:on|off>
const {boot}=require('./harness.cjs');const V=require('node:vm');
const [label,seed,rate,dur,flag]=process.argv.slice(2);
const ctx=boot('simLast');
ctx.__cfg={seed:Number(seed),inputRate:Number(rate),durationS:Number(dur),eta2b:flag==='on'};
const out=V.runInContext(`(()=>{
const KEY=Symbol.for('copatrol.eta2b.closed-pair.v1');
const M=WarehouseMotion, C=WarehouseCoordinationWorld.Controller;
const S={rounds:0,stepCalls:0,stepMs:0,attemptRounds:0,attemptMs:0,maxAttemptMs:0,sealReady:0,sealReadyBlockedByPeers:0,
  attemptsWithPeerFirstSteps:0,publishTrue:0,publishFalse:0,swaps:[],roundMsOver:0};
let inStep=false,stepHadFrame=false;
const rawFrame=M.review04WithDeadline;
M.review04WithDeadline=function(){if(inStep)stepHadFrame=true;return rawFrame.apply(this,arguments);};
const rawSchedule=C.prototype.schedule;
C.prototype.schedule=function(){
  const c=this;
  if(c[KEY]&&!c.__wrapped){const orig=c[KEY];c.__wrapped=true;
    Object.defineProperty(c,KEY,{configurable:true,value:ctx=>{const op=orig(ctx);let attempted=false,attemptMs=0;
      return {step:best=>{const t=performance.now();inStep=true;stepHadFrame=false;try{return op.step(best);}finally{inStep=false;const d=performance.now()-t;S.stepCalls++;S.stepMs+=d;
          if(stepHadFrame&&!attempted){attempted=true;attemptMs=d;S.attemptRounds++;S.attemptMs+=d;S.maxAttemptMs=Math.max(S.maxAttemptMs,d);
            const peers=best.paths.filter(p=>c.firstStep(p)).length; if(peers>1)S.attemptsWithPeerFirstSteps++;}}},
        seal:r=>{op.seal(r);if(op.ready())S.sealReady++;},
        publish:x=>{const ok=op.publish(x);if(op.ready===undefined){};
          if(ok){S.publishTrue++;}else if(x)S.publishFalse+=0;return ok;},
        ready:op.ready};}});}
  S.rounds++;
  const before=new Map(c.world.orders.filter(o=>o.status==='reserved').map(o=>[o,o.carrier]));
  const r=rawSchedule.apply(this,arguments);
  const audit=c.twoBAudit||[];
  if(audit.length>S.swaps.length){
    const a=audit.at(-1);const row=a.orders[0];const o=c.world.orders.find(x=>x.id===row.orderId);
    S.swaps.push({tick:a.tick,order:row.orderId,from:row.from,to:row.to,outForecast:row.outForecast,order_obj:o});
  }
  return r;
};
const cfg=globalThis.__cfg;
const w=new WarehouseSimulation.World({id:'nat',name:'nat',seed:cfg.seed,inputRate:cfg.inputRate,warmupS:0,durationS:cfg.durationS,
  coordinationVariant:'combined',eta2b:cfg.eta2b,
  // APPROXIMATION: prefix-parking.js audit is not in the package; use staging bays only.
  verifiedPrefixHolds:WarehouseData.stagingBays.flatMap(b=>['east','west','north','south'].map(h=>({vehicleTypes:Object.keys(WarehouseData.transportProfiles),heading:h,at:b.at})))});
const t0=performance.now();
w.advance(cfg.durationS);
const wall=performance.now()-t0;
const orders=w.orders;
const delivered=orders.filter(o=>o.status==='delivered');
const swaps=S.swaps.map(s=>({tick:s.tick,order:s.order,from:s.from,to:s.to,outForecast:s.outForecast,
  status:s.order_obj?.status,deliveredAtS:s.order_obj?.deliveredAtS??null,carrierNow:s.order_obj?.carrier}));
const m=w.coordination?.metrics;
return {rounds:S.rounds,stepCalls:S.stepCalls,stepMs:+S.stepMs.toFixed(1),attemptRounds:S.attemptRounds,attemptMs:+S.attemptMs.toFixed(1),
  maxAttemptMs:+S.maxAttemptMs.toFixed(2),attemptsWithPeerFirstSteps:S.attemptsWithPeerFirstSteps,sealReady:S.sealReady,publishTrue:S.publishTrue,swaps,
  released:orders.filter(o=>o.status!=='unreleased').length,delivered:delivered.length,timeouts:m?.timeouts,meanRoundMs:m?+(m.roundMs.reduce((a,b)=>a+b,0)/m.roundMs.length).toFixed(1):null,
  wallS:+(wall/1000).toFixed(1),robots:w.robots.length};
})()`,ctx);
console.log(JSON.stringify({label,seed,rate,dur,flag,...out}));
