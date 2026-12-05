"""CoPatrol algorithm configuration and module experiment launcher."""

import json
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
from threading import Thread
import tkinter as tk
from tkinter import ttk
from tkinter.scrolledtext import ScrolledText


SIMULATION = Path(__file__).resolve().parent
EXPERIMENTS = SIMULATION.parent / "各类可能设计效果对比"
COMMIT_WINDOWS = ("", "20", "25", "30")
OPTIONS = {
    "冷启动构造": (
        ("sweep_savings", "扫描分组＋节约合并"),
        ("sweep_2opt", "扫描法＋2-opt"),
        ("sweep_oropt", "扫描法＋Or-opt"),
        ("sweep_alternate", "扫描法＋2-opt 与 Or-opt 交替"),
        ("savings_2opt", "多 λ 节约法＋2-opt"),
    ),
    "在线调度": (
        ("roulette_rrt", "regret-2＋ALNS（轮盘／记录阈值）"),
        ("ucb_rrt", "regret-2＋ALNS（UCB／记录阈值）"),
        ("roulette_sa", "regret-2＋ALNS（轮盘／模拟退火）"),
        ("ucb_sa", "regret-2＋ALNS（UCB／模拟退火）"),
    ),
    "故障订单接管": (
        ("fault_local", "受影响订单＋regret-2 局部重插"),
        ("fault_sisr", "regret-2＋SISR 式连续片段修复"),
    ),
    "空间寻路": (
        ("dstar_lite", "全程 D* Lite"),
        ("dijkstra_dstar", "Dijkstra 初始化＋D* Lite 维护"),
    ),
    "多车协同": (
        ("lsrp_star_swap", "LSRP*-SWAP（优先方案，待正式实现）"),
        ("lacam_star", "LaCAM*（备用方案，待异步适配）"),
    ),
}
SCENARIOS = {
    "sustained": "持续进件",
    "fault_sustained": "持续进件＋故障",
    "static_many_starts": "同目标多起点",
    "gate_repair": "通道封闭与恢复",
    "large_warehouse": "大图封路",
}
METRICS = {
    "upper": (
        ("arrived", "到货", "件"), ("delivered", "送达", "件"),
        ("backlog", "期末积压", "件"), ("p95_delivery_s", "送达 P95", "秒"),
        ("p95_planning_ms", "规划 P95", "毫秒"),
    ),
    "spatial": (
        ("states", "空间状态", "个"), ("oracle_matches", "核对一致", "次"),
        ("queries", "总查询", "次"), ("first_result_ms", "首解", "毫秒"),
        ("warm_p95_ms", "后续查询 P95", "毫秒"),
    ),
}


def run_module(module, variant, *extra):
    script = EXPERIMENTS / "_source" / module / "experiment.py"
    result = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", str(script), "--variant", variant,
         "--mode", "bench", "--json", *extra],
        cwd=script.parent, capture_output=True, encoding="utf-8", timeout=45,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or f"实验退出码 {result.returncode}")
    report = json.loads(result.stdout)
    if report.get("variant") != variant or not report.get("rows"):
        raise ValueError("实验结果与所选算法不匹配。")
    return report


def format_row(module, row):
    values = row["metrics"]
    labels = [SCENARIOS.get(row["scenario"], row["scenario"]), f"种子 {row['seed']}"]
    for key, label, unit in METRICS[module]:
        value = values.get(key)
        if value is None:
            continue
        if isinstance(value, float):
            value = f"{value:.2f}"
        labels.append(f"{label} {value}{unit}")
    return "  ·  ".join(labels)


