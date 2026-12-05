"""CoPatrol native map replay and experiment comparison."""
import argparse
from collections import defaultdict
from statistics import mean
import tkinter as tk
from tkinter import ttk

from replay_data import (COORDINATION, SCENARIO_NAMES, SPATIAL, coordination,
                       manifest, results, self_test, spatial, vehicles_at)


BG = "#edf2f8"
INK = "#152439"
MUTED = "#405875"
BLUE = "#146bdb"
PANEL = "#ffffff"
MAP = "#101c2f"
FLOOR = "#233751"
SLOW = "#594b2c"
WALL = "#17263b"
BLOCK = "#f26358"
GRID = "#344b69"
ROBOT = ("#53b1fd", "#f8bf5c", "#67d7a0", "#c994f5")
SWEEP = ("#284c75", "#66502c", "#21513e", "#4e3d6d")
FONT = "Microsoft YaHei UI"
STATUS = {
    "solved": "通过联合占用校验",
    "budget_exhausted": "规划预算耗尽",
    "no_plan_within_horizon": "在当前搜索时域内未找到方案",
    "no_plan_under_priorities": "在当前优先关系下未找到方案",
    "no_priority_plan": "在尝试的优先关系中未找到方案",
}
METRICS = {
    "delivered":"最终送达件数", "arrived":"已到达件数", "released":"释放订单数",
    "backlog":"观测末积压", "waiting_or_in_transit":"待处理或在途",
    "backlog_parcel_seconds":"累计积压（件·秒）", "mean_delivery_s":"平均送达耗时（秒）",
    "mean_completed_s":"已送达订单平均耗时（秒）", "p95_delivery_s":"送达耗时 P95（秒）",
    "p95_planning_ms":"规划耗时 P95（毫秒）", "first_result_ms":"首次结果耗时（毫秒）",
    "warm_p95_ms":"后续查询 P95（毫秒）", "cold_assigned":"初始已分派",
    "valid":"核验通过比例", "makespan_ticks":"完成时刻（时间刻度）",
    "elapsed_ms":"规划与校验耗时（毫秒）", "accepted":"接纳次数", "pending":"待排作业数",
    "empty_travel_s":"空驶时间（秒）", "queue_seconds":"等候合计（秒）",
    "finish_s":"执行结束时刻（秒）", "reversals":"实际换序数",
    "eta_mae_s":"预计完成时间平均绝对误差（秒）",
    "decision_p95_ms":"决策 P95（毫秒）", "hub_handoffs":"真实中转交接数",
}


def font(size=10, bold=False):
    return FONT, size, "bold" if bold else "normal"


def display(n, metric):
    return f"{n:.1%}" if metric == "valid" else f"{n:.4g}"


