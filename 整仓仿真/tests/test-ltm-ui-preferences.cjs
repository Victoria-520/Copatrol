'use strict';
const F=require('node:fs'),P=require('node:path'),V=require('node:vm'),A=require('node:assert/strict'),{test}=require('node:test');
const path=process.env.COPATROL_LTM_SOURCE||P.join(__dirname,'../web/view.js');
const source=F.readFileSync(path,'utf8');
function cut(a,b){
 const start=source.indexOf(a),end=source.indexOf(b,start+1);
 A(start>=0&&end>start);return source.slice(start,end);
}
function page({saved={},search='',mode='baseline',checked=false}={}){
 const handlers={},nodes={},opened=[],writes=[],resets=[];
 const get=id=>nodes[id]??=({value:'',checked:false,addEventListener(type,f){handlers[id+'-'+type]=f}});
 Object.assign(get('selectCoordination'),{value:mode});
 get('selectSpatial').value='dstar_lite';
 get('selectCommit').value=mode==='combined'?'30':'';
 get('enableLtm').checked=checked;
 const context=V.createContext({URL,URLSearchParams, location:{href:'file:///workspace/copatrol/warehouse/web/index.html'},
  window:{open:(href,target)=>opened.push([new URL(href).searchParams.get('ltm'),target])},
  localStorage:{getItem:()=>JSON.stringify(saved),setItem:(_,raw)=>writes.push(JSON.parse(raw))},$ :get,
  candidateOptions:{},revisedOptions:[],revisedSelected:new Set(),revisedConfig:()=>({}),config:{id:'normal'},
  reset:(...args)=>resets.push(args),algorithmDialog:{close(){}},playing:false});
 V.runInContext('const query=new URLSearchParams('+JSON.stringify(search)+');\n'+
  'let selectedSpatial="dstar_lite",selectedWindow='+JSON.stringify(get('selectCommit').value)+',selectedCoordination='+JSON.stringify(mode)+';\n'+
  cut('let enabledLllg=','for(const [id,entries]')+
  cut('$("openRealtimeTrial").addEventListener','$("openAlgorithmOptions").addEventListener')+
  cut('$("algorithmForm").addEventListener','for(const rate of'),
  context);
 return {startedCombined:V.runInContext('enabledLtm',context),get,opened,writes,resets,
  save:()=>handlers['algorithmForm-submit']({preventDefault(){}}),run:()=>handlers['openRealtimeTrial-click']()};
}
test('turning combined LTM off does not turn off or mislaunch the independent trial',()=>{
 const p=page({saved:{enableLtm:true,combinedLtm:true},mode:'combined',checked:false});
 p.run();p.save();p.run();A.deepEqual(p.opened,[['1','_blank'],['1','_blank']]);
 A.equal(p.writes[0].enableLtm,true);A.equal(p.writes[0].combinedLtm,false);A.equal(p.resets.length,1);
 const reopen=page({saved:p.writes[0],mode:'combined',checked:false});
 A.equal(reopen.startedCombined,false);reopen.run();A.deepEqual(reopen.opened,[['1','_blank']]);
});
test('ordinary settings can turn the independent trial off with no warehouse reset',()=>{
 const p=page({saved:{enableLtm:true,combinedLtm:true},mode:'baseline',checked:false});
 p.save();p.run();A.deepEqual(p.opened,[['0','_blank']]);
 A.equal(p.writes[0].enableLtm,false);A.equal(p.writes[0].combinedLtm,true);A.equal(p.resets.length,0);
 const q=page({saved:p.writes[0],mode:'combined',checked:true});
 q.run();A.equal(q.opened[0][0],'0');
});
test('old saved data remains readable and explicit joint URL preference still wins',()=>{
 A.equal(page({saved:{enableLtm:true}}).startedCombined,true);
 A.equal(page({saved:{enableLtm:true,combinedLtm:false},search:'?ltm=1'}).startedCombined,true);
 A.equal(page({saved:{enableLtm:true,combinedLtm:true},search:'?ltm=0'}).startedCombined,false);
});
test('saving an ordinary setting never persists a temporary joint URL override',()=>{
 for(const persisted of [false,true]){
  const opposite=persisted?'?ltm=0':'?ltm=1';
  const p=page({saved:{enableLtm:true,combinedLtm:persisted},search:opposite,checked:false});
  A.equal(p.startedCombined,!persisted);
  p.save();A.equal(p.resets.length,0);
  A.equal(p.writes[0].enableLtm,false);A.equal(p.writes[0].combinedLtm,persisted);
  A.equal(page({saved:p.writes[0],mode:'combined'}).startedCombined,persisted);
 }
 const untouched=page({saved:{enableLtm:true},search:'?ltm=0',checked:false});
 untouched.save();
 A.equal(Object.hasOwn(untouched.writes[0],'combinedLtm'),false);
 A.equal(page({saved:untouched.writes[0],mode:'combined'}).startedCombined,true);
});
