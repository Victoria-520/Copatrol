# 阶段 1 配对基线

> **【需重做】【possible error】历史 Track B 墙钟资料及性能归因。** ABBA 主序160次、BAAB反序160次，镜像 rounds 共320行（包含主序，不再加算），不是当前逻辑实验验收；新代码禁止 CLI 墙钟决策。旧逻辑轨 A/A 可保留该固定版本/工量的正确性证据，不打成时钟错误；跨版本收益须重新实验。

本目录保存整仓仿真的阶段 1 受控对照。主实验使用两份干净检出，原版为 `826a777b467436e460ac0fb35c25bbc9a42623e8`，修复版为 `e57e2d6418af659e05bd087b66d3b8e191cba4f8`。本目录随结果归档提交加入。归档另修复了辅助观察器的采样索引，未更换主实验引擎、命令行、网页或配对脚本。

## 读表

- `comparison.csv` 按预算、工况和策略列出前后变化。`groups.csv` 包括时延、等待年龄、吞吐、积压、恢复和计时。`runs.csv` 采纳 A 轨每对的第一次及 B 轨主序全部运行。`paired.csv` 提供同种子差值。`checks.csv` 保留输入、快照、预约和错误通过计数。
- `summary.json` 记录环境、源码指纹、正式组和逐种子对照。`mirror.json` 包含墙钟主轮与反序复核。`independent.json` 为独立 Python 逐单复算。摘要值用于发现意外改动，不能代替签名或外部信任来源。
- `supplement.json` 收录停车方向对照、浏览器测量、诊断采样、单独的 CSV 回放和生产方向 180 秒结果。`trace180.json` 保留该 65 件 CSV 的逐单结果。旧 Phase 2 数据只供旧停车方向的兼容测试。新增默认方向回归使用真实实现。
- `plain.json` 为单独关闭 04 与 ETA 2B 的双十一联合。`compact-diagnosis.json` 为紧凑图的 8 种隔离条件，不改变默认开关。`execution_means.csv` 的计时带有观察开销，不能与正式 B 轨混用。
- 逐单压缩记录、失败日志、复算脚本与 SHA-256 清单在同批交付的“实验”目录中。表内未保存个人路径或环境变量。新结果请另选目录，避免覆盖历史数据。

## 固定工况与判断

两版各用 20261111 至 20261115。标准 50 辆运输车，日常 12 件/分持续 600 秒，双十一 12 件/分持续 660 秒且 [85,340) 为 30 件/分，持续高峰 30 件/分持续 600 秒。紧凑图 18 辆运输车，8 件/分持续 600 秒。各有 135 秒等效初始积压，在第 0 秒释放。停止投件后观察 120 秒。合成订单来自引擎，逐单确认两版相同再比较。原版在持续高峰使用日常生成器与 30 件/分。固定 CSV 有小数精度差异，另行比较。

D 指 `baseline`。表内的策略 A 指 `combined+04+eta2b`。预算轨道 A、B 与这些策略代号相互独立。把订单标为已送达要求最终卸货完成。超期按到件后 300 秒判断，包括已送迟到和超期未送。两者不得相加来估算总投件。按种子先比较超时更少，再比较送达更多，原版与修复版同策略互比。这里的 300 秒是仿真判断口径。存在违例的结果不参与推荐。

- 逻辑轨设每毫秒 250 单位，联合每轮 200 毫秒等价预算，30 秒前缀。每个条件运行两次和一次独立动作审计，检查每 2 秒的快照。每个版本 40 对，8,518 条逐单比较，14,740 张审计快照。修复版 A/A 完整记录差异 0.0%。同一工况只有五个独立种子。
- 【需重做】【possible error】 真实计时单进程串行。ABBA 序列指直连、联合、联合、直连。BAAB 调转策略和版本的启动次序。每版每工况 5 个种子，每个种子每种策略每轮两次。B 轨未插桩、未审计，修复后的 `passed` 与违例计数保留 `null`。独立逻辑审计不能证明同一墙钟轨迹安全。
- 【需重做】（联合双十一退化须复核；逻辑对照本身非时钟污染） A 轨直连逐单结果未变。联合 20 组有 12 胜、1 平、7 负。双十一平均送达下降 1.6 件。单独恢复反向车位排序可重现标准仓 15 组原始结果，未重现紧凑仓 5 组。没有据此切换默认策略或启动下一阶段。

## 历史复现（固定旧提交；当前版只接受逻辑时钟）

命令在修复版检出根目录执行。令 `../baseline-source` 为干净的原版检出，`../measure` 为全新输出路径。为复核指定哈希，可从交付的 Git 增量包取出对应提交。运行 Node 24.24.0 和 Python 3.12.16，网页测试额外使用 Chromium。正式复核不应使用没有 Git 元数据的导出副本。

