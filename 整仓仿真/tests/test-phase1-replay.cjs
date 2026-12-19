"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {test}=require("node:test");
const {createFrameDecoder,createHeatTimeline,buildDiagnosticReport}=require("../web/view.js");

test("incremental telemetry exactly reconstructs full frames, including after reinit",async()=>{
  const root=path.resolve(__dirname,"../web");
  const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
  let source;
  const page=vm.createContext({performance,Blob,
    URL:{createObjectURL(blob){source=blob;return "test:replay"},revokeObjectURL(){}},
    Worker:class{}});
  for(const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
    const file=attrs.match(/src="([^"]+)"/)?.[1];
    if(file==="view.js")break;
    vm.runInContext(file?fs.readFileSync(path.join(root,file),"utf8"):body,page);
  }
  vm.runInContext("createWarehouseWorker(false)",page);
  const text=await source.text();
  function build(){
    let reply;
    const scope=vm.createContext({performance,self:{postMessage(data){reply=structuredClone(data)}}});
    vm.runInContext(text,scope);
    return data=>{
      reply=null;
      scope.self.onmessage({data:{...data,selected:"R01"}});
      assert.ok(reply&&!reply.message,reply?.message);
      return reply;
    };
  }
  const full=build(), stream=build();
  for(const mapId of ["warehouse-l60x38","warehouse-compact"]){
    const config={...page.CoPatrolScenarios.find(s=>s.id==="normal"),mapId,coordinationVariant:"baseline"};
    const decode=createFrameDecoder();
    let rawBytes=0,wireBytes=0,initial,initialCopy;
    for(const msg of [{type:"init",config},{type:"advance",until:10},{type:"advance",until:30}]){
      const ref=full(msg);
      const response=stream(msg.config?{...msg,config:{...config,frameDeltas:true}}:msg);
      const decoded=response.frames.map(decode);
      if(!initial){initial=decoded[0];initialCopy=structuredClone(initial)}
      assert.equal(decoded.length,ref.frames.length);
      for(let i=0;i<decoded.length;i++){
        const {inspection,seq,...data}=decoded[i];
        assert.equal(inspection.time,data.time);
        assert.ok(inspection.logs.every(entry=>entry.time<=data.time+1e-7));
        assert.deepEqual(data,ref.frames[i],"snapshot mismatch at "+data.time);
        assert.ok(Number.isInteger(seq));
      }
      const last=decoded.at(-1);
      assert.deepEqual(last.inspection.conflictPeers,ref.info.conflictPeers);
      assert.deepEqual(last.inspection.route,ref.info.route);
      assert.deepEqual(last.inspection.logs,ref.info.logs.slice(0,9));
      rawBytes+=JSON.stringify(ref.frames).length;
      wireBytes+=JSON.stringify(response.frames).length;
    }
    assert.deepEqual(initial,initialCopy,"later delta changed initial snapshot");
    assert.ok(wireBytes<rawBytes,"delta stream must reduce total frame payload");
  }
});
test("missing or invalid delta packets fail closed and cannot poison an earlier frame",()=>{
  const decode=createFrameDecoder();
  const base={seq:0,carCount:0,carDelta:[],orderCount:1,orderDelta:[[0,{id:"test"}]]};
  const first=decode(base);
  assert.throws(()=>decode({...base,seq:2}),/帧编号/);
  assert.throws(()=>decode({...base,seq:1,orderCount:2,orderDelta:[[1,{}],[1,{}]]}),/帧增量/);
  assert.throws(()=>decode({...base,seq:1,orderCount:100}),/帧大小/);
  const next=decode({...base,seq:1,orderDelta:[]});
  assert.equal(first.orders,next.orders);
});
test("heat replays full samples in either direction, independent of prefetch or scrub stride",()=>{
  const history=createHeatTimeline();
  for(const [time,heatStep] of [[0,[]],[.2,[[1,1],[1,1]]],[.4,[[-2,3]]],[.6,[[1,1]]],[.8,[[2,2]]]]){
    history.record({time,heatStep});
  }
  history.seek(.6);
  assert.deepEqual([...history.counts],[["1,1",3],["-2,3",1]]);
  history.seek(.2);
  assert.equal(history.max,2);
  assert.deepEqual([...history.counts],[["1,1",2]]);
  history.seek(0);assert.equal(history.max,0);assert.equal(history.counts.size,0);
  history.seek(.8);assert.equal(history.max,3);assert.equal(history.counts.size,3);
});
test("export has an exact current endpoint, never a prefetch point or a duplicate",()=>{
  const time=1.99481;
  const report=buildDiagnosticReport({frame:{time,stats:{delivered:1,backlog:0,moving:2}},
    timeSeries:[0,time,2,5].map(t=>({t,delivered:0,backlog:3}))});
  assert.equal(report.timeS,time);
  assert.deepEqual(report.timeSeries,[{t:0,delivered:0,backlog:3,moving:0},
    {t:time,delivered:1,backlog:0,moving:2}]);
});
