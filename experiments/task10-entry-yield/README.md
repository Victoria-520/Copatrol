# 第 10 项：入口换序隔离实验

> **【需重做】【possible error】旧入口换序真实时钟决策与净耗时资料。** 现已迁移逻辑工量；公开烟测不证明净收益，三个私有固定例缺原件待重验；仍默认关，不改旁单代价和原子提交约束。

实验代码在此单独保留，不被正式启动器、Worker 或默认场景加载。RT 不在这个目录。

用 Node.js 24，从仓库运行（`<固定例目录>` 指保留的本机隔离包内 side-cost 目录，含 cases/positive.json；快照和实验回执不随 Git 发布）：

    node experiments/task10-entry-yield/stage.cjs 整仓仿真/engine <固定例目录>
    node experiments/task10-entry-yield/stage.cjs 整仓仿真/engine <固定例目录> --on

默认或 --off：不尝试换序，确认原案与实际 OUT。--on：只跑三组固定例。两种方式都在临时副本工作，不改正式文件、不跑整仓。开关对应 entryYield、entryYieldBlockingFirst、entryYieldSideCost 同时打开；一辆候选、60 逻辑毫秒（不是墙钟截止）。启动器只针对已核对代码形状，当主线改动与之冲突时拒绝，而不是覆盖主线。

未随目标案提交的旁单退路即使同表可行，也仅是试算；不能以固定例 94.302 分认定整仓净收益。新预算仅按确定性工作量；墙钟只记录，历史 60 ms 回执不能当作逻辑预算复验。不宣称墙钟硬上界。
仅检验当前正式引擎的衔接时运行 `node experiments/task10-entry-yield/stage.cjs 整仓仿真/engine --prepare-only --on` 和同命令的 `--off`。脚本在临时目录注入观测点，校验语法，执行一笔合成发货并检查卸货，成功后清除临时副本。这个自检不需要 `cases/positive.json`，也不能替代三组历史固定例。两车试算现在只在正式 `Reservations` 中追加和回滚，旁单候选间按各自原始时间区间逐对比较。
