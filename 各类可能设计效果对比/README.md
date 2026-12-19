# CoPatrol 各类可能设计效果对比

> **【需重做】【possible error】早期模块比较**：147条墙钟曾参与决策，99条仅计时或计时排名敏感；历史方案目录逐项标记，旧结果不覆盖。

按《仓库系统候选方案》《算法与功能速查》和 12 月 1 日的《算法候选补充记录》组织。这里是同条件下可分别运行的模块实验。每种方案在自己的文件夹内有算法说明和 Windows CMD 入口，算法共享的公共部分集中在 `_source`。

双击具体方案的 **start.cmd** 看终端演示。双击每组 **compare.cmd** 重跑该组，或用 [check_all.cmd](check_all.cmd) 检查所有入口，用 [compare_all.cmd](compare_all.cmd) 重跑全部对照。需要本机 Python 3.10 或以上，无需安装第三方库。命令执行失败时，窗口显示错误并保留退出码。

双击 [查看可视化.cmd](查看可视化.cmd) 会打开本地窗口。多车协同页可播放实际规划动作，空间寻路页可逐帧查看三条跨区通道的封闭、绕行及恢复，结果页可按场景比较同组算法。运行全量对照后，在结果页点「刷新结果」。

窗口预览可查看 [仓库封路绕行](_viewer/场景预览_封路绕行.png) 和 [大车多步避让](_viewer/场景预览_多车避让.png)。

| 对照 | 方案数 |
|---|---:|
| [初始路线](01_初始路线/README.md) | 6 |
| [滚动ALNS](02_滚动ALNS/README.md) | 4 |
| [故障任务修复](03_故障任务修复/README.md) | 2 |
| [空间寻路](04_空间寻路/README.md) | 2 |
| [异步协同与多车体](05_异步协同与多车体/README.md) | 4 |
| [泊位与充电](06_泊位与充电/README.md) | 2 |
| [软分区与空车](07_软分区与空车/README.md) | 2 |
| [执行顺序](08_执行顺序/README.md) | 2 |
| [数据与等待估时](09_数据与等待估时/README.md) | 3 |
| [发车等批](10_发车等批/README.md) | 2 |
| [直达与中转](11_直达与中转/README.md) | 2 |

[实测结果总表](实测结果/全部/README.md)、[原始 JSON](实测结果/全部/runs.json) 和 [指标 CSV](实测结果/全部/metrics.csv) 由本机实跑生成。各组在同一组输入和种子下比较，实验秒与墙钟毫秒分开记录。各组使用合成数据；不同组的完成时间与算力开销不可直接相加。

当前把空间算法、滚动调度、让行、预约、执行与估时分别验证。LSRP* 两项、Lazy-CPBS 及 BTPG-max 的实验范围以各组 README 为准。完整异步仓库系统、完整论文求解器、实机拖挂尚需继续实现与联调。

各组可用 `start.cmd --mode test` 单独核查，`start.cmd --mode bench --json` 输出机器可读结果。若修改源码，再运行总对照以更新结果。

算法参考可按层查看 [D* Lite](https://idm-lab.org/bib/abstracts/papers/aaai02b.pdf)、[ALNS 算子选择](https://alns.readthedocs.io/en/latest/api/select.html)、[LSRP*](https://arxiv.org/abs/2611.10363)、[LSRP*-LA](https://arxiv.org/abs/2611.33793)、[Lazy-CPBS](https://arxiv.org/abs/2611.30874)、[BTPG-max](https://ojs.aaai.org/index.php/AAAI/article/view/40213) 和 [最小费用流](https://developers.google.com/optimization/flow/mincostflow)。

### 逻辑预算（历史结果不覆盖）
独立实验的决策只按确定性工作量：上层每一名义预算单位为 100 个算法检查点，子阶段共享计数；协同搜索按已有扩展上限，泊位精确搜索最多 4096 个节点。墙钟仅作耗时统计。新的套件输出写入 `逻辑预算结果/`；`实测结果/` 仍是历史墙钟配置，不与新运行直接合并或判收益。
