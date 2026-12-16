# 第 10 项：入口换序隔离实验

实验代码在此单独保留，不被正式启动器、Worker 或默认场景加载。RT 不在这个目录。

用 Node.js 24，从仓库运行（`<固定例目录>` 指保留的本机隔离包内 side-cost 目录，含 cases/positive.json；快照和实验回执不随 Git 发布）：

    node experiments/task10-entry-yield/stage.cjs 整仓仿真/engine <固定例目录>
    node experiments/task10-entry-yield/stage.cjs 整仓仿真/engine <固定例目录> --on

默认或 --off：不尝试换序，确认原案与实际 OUT。--on：只跑三组固定例。两种方式都在临时副本工作，不改正式文件、不跑整仓。开关对应 entryYield、entryYieldBlockingFirst、entryYieldSideCost 同时打开；一辆候选、60 ms。启动器只针对已核对代码形状，当主线改动与之冲突时拒绝，而不是覆盖主线。

未随目标案提交的旁单退路即使同表可行，也仅是试算；不能以固定例 94.302 分认定整仓净收益。不宣称 60 ms 硬上界。