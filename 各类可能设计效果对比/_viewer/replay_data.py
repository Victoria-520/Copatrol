"""Read the original experiments and turn their actual outputs into map frames."""
from contextlib import contextmanager
from functools import cache, lru_cache
import importlib.util
import json
from math import inf
from pathlib import Path
import sys
from time import perf_counter


ROOT = Path(__file__).resolve().parents[1]
COORDINATION = {
    "narrow_yield": "窄巷让行",
    "committed_move": "等前序动作释放",
    "wide_two_blockers": "大车遇两车阻挡",
    "wide_multistep_escape": "大车与多步避让",
    "different_speeds": "快慢车通过交叉口",
    "disabled_blocks_aisle": "故障车堵住唯一通道",
}
SPATIAL = {
    "demonstration": "演示仓库 · 17 × 11",
    "gate_repair": "封路修复 · 45 × 27",
    "large_warehouse": "大图封路 · 97 × 61",
    "static_many_starts": "同一站点多起点 · 49 × 27",
}
SCENARIO_NAMES = {
    **COORDINATION, **SPATIAL, "busy":"集中来单", "steady":"常规来单",
    "sustained":"持续来单", "fault_busy":"高峰故障", "fault_steady":"常规来单时故障",
    "fault_sustained":"持续来单时故障", "tight_windows":"紧窗口",
    "station_surge":"站点争抢", "persistent_hotspot":"固定热点", "moving_hotspot":"移动热点",
    "overloaded":"过载", "late_approach":"前车迟到", "nominal":"正常到达",
    "overlapping_dependencies":"交叉执行依赖", "normal":"常见需求",
    "shifted_hotspot":"等待热点转移", "regular":"常规路网", "long_circuit":"长回路",
}


@contextmanager
def module_path(directory):
    sys.path.insert(0, str(directory))
    try:
        yield
    finally:
        sys.path.remove(str(directory))


@cache
def load_experiment(family):
    directory = ROOT / "_source" / family
    name = f"_copatrol_view_{family}"
    spec = importlib.util.spec_from_file_location(name, directory / "experiment.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    with module_path(directory):
        spec.loader.exec_module(module)
    return module


def manifest():
    return json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))


def results():
    path = ROOT / "实测结果" / "全部" / "runs.json"
    return json.loads(path.read_text(encoding="utf-8"))


@cache
def coordination(scenario, seed, variant):
    exp = load_experiment("coordination")
    world = exp.scenario_by_name(scenario, seed)
    outcome, metrics = exp.run(world, variant)  # Includes the experiment's independent validator.
    return world, outcome, metrics


@lru_cache(maxsize=5)
def spatial(scenario, seed, variant):
    exp = load_experiment("spatial")
    case = exp.scenario(scenario, seed)
    time = perf_counter()
    planner = exp.DStarLite(case.graph, case.steps[0].start, case.goals,
                            seed_dijkstra=variant == "dijkstra_dstar")
    initialization_ms = (perf_counter() - time) * 1000
    frames = []
    for query in case.steps:
        time = perf_counter()
        planner.update_edges(query.changes)
        answer = planner.query(query.start)
        elapsed_ms = (perf_counter() - time) * 1000
        exp.verify(case.graph, answer)
        closed = {(u[:2], v[:2]) for (u, v), cost in exp.crossing_edges(case.graph, case.layout.seam).items()
                  if cost == inf and u < v}
        frames.append({"label": query.label, "start": query.start,
                       "goal": min(case.goals)[:2], "poses": answer.poses,
                       "cost": answer.cost / 10 if answer.reachable else None,
                       "closed": sorted(closed), "expanded": answer.expanded,
                       "elapsed_ms": elapsed_ms, "version": answer.graph_version})
    return case, frames, initialization_ms


def vehicles_at(world, outcome, frame):
    for vehicle in world.vehicles:
        if outcome.plan is None:
            yield vehicle, vehicle.start, None, "起始位置"
            continue
        position = vehicle.start
        actions = outcome.plan[vehicle.name]
        for action in actions:
            if action.begin <= frame < action.end:
                status = "等待" if action.source == action.target else "移动"
                yield vehicle, position, action, status
                break
            if action.end <= frame:
                position = action.target
        else:
            yield vehicle, position, None, "已到达" if position == vehicle.goal else "等待"


def self_test():
    records = results()
    assert len(records) == len(manifest())
    rows = {(r["case"]["key"], row["scenario"], row["seed"]): row["metrics"]
            for r in records for row in r["result"]["rows"]}
    for key in ("fixed_priority", "lazy_cpbs", "async_joint", "multi_footprint"):
        for name in COORDINATION:
            for seed in range(3):
                world, outcome, metrics = coordination(name, seed, key)
                stored = rows[key, name, seed]
                assert metrics["valid"] == stored["valid"] and metrics["status"] == stored["status"]
                if outcome.plan is None:
                    assert all(x[3] == "起始位置" for x in vehicles_at(world, outcome, 0))
                    continue
                finish = metrics["makespan_ticks"]
                assert finish == stored["makespan_ticks"]
                for frame in range(finish + 1):
                    occupied = set()
                    for vehicle, position, action, _ in vehicles_at(world, outcome, frame):
                        body = action.cells if action else vehicle.footprint(position)
                        assert body.isdisjoint(occupied)
                        occupied.update(body)
                        if frame == finish:
                            assert position == vehicle.goal
    for key in ("dstar_lite", "dijkstra_dstar"):
        for name in SPATIAL:
            case, frames, _ = spatial(name, 17, key)
            if name != "demonstration":
                expected = rows[key, name, 17]["free_flow_costs_s"]
                assert [f["cost"] for f in frames] == expected
            if name != "static_many_starts":
                assert frames[0]["cost"] is not None
                assert frames[2]["closed"] and frames[4]["cost"] is None
                assert frames[5]["cost"] is not None
                assert frames[6]["closed"] == []
    print(f"Replay verified for 72 coordination runs, 8 spatial runs and {len(rows)} benchmark rows.")

