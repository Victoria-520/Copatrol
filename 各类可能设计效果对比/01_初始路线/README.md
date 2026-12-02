# 初始路线

本组只切换冷启动构造。核对取送配对、车型与重量和体积限制，并比较相同订单下的可安排量、估计耗时和计算开销。扫描或节约法均为仓储取送适配。

双击 [compare.cmd](compare.cmd) 跑本组全部方案。对照使用固定场景和种子。

| 方案 | 做法 |
|---|---|
| [扫描加2opt](01_扫描加2opt/start.cmd) | 扫描法 + 2-opt |
| [扫描加Or-opt](02_扫描加Or-opt/start.cmd) | 扫描法 + Or-opt |
| [扫描交替优化](03_扫描交替优化/start.cmd) | 扫描法 + 2-opt 与 Or-opt 交替 |
| [多Lambda节约加2opt](04_多Lambda节约加2opt/start.cmd) | 多 λ Clarke–Wright 式节约合并 + 2-opt |
| [扫描后节约合并](05_扫描后节约合并/start.cmd) | 扫描分组 + 节约合并 |
| [取送成对插入](06_取送成对插入/start.cmd) | 取送成对插入 |
