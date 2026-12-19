# CoPatrol 分支索引

2026-12-19 更新入口：main 已迁移用户新包的网页双时钟／实验逻辑时钟程序；下方固定提交仅为历史分支索引，不是当前 main 的版本号。运行正式版本用 `main`，通用讨论用 [#5](https://github.com/Victoria-520/Copatrol/issues/5)。功能隔离分支和复现分支不自动合并；下表固定到核验时的提交，不会随分支名漂移。

| 分支 | 核验提交 | 用途 | 处理 |
| --- | --- | --- | --- |
| `agent-collaboration` | [`4026bce8b4`](https://github.com/Victoria-520/Copatrol/commit/4026bce8b4f9dae4e8f1d263196e19c7ad98fd73) | 协作入口 | 保留；交接页和历史任务文件，非正式运行版 |
| `claude/2b-audit` | [`d9f8c4ef63`](https://github.com/Victoria-520/Copatrol/commit/d9f8c4ef63a73c4db6c89159998e1433180b9745) | 历史复验 | 保留；2B 原始脚本和三组观察 JSON，独有证据 |
| `codex/copatrol-audit-fixes-1214` | [`dced87f549`](https://github.com/Victoria-520/Copatrol/commit/dced87f5495f4de34f5077817b6f64c30d4fd1ce) | 历史复验 | 保留；隔离审计源码和原始回执，不能整支合并 |
| `discussion/task09-blocker-table` | [`7bccafb2f9`](https://github.com/Victoria-520/Copatrol/commit/7bccafb2f9f271c9a073fed255978759a0dbcf27) | 已结案讨论 | 保留；文档的固定引用和跨轮／同轮方案结案 |
| `dispatch-performance` | [`6a56a7b4ed`](https://github.com/Victoria-520/Copatrol/commit/6a56a7b4ed6a0e73cfd4d75c2a36851d2c82b185) | 已被主线包含 | 可清理；无独有提交，保留准确恢复点 |
| `main`（历史固定点） | [`ffa84b1377`](https://github.com/Victoria-520/Copatrol/commit/ffa84b13770a0b4823943e23c21083b357e5d9e9) | 正式发布 | 保留；正式仿真和公开档案 |
| `research/ontime-order-count` | [`e77a9d907b`](https://github.com/Victoria-520/Copatrol/commit/e77a9d907baf7b012eeeaf8e32a7d38968abe8e5) | 研究进行中 | 保留；准时率影子比较和自然同点 |
| `review-eta2b-v3-baseline` | [`c4269fe43c`](https://github.com/Victoria-520/Copatrol/commit/c4269fe43c25b07ac0dba005c1196411b731399b) | 历史基线 | 保留；未改的 V3 基线安装包仅此分支持有 |

`dispatch-performance` 在核验时相对主线 0 个独有提交、落后 18；其余历史分支仍含主线没有的报告、脚本或原包。清理分支前保留已核验引用，不以旧 PR 归档或关闭判定代码可删。