class MapPanel:
    def __init__(self, parent, kind, cases):
        self.kind = kind
        self.scenes = COORDINATION if kind == "coordination" else SPATIAL
        self.variants = {r["name"][3:]: r["key"] for r in cases}
        self.reverse_scenes = {label: key for key, label in self.scenes.items()}
        self.playing = False
        self.after_id = None
        self.f = ttk.Frame(parent, padding=(18, 16, 18, 14))
        self.f.pack(fill="both", expand=True)
        row = ttk.Frame(self.f)
        row.pack(fill="x", pady=(0, 12))
        self.scene = tk.StringVar(value=next(iter(self.reverse_scenes)))
        variants = list(self.variants)
        self.method = tk.StringVar(value=variants[1 if kind == "coordination" else 0])
        self.seed = tk.StringVar(value="0" if kind == "coordination" else "17")
        for label, variable, values, width in (
            ("场景", self.scene, tuple(self.reverse_scenes), 23),
            ("算法", self.method, variants, 24),
            ("种子", self.seed, (0,1,2) if kind == "coordination" else (17,73,103), 5),
        ):
            ttk.Label(row, text=label).pack(side="left", padx=(0, 6))
            box = ttk.Combobox(row, state="readonly", textvariable=variable, values=values, width=width)
            box.pack(side="left", padx=(0, 16))
            box.bind("<<ComboboxSelected>>", self.load)

        body = ttk.Frame(self.f)
        body.pack(fill="both", expand=True)
        canvas = self.canvas = tk.Canvas(body, bg=MAP, highlightthickness=0, width=610, height=360)
        canvas.pack(side="left", fill="both", expand=True)
        canvas.bind("<Configure>", self.draw)
        side = tk.Frame(body, bg=PANEL, width=260)
        side.pack(side="right", fill="y", padx=(14, 0))
        side.pack_propagate(False)
        self.banner = tk.Label(side, bg=PANEL, fg=INK, font=font(15, True), text="当前帧",
                               wraplength=220, justify="left", anchor="w")
        self.banner.pack(fill="x", padx=16, pady=(17, 8))
        self.stats = tk.Label(side, bg=PANEL, fg=MUTED, font=font(10), justify="left", anchor="nw",
                              wraplength=225)
        self.stats.pack(fill="both", expand=True, padx=16)
        legend = ("彩色车体 · 对应车辆\n浅色虚线框 · 目标格\n同色阴影 · 本动作扫过范围\n红格 · 已预约或故障占位\n棕格 · 慢速格"
                  if kind == "coordination" else
                  "蓝线 · 本轮查询路线\n蓝点 · 查询起点与朝向\n绿框 · 目标泊位\n红线 · 封闭的跨区边\n棕格 · 慢速地板\n深色格 · 货架或太窄的位置")
        tk.Label(side, text=legend, bg=PANEL, fg=MUTED, font=font(9),
                 justify="left", anchor="w").pack(fill="x", padx=16, pady=15)

        control = ttk.Frame(self.f)
        control.pack(fill="x", pady=(12, 0))
        self.button = ttk.Button(control, text="▶ 播放", width=9, command=self.toggle)
        self.button.pack(side="left")
        ttk.Button(control, text="上一步", width=8, command=lambda: self.step(-1)).pack(side="left", padx=(8,4))
        ttk.Button(control, text="下一步", width=8, command=lambda: self.step(1)).pack(side="left", padx=(0,12))
        self.frame = tk.DoubleVar(value=0)
        self.slide = ttk.Scale(control, from_=0, to=1, variable=self.frame, command=self.draw)
        self.slide.pack(side="left", fill="x", expand=True)
        self.counter = ttk.Label(control, width=17, anchor="e")
        self.counter.pack(side="right")
        self.loaded = False
        self.load()

    def load(self, _=None):
        self.stop()
        self.loaded = False
        self.banner.configure(text="正在载入场景")
        self.f.update_idletasks()
        key = self.reverse_scenes[self.scene.get()]
        variant = self.variants[self.method.get()]
        try:
            if self.kind == "coordination":
                self.world, self.outcome, self.measure = coordination(key, int(self.seed.get()), variant)
                self.maximum = self.measure.get("makespan_ticks", 0)
            else:
                self.case, self.frames, self.init_ms = spatial(key, int(self.seed.get()), variant)
                self.maximum = len(self.frames)-1
        except Exception as error:
            self.canvas.delete("all")
            self.banner.configure(text="场景载入失败")
            self.stats.configure(text=str(error))
            return
        self.slide.configure(to=max(1, self.maximum))
        self.button.configure(state="normal" if self.maximum else "disabled")
        self.slide.state(["!disabled"] if self.maximum else ["disabled"])
        self.frame.set(0)
        self.loaded = True
        self.draw()

    def stop(self):
        self.playing = False
        if self.after_id is not None:
            self.f.after_cancel(self.after_id)
            self.after_id = None
        self.button.configure(text="▶ 播放")

    def toggle(self):
        if self.playing:
            self.stop()
            return
        if not self.loaded or not self.maximum:
            return
        if self.frame.get() >= self.maximum:
            self.frame.set(0)
            self.draw()
        self.playing = True
        self.button.configure(text="Ⅱ 暂停")
        self.after_id = self.f.after(595, self.advance)

    def advance(self):
        self.after_id = None
        if not self.playing:
            return
        self.step(1)
        if self.frame.get() >= self.maximum:
            self.stop()
        elif self.playing:
            self.after_id = self.f.after(595, self.advance)

    def step(self, delta):
        if self.loaded:
            self.frame.set(max(0, min(self.maximum, round(self.frame.get()) + delta)))
            self.draw()

    def draw(self, _=None):
        if not self.loaded:
            return
        canvas = self.canvas
        canvas.delete("all")
        index = min(self.maximum, round(self.frame.get()))
        if self.kind == "coordination":
            world = self.world
            width = max(x for x, _ in world.floor) + 1
            height = max(y for _, y in world.floor) + 1
            floor, slow = world.floor, world.slow
        else:
            layout = self.case.layout
            width, height = layout.width, layout.height
            floor, slow = self.case.graph.cells, layout.slow
        cw, ch = max(canvas.winfo_width(),60), max(canvas.winfo_height(),60)
        unit = min((cw-36)/width, (ch-42)/height, 110)
        ox, oy = (cw-unit*width)/2, (ch-unit*height)/2

        def cell(coord, fill, outline="", inset=0, **more):
            x,y = coord[:2]
            canvas.create_rectangle(ox+x*unit+inset,oy+y*unit+inset,
                                    ox+(x+1)*unit-inset,oy+(y+1)*unit-inset,
                                    fill=fill,outline=outline,**more)

        def center(coord):
            return ox+(coord[0]+.5)*unit, oy+(coord[1]+.5)*unit

        gap = .45 if unit > 8 else 0
        for y in range(height):
            for x in range(width):
                here = (x,y)
                cell(here, WALL if here not in floor else SLOW if here in slow else FLOOR, inset=gap)
        if self.kind == "coordination":
            self.draw_coordination(index, cell, center, unit)
        else:
            self.draw_spatial(index, cell, center, unit)
        self.counter.configure(text=f"{index + 1} / {self.maximum + 1} 帧")

    def draw_coordination(self, index, cell, center, unit):
        world, outcome, m = self.world, self.outcome, self.measure
        canvas = self.canvas
        paused = []
        for reservation in world.fixed:
            if reservation.begin <= index < reservation.end:
                paused.append("故障占位" if reservation.name == "disabled" else "前序动作占位")
                for xy in reservation.cells:
                    cell(xy, BLOCK, inset=2)
                    if unit > 25:
                        canvas.create_text(*center(xy), text="×", fill="white", font=font(20, True))
        lines = [f"仿真时间刻度  {index}", f"地图  {max(x for x,_ in world.floor)+1} × {max(y for _,y in world.floor)+1}",
                 f"搜索展开  {m['expansions']}", "", STATUS.get(outcome.status, outcome.status)]
        if outcome.plan is None:
            lines.extend(("", "展示起始布置与占位，当前没有通过校验的轨迹可播放。"))
        for i, (vehicle, position, action, name) in enumerate(vehicles_at(world, outcome, index)):
            color = ROBOT[i % len(ROBOT)]
            if action:
                for xy in action.cells:
                    cell(xy, SWEEP[i % len(SWEEP)], color, inset=3, dash=(2,3))
            for xy in vehicle.footprint(vehicle.goal):
                cell(xy, "", color, inset=2, dash=(5,3), width=2)
            for xy in vehicle.footprint(position):
                cell(xy, color, MAP, inset=min(8, unit*.1), width=1)
            canvas.create_text(*center(position), text=vehicle.name, fill=MAP, font=font(14,True))
            if action and action.source != action.target:
                x,y = center(action.source)
                tx,ty = center(action.target)
                canvas.create_line((x+tx)/2,(y+ty)/2, tx,ty, fill=color, width=4, arrow="last")
            goal = f"{vehicle.goal[0]},{vehicle.goal[1]}"
            line = f"{vehicle.name}   {name}   → ({goal})"
            if action:
                line += f"  [{action.begin}, {action.end})"
            lines.append(line)
        lines.extend(paused)
        self.banner.configure(text=self.scene.get())
        self.stats.configure(text="\n".join(lines))

    def draw_spatial(self, index, cell, center, unit):
        frame = self.frames[index]
        canvas = self.canvas
        points = []
        for pose in frame["poses"]:
            pt = center(pose)
            if not points or points[-1] != pt:
                points.append(pt)
        if len(points) >= 2:
            canvas.create_line(*[coordinate for pt in points for coordinate in pt], fill=ROBOT[0],
                               width=max(2,min(4,unit*.2)), joinstyle="round", capstyle="round")
        for left,right in frame["closed"]:
            x1,y = center(left)
            x2,_ = center(right)
            cx = (x1+x2)/2
            canvas.create_line(cx,y-unit*.43,cx,y+unit*.43,fill=BLOCK,width=max(2,min(5,unit*.3)))
        start, goal = frame["start"], frame["goal"]
        cell(goal, "", ROBOT[2], inset=max(.5,unit*.13), width=2)
        x,y = center(start)
        radius = max(2,unit*.26)
        canvas.create_oval(x-radius,y-radius,x+radius,y+radius,fill=ROBOT[0],outline="")
        dx,dy = ((1,0),(0,1),(-1,0),(0,-1))[start[2]]
        if unit > 12:
            canvas.create_line(x,y,x+dx*unit*.43,y+dy*unit*.43,arrow="last",fill=ROBOT[0],width=3)
            canvas.create_text(*center(goal), text="G", fill=ROBOT[2], font=font(10,True))
        cost = f"{frame['cost']:.1f} 秒" if frame["cost"] is not None else "当前路网目标不可达"
        self.banner.configure(text=frame["label"])
        self.stats.configure(text=(f"地图  {self.case.layout.width} × {self.case.layout.height}\n"
                                   f"无交通等待通行时间  {cost}\n"
                                   f"本次展开状态  {frame['expanded']}\n"
                                   f"当前地图版本  {frame['version']}\n"
                                   f"封闭跨区位置  {len(frame['closed'])}\n\n"
                                   "每一帧是一次空间查询，播放顺序即封路和恢复事件顺序。"))


