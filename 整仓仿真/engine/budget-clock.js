// @ts-check
function initWarehouseBudgetClock(){
"use strict";
const wallNow=()=>performance.now();
const DEFAULT_UNITS_PER_MS=250;
const clockStack=[];

/**
 * @param {BudgetSettings} [config]
 * @returns {BudgetClock}
 */
function createBudgetClock(config={}){
  const cfg=config&&typeof config==="object"?config:{};
  if(cfg.budgetMode!=null&&cfg.budgetMode!=="logical"&&cfg.budgetMode!=="wall"){
    throw new Error("Invalid budgetMode: "+cfg.budgetMode);
  }
  const mode=cfg.budgetMode??"logical";
  // Real-time scheduling is an explicit native webpage Worker demonstration only.
  if(mode==="wall"&&!(cfg.webWallClock===true&&typeof self==="object"&&
    typeof self.postMessage==="function"&&typeof document==="undefined")){
    throw new Error("Wall-clock scheduling is web-demo only; experiments require logical clock");
  }
  const rawUnits=Number(cfg.logicalUnitsPerMs);
  const unitsPerMs=Number.isFinite(rawUnits)&&rawUnits>0?rawUnits:DEFAULT_UNITS_PER_MS;
  const countLogicalWork=mode==="logical"||cfg.countLogicalWork===true;
  let units=0;
  return {
    mode,
    unitsPerMs,
    now(){
      return mode==="logical"?units/unitsPerMs:wallNow();
    },
    tick(cost=1){
      if(countLogicalWork&&Number.isFinite(cost)&&cost>0)units+=cost;
    },
    wallNow,
    snapshot(){
      return {mode,units,unitsPerMs,logicalMs:units/unitsPerMs};
    }
  };
}

const fallbackLogicalClock=createBudgetClock({budgetMode:"logical"});

function activeClock(){
  return clockStack.length?clockStack[clockStack.length-1]:fallbackLogicalClock;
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

globalThis.WarehouseBudgetClock=Object.freeze({
  DEFAULT_UNITS_PER_MS,
  createBudgetClock,
  activeClock,
  withClock,
  now,
  tick,
  wallNow
});
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseBudgetClock;
}
initWarehouseBudgetClock();
