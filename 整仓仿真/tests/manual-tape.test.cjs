'use strict';
const A=require('node:assert/strict'),P=require('node:path');
const test=require('node:test');
const d=P.resolve(process.env.COPATROL_TAPE_ENGINE||P.join(__dirname,'../engine'));
for(const f of ['warehouse-data','motion','simulation'])require(P.join(d,f+'.js'));
test('manual tape is stable, immutable and releases chronologically',()=>{
class Audit extends WarehouseSimulation.World {schedule(){}}
const D=WarehouseData, input=D.inputs[0].id, output=D.outputs[0].id;
const manual=[['late-listed-first',30],['early-A',10],['tie-B',10],['outside-cutoff',60]].map(([id,releaseAtS])=>Object.freeze({id,releaseAtS,pickupPortId:input,deliveryPortId:output}));
const w=new Audit({name:'order-tape-cursor',orderCutoffS:40,durationS:45,orderRecords:Object.freeze(manual)});
w.advance(11,false);
const at11=w.pending.get(input).map(o=>o.id);
w.advance(31,false);
const at31=w.pending.get(input).map(o=>o.id);
A.deepEqual(manual.map(o=>o.id),['late-listed-first','early-A','tie-B','outside-cutoff']);
A(!w.orders.some(o=>o.id==='outside-cutoff'));
A.deepEqual(at11,['early-A','tie-B']);
A.deepEqual(at31,['early-A','tie-B','late-listed-first']);
});
