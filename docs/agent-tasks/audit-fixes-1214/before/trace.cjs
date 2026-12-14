const {boot:source,rep,rig,cases:regular}=require('./run.cjs'),{cases:st,probe}=require('./stress.cjs'),{two,recovery,validity}=require('./coexist.cjs');
let boot=source;
function diag(src,dst){boot=rep(boot,src,dst)}
diag('if(!timeOk()||o[k]!==v)return false;', 'if(!timeOk()||o[k]!==v){globalThis.why.push(["slot",k]);return false;}');
diag('if(!timeOk()||map.size!==prior.length)return false;', 'if(!timeOk()||map.size!==prior.length){globalThis.why.push(["length",map===c.search.jointTrees?"trees":"transitions",prior.length,map.size]);return false;}');
diag('if(!timeOk()||k!==prior[n][0]||v!==prior[n++][1])return false;', 'if(!timeOk()||k!==prior[n][0]||v!==prior[n++][1]){globalThis.why.push(["entry",map===c.search.jointTrees?"trees":"transitions"]);return false;}');
diag('const proof=bridge.certifyStock(controller,base,deadlineMs,quoteTime,frame);','const proof=bridge.certifyStock(controller,base,deadlineMs,quoteTime,frame);globalThis.why.push(["stock",!!proof,base.rows[0].out]);');
diag('if(staged?.status===\'staged-native-group\'&&quoteTime())kept=', 'globalThis.why.push(["stage",staged?.status,staged?.reason]);if(staged?.status===\'staged-native-group\'&&quoteTime())kept=');
diag('return schedule.apply(this,arguments);};','const z=schedule.apply(this,arguments);globalThis.log04=handles.get(this).view();return z;};');
const cases={};
for(const [name,x] of Object.entries({positive:st.control,tree:st.tree,native:st.nativeOpen,nativeTree:st.nativeTree,
 no2B:probe(regular.native.replace('eta2b:true','eta2b:false')),
 twoOn:two(true).replace('w.time=270','w.time=285'),twoOff:two(false).replace('w.time=270','w.time=285'),
 shifted:probe(regular.earlyConflict)}))cases[name]='(()=>{globalThis.why=[];const r='+x+';return {...r,why,log04}})()';
module.exports={boot,cases}
