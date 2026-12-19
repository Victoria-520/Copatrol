// @ts-check
function initWarehouseMotion(){
"use strict";
if(typeof module==="object"&&module.exports&&!globalThis.WarehouseBudgetClock)require("./budget-clock.js");
const budgetClock=()=>globalThis.WarehouseBudgetClock?.activeClock?.()??null;
const budgetNow=()=>budgetClock()?.now()??performance.now();
const budgetTick=(cost=1)=>{budgetClock()?.tick(cost);};
const logicalCaches=new WeakMap();
function activeCaches(){
  const c=budgetClock();
  if(!c||c.mode!=="logical")return null;
  let cache=logicalCaches.get(c);
  if(!cache){
    cache={spatialContexts:new Map(),lowerFields:new Map()};
    logicalCaches.set(c,cache);
  }
  return cache;
}
let review04Frame=null;
const review04Expiry=Symbol('04 native round expired');
function review04Check(immediate=false,staticInit=false){
  if(!review04Frame)return;
  if(immediate||(++review04Frame.ticks&63)===0){
    if(!staticInit)budgetTick(1);
    if(!review04Frame.within())throw review04Expiry;
  }
}
// Same absolute native cutoff from Controller. Running a private fork never
// borrows an extra quote deadline and never shares unfinished D* contexts.
function review04WithDeadline(within,work,key,{retainPostReturn=false}={}){
  if(review04Frame||typeof within!=='function'||typeof work!=='function')throw TypeError('04 native frame');
  const local=key??{};
  review04Frame={within,ticks:0,spatialContexts:local.spatialContexts??=new Map(),
    masks:local.masks??=new Map(),lowerFields:local.lowerFields??=new Map(),local};
  let returned=false,value;
  try{
    review04Check(true);
    value=work();returned=true;
    review04Check(true);
    return {completed:true,value};
  }catch(error){
    // A partially updated native graph must never survive an interrupted fork.
    local.spatialContexts.clear();
    if(error!==review04Expiry)throw error;
    const interrupted={completed:false,reason:'native-round-deadline-or-snapshot-change'};
    // Only an opted-in caller receives the output of an already returned operation.
    // All unfinished spatial contexts are still discarded before returning.
    if(retainPostReturn&&returned)return {...interrupted,postReturnValue:value};
    return interrupted;
  }finally{review04Frame=null;}
}

const D=globalThis.WarehouseData;
const EPS=1e-7;
const V={north:[0,-1],east:[1,0],south:[0,1],west:[-1,0]};
const DIRECTIONS=Object.keys(V);
const ANGLES={east:0,south:90,west:180,north:270};
function turningAngle(from,to,f){
  const delta=(ANGLES[to]-ANGLES[from]+540)%360-180;
  return ANGLES[from]+delta*f;
}
function orientedBody(type,at,degrees){
  const angle=degrees*Math.PI/180;
  const c=Math.cos(angle), s=Math.sin(angle);
  const {length,width}=D.nominal[type];
  const x=Math.abs(c)*length/2+Math.abs(s)*width/2, y=Math.abs(s)*length/2+Math.abs(c)*width/2;
  return {at,uv:[[c,s],[-s,c]],half:[length/2,width/2],box:[at[0]-x,at[1]-y,at[0]+x,at[1]+y]};
}
function bodiesOverlap(a,b){
  if(!intersects(a.box,b.box))return false;
  const delta=[b.at[0]-a.at[0],b.at[1]-a.at[1]];
  const dot=(u,v)=>u[0]*v[0]+u[1]*v[1];
  const projection=(body,axis)=>body.half[0]*Math.abs(dot(body.uv[0],axis))+body.half[1]*Math.abs(dot(body.uv[1],axis));
  return [...a.uv,...b.uv].every(axis=>Math.abs(dot(delta,axis))<projection(a,axis)+projection(b,axis)-EPS);
}
const distance=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const same=(a,b)=>distance(a,b)<EPS;
const direction=(a,b)=>Math.abs(b[0]-a[0])>Math.abs(b[1]-a[1])?(b[0]>a[0]?"east":"west"):(b[1]>a[1]?"south":"north");
const footprint=(type,point,heading,r=0)=>{
  const {length,width}=D.nominal[type];
  const x=r||((heading==="north"||heading==="south"?width:length)/2);
  const y=r||((heading==="north"||heading==="south"?length:width)/2);
  return [point[0]-x,point[1]-y,point[0]+x,point[1]+y];
};
const radius=type=>Math.hypot(D.nominal[type].length,D.nominal[type].width)/2+.008;
const rectangle=r=>[r.x,r.y,r.x+r.w,r.y+r.h];
const intersects=(a,b)=>a[0]<b[2]-EPS&&a[2]>b[0]+EPS&&a[1]<b[3]-EPS&&a[3]>b[1]+EPS;
const union=(a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
function buildBoundaryGeometry(boundary){
  let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity;
  const ySet=new Set();
  const verticalEdges=[];
  for(let i=0;i<boundary.length;i++){
    const a=boundary[i], b=boundary[(i+1)%boundary.length];
    if(a[0]<minX)minX=a[0]; if(a[1]<minY)minY=a[1];
    if(a[0]>maxX)maxX=a[0]; if(a[1]>maxY)maxY=a[1];
    ySet.add(a[1]);
    if(Math.abs(a[0]-b[0])<=EPS&&Math.abs(a[1]-b[1])>EPS){
      verticalEdges.push({x:a[0],y0:Math.min(a[1],b[1]),y1:Math.max(a[1],b[1])});
    }
  }
  const ys=[...ySet].sort((a,b)=>a-b);
  const slabs=[];
  for(let k=0;k<ys.length-1;k++){
    const sy0=ys[k], sy1=ys[k+1];
    if(sy1-sy0<=EPS)continue;
    const ym=(sy0+sy1)/2;
    const xs=[];
    for(let i=0;i<verticalEdges.length;i++){
      const e=verticalEdges[i];
      if(e.y0<ym&&ym<e.y1)xs.push(e.x);
    }
    xs.sort((a,b)=>a-b);
    const xSpans=[];
    for(let i=0;i+1<xs.length;i+=2){
      if(xs[i+1]-xs[i]>EPS)xSpans.push([xs[i],xs[i+1]]);
    }
    slabs.push({y0:sy0,y1:sy1,xSpans});
  }
  const isSimpleRect=slabs.length===1&&slabs[0].xSpans.length===1&&
    Math.abs(slabs[0].y0-minY)<=EPS&&Math.abs(slabs[0].y1-maxY)<=EPS&&
    Math.abs(slabs[0].xSpans[0][0]-minX)<=EPS&&Math.abs(slabs[0].xSpans[0][1]-maxX)<=EPS;
  return {minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY,slabs,isSimpleRect};
}
const bounds=buildBoundaryGeometry(D.boundary);
const ORIGIN_X=bounds.minX, ORIGIN_Y=bounds.minY, WIDTH=bounds.width, HEIGHT=bounds.height;
function inWarehouse(b){
  const x0=b[0], y0=b[1], x1=b[2], y1=b[3];
  if(x0<bounds.minX-EPS||y0<bounds.minY-EPS||x1>bounds.maxX+EPS||y1>bounds.maxY+EPS)return false;
  if(bounds.isSimpleRect)return true;
  const slabs=bounds.slabs;
  if(y1-y0<=2*EPS){
    for(let i=0;i<slabs.length;i++){
      const s=slabs[i];
      if(y0>=s.y0-EPS&&y1<=s.y1+EPS){
        for(let j=0;j<s.xSpans.length;j++){
          const span=s.xSpans[j];
          if(x0>=span[0]-EPS&&x1<=span[1]+EPS)return true;
        }
      }
    }
    return false;
  }
  for(let i=0;i<slabs.length;i++){
    const s=slabs[i];
    if(y0<s.y1-EPS&&y1>s.y0+EPS){
      let covered=false;
      for(let j=0;j<s.xSpans.length;j++){
        const span=s.xSpans[j];
        if(x0>=span[0]-EPS&&x1<=span[1]+EPS){covered=true;break;}
      }
      if(!covered)return false;
    }
  }
  return true;
}
const interpolate=(a,b,f)=>[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
const obstacles=[...D.shelves,...D.barriers].map(rectangle);
const narrowAreas=D.narrowLanes.map(r=>({id:r.id,box:rectangle(D.roads.find(x=>x.id===r.road))}));
const terrainSpeed=(p,heading)=>D.terrains.reduce((v,t)=>p[0]>=t.x&&p[0]<t.x+t.w&&p[1]>=t.y&&p[1]<t.y+t.h?
  v*(t.speedFactorByDirection?.[heading]??t.speedFactor??1):v,1);
function boxesClear(boxes,extra=[]){
  return boxes.every(b=>inWarehouse(b)&&!obstacles.some(o=>intersects(o,b))&&!extra.some(o=>intersects(o,b)));
}
class DStarHeap{
  constructor(cap=4096){
    this.cap=cap;
    this.size=0;
    this.k0=new Float64Array(cap);
    this.k1=new Uint32Array(cap);
    this.pose=new Uint32Array(cap);
    this.ticket=new Uint32Array(cap);
  }
  clear(){this.size=0;}
  grow(){
    const nextCap=this.cap<<1;
    const nk0=new Float64Array(nextCap);nk0.set(this.k0);this.k0=nk0;
    const nk1=new Uint32Array(nextCap);nk1.set(this.k1);this.k1=nk1;
    const np=new Uint32Array(nextCap);np.set(this.pose);this.pose=np;
    const nt=new Uint32Array(nextCap);nt.set(this.ticket);this.ticket=nt;
    this.cap=nextCap;
  }
  push(k0,k1,pose,ticket){
    if(this.size===this.cap)this.grow();
    const hk0=this.k0, hk1=this.k1, hp=this.pose, ht=this.ticket;
    let i=this.size++;
    while(i>0){
      const p=(i-1)>>1;
      const pk0=hk0[p];
      if(pk0<k0||(pk0===k0&&hk1[p]<=k1))break;
      hk0[i]=pk0;hk1[i]=hk1[p];hp[i]=hp[p];ht[i]=ht[p];
      i=p;
    }
    hk0[i]=k0;hk1[i]=k1;hp[i]=pose;ht[i]=ticket;
  }
  popDrop(){
    const n=--this.size;
    if(n<=0)return;
    const hk0=this.k0, hk1=this.k1, hp=this.pose, ht=this.ticket;
    const lk0=hk0[n], lk1=hk1[n], lp=hp[n], lt=ht[n];
    let i=0;
    while(true){
      let c=(i<<1)+1;
      if(c>=n)break;
      const r=c+1;
      if(r<n&&(hk0[r]<hk0[c]||(hk0[r]===hk0[c]&&hk1[r]<hk1[c])))c=r;
      if(lk0<hk0[c]||(lk0===hk0[c]&&lk1<=hk1[c]))break;
      hk0[i]=hk0[c];hk1[i]=hk1[c];hp[i]=hp[c];ht[i]=ht[c];
      i=c;
    }
    hk0[i]=lk0;hk1[i]=lk1;hp[i]=lp;ht[i]=lt;
  }
}
const STEP=.25, COLS=Math.round(WIDTH/STEP)+1, ROWS=Math.round(HEIGHT/STEP)+1, COUNT=COLS*ROWS;
const POSES=4*COUNT, VIRTUAL_START=POSES, MICROS=1e6, INF_U32=0xffffffff;
const cellX=new Float32Array(COUNT), cellY=new Float32Array(COUNT);
const xy=id=>[cellX[id],cellY[id]];
const neighbors=new Int32Array(POSES);
for(let id=0;id<COUNT;id++){
  const column=id%COLS, row=(id-column)/COLS;
  cellX[id]=ORIGIN_X+column*STEP;
  cellY[id]=ORIGIN_Y+row*STEP;
  neighbors[id*4]=row>0?id-COLS:-1;
  neighbors[id*4+1]=column<COLS-1?id+1:-1;
  neighbors[id*4+2]=row<ROWS-1?id+COLS:-1;
  neighbors[id*4+3]=column>0?id-1:-1;
}
// Keep the geometric neighbors for symmetric lower bounds and obstacle updates.
const legalNeighbors=neighbors.slice();
for(let index=0;index<legalNeighbors.length;index++){
  const to=legalNeighbors[index];
  if(to>=0&&!D.movementAllowed(xy(index>>2),xy(to)))legalNeighbors[index]=-1;
}
const turnCount=(from,to)=>from===to?0:(from^to)===2?2:1;
const manhattan=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
const freeFlowFactor=D.terrains.reduce((factor,terrain)=>
  factor*Math.max(1,terrain.speedFactor??1,...Object.values(terrain.speedFactorByDirection??{})),1);
const masks=new Map();
const lowerFields=new Map(), MAX_LOWER_FIELDS=64;
let stepCosts=null, revLegalNeighbors=null, revLowerCosts=null;
function gridCosts(){
  if(stepCosts)return stepCosts;
  if(review04Frame?.local.stepCosts)return review04Frame.local.stepCosts;
  const calculated=new Float64Array(POSES);
  const revNext=new Int32Array(POSES).fill(-1);
  const revCost=new Float64Array(POSES);
  for(let id=0;id<COUNT;id++){
    if(review04Frame)review04Check(false,true);
    const base4=id*4;
    for(let dir=0;dir<4;dir++){
      const adjacent=neighbors[base4+dir];
      if(adjacent>=0){
        const w=STEP/terrainSpeed(interpolate(xy(id),xy(adjacent),.5),DIRECTIONS[dir]);
        calculated[base4+dir]=w;
        if(legalNeighbors[base4+dir]===adjacent){
          const rIdx=adjacent*4+dir;
          revNext[rIdx]=id;
          // Floor-quantize to 2^-15 so sums <= 512 are bit-exact in Float32Array
          // while remaining <= exact edge weight w (strictly admissible & consistent).
          revCost[rIdx]=Math.floor(w*32768)/32768;
        }
      }
    }
  }
  if(review04Frame){
    review04Frame.local.stepCosts=calculated;
    review04Frame.local.revLegalNeighbors=revNext;
    review04Frame.local.revLowerCosts=revCost;
  }else{
    stepCosts=calculated;
    revLegalNeighbors=revNext;
    revLowerCosts=revCost;
  }
  return calculated;
}
function mask(type){
  if(masks.has(type))return masks.get(type);
  const out=review04Frame?.masks??masks;
  if(out.has(type))return out.get(type);
  const cached=new Uint8Array(COUNT), r=radius(type);
  for(let i=0;i<COUNT;i++){if(review04Frame)review04Check(false,true);cached[i]=Number(boxesClear([footprint(type,xy(i),"east",r)]));}
  out.set(type,cached);return cached;
}
function available(type,extra){
  const base=mask(type), blocked=new Set(), r=radius(type);
  for(const b of extra){
    for(let x=Math.max(0,Math.ceil((b[0]-r-ORIGIN_X)/STEP));x<=Math.min(COLS-1,Math.floor((b[2]+r-ORIGIN_X)/STEP));x++)
      for(let y=Math.max(0,Math.ceil((b[1]-r-ORIGIN_Y)/STEP));y<=Math.min(ROWS-1,Math.floor((b[3]+r-ORIGIN_Y)/STEP));y++){
        if(review04Frame)review04Check();
        const cell=x+y*COLS;
        if(base[cell])blocked.add(cell);
      }
  }
  return {base,blocked};
}
function anchors(point,type,base,extra,directionMode,blocked=null){
  const x0=Math.round((point[0]-ORIGIN_X)/STEP), y0=Math.round((point[1]-ORIGIN_Y)/STEP), r=radius(type);
  const found=[];
  for(let x=Math.max(0,x0-2);x<=Math.min(COLS-1,x0+2);x++){
    for(let y=Math.max(0,y0-2);y<=Math.min(ROWS-1,y0+2);y++){
      const id=x+y*COLS, to=xy(id);
      if(!base[id]||(blocked&&blocked.has(id)))continue;
      const bends=[[to[0],point[1]]];
      if(to[0]!==point[0]&&to[1]!==point[1])bends.push([point[0],to[1]]);
      for(const mid of bends){
        const path=[point,mid,to].filter((p,i,a)=>!i||!same(p,a[i-1]));
        const travel=directionMode==="in"?path.slice().reverse():path;
        if(directionMode&&!travel.slice(1).every((to,i)=>D.movementAllowed(travel[i],to)))continue;
        const swept=path.slice(1).map((p,i)=>union(footprint(type,p,"east",r),footprint(type,path[i],"east",r)));
        if(boxesClear(swept,extra))found.push({id,path});
      }
    }
  }
  return found;
}
// Diagnostic only: prove static inbound connectivity on the planner's exact
// directed inflated grid. Never returns a route or changes live occupancy.
function proveStaticInbound(type,from,to,deadlineMs){
  if(!Number.isFinite(deadlineMs)||budgetNow()>=deadlineMs||!masks.has(type)||same(from,to))return false;
  const allowed=masks.get(type), starts=anchors(from,type,allowed,[],"out"),
    terminals=new Set(anchors(to,type,allowed,[],"in").map(a=>a.id));
  if(!starts.length||!terminals.size||budgetNow()>=deadlineMs)return false;
  const queue=[], seen=new Set();
  for(const {id} of starts){
    if(!seen.has(id)){seen.add(id);queue.push(id);}
  }
  const limit=4096;
  for(let i=0;i<queue.length&&i<limit;i++){
    budgetTick(1);
    if(i%32===0&&budgetNow()>=deadlineMs)return false;
    const cell=queue[i];
    if(terminals.has(cell))return budgetNow()<deadlineMs;
    for(let dir=0;dir<4;dir++){
      const next=legalNeighbors[cell*4+dir];
      if(next>=0&&allowed[next]&&!seen.has(next)){seen.add(next);queue.push(next);}
    }
  }
  return false;
}
const lfDist=new Float64Array(COUNT);
let lfHeapCap=8192, lfHeapCost=new Float64Array(lfHeapCap), lfHeapCell=new Int32Array(lfHeapCap);
function lowerField(type,target,forward=false){
  const key=(forward?"from:":"")+[type,...target].join(":");
  const baseFields=activeCaches()?.lowerFields??lowerFields;
  if(baseFields.has(key)){
    const hit=baseFields.get(key);
    if(!review04Frame){baseFields.delete(key);baseFields.set(key,hit);}
    return hit;
  }
  const out=review04Frame?.lowerFields??baseFields;
  if(out.has(key))return out.get(key);
  const base=mask(type);
  const costs=gridCosts();
  const revNext=review04Frame?.local.revLegalNeighbors??revLegalNeighbors;
  const revCost=review04Frame?.local.revLowerCosts??revLowerCosts;
  lfDist.fill(Infinity);
  let heapSize=0;
  const push=(cost,cell)=>{
    if(heapSize===lfHeapCap){
      lfHeapCap<<=1;
      const nc=new Float64Array(lfHeapCap);nc.set(lfHeapCost);lfHeapCost=nc;
      const ni=new Int32Array(lfHeapCap);ni.set(lfHeapCell);lfHeapCell=ni;
    }
    let i=heapSize++;
    while(i>0){
      const p=(i-1)>>1;
      if(lfHeapCost[p]<=cost)break;
      lfHeapCost[i]=lfHeapCost[p];lfHeapCell[i]=lfHeapCell[p];
      i=p;
    }
    lfHeapCost[i]=cost;lfHeapCell[i]=cell;
  };
  // Preserve staticRouteDistance's endpoint convention: origin anchor
  // connectors carry Manhattan cost, terminal connectors are a lower bound.
  for(const {id,path} of anchors(target,type,base,[],forward?"out":"in")){
    const initial=forward?manhattan(target,path.at(-1)):0;
    if(lfDist[id]<=initial)continue;
    lfDist[id]=initial;
    push(initial,id);
  }
  // Both traversals use the same directed graph and quantized edge cost.
  while(heapSize>0){
    if(review04Frame)review04Check();
    const d=lfHeapCost[0], cell=lfHeapCell[0];
    const lastCost=lfHeapCost[--heapSize], lastCell=lfHeapCell[heapSize];
    if(heapSize>0){
      let i=0;
      while(true){
        let child=(i<<1)+1;
        if(child>=heapSize)break;
        if(child+1<heapSize&&lfHeapCost[child+1]<lfHeapCost[child])child++;
        if(lastCost<=lfHeapCost[child])break;
        lfHeapCost[i]=lfHeapCost[child];lfHeapCell[i]=lfHeapCell[child];
        i=child;
      }
      lfHeapCost[i]=lastCost;lfHeapCell[i]=lastCell;
    }
    if(d!==lfDist[cell])continue;
    const base4=cell<<2;
    for(let dir=0;dir<4;dir++){
      const prev=(forward?legalNeighbors:revNext)[base4+dir];
      if(prev>=0&&base[prev]){
        const nd=d+(forward?Math.floor(costs[base4+dir]*32768)/32768:revCost[base4+dir]);
        if(nd<lfDist[prev]){
          lfDist[prev]=nd;
          push(nd,prev);
        }
      }
    }
  }
  const field=forward?lfDist.slice():new Float32Array(lfDist);
  if(out.size>=MAX_LOWER_FIELDS)out.delete(out.keys().next().value);
  out.set(key,field);
  return field;
}
function startLow(startEdges,field){
  let low=Infinity;
  for(const pose of startEdges.keys()){
    const value=field[pose>>2];
    if(value<low)low=value;
  }
  return low;
}
// Static directed weighted grid distance (unit-speed travel time) for ranking
// intermediate parking poses. Executable paths still include turns and live reservations.
function staticRouteDistance(type,from,to){
  if(same(from,to))return 0;
  const field=lowerField(type,to);
  let best=Infinity;
  for(const {id,path} of anchors(from,type,mask(type),[],"out")){
    const value=field[id];
    if(!Number.isFinite(value))continue;
    const length=value+manhattan(from,path.at(-1));
    if(length<best)best=length;
  }
  return best;
}
// One forward search serves every possible parking destination.
function staticRouteFrom(type,from){
  const base=mask(type),field=lowerField(type,from,true);
  return to=>{
    if(same(from,to))return 0;
    let best=Infinity;
    for(const {id} of anchors(to,type,base,[],"in"))best=Math.min(best,field[id]);
    return best;
  };
}
function portApproach(port){
  if(port.approach)return port.approach;
  const heading={N:"north",E:"east",S:"south",W:"west"}[port.edge];
  return port.at.map((coordinate,axis)=>coordinate-1.62*V[heading][axis]);
}
function simplify(points){
  const unique=points.filter((p,i)=>!i||!same(p,points[i-1]));
  return unique.filter((p,i)=>i===0||i===unique.length-1||direction(unique[i-1],p)!==direction(p,unique[i+1]));
}
function connector(path,startingHeading,speed,turn90S,goalHeading=-1){
  let heading=startingHeading, seconds=0;
  for(let i=1;i<path.length;i++){
    const from=path[i-1], to=path[i], dir=direction(from,to), nextHeading=DIRECTIONS.indexOf(dir);
    if(heading>=0)seconds+=turnCount(heading,nextHeading)*turn90S;
    const span=distance(from,to), steps=Math.ceil(span/.55);
    for(let j=0;j<steps;j++)seconds+=(span/steps)/(speed*terrainSpeed(interpolate(from,to,(j+.5)/steps),dir));
    heading=nextHeading;
  }
  if(goalHeading>=0&&heading>=0)seconds+=turnCount(heading,goalHeading)*turn90S;
  return {path,heading,cost:Math.ceil(seconds*MICROS)};
}
function keepBest(edges,pose,edge){
  if(!edges.has(pose)||edge.cost<edges.get(pose).cost)edges.set(pose,edge);
}

// The virtual start connects the continuous vehicle position to legal grid poses.
// Destination connectors are edges from the grid poses to a fixed virtual goal.
class DStarLite{
  constructor(from,heading,speed,turn90S,base,blocked,goalEdges,startEdges,field,seedDijkstra,retired){
    this.from=from;
    this.fromX=from[0];
    this.fromY=from[1];
    this.heading=heading;
    this.speedScale=MICROS/speed;
    this.turnScale=MICROS*turn90S;
    this.lowerScale=MICROS/(speed*freeFlowFactor);
    this.field=field;
    this.low=startLow(startEdges,field);
    this.km=0;
    this.base=base;
    this.allowed=retired?.allowed?(retired.allowed.set(base),retired.allowed):base.slice();
    for(const cell of blocked)this.allowed[cell]=0;
    this.blocked=blocked;
    this.goalEdges=goalEdges;
    this.startEdges=startEdges;
    this.g=(retired?.g??new Uint32Array(POSES+1)).fill(INF_U32);
    this.rhs=(retired?.rhs??new Uint32Array(POSES+1)).fill(INF_U32);
    if(retired?.open){retired.open.clear();this.open=retired.open;}
    else this.open=new DStarHeap(4096);
    this.tickets=retired?retired.tickets.fill(0):new Uint32Array(POSES+1);
    this.serial=0;
    this.lastMoveTicket=0;
    this.weights=gridCosts();
    if(seedDijkstra)this.seed();
    else for(const pose of goalEdges.keys())this.update(pose);
  }
  edgeCost(cell,heading,dir){
    const turns=heading===dir?0:(heading^dir)===2?2:1;
    return Math.ceil(this.weights[cell*4+dir]*this.speedScale+turns*this.turnScale);
  }
  previousCell(pose){
    const cell=pose>>2, arrivalHeading=pose&3;
    const previous=neighbors[cell*4+((arrivalHeading+2)&3)];
    return previous>=0&&legalNeighbors[previous*4+arrivalHeading]===cell&&
      this.allowed[previous]&&this.allowed[cell]?previous:-1;
  }
  seed(){
    let cap=8192, size=0;
    let hCost=new Uint32Array(cap), hPose=new Uint32Array(cap);
    const push=(cost,pose)=>{
      if(size===cap){
        cap<<=1;
        const nc=new Uint32Array(cap);nc.set(hCost);hCost=nc;
        const np=new Uint32Array(cap);np.set(hPose);hPose=np;
      }
      let i=size++;
      while(i>0){
        const p=(i-1)>>1;
        if(hCost[p]<=cost)break;
        hCost[i]=hCost[p];hPose[i]=hPose[p];
        i=p;
      }
      hCost[i]=cost;hPose[i]=pose;
    };
    for(const [pose,edge] of this.goalEdges){
      if(edge.cost<this.g[pose]){
        this.g[pose]=edge.cost;
        push(edge.cost,pose);
      }
    }
    // Reverse exploration uses the cost of the original predecessor-to-pose edge.
    while(size>0){
      if(review04Frame)review04Check();
      const cost=hCost[0], pose=hPose[0];
      const lc=hCost[--size], lp=hPose[size];
      if(size>0){
        let i=0;
        while(true){
          let c=(i<<1)+1;
          if(c>=size)break;
          if(c+1<size&&hCost[c+1]<hCost[c])c++;
          if(lc<=hCost[c])break;
          hCost[i]=hCost[c];hPose[i]=hPose[c];
          i=c;
        }
        hCost[i]=lc;hPose[i]=lp;
      }
      budgetTick(1);
      if(cost===INF_U32||cost!==this.g[pose])continue;
      const cell=this.previousCell(pose);
      if(cell<0)continue;
      const dir=pose&3, base4=cell<<2;
      for(let heading=0;heading<4;heading++){
        const previous=base4+heading, candidate=cost+this.edgeCost(cell,heading,dir);
        if(candidate<this.g[previous]){
          this.g[previous]=candidate;
          push(candidate,previous);
        }
      }
    }
    this.rhs.set(this.g);
  }
  computeH(pose){
    if(pose===VIRTUAL_START)return 0;
    const cell=pose>>2, targetDistance=this.field[cell];
    // Directed triangle inequality: d_dir(start -> u) >= max(0, d_dir(start) - d_dir(u)).
    // revLowerCosts is 2^-15 floor-quantized, so Float32 values are exact and consistent.
    const directed=this.low!==Infinity&&targetDistance<this.low?(this.low-targetDistance)*this.speedScale:0;
    const dx=this.fromX-cellX[cell], dy=this.fromY-cellY[cell];
    const manh=((dx<0?-dx:dx)+(dy<0?-dy:dy))*this.lowerScale;
    const headCost=this.heading>=0?turnCount(this.heading,pose&3)*this.turnScale:0;
    return Math.floor((directed>manh?directed:manh)+headCost);
  }
  push(pose){
    const gp=this.g[pose], rp=this.rhs[pose], best=gp<rp?gp:rp;
    const k0=best===INF_U32?Infinity:best+this.computeH(pose)+this.km;
    const ticket=++this.serial;
    this.tickets[pose]=ticket;
    this.open.push(k0,best,pose,ticket);
  }
  update(pose){
    let best=INF_U32;
    if(pose===VIRTUAL_START){
      for(const [at,edge] of this.startEdges){
        const gv=this.g[at];
        if(gv!==INF_U32){
          const c=edge.cost+gv;
          if(c<best)best=c;
        }
      }
    }else{
      const cell=pose>>2, heading=pose&3;
      if(this.allowed[cell]){
        const gc=this.goalEdges.get(pose)?.cost;
        if(gc!==undefined&&gc<best)best=gc;
        const base4=cell<<2;
        for(let dir=0;dir<4;dir++){
          const next=legalNeighbors[base4+dir];
          if(next>=0&&this.allowed[next]){
            const gv=this.g[(next<<2)+dir];
            if(gv!==INF_U32){
              const cost=this.edgeCost(cell,heading,dir)+gv;
              if(cost<best)best=cost;
            }
          }
        }
      }
    }
    this.updateRhs(pose,best);
  }
  updateRhs(pose,best){
    const old=this.rhs[pose];
    this.rhs[pose]=best;
    if(old===best&&this.tickets[pose])return;
    if(this.g[pose]!==best)this.push(pose);
    else this.tickets[pose]=0;
  }
  moveStart(from,heading,blocked,goalEdges,startEdges){
    const low=startLow(startEdges,this.field);
    const dirShift=this.low!==Infinity&&low<this.low?(this.low-low)*this.speedScale:0;
    const manShift=manhattan(from,this.from)*this.lowerScale;
    const headShift=this.heading===heading?0:this.heading>=0&&heading>=0?turnCount(this.heading,heading):2;
    const rawShift=(dirShift>manShift?dirShift:manShift)+headShift*this.turnScale;
    if(rawShift>0)this.km+=Math.ceil(rawShift)+1;
    this.from=from;
    this.fromX=from[0];
    this.fromY=from[1];
    this.heading=heading;
    this.low=low;
    this.lastMoveTicket=this.serial;
    const changed=new Set();
    for(const cell of this.blocked){
      if(!blocked.has(cell)){
        this.allowed[cell]=this.base[cell];
        changed.add(cell);
      }
    }
    for(const cell of blocked){
      if(!this.blocked.has(cell)){
        this.allowed[cell]=0;
        changed.add(cell);
      }
    }
    const affected=new Set(changed);
    for(const cell of changed){
      const base4=cell<<2;
      for(let dir=0;dir<4;dir++){
        const neighbor=neighbors[base4+dir];
        if(neighbor>=0)affected.add(neighbor);
      }
    }
    const oldGoalEdges=this.goalEdges;
    this.goalEdges=goalEdges;
    this.startEdges=startEdges;
    this.blocked=blocked;
    for(const cell of affected){if(review04Frame)review04Check();const base4=cell<<2;for(let h=0;h<4;h++)this.update(base4+h);}
    for(const [pose,edge] of oldGoalEdges)if(edge.cost!==goalEdges.get(pose)?.cost)this.update(pose);
    for(const [pose,edge] of goalEdges)if(edge.cost!==oldGoalEdges.get(pose)?.cost)this.update(pose);
    this.update(VIRTUAL_START);
  }
  repair(){
    const open=this.open, tickets=this.tickets;
    while(true){
      if(review04Frame)review04Check();
      while(open.size>0&&tickets[open.pose[0]]!==open.ticket[0]){
        if(review04Frame)review04Check();
        open.popDrop();
      }
      const hasTop=open.size>0;
      const topK0=hasTop?open.k0[0]:Infinity;
      const topK1=hasTop?open.k1[0]:INF_U32;
      const gv=this.g[VIRTUAL_START], rv=this.rhs[VIRTUAL_START];
      // A grid pose may attach to the virtual start at zero cost. Repair
      // ties before extracting a path through that pose.
      if(gv===rv){
        if(!hasTop)break;
        if(gv!==INF_U32){
          const sk0=gv+this.km;
          if(sk0<topK0||(sk0===topK0&&gv<topK1))break;
        }
      }
      if(!hasTop)throw new Error("Inconsistent D* Lite queue");
      const pose=open.pose[0], topTicket=open.ticket[0];
      open.popDrop();
      budgetTick(1);
      tickets[pose]=0;
      // Fresh queue entries already use the updated start and heuristic.
      if(topTicket<=this.lastMoveTicket){
        const gp=this.g[pose], rp=this.rhs[pose], best=gp<rp?gp:rp;
        const k0=best===INF_U32?Infinity:best+this.computeH(pose)+this.km;
        if(topK0<k0||(topK0===k0&&topK1<best)){
          const ticket=++this.serial;
          tickets[pose]=ticket;
          open.push(k0,best,pose,ticket);
          continue;
        }
      }
      const decreased=this.g[pose]>this.rhs[pose];
      if(decreased){
        this.g[pose]=this.rhs[pose];
      }else{
        this.g[pose]=INF_U32;
        this.update(pose);
      }
      if(pose===VIRTUAL_START)continue;
      const previous=this.previousCell(pose);
      if(previous>=0){
        const first=previous<<2, dir=pose&3, gp=this.g[pose];
        for(let heading=0;heading<4;heading++){
          const predecessor=first+heading;
          if(decreased){
            // Only this successor improved, so the other successor costs need no recomputation.
            const candidate=this.edgeCost(previous,heading,dir)+gp;
            const best=this.rhs[predecessor];
            this.updateRhs(predecessor,candidate<best?candidate:best);
          }else this.update(predecessor);
        }
      }
      if(this.startEdges.has(pose))this.update(VIRTUAL_START);
    }
    if(open.size>POSES){
      const n=open.size, hk0=open.k0, hk1=open.k1, hp=open.pose, ht=open.ticket;
      let keep=0;
      for(let i=0;i<n;i++){
        if(review04Frame)review04Check();
        if(tickets[hp[i]]===ht[i]){
          if(keep!==i){hk0[keep]=hk0[i];hk1[keep]=hk1[i];hp[keep]=hp[i];ht[keep]=ht[i];}
          keep++;
        }
      }
      open.size=keep;
      for(let start=(keep>>1)-1;start>=0;start--){
        let i=start;
        const sk0=hk0[i], sk1=hk1[i], sp=hp[i], st=ht[i];
        while(true){
          let c=(i<<1)+1;
          if(c>=keep)break;
          const r=c+1;
          if(r<keep&&(hk0[r]<hk0[c]||(hk0[r]===hk0[c]&&hk1[r]<hk1[c])))c=r;
          if(sk0<hk0[c]||(sk0===hk0[c]&&sk1<=hk1[c]))break;
          hk0[i]=hk0[c];hk1[i]=hk1[c];hp[i]=hp[c];ht[i]=ht[c];
          i=c;
        }
        hk0[i]=sk0;hk1[i]=sk1;hp[i]=sp;ht[i]=st;
      }
    }
  }
  route(){
    let remaining=this.g[VIRTUAL_START];
    if(remaining===INF_U32)return null;
    let pose=-1, start;
    for(const [at,edge] of this.startEdges){
      const gv=this.g[at];
      if(gv!==INF_U32&&edge.cost+gv===remaining){pose=at;start=edge;break}
    }
    if(!start)throw new Error("Missing D* Lite start edge");
    const path=start.path.slice();
    remaining=this.g[pose];
    while(true){
      if(review04Frame)review04Check();
      const terminal=this.goalEdges.get(pose);
      if(terminal?.cost===remaining)return simplify([...path,...terminal.path]);
      const cell=pose>>2, heading=pose&3;
      let nextPose=-1;
      for(let dir=0;dir<4;dir++){
        const next=legalNeighbors[cell*4+dir];
        if(next<0||!this.allowed[next])continue;
        const target=next*4+dir, gv=this.g[target];
        if(gv!==INF_U32&&this.edgeCost(cell,heading,dir)+gv===remaining){
          nextPose=target;
          break;
        }
      }
      if(nextPose<0||this.g[nextPose]>=remaining)throw new Error("Invalid D* Lite path reconstruction");
      pose=nextPose;
      path.push(xy(pose>>2));
      remaining=this.g[pose];
    }
  }
}
const spatialContexts=new Map(), MAX_SPATIAL_CONTEXTS=64;
function findPath(from,to,type,extra=[],variant="dstar_lite",options={},reportContext){
  if(review04Frame)review04Check(true);
  budgetTick(10);
  const contexts=review04Frame?.spatialContexts??activeCaches()?.spatialContexts??spatialContexts;
  if(variant!=="dstar_lite"&&variant!=="dijkstra_dstar")throw new RangeError("Unknown spatial planner: "+variant);
  if(same(from,to))return [from];
  const profile=D.transportProfiles[type], tow=D.towProfiles[type];
  const speed=options.speed??(profile?D.movementSpeed(type,[]):tow.uncoupledMps);
  const turn90S=options.turn90S??(profile?.turn90S??tow.uncoupledTurn90S);
  if(!Number.isFinite(speed)||speed<=0||!Number.isFinite(turn90S)||turn90S<0)throw new RangeError("Invalid spatial motion costs");
  const heading=DIRECTIONS.indexOf(options.heading), goalHeading=DIRECTIONS.indexOf(options.goalHeading);
  const {base,blocked}=available(type,extra);
  const starts=anchors(from,type,base,extra,"out",blocked), goals=anchors(to,type,base,extra,"in",blocked);
  if(!starts.length||!goals.length)return null;
  const startEdges=new Map(), goalEdges=new Map();
  for(const {id,path} of starts){
    const edge=connector(path,heading,speed,turn90S);
    if(edge.heading>=0)keepBest(startEdges,id*4+edge.heading,edge);
    else for(let dir=0;dir<4;dir++)keepBest(startEdges,id*4+dir,edge);
  }
  for(const {id,path} of goals){
    const reverse=path.slice().reverse();
    for(let dir=0;dir<4;dir++)keepBest(goalEdges,id*4+dir,connector(reverse,dir,speed,turn90S,goalHeading));
  }
  const field=lowerField(type,to);
  if(startLow(startEdges,field)===Infinity)return null;
  const contextKey=[type,...to,speed,turn90S,goalHeading,variant].join(":");
  const contextCache=review04Frame?contexts:(options.contextCache??contexts);
  let context=contextCache.get(contextKey);
  reportContext?.(context?"findPathRepair":"findPathCold");
  if(context)contextCache.delete(contextKey);
  else{
    let retired;
    if(contextCache.size>=MAX_SPATIAL_CONTEXTS){
      const oldest=contextCache.keys().next().value;
      retired=contextCache.get(oldest);
      contextCache.delete(oldest);
    }
    context=new DStarLite(from,heading,speed,turn90S,base,blocked,goalEdges,startEdges,field,variant==="dijkstra_dstar",retired);
  }
  contextCache.set(contextKey,context);
  context.moveStart(from,heading,blocked,goalEdges,startEdges);
  context.repair();
  return context.route();
}
function keys(box){
  const result=[];
  for(let x=Math.floor(box[0]);x<=Math.floor(box[2]-EPS);x++)
    for(let y=Math.floor(box[1]);y<=Math.floor(box[3]-EPS);y++)result.push(x+":"+y);
  return result;
}
const SEEN_STAMP=Symbol("seenStamp");
const bucketMeta=new WeakMap();
let seenStamp=0;
function compareRecordT0(a,b){return a.t0-b.t0}
function lowerBoundT0(list,target){
  let lo=0, hi=list.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(list[mid].t0<target)lo=mid+1;
    else hi=mid;
  }
  return lo;
}
function upperBoundT0(list,target){
  let lo=0, hi=list.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(list[mid].t0<=target)lo=mid+1;
    else hi=mid;
  }
  return lo;
}
function lowerBoundMaxT1(maxT1,target,hi){
  let lo=0, r=hi;
  while(lo<r){
    const mid=(lo+r)>>>1;
    if(maxT1[mid]<=target)lo=mid+1;
    else r=mid;
  }
  return lo;
}
function buildMaxT1(list){
  const n=list.length, maxT1=new Array(n);
  let runningMax=-Infinity;
  for(let i=0;i<n;i++){
    const t1=list[i].t1;
    if(t1>runningMax)runningMax=t1;
    maxT1[i]=runningMax;
  }
  return maxT1;
}
function ensureIndex(list){
  let maxT1=bucketMeta.get(list);
  if(maxT1&&maxT1.length===list.length)return maxT1;
  let sorted=true;
  for(let i=1;i<list.length;i++){
    if(list[i].t0<list[i-1].t0){sorted=false;break;}
  }
  if(!sorted)list.sort(compareRecordT0);
  maxT1=buildMaxT1(list);
  bucketMeta.set(list,maxT1);
  return maxT1;
}
function insertSorted(list,record){
  const n=list.length;
  if(n===0){
    list.push(record);
    bucketMeta.set(list,[record.t1]);
    return;
  }
  const maxT1=ensureIndex(list);
  const t0=record.t0, t1=record.t1;
  if(list[n-1].t0<=t0){
    list.push(record);
    const prevMax=maxT1[n-1];
    maxT1.push(t1>prevMax?t1:prevMax);
    return;
  }
  const idx=upperBoundT0(list,t0);
  list.splice(idx,0,record);
  let runningMax=idx>0?maxT1[idx-1]:-Infinity;
  if(t1>runningMax)runningMax=t1;
  maxT1.splice(idx,0,runningMax);
  for(let i=idx+1;i<maxT1.length;i++){
    if(runningMax>maxT1[i])maxT1[i]=runningMax;
    else break;
  }
}
function compareForbiddenStarts(a,b){return a[0]-b[0]||b[1]-a[1]}
function forbiddenStarts(cells,entries,earliest,last,owner,ignore){
  const forbidden=[];
  const ignoreLen=ignore.length;
  const ignoreOne=ignoreLen===1?ignore[0]:null;
  const ignoreSet=ignoreLen>1?new Set(ignore):null;
  let seenFallback=null;
  for(let ei=0;ei<entries.length;ei++){
    const entry=entries[ei];
    const entryKeys=entry.keys;
    const dedupe=entryKeys.length>1;
    let stamp=0;
    if(dedupe)stamp=++seenStamp;
    const qStart=earliest+entry.t0;
    const qEnd=last+entry.t1;
    const qEndFinite=qEnd!==Infinity&&qEnd===qEnd;
    for(let ki=0;ki<entryKeys.length;ki++){
      const records=cells.get(entryKeys[ki]);
      if(!records||!records.length)continue;
      const maxT1=ensureIndex(records);
      const hi=qEndFinite?lowerBoundT0(records,qEnd):records.length;
      if(hi===0)continue;
      const lo=lowerBoundMaxT1(maxT1,qStart,hi);
      for(let i=lo;i<hi;i++){
        if(review04Frame)review04Check();
        const booked=records[i];
        if(booked.owner===owner)continue;
        if(ignoreLen&&(ignoreSet?ignoreSet.has(booked.owner):booked.owner===ignoreOne))continue;
        // Offsetting the candidate trip by a start time inside this interval causes a conflict.
        const from=booked.t0-entry.t1+EPS, to=booked.t1-entry.t0-EPS;
        if(from>=last||to<=earliest)continue;
        if(dedupe){
          if(booked[SEEN_STAMP]===stamp)continue;
          if(seenFallback&&seenFallback.get(booked)===stamp)continue;
          try{booked[SEEN_STAMP]=stamp;}
          catch{(seenFallback??=new Map()).set(booked,stamp);}
        }
        if(entry.box&&booked.box&&!intersects(entry.box,booked.box))continue;
        if(from<earliest&&to>last)return null;
        forbidden.push([from,to]);
      }
    }
  }
  return forbidden;
}
function earliestUnblocked(forbidden,earliest,last){
  forbidden.sort(compareForbiddenStarts);
  let start=earliest;
  for(const [from,to] of forbidden){
    if(review04Frame)review04Check();
    if(from>=start)break;
    if(to>start){
      start=to+EPS+.025;
      if(start>last)return null;
    }
  }
  return start;
}
const PARKED=Symbol("parking index");
class Reservations{
  constructor(){this.cells=new Map();this.revision=0;this._draft=null}
  // A quote can outlive its input. Observe identities and field values without
  // copying buckets or building a queryable second calendar. The identity
  // ordinals are local to this check. No row can be read back through them.
  witness(within){
    const cells=this.cells,revision=this.revision,ids=new WeakMap();
    const sequence=[],checks=[];
    const sameValues=(a,b)=>a.length===b.length&&a.every((n,i)=>n===b[i]);
    for(const [key,list] of cells){
      if(!within())return null;
      ids.set(list,key);
      sequence.push(list.length);
      for(const r of list){
        if(!ids.has(r)){
          const {owner,t0,t1,keys,box}=r;
          const names=keys.slice(),bounds=box?.slice();
          ids.set(r,checks.length);
          checks.push(()=>r.owner===owner&&r.t0===t0&&r.t1===t1&&
            r.keys===keys&&sameValues(keys,names)&&r.box===box&&(!box||sameValues(box,bounds)));
        }
        sequence.push(ids.get(r));
      }
    }
    return (fits=within)=>{
      if(this.cells!==cells||this.revision!==revision)return false;
      let i=0;
      for(const [key,list] of cells){
        if(!fits()||ids.get(list)!==key||list.length!==sequence[i++])return false;
        for(const r of list)if(ids.get(r)!==sequence[i++])return false;
      }
      if(i!==sequence.length)return false;
      for(const check of checks)if(!fits()||!check())return false;
      return fits();
    };
  }
  // Synchronous trial against the sole calendar. Undo records are edits (no
  // copied buckets and no second queryable occupancy index). Never await
  // inside a draft. A rejected/stale publication cannot replace other rows.
  beginDraft(){
    if(this._draft)throw new Error("nested reservation draft");
    const base=this.revision, edits={undo:[],redo:[],emptied:new Set()};
    this._draft=edits;
    let state="open";
    const rollback=()=>{
      if(state!=="open")return;
      for(let i=edits.undo.length-1;i>=0;i--)edits.undo[i]();
      this._draft=null;
      this.revision=base;
      edits.undo.length=0;
      state="staged";
    };
    const publish=(guard=()=>true)=>{
      if(state!=="staged")return false;
      state="spent";
      if(this.revision!==base||this._draft)return false;
      const replay=this.beginDraft();
      let accepted=false;
      try{
        for(const apply of edits.redo)apply();
        const revision=this.revision;
        if(guard()!==true||this.revision!==revision)return false;
        for(const key of this._draft.emptied)if(!this.cells.get(key)?.length)this.cells.delete(key);
        this._draft=null;
        accepted=true;
        return true;
      }finally{if(!accepted)replay.rollback();}
    };
    return {rollback,publish};
  }
  _place(record){
    const put=key=>{
      let list=this.cells.get(key);
      const fresh=!list;
      if(fresh){list=[];this.cells.set(key,list);}
      insertSorted(list,record);
      if(this._draft)this._draft.undo.push(()=>{
        list.splice(list.lastIndexOf(record),1);
        bucketMeta.delete(list);
        if(fresh)this.cells.delete(key);
      });
    };
    for(const key of record.keys)put(key);
    if(record.t1===Infinity&&record.box)put(PARKED);
    this.revision++;
    this._draft?.redo.push(()=>this._place(record));
    return record;
  }
  // Only shortening is valid. Invalidate the prefix maximum on touched
  // lists, including on undo (restoration can increase t1). Drop expired
  // parking immediately. The next query rebuilds a fresh binary index.
  endHolds(holds,until){
    if(!Number.isFinite(until))throw new RangeError("non-finite release");
    const changed=holds.filter(h=>h.t1>until);
    if(!changed.length)return;
    if(changed.some(h=>h.t0>until+EPS))throw new RangeError("release before arrival");
    const expired=new Set();
    for(const r of changed){
      const was=r.t1;
      if(was===Infinity&&r.box)expired.add(r);
      const set=t=>{
        r.t1=t;
        for(const k of r.keys){
          const bucket=this.cells.get(k);
          if(bucket)bucketMeta.delete(bucket);
        }
      };
      set(Math.max(until,r.t0));
      this._draft?.undo.push(()=>set(was));
    }
    if(expired.size)this._remove(PARKED,expired);
    this.revision++;
    this._draft?.redo.push(()=>this.endHolds(changed,until));
  }
  reset(){
    if(this._draft)throw new Error("reset during reservation draft");
    this.cells.clear();
    this.revision++;
  }
  blocks(boxes,resources,t0,t1){
    const tagged=boxes.map(box=>({box,keys:keys(box),t0,t1}));
    const narrow=narrowAreas.filter(r=>boxes.some(b=>intersects(r.box,b))).map(r=>r.id);
    for(const id of new Set([...resources,...narrow]))tagged.push({box:null,keys:["@"+id],t0,t1});
    return tagged;
  }
  add(entries,start,owner){
    return entries.map(e=>this._place({
      box:e.box,keys:e.keys,t0:start+e.t0,t1:start+e.t1,owner,[SEEN_STAMP]:0
    }));
  }
  parkedBoxes(at,excluded=[],includeFuture=false,omitFuture=null){
    const rows=(this.cells.get(PARKED)??[]).filter(r=>
      r.t1===Infinity&&(includeFuture||r.t0<=at+EPS)&&!excluded.includes(r.owner));
    // Candidate geometry may pass through one future spot *before* its
    // reservation. Neither active parking nor actual collision checks relax.
    const omit=omitFuture&&includeFuture&&at+EPS<omitFuture.t0&&
      !rows.some(r=>r.t0<=at+EPS&&intersects(r.box,omitFuture.box));
    return rows.filter(r=>!omit||r!==omitFuture).map(r=>r.box);
  }
  earliest(entries,earliest,owner,waitLimit=90,ignore=[]){
    budgetTick(2);
    const last=earliest+waitLimit;
    const forbidden=forbiddenStarts(this.cells,entries,earliest,last,owner,ignore);
    return forbidden&&earliestUnblocked(forbidden,earliest,last);
  }
  overlappingOwners(entries,start,owner,release=new Set()){
    budgetTick(1);
    const owners=new Set();
    const hasRelease=release.size!==0;
    for(let ei=0;ei<entries.length;ei++){
      const entry=entries[ei];
      const from=start+entry.t0, to=start+entry.t1;
      const toFinite=to!==Infinity&&to===to;
      const entryKeys=entry.keys;
      for(let ki=0;ki<entryKeys.length;ki++){
        const records=this.cells.get(entryKeys[ki]);
        if(!records||!records.length)continue;
        const maxT1=ensureIndex(records);
        const hi=toFinite?lowerBoundT0(records,to):records.length;
        if(hi===0)continue;
        const lo=lowerBoundMaxT1(maxT1,from,hi);
        for(let i=lo;i<hi;i++){
          if(review04Frame)review04Check();
          const record=records[i];
          if(record.owner===owner||(hasRelease&&release.has(record))||to<=record.t0+EPS||from>=record.t1-EPS)continue;
          if(entry.box&&record.box&&!intersects(entry.box,record.box))continue;
          owners.add(record.owner);
        }
      }
    }
    return owners;
  }
  prepareEarliest(entries,earliest,owner,waitLimit=90,ignore=[]){
    const last=earliest+waitLimit;
    const prefix=forbiddenStarts(this.cells,entries,earliest,last,owner,ignore);
    if(!prefix)return null;
    prefix.sort(compareForbiddenStarts);
    // An earlier interval already covers every departure blocked by a contained interval.
    let count=0, latestEnd=-Infinity;
    for(const interval of prefix){
      if(interval[1]<=latestEnd)continue;
      latestEnd=interval[1];
      prefix[count++]=interval;
    }
    prefix.length=count;
    // Reuse candidate offsets during this search, before any reservation changes.
    return additions=>{
      const suffix=forbiddenStarts(this.cells,additions,earliest,last,owner,ignore);
      if(!suffix)return null;
      if(!prefix.length)return earliestUnblocked(suffix,earliest,last);
      suffix.sort(compareForbiddenStarts);
      // Prefix is sorted and immutable for this prepared query. Consume only
      // the blocked prefix of the union; do not copy or re-sort both lists.
      let start=earliest,a=0,b=0;
      while(a<prefix.length||b<suffix.length){
        if(review04Frame)review04Check();
        const usePrefix=b===suffix.length||(a<prefix.length&&compareForbiddenStarts(prefix[a],suffix[b])<=0);
        const [from,to]=usePrefix?prefix[a++]:suffix[b++];
        if(from>=start)break;
        if(to>start){
          start=to+EPS+.025;
          if(start>last)return null;
        }
      }
      return start;
    };
  }
  cleanup(time){
    if(this._draft)throw new Error("cleanup during reservation draft");
    this.revision++;
    for(const [key,records] of this.cells){
      const keep=[];
      const isParked=key===PARKED;
      let prevT0=-Infinity, sorted=true;
      for(let i=0;i<records.length;i++){
        const r=records[i];
        if(isParked?r.t1===Infinity:r.t1>time+EPS){
          if(r.t0<prevT0)sorted=false;
          prevT0=r.t0;
          keep.push(r);
        }
      }
      if(keep.length){
        if(!sorted)keep.sort(compareRecordT0);
        this.cells.set(key,keep);
        bucketMeta.set(keep,buildMaxT1(keep));
      }else this.cells.delete(key);
    }
  }
  _remove(key,recordSet){
    const list=this.cells.get(key);
    if(!list)return 0;
    const removed=this._draft?[]:null;
    let write=0;
    for(let i=0;i<list.length;i++){
      if(!recordSet.has(list[i]))list[write++]=list[i];
      else removed?.push([i,list[i]]);
    }
    const count=list.length-write;
    if(!count)return 0;
    list.length=write;
    bucketMeta.delete(list);
    if(this._draft){
      if(!write)this._draft.emptied.add(key);
      this._draft.undo.push(()=>{
        for(const [i,row] of removed)list.splice(i,0,row);
        bucketMeta.delete(list);
      });
    }else if(!write)this.cells.delete(key);
    return count;
  }
  removeRecords(recordSet){
    if(!recordSet?.size)return 0;
    const touched=new Set();
    for(const r of recordSet){
      for(const k of r.keys)touched.add(k);
      if(r.box)touched.add(PARKED);
    }
    let removed=0;
    for(const key of touched)removed+=this._remove(key,recordSet);
    if(removed){
      this.revision++;
      if(this._draft){
        const copy=new Set(recordSet);
        this._draft.redo.push(()=>this.removeRecords(copy));
      }
    }
    return removed;
  }
  trimTail(records,cutoffT){
    if(!records||!records.length)return 0;
    const remove=new Set();
    for(let i=0;i<records.length;i++){
      const r=records[i];
      if(r.t0>=cutoffT-EPS)remove.add(r);
      else if(r.t1>cutoffT)this.endHolds([r],cutoffT);
    }
    if(remove.size)this.removeRecords(remove);
    return remove.size;
  }
}
class Trip{
  constructor(type,at,heading){
    this.type=type;this.point=at;this.heading=heading;this.seconds=0;this.events=[];this.valid=true;
  }
  add(to,heading,dt,state,boxes,resources=[],done=null,car=null){
    if(!boxesClear(boxes)||!D.movementAllowed(this.point,to)||
      (car&&!car.turn&&!D.movementAllowed(car.from,car.to)))this.valid=false;
    this.events.push({from:this.point,to,fromHeading:this.heading,heading,t0:this.seconds,t1:this.seconds+dt,state,boxes,resources,done,car});
    this.point=to;this.heading=heading;this.seconds+=dt;
  }
  turn(heading,state,seconds90){
    if(heading===this.heading)return;
    const diff=Math.abs(DIRECTIONS.indexOf(heading)-DIRECTIONS.indexOf(this.heading));
    this.add(this.point,heading,seconds90*Math.min(diff,4-diff),state,[footprint(this.type,this.point,heading,radius(this.type))]);
  }
  move(to,speed,state,{reverse=false,resources=[],consist=null}={}){
    const start=this.point, span=distance(start,to);
    if(span<EPS)return;
    const dir=direction(start,to), heading=reverse?this.heading:dir;
    const count=Math.ceil(span/.55);
    for(let i=1;i<=count;i++){
      if(review04Frame)review04Check();
      const next=interpolate(start,to,i/count), p=this.point;
      const boxes=[union(footprint(this.type,p,heading),footprint(this.type,next,heading))];
      let car=null;
      if(consist){
        const vec=V[heading], offset=consist.offset;
        const from=[p[0]-vec[0]*offset,p[1]-vec[1]*offset], to=[next[0]-vec[0]*offset,next[1]-vec[1]*offset];
        boxes.push(union(footprint(consist.type,from,heading),footprint(consist.type,to,heading)));
        boxes[0]=union(boxes[0],boxes[1]);
        car={from,to,id:consist.id};
      }
      this.add(next,heading,(span/count)/(speed*terrainSpeed(interpolate(p,next,.5),dir)),state,boxes,resources,null,car);
    }
  }
  follow(path,speed,state,turn90S){
    if(!path){this.valid=false;return}
    for(const p of path.slice(1)){
      if(review04Frame)review04Check();
      if(same(this.point,p))continue;
      this.turn(direction(this.point,p),state,turn90S);
      this.move(p,speed,state);
    }
  }
  stop(dt,state,resources,done,extraBoxes=[]){
    this.add(this.point,this.heading,dt,state,[footprint(this.type,this.point,this.heading),...extraBoxes],resources,done);
  }
}
globalThis.WarehouseMotion={EPS,V,DIRECTIONS,ANGLES,STEP,ORIGIN_X,ORIGIN_Y,WIDTH,HEIGHT,COLS,ROWS,bounds,
  turningAngle,orientedBody,bodiesOverlap,distance,same,direction,footprint,radius,rectangle,intersects,union,inWarehouse,
  obstacles,narrowAreas,boxesClear,terrainSpeed,interpolate,findPath,staticRouteDistance,staticRouteFrom,proveStaticInbound,portApproach,Reservations,Trip,review04WithDeadline,review04Check};
globalThis.initWarehouseMotion=initWarehouseMotion;
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseMotion;
}
initWarehouseMotion();
