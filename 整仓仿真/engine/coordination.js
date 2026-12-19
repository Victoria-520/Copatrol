// @ts-check
function initWarehouseCoordination(){
"use strict";
if(typeof module==="object"&&module.exports&&!globalThis.WarehouseBudgetClock)require("./budget-clock.js");

const EPS=1e-7;
const hasOverlap=(a0,a1,b0,b1)=>a0<b1-EPS&&b0<a1-EPS;
const isWait=action=>action.kind==="wait";
const isYield=action=>action.kind==="yield"||action.kind==="relocation";
const progress=action=>action.progress??(isWait(action)||isYield(action)?0:1);
const clock=()=>globalThis.WarehouseBudgetClock?.activeClock?.()?.now()??performance.now();
const defaultTick=(cost=1)=>{globalThis.WarehouseBudgetClock?.activeClock?.()?.tick(cost);};

class TrafficHistory{
  constructor({halfLifeS=30,capacity=4096}={}){
    if(!Number.isFinite(halfLifeS)||halfLifeS<=0||!Number.isInteger(capacity)||capacity<1){
      throw new RangeError("Invalid traffic history limits");
    }
    this.halfLifeS=halfLifeS;
    this.capacity=capacity;
    this.counts=new Map();
  }
  get(key,timeS){
    const history=this.counts.get(key);
    return history?history.count*2**(-Math.max(0,timeS-history.timeS)/this.halfLifeS):0;
  }
  record(keys,timeS){
    if(!Number.isFinite(timeS))throw new RangeError("Invalid traffic sample time");
    for(const key of new Set(keys??[])){
      const prior=this.counts.get(key);
      const stamp=Math.max(timeS,prior?.timeS??timeS);
      const count=this.get(key,stamp)+2**((timeS-stamp)/this.halfLifeS);
      this.counts.delete(key);
      this.counts.set(key,{timeS:stamp,count:Math.min(32,count)});
      if(this.counts.size>this.capacity)this.counts.delete(this.counts.keys().next().value);
    }
  }
  pressure(keys,timeS){
    let total=0,count=0;
    for(const key of new Set(keys??[])){
      total+=Math.log1p(this.get(key,timeS));
      count++;
    }
    return total/Math.max(1,count);
  }
}

function trafficOverlap(action,startS,step){
  if(!hasOverlap(startS,startS+action.durationS,step.startS,step.endS))return 0;
  const keys=new Set(step.action.trafficKeys??[]);
  return (action.trafficKeys??[]).some(key=>keys.has(key))?1:0;
}

/** @param {(...args:any[])=>number} [conflict] */
function rankGuidance(agent,action,startS,predictions,conflict=trafficOverlap){
  let predictedConflicts=0;
  for(const [id,steps] of predictions){
    if(id===agent.id)continue;
    for(const step of steps){
      if(hasOverlap(startS,startS+action.durationS,step.startS,step.endS)){
        predictedConflicts+=conflict===trafficOverlap?conflict(action,startS,step):conflict(agent,action,startS,id,step);
      }
    }
  }
  return predictedConflicts;
}

function better(a,b){
  for(let i=0;i<a.length;i++){
    if(Math.abs(a[i]-b[i])>EPS)return a[i]>b[i];
  }
  return false;
}

function scorePaths(paths,problem){
  let work=0, completed=0, finish=0, effort=0, estimate=0;
  for(const path of paths){
    let contributed=false;
    for(const {action} of path.steps){
      work+=progress(action);
      effort+=action.durationS;
      contributed||=progress(action)>0;
    }
    if(contributed){
      completed+=Number(Boolean(problem.terminal?.(path.agent,path.state)));
      const remaining=problem.lowerBound?.(path.agent,path.state)??0;
      if(Number.isFinite(remaining)&&remaining>=0)estimate+=remaining;
      finish+=path.readyAtS-path.initialReadyAtS;
    }
  }
  return [completed,work,-estimate,-finish,-effort];
}

class RollingSearch{
  constructor({swap=true,localGuidance=true,traffic=true,transitionReuse=true,anytime=true,maxEvents=24,maxExpansions=1400,jointTreeLimit=0,jointCommitAnchors=false,
    jointParkingRepair=false,waitS=.5,guidanceS=15,maxGuidanceDepth=3,trafficWeight=1,guidanceWeight=1,warmWeight=.5,now=clock,tick=defaultTick}={}){
    if(!Number.isInteger(jointTreeLimit)||jointTreeLimit<0||![maxEvents,maxExpansions,maxGuidanceDepth].every(n=>Number.isInteger(n)&&n>=1)||
      ![waitS,guidanceS].every(n=>Number.isFinite(n)&&n>EPS)||
      ![trafficWeight,guidanceWeight,warmWeight].every(n=>Number.isFinite(n)&&n>=0)){
      throw new RangeError("Invalid coordinator search limits");
    }
    this.options={swap,localGuidance,traffic,transitionReuse,anytime,maxEvents,maxExpansions,waitS,guidanceS,
      maxGuidanceDepth,trafficWeight,guidanceWeight,warmWeight,jointTreeLimit,jointCommitAnchors,jointParkingRepair,now,tick};
    this.traffic=new TrafficHistory();
    this.searchPressure=new TrafficHistory({halfLifeS:12});
    this.previous=null;
    this.transitions=new Map();
    this.transitionVersion=null;
    this.jointTrees=new Map();
  }
  recordTraversal(keys,timeS){
    if(this.options.traffic)this.traffic.record(keys,timeS);
  }
  clearGuidance(){this.previous=null}
  resetTraffic(){
    this.traffic.counts.clear();
    this.searchPressure.counts.clear();
  }
  remember(plan,versionKey){
    if(!this.options.localGuidance||!plan?.paths)return;
    const previous=this.previous?.versionKey===versionKey?this.previous.paths:[];
    const perVehicle=new Map(previous.map(path=>[path.id,path]));
    for(const path of plan.paths)perVehicle.set(path.id,path);
    this.previous={paths:[...perVehicle.values()],versionKey};
  }
  warmPaths(problem,paths,stopS){
    const previous=problem.previousPlan?{paths:problem.previousPlan.paths,versionKey:problem.previousPlan.versionKey}:this.previous;
    const forecasts=new Map();
    if(!problem.stateKey||!previous||previous.versionKey!==problem.versionKey)return forecasts;
    const former=new Map(previous.paths.map(path=>[path.id,path]));
    for(const path of paths){
      const old=former.get(path.id);
      if(!old||old.agent.goalKey!==path.agent.goalKey)continue;
      const key=problem.stateKey(path.agent,path.state);
      const suffix=old.steps.findIndex(({priorState,endS})=>
        endS>problem.nowS+EPS&&problem.stateKey(path.agent,priorState)===key);
      if(suffix>=0){
        const shift=path.readyAtS-old.steps[suffix].startS;
        forecasts.set(path.id,old.steps.slice(suffix).map(step=>({...step,
          startS:step.startS+shift,endS:step.endS+shift})).filter(step=>step.startS<stopS));
      }
    }
    return forecasts;
  }
  prepareGuidance(problem,paths,trafficScore,stopped,guideDeadlineMs){
    const {guidanceS,maxGuidanceDepth,guidanceWeight,warmWeight,tick}=this.options;
    const stopS=problem.nowS+guidanceS, warm=this.warmPaths(problem,paths,stopS), forecasts=new Map(warm);
    if(!problem.guidanceCandidates)return {warm,forecasts};
    for(const path of paths){
      const forecast=[];
      let state=path.state,startS=path.readyAtS;
      for(let depth=0;depth<maxGuidanceDepth&&startS<stopS&&!stopped();depth++){
        let chosen=null,best=Infinity;
        for(const action of problem.guidanceCandidates(path.agent,state,startS,{endS:stopS,deadlineMs:guideDeadlineMs})??[]){
          tick(3);
          if(stopped())break;
          if(!validAction(action,startS,stopS))continue;
          const estimated=(action.guide??action.durationS)+trafficScore(action,startS)+
            guidanceWeight*rankGuidance(path.agent,action,startS,forecasts,problem.guidanceConflict)-
            warmWeight*Number(Boolean(warm.get(path.id)?.some(step=>step.action.id===action.id&&Math.abs(step.startS-startS)<EPS)));
          if(estimated<best){best=estimated;chosen=action}
        }
        if(!chosen)break;
        const endS=startS+chosen.durationS;
        forecast.push({action:chosen,priorState:state,startS,endS});
        state=chosen.state;
        startS=endS;
        if(problem.terminal?.(path.agent,state))break;
      }
      if(forecast.length)forecasts.set(path.id,forecast);
    }
    return {warm,forecasts};
  }
  jointGroupKey(agents){
    return JSON.stringify(agents.map(agent=>[agent.id,agent.goalKey]).sort());
  }
  jointStateKey(paths,timeS,stateKey){
    return JSON.stringify(paths.map(path=>{
      const running=path.readyAtS>timeS+EPS;
      const step=path.steps?.at(-1);
      return [path.id,stateKey(path.agent,path.state),running?Math.round(path.readyAtS*1e6):null,
        running?(step?.action.activeActionKey??step?.action.id??path.agent.activeActionKey??null):null,
        running&&this.options.jointCommitAnchors?jointTime(step?.startS??path.agent.activeStartS):null];
    }).sort());
  }
  findJointRoot(tree,key,timeS,versionKey){
    let match=null;
    function visit(node){
      if(node.key===key&&node.timeS<=timeS+EPS&&node.endS>timeS+EPS&&(node.confirmed||node.branches.length)&&
        (!match||node.timeS>match.timeS+EPS||
          (Math.abs(node.timeS-match.timeS)<=EPS&&node.branches.length&&!match.branches.length)))match=node;
    }
    if(tree?.versionKey===versionKey)walkJointTree(tree.root,visit);
    return match;
  }
  saveJointTree(groupKey,versionKey,root){
    this.jointTrees.delete(groupKey);
    this.jointTrees.set(groupKey,{versionKey,root});
    if(this.jointTrees.size>8)this.jointTrees.delete(this.jointTrees.keys().next().value);
  }
  recordCommittedGroup({agents,nowS,endS,versionKey,stateKey,committed}){
    if(!this.options.jointCommitAnchors||!this.options.jointTreeLimit||!committed.length)return null;
    const moves=new Map(committed.map(move=>[move.id,move]));
    const before=agents.map(agent=>({id:agent.id,agent,state:agent.state,readyAtS:agent.readyAtS??nowS}));
    const key=this.jointStateKey(before,nowS,stateKey);
    const groupKey=this.jointGroupKey(agents);
    const stored=this.jointTrees.get(groupKey);
    const root=stored?.versionKey===versionKey&&stored.root.key===key&&stored.root.endS>nowS+EPS?
      stored.root:{key,timeS:nowS,endS,branches:[]};
    const paths=before.map(path=>{
      const move=moves.get(path.id);
      return move?{...path,state:move.action.state,readyAtS:move.endS,steps:[move]}:path;
    });
    const compatible=root.branches.find(branch=>{
      const active=branch.moves.filter(({action})=>!isWait(action));
      return active.length===moves.size&&active.every(({id,action})=>{
        const move=moves.get(id);
        return move&&jointTime(branch.startS)===jointTime(move.startS)&&
          jointTime(branch.startS+action.durationS)===jointTime(move.endS)&&
          (action.activeActionKey??action.id)===(move.action.activeActionKey??move.action.id);
      });
    });
    const events=[nowS,...new Set(paths.map(path=>path.readyAtS).filter(time=>time>nowS+EPS&&time<endS-EPS))];
    events.sort((a,b)=>a-b);
    let previous=root, merged=0;
    for(const timeS of events){
      const checkpointKey=this.jointStateKey(paths,timeS,stateKey);
      const saved=compatible?.child;
      const child=saved?.key===checkpointKey&&Math.abs(saved.timeS-timeS)<=EPS?
        saved:{key:checkpointKey,timeS,endS,branches:[]};
      child.confirmed=true;
      if(child===saved)merged++;
      previous.execution={moves:previous===root?committed:[],child};
      previous=child;
    }
    let count=walkJointTree(root);
    while(count>this.options.jointTreeLimit){
      /** @type {{node: {branches:object[], timeS:number}, index:number}|null} */
      let discard=null;
      walkJointTree(root,node=>{
        const index=node.branches.findLastIndex(branch=>!branch.child?.confirmed);
        if(index!==-1&&(!discard||node.timeS>=discard.node.timeS))discard={node,index};
      });
      if(!discard)return null;
      discard.node.branches.splice(discard.index,1);
      count=walkJointTree(root);
    }
    this.saveJointTree(groupKey,versionKey,root);
    return {merged,nodes:count};
  }
  canContinueJointGroup(agents,timeS,versionKey,stateKey,allowAnchorOnly=true){
    const tree=this.jointTrees.get(this.jointGroupKey(agents));
    if(!tree)return false;
    const paths=agents.map(agent=>({id:agent.id,agent,state:agent.state,readyAtS:agent.readyAtS??timeS}));
    const node=this.findJointRoot(tree,this.jointStateKey(paths,timeS,stateKey),timeS,versionKey);
    const movable=new Set(agents.filter(agent=>(agent.readyAtS??timeS)<=timeS+EPS).map(agent=>agent.id));
    return Boolean((allowAnchorOnly&&node?.confirmed&&movable.size)||node?.branches.some(branch=>branch.endS>timeS+EPS&&
      branch.moves.some(({id,action})=>movable.has(id)&&!isWait(action))));
  }
  // All validity callbacks inspect the supplied tentative paths and live reservations.
  // Forecasts and traffic counts can only change ordering.
  plan(problem){
    const {nowS,horizonS,deadlineMs,agents}=problem;
    if(!Number.isFinite(nowS)||!Number.isFinite(horizonS)||horizonS<=EPS||!Number.isFinite(deadlineMs)||
      typeof problem.candidates!=="function"||typeof problem.validate!=="function"||typeof problem.validatePlan!=="function"||
      agents.some(agent=>agent.readyAtS!==undefined&&!Number.isFinite(agent.readyAtS))||
      new Set(agents.map(agent=>agent.id)).size!==agents.length){
      throw new RangeError("Invalid coordination problem");
    }
    const {swap,localGuidance,traffic,transitionReuse,anytime,maxEvents,maxExpansions,waitS,guidanceWeight,warmWeight,now,tick}=this.options;
    const endS=nowS+horizonS;
    const stats={expansions:0,events:0,generated:0,invalid:0,rejectedPlans:0,improvements:0,
      inheritances:0,yieldMoves:0,warmPaths:0,forecastPaths:0,reusedTransitions:0,revalidatedTransitions:0,
      timedOut:false,budgetExhausted:false,converged:false,complete:false,expansionLimit:false,firstPlanMs:null,
      jointRootMatches:0,jointNodesGenerated:0,jointNodesReused:0,jointPendingExpanded:0,
      jointRetainedNodes:0,jointRevalidatedBranches:0,jointRejectedBranches:0,jointAnchorOnlyMatches:0,
      jointEffectiveResumes:0,jointRootPendingExpired:0,jointRootPendingAvailable:0,
      jointRootPendingActionRejected:0,jointRootPendingPlanRejected:0,
      jointRootPendingForecastLiveConflict:0,jointRootPendingForecastPeerConflict:0,
      jointRootPendingCommitLiveConflict:0,jointRootPendingCommitPeerConflict:0,
      jointParkingRepairAttempts:0,jointParkingRepairAccepted:0,
      jointRootPendingExpanded:0,jointRootPendingUnfinished:0,jointRootPendingUnfinishedAtDeadline:0};
    const startedAt=now();
    const root=agents.map(agent=>{
      const readyAtS=Math.max(nowS,agent.readyAtS??nowS);
      return {id:agent.id,agent,initialState:agent.state,initialReadyAtS:readyAtS,state:agent.state,readyAtS,steps:[]};
    }).sort((a,b)=>(b.agent.priority??0)-(a.agent.priority??0));
    const activeIds=new Set(root.filter(p=>!problem.terminal?.(p.agent,p.initialState)&&
      p.initialReadyAtS<=nowS+EPS&&!p.agent.yielding).map(p=>p.id));
    if(!activeIds.size){
      for(const p of root)if(!problem.terminal?.(p.agent,p.initialState)&&p.initialReadyAtS<=nowS+EPS)activeIds.add(p.id);
    }
    let best=null;
    let expansionsSinceImprove=0;
    const rootPending=new Set();
    const evaluateBest=plan=>{
      if(!plan?.paths?.length)return {complete:false,zeroWait:false};
      const complete=activeIds.size>0&&plan.paths.every(p=>!activeIds.has(p.id)||
        p.steps.some(({action})=>!isWait(action))||Boolean(problem.terminal?.(p.agent,p.state)));
      const zeroWait=complete&&plan.paths.every(p=>!p.steps.length||
        (!p.steps.some(({action})=>isWait(action))&&p.steps[0].startS<=p.initialReadyAtS+EPS));
      return {complete,zeroWait};
    };
    const stopped=()=>{
      if(stats.converged)return true;
      if(anytime&&best!==null&&rootPending.size===0&&expansionsSinceImprove>=32){
        const {complete,zeroWait}=evaluateBest(best);
        if((complete&&zeroWait&&expansionsSinceImprove>=32)||expansionsSinceImprove>=48){
          stats.converged=true;
          stats.complete=complete;
          return true;
        }
      }
      if(now()>=deadlineMs){
        stats.timedOut=true;
        stats.budgetExhausted=true;
      }
      return stats.timedOut||(!anytime&&best!==null);
    };
    const canReuse=transitionReuse&&problem.versionKey!==undefined&&typeof problem.stateKey==="function"&&
      typeof problem.reuseAction==="function";
    const treeLimit=this.options.jointTreeLimit;
    const rememberTree=Boolean(treeLimit&&canReuse);
    const groupKey=rememberTree?this.jointGroupKey(agents):null;
    const stateKey=(paths,timeS)=>this.jointStateKey(paths,timeS,problem.stateKey);
    const stored=this.jointTrees.get(groupKey);
    const oldRoot=stored?this.findJointRoot(stored,stateKey(root,nowS),nowS,problem.versionKey):null;
    if(oldRoot)stats.jointRootMatches++;
    if(oldRoot?.confirmed&&!oldRoot.branches.length)stats.jointAnchorOnlyMatches++;
    if(oldRoot&&this.options.jointCommitAnchors){
      for(const branch of oldRoot.branches){
        if(branch.expanded)continue;
        if(branch.endS<=nowS+EPS)stats.jointRootPendingExpired++;
        else rootPending.add(branch);
      }
      stats.jointRootPendingAvailable=rootPending.size;
    }
    const pendingFromPriorRound=new Set();
    walkJointTree(oldRoot,node=>{
      node.branches=node.branches.filter(branch=>branch.endS>nowS+EPS);
      for(const branch of node.branches)if(!branch.expanded)pendingFromPriorRound.add(branch);
      if(node.execution?.child?.endS<=nowS+EPS)delete node.execution;
    });
    let retained=walkJointTree(oldRoot);
    const transitionKey=path=>JSON.stringify([path.id,path.agent.goalKey,problem.stateKey(path.agent,path.state)]);
    if(this.transitionVersion!==problem.versionKey){
      this.transitions.clear();
      this.transitionVersion=problem.versionKey;
    }
    const previousTransitions=new Map(this.transitions);
    const observedTransitions=this.transitions;
    const trafficScore=traffic?(action,timeS)=>this.options.trafficWeight*(
      this.traffic.pressure(action.trafficKeys,timeS)+.5*this.searchPressure.pressure(action.trafficKeys,nowS)):()=>0;
    const guideDeadlineMs=startedAt+Math.max(0,deadlineMs-startedAt)*.15;
    const {warm,forecasts}=localGuidance?this.prepareGuidance(problem,root,trafficScore,
      ()=>stopped()||now()>=guideDeadlineMs,guideDeadlineMs):{warm:new Map(),forecasts:new Map()};
    stats.warmPaths=warm.size;
    stats.forecastPaths=forecasts.size;
    const view=(paths,timeS)=>({paths,nowS,endS,timeS,deadlineMs,stopped});
    const offer=(paths,timeS,revalidating=false,traceRejection,alreadyValidated=false)=>{
      if(stopped())return false;
      const candidate={...view(paths,timeS),versionKey:problem.versionKey};
      if(revalidating&&!problem.validatePlan(candidate,traceRejection)){
        stats.jointRejectedBranches++;
        return false;
      }
      if(!paths.some(path=>path.steps.some(({action})=>progress(action)>0)))return revalidating;
      const score=problem.scorePlan?.(candidate)??scorePaths(paths,problem);
      if(best&&!better(score,best.score))return revalidating;
      if(!revalidating&&!alreadyValidated&&!problem.validatePlan(candidate)){stats.rejectedPlans++;return false}
      if(now()>=deadlineMs){stats.timedOut=true;stats.budgetExhausted=true;return false}
      best={paths,nowS,endS,timeS,versionKey:problem.versionKey,score};
      expansionsSinceImprove=0;
      stats.complete=evaluateBest(best).complete;
      if(!stopped()&&best?.paths?.length)problem.eta2bAdvance?.(best);
      stats.improvements++;
      stats.firstPlanMs??=now()-startedAt;
      return true;
    };
    const searchPressure=this.searchPressure;
    const reuseChecked=new WeakSet();
    const reused=new WeakSet();
    const recordTransition=(path,action)=>{
      if(!canReuse||isWait(action))return;
      const key=transitionKey(path);
      const candidates=(observedTransitions.get(key)??[]).filter(previous=>previous.id!==action.id);
      observedTransitions.delete(key);
      observedTransitions.set(key,[action,...candidates].slice(0,4));
      if(observedTransitions.size>256)observedTransitions.delete(observedTransitions.keys().next().value);
    };
    const rank=(path,action,timeS,askedToYield)=>{
      if(isWait(action))return Infinity;
      const prediction=forecasts.get(path.id)?.some(step=>step.action.id===action.id&&Math.abs(step.startS-timeS)<EPS);
      const urgency=askedToYield&&isYield(action)?-1:0;
      const lowerBound=problem.lowerBound?.(path.agent,action.state)??0;
      const estimate=action.guide??action.durationS+(Number.isFinite(lowerBound)&&lowerBound>=0?lowerBound:0);
      return estimate+trafficScore(action,timeS)+
        guidanceWeight*rankGuidance(path.agent,action,timeS,forecasts,problem.guidanceConflict)-
        warmWeight*Number(Boolean(prediction))+urgency;
    };
    const append=(path,action,startS)=>{
      const readyAtS=startS+action.durationS;
      return {...path,state:action.state,readyAtS,
        steps:[...path.steps,{action,priorState:path.state,startS,endS:readyAtS}]};
    };
    const allowed=(path,action,timeS,context)=>{
      recordTransition(path,action);
      const cached=reused.has(action)&&!reuseChecked.has(action);
      if(cached)reuseChecked.add(action);
      if(!problem.validate(path.agent,action,timeS,path,context)){
        stats.invalid++;
        if(traffic&&!isWait(action))searchPressure.record(action.trafficKeys,nowS);
        return false;
      }
      if(cached)stats.revalidatedTransitions++;
      return true;
    };
    function* combinations(paths,ready,timeS,options,askedToYield=new Set(),inherited=new Set()){
      if(stopped())return;
      if(!ready.length){yield paths;return}
      const [index,...remaining]=ready, path=paths[index];
      const context=view(paths,timeS);
      // Cache candidate sets only for this immutable event state. Validation still sees each branch.
      if(!options.has(index)){
        const actions=[];
        if(canReuse){
          for(const old of previousTransitions.get(transitionKey(path))??[]){
            if(stopped())break;
            const action=problem.reuseAction(path.agent,path.state,timeS,old,context);
            if(!validAction(action,timeS,endS))continue;
            reused.add(action);
            actions.push(action);
            stats.reusedTransitions++;
          }
        }
        // Validate startup alternatives without depending on another agent moving.
        // This supplies a safe incumbent before enumerating joint branches.
        const considerIndependent=action=>{
          if(!anytime||root.length<2||timeS!==nowS||!progress(action)||stopped())return;
          const initial=root[index];
          if(!allowed(initial,action,timeS,view(root,timeS)))return;
          const independent=root.slice();
          independent[index]=append(initial,action,timeS);
          offer(independent,timeS);
        };
        actions.forEach(considerIndependent);
        for(const action of problem.candidates(path.agent,path.state,timeS,context)??[]){
          tick(3);
          if(stopped())break;
          if(validAction(action,timeS,endS)){
            if(actions.includes(action))continue;
            actions.push(action);
            stats.generated++;
            considerIndependent(action);
          }
        }
        options.set(index,actions);
        if(timeS===nowS&&!actions.some(a=>!isWait(a)))activeIds.delete(path.id);
      }
      const candidates=options.get(index).map(action=>({action,rank:rank(path,action,timeS,askedToYield.has(path.id))}));
      candidates.sort((a,b)=>a.rank-b.rank);
      const first=candidates[0]?.action;
      if(swap&&first&&problem.blockers&&!inherited.has(index)){
        const blockers=new Set(problem.blockers(path.agent,first,timeS,path,context)??[]);
        const inheritedIndices=remaining.filter(other=>blockers.has(paths[other].id));
        if(inheritedIndices.length){
          stats.inheritances+=inheritedIndices.length;
          const asked=new Set([...askedToYield,...inheritedIndices.map(other=>paths[other].id)]);
          const bumped=new Set([...inherited,index]);
          const order=[...inheritedIndices,index,...remaining.filter(other=>!blockers.has(paths[other].id))];
          yield* combinations(paths,order,timeS,options,asked,bumped);
          return;
        }
      }
      const running=paths.filter(other=>other.readyAtS>timeS+EPS).map(other=>other.readyAtS);
      const wakeS=Math.min(endS,running.length?Math.min(...running):timeS+waitS);
      const wait=problem.wait?.(path.agent,path.state,timeS,wakeS-timeS,context);
      if(validAction(wait,timeS,endS))candidates.push({action:wait});
      // A dormant agent keeps its terminal hold. Another action completion can wake it.
      const choices=[...candidates.map(({action})=>action),null];
      for(const action of choices){
        if(stopped())return;
        if(stats.expansions>=maxExpansions){stats.expansionLimit=true;return}
        stats.expansions++;
        expansionsSinceImprove++;
        tick(10);
        if(!action){yield* combinations(paths,remaining,timeS,options,askedToYield,inherited);continue}
        if(!allowed(path,action,timeS,context))continue;
        if(stopped())return;
        if(isYield(action))stats.yieldMoves++;
        const next=paths.slice();
        next[index]=append(path,action,timeS);
        yield* combinations(next,remaining,timeS,options,askedToYield,inherited);
      }
    }
    function movesFrom(before,after){
      return after.flatMap((path,index)=>path===before[index]?[]:
        [{id:path.id,action:path.steps.at(-1).action}]);
    }
    const motionIdentities=new WeakMap();
    function signature(moves){
      return JSON.stringify(moves.map(({id,action})=>{
        let motion=motionIdentities.get(action);
        if(motion===undefined){
          motion=action.trip?.events.map(event=>[event.to,event.heading,event.t1])??null;
          motionIdentities.set(action,motion);
        }
        return [id,action.id,action.durationS,motion];
      }));
    }
    function restore(paths,timeS,record){
      if(timeS>=record.endS-EPS)return null;
      const next=paths.slice();
      for(const {id,action:old} of record.moves){
        const index=next.findIndex(path=>path.id===id);
        const path=next[index];
        if(!path||path.readyAtS>timeS+EPS||problem.terminal?.(path.agent,path.state))return null;
        const context=view(next,timeS);
        const action=isWait(old)?problem.wait?.(path.agent,path.state,timeS,old.durationS,context):
          problem.reuseAction(path.agent,path.state,timeS,old,context);
        if(!validAction(action,timeS,Math.min(endS,record.endS))||!allowed(path,action,timeS,context))return null;
        next[index]=append(path,action,timeS);
      }
      return next;
    }
    // Change one participant of the reported conflict. Peers keep their saved
    // action or terminal hold. Check the complete new event against live rules.
    function repairPeerConflict(before,restored,timeS,peerIds){
      const choices=[];
      for(const id of new Set(peerIds)){
        if(stopped())return null;
        const index=before.findIndex(path=>path.id===id);
        const path=before[index];
        if(!path||path.readyAtS>timeS+EPS||problem.terminal?.(path.agent,path.state))continue;
        const baseline=restored.slice();
        baseline[index]=path;
        const old=restored[index]===path?null:restored[index].steps.at(-1).action;
        const oldKey=old&&signature([{id,action:old}]);
        const actions=[];
        for(const action of problem.candidates(path.agent,path.state,timeS,view(baseline,timeS))??[]){
          tick(3);
          if(stopped())return null;
          if(validAction(action,timeS,endS)&&signature([{id,action}])!==oldKey)actions.push(action);
          if(actions.length===3)break;
        }
        if(old)actions.push(null);
        choices.push({index,path,baseline,actions});
      }
      // Alternate participants so a long candidate list cannot starve a peer.
      for(let slot=0;slot<4;slot++)for(const {index,path,baseline,actions} of choices){
        if(stopped()||stats.expansions>=maxExpansions)return null;
        if(slot>=actions.length)continue;
        const action=actions[slot];
        const next=baseline.slice();
        if(action)next[index]=append(path,action,timeS);
        if(!next.some((p,i)=>p!==before[i]&&progress(p.steps.at(-1).action)>0))continue;
        stats.expansions++;
        expansionsSinceImprove++;
        tick(10);
        stats.jointParkingRepairAttempts++;
        const context=view(next,timeS);
        const actionsValid=next.every((p,i)=>{
          if(p===before[i])return true;
          if(stopped())return false;
          const peers=next.slice();
          peers[i]=before[i];
          return allowed(before[i],p.steps.at(-1).action,timeS,view(peers,timeS));
        });
        if(!actionsValid)continue;
        if(!stopped()&&problem.validatePlan({...context,versionKey:problem.versionKey})&&!stopped()){
          stats.jointParkingRepairAccepted++;
          return next;
        }
      }
      return null;
    }
    function* alternatives(paths,ready,timeS,node){
      const seen=new Set();
      if(node){
        // Unexamined successors take priority over previously visited branches.
        const saved=node.branches.slice().sort((a,b)=>Number(a.expanded)-Number(b.expanded));
        for(const record of saved){
          if(stopped())return;
          const outcome=restore(paths,timeS,record);
          stats.jointRevalidatedBranches++;
          if(!outcome){
            stats.jointRejectedBranches++;
            if(rootPending.delete(record))stats.jointRootPendingActionRejected++;
            continue;
          }
          seen.add(record.signature);
          yield {paths:outcome,record,inheritedPending:pendingFromPriorRound.has(record)&&!record.expanded};
        }
      }
      for(const outcome of combinations(paths,ready,timeS,new Map())){
        if(!node||outcome===paths){
          yield {paths:outcome};
          continue;
        }
        const moves=movesFrom(paths,outcome);
        const key=signature(moves);
        if(seen.has(key))continue;
        seen.add(key);
        let record;
        if(retained<treeLimit&&moves.some(({action})=>!isWait(action))){
          record={moves,signature:key,startS:timeS,endS,expanded:false,child:null};
          node.branches.push(record);
          stats.jointNodesGenerated++;
          retained++;
        }
        yield {paths:outcome,record};
      }
    }
    function frame(paths,afterS,depth,incoming=null,prior=null){
      while(depth<maxEvents&&!stopped()){
        // The next event comes from actual action readiness. Held agents can retry at it.
        const timeS=Math.min(...paths.filter(path=>path.readyAtS>afterS+EPS).map(path=>path.readyAtS));
        if(timeS>=endS-EPS)return null;
        const ready=[];
        for(const [index,path] of paths.entries()){
          if(path.readyAtS<=timeS+EPS&&!problem.terminal?.(path.agent,path.state))ready.push(index);
        }
        if(ready.length){
          stats.events++;
          let node=null;
          if(rememberTree&&(incoming||depth===0)){
            const key=stateKey(paths,timeS);
            const known=incoming?.child??prior;
            if(known?.key===key&&timeS<known.endS-EPS){
              node=known;
              node.endS=endS;
              stats.jointNodesReused++;
            }else{
              node={key,timeS,endS,branches:[]};
              if(!incoming)retained=1;
            }
          }
          const iterator=alternatives(paths,ready,timeS,node);
          return {paths,timeS,depth,node,iterator,next:null};
        }
        afterS=timeS;
        depth++;
      }
      return null;
    }
    function prefetch(frame){
      if(frame?.node&&!stopped()&&!stats.expansionLimit&&!frame.next){
        frame.next=frame.iterator.next();
      }
    }
    const initial=frame(root,nowS-2*EPS,0,null,oldRoot);
    const frontier=initial?[initial]:[];
    for(let head=0;head<frontier.length&&!stopped()&&!stats.expansionLimit;head++){
      const current=frontier[head], next=current.next??current.iterator.next();
      current.next=null;
      if(next.done)continue;
      let {paths,record,inheritedPending}=next.value;
      const revalidating=inheritedPending&&this.options.jointCommitAnchors;
      const rejectedBefore=stats.jointRejectedBranches;
      let peerIds;
      const traceRejection=revalidating&&rootPending.has(record)?(metric,ids)=>{
        stats[metric]++;
        if(metric==="jointRootPendingForecastPeerConflict"||metric==="jointRootPendingCommitPeerConflict")peerIds=ids;
      }:undefined;
      const valid=paths!==current.paths&&offer(paths,current.timeS,revalidating,traceRejection);
      if(typeof problem.aligned04Advance==="function"&&now()<deadlineMs)
        problem.aligned04Advance({stockBest:best,now,deadlineMs});
      if(revalidating&&(!valid||stopped())){
        if(stats.jointRejectedBranches>rejectedBefore&&rootPending.delete(record))stats.jointRootPendingPlanRejected++;
        const repair=this.options.jointParkingRepair&&peerIds&&repairPeerConflict(current.paths,paths,current.timeS,peerIds);
        if(!repair){
          prefetch(current);
          frontier.push(current);
          continue;
        }
        paths=repair;
        record=null;
        offer(paths,current.timeS,false,undefined,true);
      }
      if(record){
        record.expanded=true;
        if(inheritedPending)stats.jointPendingExpanded++;
        if(revalidating){
          stats.jointEffectiveResumes++;
          if(rootPending.delete(record))stats.jointRootPendingExpanded++;
        }
      }
      const successor=frame(paths,current.timeS,current.depth+1,record);
      if(successor){
        if(record&&successor.node)record.child=successor.node;
        prefetch(successor);
        frontier.push(successor);
      }
      // Materialize one first unexamined branch without retaining a generator
      // across calls. The next round will rebuild and validate it.
      prefetch(current);
      frontier.push(current);
    }
    if(initial?.node){
      this.saveJointTree(groupKey,problem.versionKey,initial.node);
      stats.jointRetainedNodes=walkJointTree(initial.node);
    }
    stats.complete=best?evaluateBest(best).complete:false;
    stats.jointRootPendingUnfinished=rootPending.size;
    if(stats.timedOut)stats.jointRootPendingUnfinishedAtDeadline=rootPending.size;
    return {...(best??{paths:[],nowS,endS,timeS:nowS,versionKey:problem.versionKey,score:null}),stats};
  }
}

const jointTime=value=>Number.isFinite(value)?Math.round(value*1e6):null;

/** @param {(node:object)=>void} [visit] */
function walkJointTree(root,visit=()=>{}){
  const seen=new Set();
  let pending=0;
  function walk(node){
    if(!node||seen.has(node))return;
    seen.add(node);
    visit(node);
    walk(node.execution?.child);
    for(const branch of node.branches){
      if(branch.child)walk(branch.child);
      else pending++;
    }
  }
  walk(root);
  return seen.size+pending;
}

function validAction(action,startS,endS){
  return action&&Number.isFinite(action.durationS)&&action.durationS>EPS&&startS+action.durationS<=endS+EPS&&
    action.state!==undefined;
}

globalThis.WarehouseCoordination={RollingSearch,TrafficHistory,rankGuidance};
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseCoordination;
}
initWarehouseCoordination();