class ResultsPanel:
    def __init__(self, parent):
        self.frame = ttk.Frame(parent, padding=(18, 16))
        self.frame.pack(fill="both", expand=True)
        self.group = tk.StringVar()
        self.scene = tk.StringVar()
        self.metric = tk.StringVar()
        self.raw = []
        self.groups = {}
        self.scenes = {}
        self.metrics = {}
        toolbar = ttk.Frame(self.frame)
        toolbar.pack(fill="x", pady=(0,12))
        self.group_box = self.combo(toolbar, "对照组", self.group, 20, self.select_group)
        self.scene_box = self.combo(toolbar, "场景", self.scene, 19, self.select_scene)
        self.metric_box = self.combo(toolbar, "指标", self.metric, 32, self.draw)
        ttk.Button(toolbar,text="刷新结果",command=self.reload).pack(side="left", padx=(5,0))
        self.note = ttk.Label(self.frame, text="", wraplength=950, foreground=MUTED)
        self.note.pack(fill="x", pady=(2,9))
        self.canvas = tk.Canvas(self.frame,bg=PANEL,highlightthickness=0,height=280)
        self.canvas.pack(fill="both",expand=True)
        self.canvas.bind("<Configure>",self.draw)
        self.reload()

    def combo(self, parent, label, variable, width, callback):
        ttk.Label(parent, text=label).pack(side="left", padx=(0,5))
        box=ttk.Combobox(parent,state="readonly",textvariable=variable,width=width)
        box.pack(side="left",padx=(0,13))
        box.bind("<<ComboboxSelected>>",callback)
        return box

    def reload(self):
        try:
            self.raw = results()
        except (OSError, ValueError) as error:
            self.note.configure(text=f"暂时无法读取结果。运行 compare_all.cmd 后刷新。{error}")
            return
        self.groups = {r["case"]["group"][3:]:r["case"]["group"] for r in self.raw}
        self.group_box.configure(values=tuple(self.groups))
        if self.group.get() not in self.groups:
            self.group.set("异步协同与多车体")
        self.select_group()

    def select_group(self,_=None):
        self.active = [r for r in self.raw if r["case"]["group"] == self.groups[self.group.get()]]
        names = dict.fromkeys(row["scenario"] for rec in self.active for row in rec["result"]["rows"])
        self.scenes = {SCENARIO_NAMES.get(k,k):k for k in names}
        self.scene_box.configure(values=tuple(self.scenes))
        if self.scene.get() not in self.scenes:
            self.scene.set(next(iter(self.scenes)))
        self.select_scene()

    def select_scene(self,_=None):
        self.picked = [(r["case"]["name"][3:], [row["metrics"] for row in r["result"]["rows"]
                        if row["scenario"] == self.scenes[self.scene.get()]]) for r in self.active]
        present = {m for _,rows in self.picked for row in rows for m,val in row.items()
                   if isinstance(val,(int,float))}
        preferred = ("valid","delivered","eta_mae_s","accepted","first_result_ms","finish_s")
        keys = [m for m in preferred if m in present] + sorted(present.difference(preferred))
        self.metrics = {METRICS.get(k,k):k for k in keys}
        self.metric_box.configure(values=tuple(self.metrics))
        if self.metric.get() not in self.metrics:
            self.metric.set(next(iter(self.metrics)))
        self.draw()

    def draw(self,_=None):
        if self.metric.get() not in self.metrics:
            return
        c = self.canvas
        c.delete("all")
        metric = self.metrics[self.metric.get()]
        width, height = max(c.winfo_width(),580), max(c.winfo_height(),230)
        values=[]
        for label, rows in self.picked:
            observed=[r[metric] for r in rows if isinstance(r.get(metric),(int,float))]
            values.append((label,observed,len(rows)))
        group_max = max((max(x) for _,x,_ in values if x),default=1)
        group_min = min((min(x) for _,x,_ in values if x),default=0)
        step = min(76,(height-67)/max(1,len(values)))
        right = width-200
        left = min(248,width*.31)
        spread=max(group_max - min(0,group_min), 1e-8)
        zero = left + (-min(0,group_min))/spread*(right-left)
        c.create_text(20,24,text=self.metric.get(),font=font(14,True),fill=INK,anchor="w")
        for i,(label,points,total) in enumerate(values):
            y=58+i*step
            c.create_text(20,y+10,text=label,font=font(10),fill=INK,anchor="w",width=max(80,int(left-24)))
            c.create_rectangle(left,y,right,y+20,fill="#e6eef8",outline="")
            if points:
                observed=mean(points)
                finish=zero + observed/spread*(right-left)
                c.create_rectangle(min(zero,finish),y,max(zero+1,finish),y+20,outline="",
                                   fill=("#146bdb","#247eb9","#3884ac")[i%3])
                summary=f"{display(observed,metric)} · {len(points)}/{total} 次"
            else:
                summary="该项无有效数值"
            c.create_text(right+12,y+10,text=summary,font=font(10,True),fill=INK,anchor="w")
        c.create_line(zero,48,zero,56+step*(len(values)-1)+20,fill="#9aabc2")
        all_count=sum(len(rec["result"]["rows"]) for rec in self.raw)
        self.note.configure(text=f"读取本机保存的 {len(self.raw)} 个方案、{all_count} 条基准。图中是同场景有效样本均值，标签显示有效样本数 / 总样本数。")


