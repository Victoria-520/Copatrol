# CoPatrol Windows 仿真修复与验证

2026-12-14 · 工作分支 `codex/copatrol-audit-fixes-1214`

本轮修复覆盖货权、路线锁、改站、预约、缓存、候桩能耗及评分。**83 个固定场景中，205 项检查通过**，包含逐场景执行检查和针对性业务断言。旧 5 的调整限于完整报价内的同站等长时段。跨批换单仍需取得所有受影响件的成对报价。

[任务页](../audit-fixes-1214.md) · [原审查报告](before/01_独立审查报告.md) · [原核验矩阵与缺档](before/02_核验矩阵与缺档.md) · [浏览器回执](evidence/test3.json) · [断言](checks.cjs)

## 核验来源

- 基准来自共享提交 `4026bce` 的 [Windows 公开资料包](../current-materials-20261214/当前资料.zip)。在 `35445c5` 落盘原始引擎和组合模块。修复代码与最终受控回执在 `c9b8979`，可从两提交的 src 差异逐行审阅。
- 核验环境为 Windows x64、Node 22.23.2、Chrome 158.0.8127.109、Playwright 1.62.1。浏览器离线创建两个 Blob Worker，分别装载组合源码与基础引擎。每个场景创建独立 World，按序运行。时间记录见回执 start、end 和 elapsedMs。计时值只用于检查预算和诊断。
- 默认联合固定例取包内仓库地图与 S 型 Q0、Q1，受控起点 (4, 7.4)、(4, 9.8)。单件 one 在第 1 秒进入 IN04，1.5 秒决策，送往 OUT07。承诺窗 40 仿真秒，搜索 135 ms，整轮 200 ms，备车切片 25 ms。输入为固定记录，随机种子不适用。每例脚本由 [cases.cjs](cases.cjs) 和 before 目录中探针构成。完整场景脚本指纹为 caseDigest。
- 普通正反例沿用受控候选和预热。修改同一对象、插入新承诺等反例在明确的函数边界注入。自然发生频率未知。nativeOpen 与 nativeTree 恢复原生候选，nativeOff、nativeOn、clockTree 使用实际仿真时钟和原生挡车探测。三组时钟例在 60 秒内都由 Q0 实卸，时刻均为 32.1697 秒。
- 文中的取货时刻指实际装货完成，OUT 指最终卸完。单件轨迹 trace 依次为时刻、物理车、动作、订单、登记车、动作站、订单终点。判断完成还要核对 out、计数和异常。多轮的 writer 仅为最后一次写入返回值，首轮须读 extra.first、observed、extra.log。以下均为仿真秒。

## 七组发现、修复和结果

| 优先级与原问题 | 代码处理 | 修复后证据，均可在 test3.json 的 cases 下检索 |
|---|---|---|
| P0-1 拒换后按过期货权出车，覆盖原车锁或用不足电量执行 | 重新准备原案，写前复核车辆、订单和载荷，取卸前核对实际货权。临时动作结束后恢复待续段订单 | owner、reassigned、battery 首轮无错误提交。recoverHandoff 由 Q1 在 10.9162 取、31.0650 卸。recoverLock 保留 1.5–4.5 的锁，下一轮关 2B 后 Q0 在 16.8714 取、30.7581 卸。repeatedLock 持续加锁，22.5 秒仍待续段，0 实卸 |
| P0-2 OUT07 改为 OUT08 后沿用旧计划导致交付异常 | 对原件和运输任务核对取送点、时长、载荷、放行时刻及适配数据。目的地改变后重新生成候选 | dest 拒绝旧路线。recoverDestination 首轮拒绝，下一轮关闭 2B 并恢复原生候选，Q0 于 13.8714 取，44.5995 在 OUT08 实卸 |
| P1-1 两次报价间同表变化未被识别 | 原案证明绑定同表记录和桶成员关系，报价后与发布前重核。用单表追加和失败撤销替换复制整张表 | earlyTable、same、cell 都由 Q0 在 26.2581 实卸。crossed 首轮真冲突零提交，下轮 Q1 在 24.8029 实卸。identity 校验表身份、原车停车、备车路径及新停车记录 |
| P1-2 候桩等待漏算 | 同时核对等待后 10 点配送退路和 2 点充电门槛，按候位延迟扩充充电时段再查预约。静止等待每秒 0.003 点，计划内外分别按实际覆盖区间结算 | energyTravel 预计到桩 9.74935，拒绝配送。改走充电，候位 132.4074 秒，14.90415 → 14.50693，到桩 11.74044。lowCharge 拒绝排队后低于 2 点的路线。elapsed 核对重复采样 |
| P1-3 联合树或搜索缓存更新误拒换车 | 到发布时依据最新搜索树、转移缓存与动作键计算改动，保留业务状态和期限校验 | tree、nativeOpen、nativeTree 与 control 均仅报价一次，Q1 在 9.4162 取、23.3029 卸。triggerOff 由 Q0 在 12.3714 取、26.2581 卸 |
| P1-4 同站换序减少一次超时却加罚 38.242 分 | 保留原序作为评分基准，合计分段迟到罚分必须严格降低，维持原有禁止新增超时及准时余量保护 | sameOff、sameOn 均为 1203.490 分，原先换序 1241.731 分。两单在 511.4248 和 518.0914 实卸，仍有两单超时。base_stockDirect 与基础旁路一致 |
| P2 旧 5 正常第二笔缺少同覆盖范围的替案 | 从第二笔已完成报价内复用同 OUT、同姿态、连续且等长的作业时段，核对完整原件集合和预约。记录可比、不完整、采用次数 | secondOff → secondOn，受影响两单 29.1674 → 23.5628 分，第一笔、预约摘要和路线报价次数相同。bothOn 与 onlyAtService 的实卸完全一致。old5、old5off 跨批缺报价时保持原派单 |

