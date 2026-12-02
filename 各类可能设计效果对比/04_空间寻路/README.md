# 空间寻路

同组使用相同有向位置与朝向状态图、起终点和变更事件。包含转向、倒车、路况与车体通行限制的等效秒数。使用独立正向 Dijkstra 检查代价和可达性。空间结果不含多车预约。

双击 [compare.cmd](compare.cmd) 跑本组全部方案。对照使用固定场景和种子。

| 方案 | 做法 |
|---|---|
| [Dijkstra初始化加DStar维护](01_Dijkstra初始化加DStar维护/start.cmd) | 反向 Dijkstra 完整初始化 + D* Lite 动态维护 |
| [全程DStarLite](02_全程DStarLite/start.cmd) | 全程 D* Lite |
