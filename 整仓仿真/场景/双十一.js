// @ts-check
CoPatrolScenarios.push({
  id:"double11", name:"双十一 · 定时爆单", seed:20261111, playback:6, warmupS:135, durationS:660, bookingHorizonS:140, firstRound:true,
  burst:{from:85,to:340},
  description:"开局带待送包裹。第 85 秒进入双十一，第 340 秒恢复普通供包。已有积压继续处理。"
});