def build(root):
    root.title("CoPatrol · 仿真可视化终端")
    root.configure(bg=BG)
    root.geometry("1150x740")
    root.minsize(970,620)
    root.option_add("*Font", font())
    style=ttk.Style(root)
    style.theme_use("clam")
    style.configure("TFrame",background=BG)
    style.configure("TLabel",background=BG,foreground=INK)
    style.configure("TNotebook",background=BG,borderwidth=0)
    style.configure("TNotebook.Tab",padding=(20,9),font=font(10,True),foreground=MUTED)
    style.map("TNotebook.Tab",background=[("selected",PANEL)],foreground=[("selected",BLUE)])
    style.configure("TButton",padding=(10,5),foreground=INK)
    title=tk.Frame(root,bg="#153150")
    title.pack(fill="x")
    tk.Label(title,text="CoPatrol",font=font(23,True),fg="#ffffff",bg="#153150").pack(side="left",padx=(22,13),pady=15)
    tk.Label(title,text="仓库仿真   /   场景回放与结果对照",font=font(11),
             fg="#dae8f8",bg="#153150").pack(side="left")
    tabs=ttk.Notebook(root)
    tabs.pack(fill="both",expand=True,padx=15,pady=(10,14))
    panels={}
    cases=manifest()
    for kind,label in (("coordination","多车协同回放"),("spatial","空间寻路事件"),("results","实验结果对照")):
        parent=ttk.Frame(tabs)
        tabs.add(parent,text=label)
        panels[kind]=ResultsPanel(parent) if kind=="results" else MapPanel(parent,kind,
                     [r for r in cases if r["module"]==kind])

    def pause_hidden(_):
        active = tabs.index(tabs.select())
        for i,key in enumerate(("coordination","spatial")):
            if i != active:
                panels[key].stop()

    tabs.bind("<<NotebookTabChanged>>",pause_hidden)
    return tabs, panels


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--self-test",action="store_true")
    parser.add_argument("--check-ui",action="store_true")
    args=parser.parse_args()
    if args.self_test:
        self_test()
        return
    root=tk.Tk()
    if args.check_ui:
        root.withdraw()
    tabs,panels=build(root)
    if args.check_ui:
        robot=panels["coordination"]
        robot.method.set("固定优先SIPP")
        robot.load()
        assert robot.maximum==0 and robot.outcome.plan is None
        robot.method.set("Lazy-CPBS机制")
        robot.load()
        robot.step(1)
        assert robot.maximum>0 and robot.frame.get()==1
        road=panels["spatial"]
        tabs.select(1)
        road.frame.set(4)
        road.draw()
        assert road.frames[4]["cost"] is None and "不可达" in road.stats.cget("text")
        road.step(1)
        assert road.frames[5]["cost"] is not None
        report=panels["results"]
        tabs.select(2)
        report.group.set("数据与等待估时")
        report.select_group()
        report.metric.set("预计完成时间平均绝对误差（秒）")
        report.draw()
        assert len(report.canvas.find_all())>8
        root.update()
        root.destroy()
        print("Tk tabs, scenario and algorithm selectors, playback frame and benchmark graph verified.")
    else:
        root.mainloop()


if __name__ == "__main__":
    main()

