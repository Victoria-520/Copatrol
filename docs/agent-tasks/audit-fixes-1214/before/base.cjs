const {base,engine}=require('./run.cjs'),{direct,directOld}=require('./other.cjs'),{native}=require('./additional.cjs');
const boot=base+engine('simulation');
module.exports={boot,cases:{plainCombined:native(true,false),stockDirect:direct(true),plainOld5:directOld,stockDirectOff:direct(false)}};
