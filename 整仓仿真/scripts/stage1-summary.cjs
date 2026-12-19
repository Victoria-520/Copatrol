#!/usr/bin/env node
"use strict";
// Offline verification of stored paired receipts; never reuses the production scorer.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const src=path.join(__dirname,"stage1-pairs.cjs");
const {read,receipt,sha,arms,cases,seeds}=require(fs.existsSync(src)?src:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs"));
const EPS=1e-7;
const ok=x=>typeof x==="number"&&Number.isFinite(x);
function mean(a){const b=a.filter(ok);return b.length?b.reduce((s,n)=>s+n,0)/b.length:null}
function quantile(a,q){const b=a.filter(ok).sort((x,y)=>x-y);return b[Math.ceil(b.length*q)-1]??null}
function median(a){
  const b=a.filter(ok).sort((x,y)=>x-y);
  return b.length?(b[Math.floor(b.length/2)]+b[Math.ceil(b.length/2)-1])/2:null;
}
function save(file,rows){
  assert(rows.length);
  const fields=Object.keys(rows[0]);
  const cell=v=>v==null?"":typeof v==="string"?'"'+v.replaceAll('"','""')+'"':String(v);
  fs.writeFileSync(file,"\ufeff"+[fields,...rows.map(x=>fields.map(k=>x[k]))].map(row=>row.map(cell).join(",")).join("\r\n")+"\r\n");
}
// Saturate unfinished ages at the observation boundary. Never infer that
// outstanding parcels at the cutoff disappear or become successful.
function metrics(list,t){
  const ready=list.filter(o=>o.releaseAtS<=t+EPS);
  const done=ready.filter(o=>o.deliveredAtS!=null&&o.deliveredAtS<=t+EPS);
  const open=ready.filter(o=>o.deliveredAtS==null||o.deliveredAtS>t+EPS);
  const lat=done.map(o=>o.deliveredAtS-o.releaseAtS);
  const ages=open.map(o=>Math.max(0,t-o.releaseAtS));
  const lateDone=done.filter(o=>o.deliveredAtS>o.releaseAtS+300+EPS).length;
  const lateOpen=open.filter(o=>t>o.releaseAtS+300+EPS).length;
  const loaded=ready.filter(o=>o.firstLoadCompleteS!=null&&o.firstLoadCompleteS<=t+EPS).length;
  const mature=ready.filter(o=>t>o.releaseAtS+300+EPS);
  return {t,arrived:ready.length,loaded,delivered:done.length,donePerMin:t>0?done.length*60/t:null,
    deliveredP50:quantile(lat,.50),deliveredP95:quantile(lat,.95),
    backlog:open.length,openRatio:ready.length?open.length/ready.length:null,ageP50:quantile(ages,.50),ageP95:quantile(ages,.95),
    ageMax:ages.length?Math.max(...ages):null,lateDone,lateOpen,over300:lateDone+lateOpen,
    openUnder300:open.length-lateOpen,mature300:mature.length,
    backlogArea:[...lat,...ages].reduce((s,x)=>s+x,0)};
}
// Recovery = first return of backlog to the level just before t=85 after t=340.
// Reconstruct from release/OUT events; report non-return as censored, never zero.
function recovery(orders,until){
  const base=orders.filter(o=>o.releaseAtS<85&&(o.deliveredAtS==null||o.deliveredAtS>=85)).length;
  const ebb=metrics(orders,340).backlog;
  const times=[340,...new Set(orders.map(o=>o.deliveredAtS).filter(t=>t>340&&t<=until).sort((a,b)=>a-b))];
  const t=times.find(t=>metrics(orders,t).backlog<=base);
  return {preBurstBacklog:base,ebbBacklog:ebb,returnFromEbbS:t===undefined?null:t-340};
}
function verifyRun(x,data){
  const {track,workload:w,orders}=data, c=x.config;
  assert.equal(x.status,"completed");
  assert.equal(x.track,track);assert.equal(c.budgetMode,track);
  assert.equal(c.totalS,w.durationS+w.drainS);
  for(const k of ["seed","durationS","drainS","rate"])assert.equal(c[k],w[k],k);
  const joint=x.armSpec===arms[1];assert(arms.includes(x.armSpec));
  assert.deepEqual([c.coordinationVariant,c.lateRecovery04,c.eta2b,c.coordinationRelay,c.coordinationTraffic,
    c.coordinationLocalGuidance,c.prefixHorizonS,c.coordinationBudgetMs],
    [joint?"combined":"baseline",joint,joint,false,joint,joint,joint?30:null,joint?200:null]);
  if(x.timing.instrumented)assert(track==="logical"&&x.timing.auditWallMs>0);
  else assert(x.timing.totalWallMs>=x.timing.advanceWallMs&&x.timing.advanceWallMs>0);
  assert.equal(x.orders.length,orders.length);
  const tape=new Map(orders.map(o=>[o.id,o]));assert.equal(tape.size,orders.length);
  for(const o of x.orders){
    const p=tape.get(o.id);assert(p,"unexpected or duplicate order "+o.id);tape.delete(o.id);
    assert.equal(o.releaseAtS,p.releaseAtS);assert.equal(o.pickupS,p.pickupS);
    assert(ok(o.releaseAtS)&&o.releaseAtS>=0&&o.releaseAtS<=w.durationS+EPS);
    if(o.firstPickupStartS!=null)assert(o.firstPickupStartS>=o.releaseAtS-EPS&&o.firstPickupStartS<=c.totalS+EPS);
    if(o.firstLoadCompleteS!=null){
      assert(ok(o.firstPickupStartS));
      assert(o.firstLoadCompleteS>=o.firstPickupStartS+o.pickupS-EPS&&o.firstLoadCompleteS<=c.totalS+EPS);
    }
    if(o.deliveredAtS!=null){
      assert(ok(o.firstLoadCompleteS)&&o.deliveredAtS>=o.firstLoadCompleteS+p.dropoffS-EPS&&o.deliveredAtS<=c.totalS+EPS);
      assert.equal(o.lastStatus,"delivered");
    }
  }
  const z=metrics(x.orders,c.totalS),u=x.windows,b=x.worldSummary;
  for(const [key,v] of Object.entries({releasedCount:z.arrived,deliveredCount:z.delivered,unfinishedCount:z.backlog}))assert.equal(u[key],v,key);
  assert.equal(z.delivered,b.delivered);assert.equal(z.backlog,b.pending+b.reserved+b.onboard);
  assert.equal(u.window300.late300,z.lateDone);assert.equal(u.window300.overdueUnfinished300,z.lateOpen);
  assert.equal(u.latency.p50S,z.deliveredP50);assert.equal(u.latency.p95S,z.deliveredP95);
  assert.equal(u.backlog.waitingAge.p95S,z.ageP95);
  return z;
}
function verifyBatch(data,revision,track,key,seed,arm){
  const w=data.workload,p=data.provenance,r=data.result;
  const [scenario,duration,rate,map]=cases[key],fixed=revision==="post";
  assert(!data.error,data.error);assert(p.gitHead&&p.gitDirty===false);
  if(!fixed)assert(p.gitHead.startsWith("826a777"));
  if(fixed)assert(!p.gitHead.startsWith("826a777"));
  assert.deepEqual([data.track,data.key,data.arm,w.seed,w.durationS,w.drainS,w.rate,data.mapInfo.mapId],
    [track,key,arm,seed,duration,120,rate,map]);
  assert.equal(w.scenario.id,!fixed&&key==="sustained_peak"?"normal":scenario);
  assert.equal(w.scenario.warmupS,135);
  assert.deepEqual(w.scenario.burst??null,key==="double11"?{from:85,to:340}:null);
  assert.equal(data.actualUnitsPerMs,250);assert.equal(p.orderSha256,sha(data.orders));
  assert.equal(data.cliMatches,data.cliOrderSha256===p.orderSha256);
  if(fixed){assert.equal(data.cliMatches,true);assert.equal(data.cliCount,data.orders.length)}
  for(const x of r.runs){assert.equal(x.timing.instrumented,false);verifyRun(x,data)}
  if(track==="logical"){
    assert.equal(r.runs.length,2);assert.equal(r.postAudits.length,1);
    assert(r.passed&&r.aa.passed&&r.aa.diffPct===0&&r.aa.totalOrders===data.orders.length);
    const sample=r.postAudits[0];verifyRun(sample,data);
    for(const x of [...r.runs,sample]){
      assert.equal(x.armSpec,arm);assert.deepEqual(x.orders,r.runs[0].orders);
      const h=x.windows.hardConstraints;
      assert(h.audited&&h.passed&&h.totalViolations===0);
      for(const k of ["collisions","overload","lostCargo","illegalReservations","energyViolations","narrowLaneViolations"])
        assert.equal(h[k],0,k);
    }
    const a=sample.audit;
    assert(a.passed&&a.violations.length===0&&!a.error);
    assert.equal(a.sampledSnapshots,(duration+120)/2+1);
    assert.equal(a.actionAudit.deliveries,sample.worldSummary.delivered);
    if(fixed){
      assert(r.aa.exactRecords&&r.auditMatches);
      assert.equal(a.auditScope,"actions-and-periodic-snapshots");
    }
  }else{
    assert(arm==="ABBA"||arm==="BAAB");
    assert.deepEqual(r.runs.map(x=>x.arm),[...arm]);
    assert.deepEqual(r.runs.map(x=>x.armSpec),[...arm].map(k=>k==="A"?arms[0]:arms[1]));
    assert.equal(r.postAudits.length,0);
    for(const x of r.runs){
      const h=x.windows.hardConstraints;
      assert.equal(h.audited,false);
      if(fixed){assert.equal(h.passed,null);assert.equal(h.totalViolations,null);assert.equal(r.passed,null)}
    }
  }
}
function inspect(root,out,logicalOnly=false){
  const rows=[],checks=[],curve=[],heads={},fingerprints={},streams=new Map(),maps=new Map(),host=new Set();
  const tracks=logicalOnly?["logical"]:["logical","wall"];
  for(const revision of ["pre","post"])for(const key of Object.keys(cases))for(const seed of seeds){
    for(const track of tracks)for(const arm of track==="logical"?arms:["ABBA"]){
      const file=receipt(path.join(root,revision),track,key,seed,arm);
      const d=read(file),p=d.provenance;
      try{verifyBatch(d,revision,track,key,seed,arm)}catch(e){throw Error(file+"\n"+e.stack)}
      if(!(revision in heads)){
        heads[revision]=p.gitHead;
        fingerprints[revision]={engine:p.engineSha256,cli:p.cliSha256??null};
      }
      assert.equal(heads[revision],p.gitHead);
      assert.deepEqual(fingerprints[revision],{engine:p.engineSha256,cli:p.cliSha256??null});
      if(revision==="post")assert(Object.keys(p.cliSha256).length>=5);
      host.add(JSON.stringify([p.nodeVersion,p.platform,p.arch,p.osRelease,p.cpuModel,p.logicalCpus,p.driverHash]));
      const tag=key+"-"+seed;
      if(!streams.has(tag))streams.set(tag,d.orders);
      assert.deepEqual(d.orders,streams.get(tag));
      const m=d.mapInfo;
      if(!maps.has(m.mapId))maps.set(m.mapId,m.mapSha256);
      assert.equal(m.mapSha256,maps.get(m.mapId));
      const z=d.result, y=z.postAudits[0]?.audit;
      const shared={revision,head:p.gitHead,key,seed,track,map:m.mapId,orderSha256:p.orderSha256};
      checks.push({...shared,arm,orderCount:d.orders.length,cliCount:d.cliCount,cliMatches:d.cliMatches,
        logicalAA:track==="logical"?z.aa.diffPct:null,observedSnapshots:y?.sampledSnapshots,
        commits:y?.actionAudit.commits,entries:y?.actionAudit.entries,intervalChecks:y?.actionAudit.intervalChecks,
        pickups:y?.actionAudit.pickups,deliveries:y?.actionAudit.deliveries,collisions:y?.collisions,
        overload:y?.overload,lostCargo:y?.lostCargo,illegalReservations:y?.illegalReservations,
        energyViolations:y?.energyViolations,narrowLaneViolations:y?.narrowLaneViolations,
        rawUnauditedGreen:z.runs.filter(a=>!a.windows.hardConstraints.audited&&a.windows.hardConstraints.passed===true).length});
      // A2 and the observer are controls. Never count them as additional random seeds.
      for(const [i,x] of (track==="logical"?[z.runs[0]]:z.runs).entries()){
        const c=x.config,o=x.orders,armName=arms[0]===x.armSpec?"D":"A";
        const cutoff=metrics(o,c.durationS),early=metrics(o,120);
        const end=metrics(o,c.totalS),w=x.worldSummary;
        const b=key==="double11"?recovery(o,c.totalS):{};
        rows.push({...shared,arm:armName,slot:i+1,arrivalsThroughS:c.durationS,
          firstLoaded120:early.loaded,delivered120:early.delivered,deliveredCutoff:cutoff.delivered,over300Cutoff:cutoff.over300,
          backlogCutoff:cutoff.backlog,deliveredInDrain:end.delivered-cutoff.delivered,
          ...end,pending:w.pending,reserved:w.reserved,onboard:w.onboard,emptyAfterDeliveryM:w.emptyAfterDeliveryM,
          preBurstBacklog:b.preBurstBacklog,ebbBacklog:b.ebbBacklog,returnFromEbbS:b.returnFromEbbS,
          rounds:x.coordination?.rounds,timeouts:x.coordination?.timeouts,
          initMs:x.timing.initWallMs,advanceMs:x.timing.advanceWallMs,totalMs:x.timing.totalWallMs,
          passedActionAudit:y?.passed??null,auditedRun:x.windows.hardConstraints.audited,
          rawRunPassed:x.windows.hardConstraints.passed});
        for(let t=0;t<=c.totalS;t+=10){
          const a=metrics(o,t);
          curve.push({revision,key,seed,track,arm:armName,slot:i+1,t,released:a.arrived,delivered:a.delivered,backlog:a.backlog,over300:a.over300});
        }
      }
    }
  }
  assert.equal(host.size,1);assert.equal(streams.size,20);assert.equal(maps.size,2);
  for(const key of Object.keys(cases))assert.equal(new Set(seeds.map(s=>sha(streams.get(key+"-"+s)))).size,5);
  assert.equal(rows.length,logicalOnly?80:240);assert.equal(checks.length,logicalOnly?80:120);
  const fields=["arrived","firstLoaded120","delivered120","deliveredCutoff","over300Cutoff","backlogCutoff","deliveredInDrain",
    "delivered","donePerMin","deliveredP50","deliveredP95","backlog","openRatio","ageP50","ageP95","ageMax",
    "lateDone","lateOpen","over300","openUnder300","mature300","backlogArea","pending","reserved","onboard","emptyAfterDeliveryM",
    "preBurstBacklog","ebbBacklog","rounds","timeouts","initMs","advanceMs","totalMs"];
  const paired=[],totals=[],strings=[],audits=[];
  const avg=(g,fields)=>Object.fromEntries(fields.map(k=>[k,mean(g.map(r=>r[k]))]));
  for(const track of tracks)for(const key of Object.keys(cases))for(const arm of ["D","A"]){
    const g=rows.filter(x=>x.track===track&&x.key===key&&x.arm===arm);
    for(const revision of ["pre","post"]){
      const r=g.filter(x=>x.revision===revision);
      assert.equal(r.length,track==="logical"?5:10);
      totals.push({track,key,arm,revision,nSeeds:5,runs:r.length,...avg(r,fields),
        medianTotalMs:median(r.map(x=>x.totalMs)),medianAdvanceMs:median(r.map(x=>x.advanceMs)),
        minDelivered:Math.min(...r.map(x=>x.delivered)),maxDelivered:Math.max(...r.map(x=>x.delivered)),
        recovered:key==="double11"?r.filter(x=>x.returnFromEbbS!=null).length:null,
        recoveredMeanS:mean(r.map(x=>x.returnFromEbbS))});
    }
    const pairedGroup=[];
    for(const seed of seeds){
      const [pre,post]=["pre","post"].map(v=>avg(g.filter(x=>x.revision===v&&x.seed===seed),fields));
      const d=Object.fromEntries(fields.map(k=>["delta_"+k,ok(pre[k])&&ok(post[k])?post[k]-pre[k]:null]));
      const sign=Math.sign(-d.delta_over300)||Math.sign(d.delta_delivered);
      const row={track,key,arm,seed,preDelivered:pre.delivered,postDelivered:post.delivered,
        preOver300:pre.over300,postOver300:post.over300,...d,
        descriptiveChange:sign>0?"better":sign<0?"worse":"tie"};
      paired.push(row);pairedGroup.push(row);
    }
    const counts=["better","tie","worse"].map(c=>pairedGroup.filter(x=>x.descriptiveChange===c).length);
    /** @type {Array<{delivered:number,over300:number,medianTotalMs:number}>} */
    const [pr,po]=totals.slice(-2).map(x=>({delivered:x["delivered"],over300:x["over300"],medianTotalMs:x.medianTotalMs}));
    strings.push({track,key,arm,preDelivered:pr.delivered,postDelivered:po.delivered,preOver300:pr.over300,
      postOver300:po.over300,preMedMs:pr.medianTotalMs,postMedMs:po.medianTotalMs,win:counts[0],tie:counts[1],loss:counts[2]});
  }
  for(const revision of ["pre","post"]){
    const a=checks.filter(x=>x.revision===revision&&x.track==="logical");
    const b=checks.filter(x=>x.revision===revision&&x.track==="wall");
    const sum=(g,k)=>g.reduce((v,x)=>v+x[k],0);
    audits.push({revision,head:heads[revision],logicalPairs:a.length,logicalCliMatches:a.filter(x=>x.cliMatches).length,
      ordersComparedWithRepeat:sum(a,"orderCount"),snapshots:sum(a,"observedSnapshots"),
      commits:sum(a,"commits"),entries:sum(a,"entries"),intervalChecks:sum(a,"intervalChecks"),
      pickups:sum(a,"pickups"),deliveries:sum(a,"deliveries"),
      wallRuns:4*b.length,rawUnauditedGreen:sum(b,"rawUnauditedGreen")});
  }
  fs.mkdirSync(out,{recursive:true});
  for(const [k,v] of Object.entries({runs:rows,groups:totals,paired,checks,comparison:strings,backlog:curve}))save(path.join(out,k+".csv"),v);
  const report={scope:logicalOnly?"logical-only":"logical-and-wall",heads,environment:JSON.parse([...host][0]),
    maps:Object.fromEntries(maps),fingerprints,audits,comparison:strings,groups:totals,paired};
  fs.writeFileSync(path.join(out,"summary.json"),JSON.stringify(report,null,2)+"\n");
  console.table(audits);
  console.table(strings.map(r=>({...r,preMedMs:Math.round(r.preMedMs),postMedMs:Math.round(r.postMedMs)})));
  console.log("Verified",checks.length,"receipts,",rows.length,"scored runs,",curve.length,"backlog samples");
  return report;
}
module.exports={inspect,metrics,recovery,verifyBatch};
if(require.main===module){
  if(!process.argv[2]||!process.argv[3])throw Error("node stage1-summary.cjs <parent containing pre and post> <separate output> [--logical-only]");
  inspect(path.resolve(process.argv[2]),path.resolve(process.argv[3]),process.argv[4]==="--logical-only");
}