```sh
npm ci --ignore-scripts
npm run ci
npm run bench:aa
npx --no-install playwright install chromium
npm run test:e2e
mkdir -p ../measure/paired/browser ../measure/post
S=整仓仿真/scripts
E=../measure
node "$S/stage1-pairs.cjs" logical . "$E/paired/post" ../baseline-source "$E/paired/pre"
node "$S/stage1-pairs.cjs" wall . "$E/paired/post" ../baseline-source "$E/paired/pre"
node "$S/stage1-summary.cjs" "$E/paired" "$E/analysis"
node "$S/stage1-mirror.cjs" run "$E/mirror" ../baseline-source .
node "$S/stage1-mirror.cjs" verify "$E" "$E/analysis"
node "$S/stage1-recorded.cjs" ../baseline-source . "$E/recorded"
node "$S/stage1-plain.cjs" run "$E" "$E/analysis"
node 整仓仿真/cli/experiment-runner.cjs --track=logical --scenario=normal --duration=180 --arm-a=combined+04+eta2b --aa --audit --out="$E/post/frozen180.json"
for id in pre1 post1 post2 pre2 pre3 post3
do
    case "$id" in pre*) repo=../baseline-source ;; post*) repo=. ;; esac
    node "$S/stage1-browser.cjs" "$repo" "$E/paired/browser/$id.json" --screenshot
done
```

在 `e57e2d6` 检出上，使用交付版脚本目录（设置 `FIXED_S` 为该目录的绝对路径）运行补充观察器，避免旧版用浮点数精确取余漏掉第 100 秒。若整批测试的是归档后的新提交，直接使用 `FIXED_S="$S"` 即可。脚本会核对受测仓库的提交号与输入记录。

```sh
node "$FIXED_S/stage1-extras.cjs" "$E/paired" "$E/extras"
node "$S/stage1-evidence.cjs" "$E" "$E/analysis"
```

磁盘中的新对照以实际提交、环境、每份输入摘要为准。禁止修改记录让它们匹配本目录的数字。Windows 与 Ubuntu 工作流已配置，随本次交付的是 macOS 的本地结果。提交流程和物理合规仍有后续阶段的独立验收。

[【需重做】阶段1逐行与补充诊断索引](../../../../说明与报告/实验留档/2026-12-19/需重做_阶段1双轨索引.json)：包括主序/反序、plain、独立CSV及观察计时；逻辑固定实验和真实时钟结论分开，不改原始数表。

> 【需重做】【possible error】320个历史墙钟记录按相同版本/输入工况/seed/策略分80组，各4次。直连40组哈希一致；联合7组（原版3、修订4）哈希不同，normal 20261113修订版29/29/29/29仍有+300超时85/86/86/86。完整7组见[第二次补标](../../../../说明与报告/实验留档/2026-12-19/第二次补标反查与新方向.md)。

## 第三次补核（2026-12-20）
- 【需重做】【possible error】原版 CLI 与受控带 60/60 检查行不同，新版 60/60 一致；固定订单带 A/B 本身不因此判废。
- 【需重做】【possible error】历史 Phase1/2 联合墙钟重复逐单分别41/65、31/65不同，事后逻辑审计不代替实际墙钟轨迹；180秒未有+300/+600成熟单。旧逻辑 A/A 保留。
- 【需重做】七组旧逻辑联合退化均少送且已送单 P50下降；需分别查续段与准入，不能把条件延迟当收益。详见[第三次补标反查](../../../../说明与报告/实验留档/2026-12-19/第三次补标反查-入口一致性与逐单.md)。

## 第四次反查（2026-12-20）
- 【需重做】旧逻辑联合标准仓停投后120秒旧15/15、修订13/15零实卸；双十一60记录均无回到爆单前积压水平。须追查退潮续段与实际OUT，10-4结案不变。
- 【需重做】紧凑仓三因素8组合×5种子，001/101合计少14超时但各仅2胜、1胜；去掉20261112全部7个替代配置新增超时，需定位泊位排序和15A交互，不直接关安全门。
- 【possible error】独立复算85180行是4259原单×20重复权重，非独立样本；compact/20261115停投时旧赢、最终平。按固定两停表口径报。
- 【需重做】类型修复已验证，CI两次3/4成功，仅Windows Node22的task10隔离自检失败、具体子进程原因尚未知。
详见[第四次补标反查](../../../../说明与报告/实验留档/2026-12-19/第四次补标反查-退潮与紧凑仓敏感性.md)。