### 试验条件与限制

- 同站例用日常 12 档、直派、D* Lite、就近待命，固定到单 1 与 213，480 秒派车，600 秒两单清尾。按进件 +300 秒参考线，迟到分段点为 10、15、60、120 秒，边际为 1、2、3、5、8，迟到 2–5 秒线性增加 0–10 附加分。
- 旧 5 正例固定到单 1、386、393，650 秒一次调度，1100 秒观察。首单 Q0 在 686.3903 实卸。单独核对第二笔时，两臂都关闭到站换序。Q1 的 A1 从 691.1147 延至 697.7814，A2 从 697.7814 提前至 691.1147。启用到站换序后两种策略得到同一结果。另一个四单跨批例只调度一轮，SLA 口径未知，1100 秒仍有 2 件未送。
- 04 与 2B 共存例 pairOn、pairOff 的甲乙实际 OUT 都为 299.6957、301.6957，触发的是原案。15A 静态表命中后新增 IN04 占用仍拦截提交。futureOn、futureOff 的未来障碍例都于 11.6817 实卸，current、beforeRelease 均拒绝。充电同桩和异桩共道例各完成两次充电。可选直派双车预览只覆盖回退和预约恢复，真实成功改派仍待验证。
- 实际预约表变动、预算耗尽和计划锁均可使本轮原案也无法提交。expiryStock 首轮到期后保留货权，下一轮关闭 2B，Q0 在 27.7581 实卸。expiry 继续开启时由 Q1 在 24.8029 实卸。
- 公开包缺正式 Windows 页面和完整 Worker，待接入方核对真实页面、旧版入口和回滚。大规模长时运行、自然命中率、整仓收益、所有车辆全时段独立碰撞审计均待验证。历史 117、119 和强制旧 5 的 [逐单复算](before/counts.json) 仅供追溯。

## 文件与复现

在本目录运行。离线读回使用 Python 3.12 以上与 Node 22。浏览器复跑还需本机 Chrome 和可由 Node 解析的 playwright。本次使用的 Python 版本为 3.14.7。

~~~powershell
python verify-release.py
node checks.cjs evidence/test3.json
node test.cjs local-run.json
~~~

第一条核对公开压缩包、源码和场景指纹、回执断言，并在临时目录用合成 Worker 外壳核对构建和版本拒绝。第二条只读取已有结果。第三条实际运行 Chrome，输出文件须为新文件。墙钟预算受预热和机器负载影响。若没有进入 ready，请保留该次记录，标记未覆盖对应写入点。

- [组合调度器](src/实现/ETA2B/warehouse-04-eta2b.opt-in.js) 包含 prepareStock04、witnessCalendar、orderStamp、stageController 和 publish。基础联合支路见 [coordination-world.js](src/实现/Windows已核引擎/coordination-world.js)。
- [仿真引擎](src/实现/Windows已核引擎/simulation.js) 包含 prepareDeliveryPrefix、beginBookingAppend、canRechargeFrom、charge、advance、equivalentOutQuotes、decideEtaSameOutAtBoundary。
- [首次回归](evidence/test1.json) 中 4 项失败，发现锁结束丢单、同站救回掩盖第二笔差异和双车预览条件不成立。[第二次回归](evidence/test2.json) 中 1 项失败，探针每轮续锁导致末次结束时刻覆盖首次时刻。最终将单次锁、连续锁分别检验，同时保留开关共同作用与不同交付口双车预览。phase 文件为各阶段诊断。
- [测试入口](test.cjs) · [用例](cases.cjs) · [断言](checks.cjs) · [修复前逐单数据](before/orders.csv) · [修复前测试说明](before/03_复现说明.md)

## 构建 Windows 隔离副本

适用于已经安装 2026-12-14 ETA 2B 的仿真目录。将下面两个目录参数替换为现有仿真目录和新的同级目录。

~~~powershell
python build-copy.py ./simulation ./simulation-audit
~~~

[构建工具](build-copy.py) 核对 9 个引擎文件和正式 Worker 的 SHA-256，保留原页面引导代码，在新目录写入修复后的组合模块、simulation.js 和 coordination-world.js。旧 Worker 预期摘要为 `757c644fb8d92ce50655417821c78009c980d12c80c76a7ce72c1b54bfebf065`。版本不符会停止。对照时从新目录启动页面，回退时关闭该页面，再从原目录启动。独立关闭 2B 使用新场景配置 `eta2b=false`。
