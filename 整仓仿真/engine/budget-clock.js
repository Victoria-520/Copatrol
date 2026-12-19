function initWarehouseBudgetClock(){
"use strict";
const wallNow=()=>performance.now();
const DEFAULT_UNITS_PER_MS=250;
const clockStack=[];

function createBudgetClock(config={}){
  const cfg=config&&typeof config==="object"?config:{};
  if(cfg.budgetMode!==undefined&&cfg.budgetMode!=="logical")throw Error("Only logical experiment budget is supported");
  const mode="logical";
  const rawUnits=Number(cfg.logicalUnitsPerMs);
  const unitsPerMs=Number.isFinite(rawUnits)&&rawUnits>0?rawUnits:DEFAULT_UNITS_PER_MS;
  
  let units=0;
  return {
    mode,
    unitsPerMs,
    now(){
      return units/unitsPerMs;
    },
    tick(cost=1){
      if(Number.isFinite(cost)&&cost>0)units+=cost;
    },
    wallNow,
    snapshot(){
      return {mode,units,unitsPerMs,logicalMs:units/unitsPerMs};
    }
  };
}

const fallbackClock=createBudgetClock();

function activeClock(){
  return clockStack.length?clockStack[clockStack.length-1]:fallbackClock;
}

function withClock(clock,fn){
  if(!clock||clockStack[clockStack.length-1]===clock)return fn();
  clockStack.push(clock);
  try{
    return fn();
  }finally{
    clockStack.pop();
  }
}

function now(){
  return activeClock().now();
}

function tick(cost=1){
  activeClock().tick(cost);
}
// A budget query is observational; work is charged at expansion and planner entry points.
function budgetNow(){return now();}

globalThis.WarehouseBudgetClock=Object.freeze({
  DEFAULT_UNITS_PER_MS,
  createBudgetClock,
  activeClock,
  withClock,
  now,
  budgetNow,
  tick,
  wallNow
});
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseBudgetClock;
}
initWarehouseBudgetClock();
