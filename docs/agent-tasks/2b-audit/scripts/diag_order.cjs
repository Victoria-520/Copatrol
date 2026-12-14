'use strict';
const {boot}=require('./harness.cjs');const V=require('node:vm');
for(const order of ['simFirst','simLast']){
 const ctx=boot(order);
 const r=V.runInContext(`(()=>{const w=new WarehouseSimulation.World({id:'x',inputRate:0,warmupS:0,durationS:10,coordinationVariant:'combined',eta2b:true,orderRecords:[]});

  return {calInstance:w.bookings instanceof WarehouseMotion.Reservations,hasFrame:typeof WarehouseMotion.review04WithDeadline};})()`,ctx);
 console.log(order,JSON.stringify(r));
}
