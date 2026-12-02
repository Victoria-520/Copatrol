# 异步协同与多车体

在同一组时空场景和扫掠占用校验口径下回放。安全区间和动作时间采用实验用整数刻度；Lazy-CPBS 候选在共享实验网格上实现惰性优先树与 SIPP。LSRP* 系列两项是受限机制原型，尚未复现论文的完整算法与理论保证。拖挂和真实车辆控制另需验证。

双击 [compare.cmd](compare.cmd) 跑本组全部方案。对照使用固定场景和种子。

| 方案 | 做法 |
|---|---|
| [固定优先SIPP](01_固定优先SIPP/start.cmd) | 固定优先级 + SIPP 安全区间寻路 |
| [Lazy-CPBS机制](02_Lazy-CPBS机制/start.cmd) | Lazy-CPBS 式惰性优先关系搜索 + SIPP |
| [LSRP-Star异步联合机制](03_LSRP-Star异步联合机制/start.cmd) | LSRP*-SWAP 参考的受限异步联合搜索机制 |
| [LSRP-Star-LA多车体机制](04_LSRP-Star-LA多车体机制/start.cmd) | LSRP*-LA 参考的多格车体与多步让行机制 |