class SetupWindow:
    def __init__(self, root):
        self.root = root
        self.messages = Queue()
        self.selectors = {}
        root.title("CoPatrol｜算法组合入口")
        root.geometry("1000x740")
        root.minsize(790, 620)
        panel = ttk.Frame(root, padding=(24, 20))
        panel.pack(fill="both", expand=True)
        ttk.Label(panel, text="算法组合", font=("Microsoft YaHei UI", 20, "bold")).pack(anchor="w")
        ttk.Label(panel, text="选择正式候选并运行分层试验。各层指标来自独立场景。"
                  ).pack(anchor="w", pady=(5, 16))

        choices = ttk.Frame(panel)
        choices.pack(fill="x")
        choices.columnconfigure(1, weight=1)
        for row, (stage, options) in enumerate(OPTIONS.items()):
            ttk.Label(choices, text=stage, width=14).grid(row=row, column=0, sticky="w", pady=4)
            field = ttk.Combobox(choices, state="readonly", values=[label for _, label in options])
            field.grid(row=row, column=1, sticky="ew", pady=4)
            field.current(0)
            self.selectors[stage] = field
        commit_row = len(OPTIONS)
        ttk.Label(choices, text="承诺窗口", width=14).grid(row=commit_row, column=0, sticky="w", pady=4)
        self.commit_window = ttk.Combobox(
            choices, state="readonly",
            values=["场景设定", *(f"{seconds} 秒（联调）" for seconds in COMMIT_WINDOWS[1:])],
        )
        self.commit_window.grid(row=commit_row, column=1, sticky="ew", pady=4)
        self.commit_window.current(0)

        ttk.Label(panel, wraplength=740,
                  text="整仓入口带入空间寻路与承诺窗口选择。上层和空间层可运行模块试验，多车协同候选等待接入。"
                  ).pack(anchor="w", pady=(12, 5))
        controls = ttk.Frame(panel)
        controls.pack(fill="x", pady=(5, 13))
        self.run_button = ttk.Button(controls, text="运行所选模块", command=self.start_run)
        self.run_button.pack(side="left")
        ttk.Button(controls, text="按所选空间算法打开整仓",
                   command=self.open_warehouse).pack(side="left", padx=(12, 0))
        self.status = tk.StringVar(value="就绪")
        ttk.Label(controls, textvariable=self.status).pack(side="right")

        self.output = ScrolledText(panel, wrap="word", font=("Microsoft YaHei UI", 10),
                                   padx=12, pady=9, state="disabled", relief="solid",
                                   borderwidth=1, background="#ffffff", foreground="#17293a")
        self.output.tag_configure("heading", foreground="#14567a",
                                  font=("Microsoft YaHei UI", 10, "bold"))
        self.output.pack(fill="both", expand=True)
        root.after(80, self.poll_results)

    def selected(self):
        return tuple(OPTIONS[name][field.current()] for name, field in self.selectors.items())

    def append(self, text, tag=None):
        self.output.configure(state="normal")
        self.output.insert("end", text, tag)
        self.output.configure(state="disabled")
        self.output.see("end")

    def open_warehouse(self):
        stage = "空间寻路"
        variant, _ = OPTIONS[stage][self.selectors[stage].current()]
        seconds = COMMIT_WINDOWS[self.commit_window.current()]
        try:
            subprocess.Popen(
                [os.environ.get("COMSPEC", "cmd.exe"), "/d", "/c", "launch.cmd", "", variant, seconds],
                cwd=SIMULATION, stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as error:
            self.append(f"打开整仓失败\n{error}\n")

    def start_run(self):
        selected = self.selected()
        self.append("\n本次组合\n", "heading")
        for (stage, _), (_, label) in zip(OPTIONS.items(), selected):
            self.append(f"{stage}　{label}\n")
        self.run_button.state(["disabled"])
        for field in self.selectors.values():
            field.state(["disabled"])
        self.status.set("运行中…")
        Thread(target=self.evaluate, args=(tuple(key for key, _ in selected[:4]),), daemon=True).start()

    def evaluate(self, selection):
        cold, online, fault, spatial = selection
        jobs = [
            ("上层调度｜4 车，两种持续进件场景", "upper", online,
             ("--constructor", cold, "--fault-repair", fault,
              "--seed", "23", "--seed", "41")),
            ("空间寻路｜单车与通道变化", "spatial", spatial, ()),
        ]
        failures = 0
        for title, module, variant, flags in jobs:
            self.messages.put(("heading", f"\n{title}\n"))
            try:
                if module == "upper":
                    for scenario in ("sustained", "fault_sustained"):
                        report = run_module(module, variant, *flags, "--scenario", scenario)
                        if report.get("configuration") != {"constructor": cold, "fault_repair": fault}:
                            raise ValueError("上层实验返回的构造或故障策略与所选组合不一致。")
                        self.send_rows(module, report)
                else:
                    self.send_rows(module, run_module(module, variant, *flags))
            except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
                failures += 1
                self.messages.put(("result", f"运行失败\n{error}\n"))
        self.messages.put(("done", "完成，有运行错误" if failures else "分层试验完成"))

    def send_rows(self, module, report):
        lines = [format_row(module, row) for row in report["rows"]]
        self.messages.put(("result", "\n".join(lines) + "\n"))

    def poll_results(self):
        try:
            while True:
                kind, value = self.messages.get_nowait()
                if kind == "done":
                    self.status.set(value)
                    self.run_button.state(["!disabled"])
                    for field in self.selectors.values():
                        field.state(["!disabled"])
                else:
                    self.append(value, "heading" if kind == "heading" else None)
        except Empty:
            pass
        self.root.after(80, self.poll_results)


if __name__ == "__main__":
    root = tk.Tk()
    SetupWindow(root)
    root.mainloop()
