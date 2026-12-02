CoPatrolScenarios.push({
  id:"rescue", name:"故障救援 · R47 进 M01", seed:20261111, playback:10, warmupS:105, durationS:660, bookingHorizonS:72,
  fault:{robotId:"R47",atS:28,couplingS:12,repairS:38,repairIndex:0},
  initialBattery:{R01:26,R17:27,R28:26},
  description:"R47 在 F 区停机，小拖车挂接后送入 M01。其他车辆继续接单。R01、R17、R28 从较低电量开始。"
});
