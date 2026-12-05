"use strict";
function runWarehouseWorker(){
  let world=null;
  const M=WarehouseMotion;
  function sample(){
    const cars=world.vehicles.map(v=>{
      const pose=world.pose(v);
      let kg=0,litres=0;
      for(const order of v.cargo){kg+=order.weightKg;litres+=order.volumeM3*1000}
      return {at:pose.at,angle:pose.angle,phase:pose.phase,speed:pose.speed,energy:world.energyAt(v),meters:v.meters,
        delivered:v.delivered,task:v.destination,orders:v.orderIds,load:v.cargo.length,kg,litres,
        start:v.plan?.start??null};
    });
    return {time:world.time,stats:world.summary(),cars,burst:world.burstPhase,
      faultId:world.fault?.v.id??null};
  }
  function inspect(id){
    const car=world.byId.get(id);
    const plan=car.plan;
    let route=null;
    if(plan){
      const events=plan.trip.events.slice(plan.index,plan.committedTo);
      const points=events.length?[events[0].from,...events.map(event=>event.to)]:[];
      const unique=points.filter((p,i)=>!i||!M.same(p,points[i-1]));
      route=unique.filter((p,i)=>i===0||i===unique.length-1||M.direction(unique[i-1],p)!==M.direction(p,unique[i+1]));
    }
    return {id,history:car.history,logs:world.logs,route,start:plan?.start??null};
  }
  self.onmessage=event=>{
    const {type,config,until,selected}=event.data;
    try{
      if(type==="init"){
        world=new WarehouseSimulation.World(config);
        const parcels=world.orders.map(({id,classId,dimensionsM,weightKg,volumeM3})=>
          ({id,classId,dimensionsM,weightKg,volumeM3}));
        self.postMessage({type:"ready",spatialVariant:world.spatialVariant,
          commitWindowS:Number.isFinite(world.windowS)?world.windowS:null,frames:[sample()],info:inspect(selected),parcels});
      }else if(type==="advance"){
        const begin=world.time, end=Math.min(world.scenario.durationS,until);
        const count=Math.ceil((end-begin)/.20);
        const frames=[];
        for(let i=1;i<=count;i++){
          world.advance(begin+(end-begin)*i/count,false);
          frames.push(sample());
        }
        self.postMessage({type:"frames",frames,info:inspect(selected)});
      }else if(type==="inspect"){
        self.postMessage({type:"details",info:inspect(selected)});
      }
    }catch(error){
      self.postMessage({type:"error",message:error.message});
    }
  };
}
function createWarehouseWorker(){
  // Keep file:// launches offline by using the same modules in a local blob rather than fetching them.
  const program=[initWarehouseData,initWarehouseMotion,initWarehouseSimulation,runWarehouseWorker]
    .map(module=>"("+module.toString()+")();").join("\n");
  const href=URL.createObjectURL(new Blob([program],{type:"text/javascript"}));
  try{return new Worker(href)}finally{URL.revokeObjectURL(href)}
}
