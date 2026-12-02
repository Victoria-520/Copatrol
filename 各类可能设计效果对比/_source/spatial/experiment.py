"""Terminal demo, correctness checks and benchmark for two spatial planners."""

from argparse import ArgumentParser
from dataclasses import dataclass
from math import ceil, inf
from random import Random
from statistics import median
from time import perf_counter_ns
import json

from planner import DStarLite, Route, verify
from warehouse import Cost, Edge, Layout, Pose, PoseGraph, PROFILES, crossing_edges, make_layout


VARIANTS = {
    "dijkstra_dstar": "反向 Dijkstra 全场初始化 + D* Lite",
    "dstar_lite": "全程 D* Lite",
}


@dataclass(frozen=True)
class Query:
    label: str
    start: Pose
    changes: dict[Edge, Cost]


@dataclass(frozen=True)
class Scenario:
    name: str
    layout: Layout
    graph: PoseGraph
    goals: frozenset[Pose]
    steps: tuple[Query, ...]


def scenario(name: str, seed: int) -> Scenario:
    settings = {
        "demonstration": (17, 11, "balanced", True),
        "static_many_starts": (49, 27, "fast", False),
        "gate_repair": (45, 27, "balanced", True),
        "large_warehouse": (97, 61, "heavy", True),
    }
    width, height, profile, loaded = settings[name]
    layout = make_layout(width, height, seed)
    graph = layout.graph(PROFILES[profile], loaded)
    middle = height // 2
    start = (1, middle, 0)
    # Only listed orientations are valid ways to dock.
    goals = frozenset(((width - 1, middle, 0), (width - 1, middle, 3)))
    steps = [Query("初始查询", start, {})]
    if name == "static_many_starts":
        choices = sorted(graph.out)
        rng = Random(seed + 19)
        for idx, next_start in enumerate(rng.sample(choices, 24), 1):
            steps.append(Query(f"同目标查询 {idx}", next_start, {}))
    else:
        center = crossing_edges(graph, layout.seam, {middle})
        all_crossings = crossing_edges(graph, layout.seam)
        assert center and len(all_crossings) > len(center)
        steps.extend(
            [
                Query("前进一格", (2, middle, 0), {}),
                Query("中央通道封闭", (2, middle, 0), dict.fromkeys(center, inf)),
                Query("封路后再查询", (3, middle, 0), {}),
                Query("全部跨区通道封闭", (3, middle, 0), dict.fromkeys(all_crossings, inf)),
                Query("中央通道恢复", (3, middle, 0), center),
                Query("其余通道恢复", (4, middle, 0), all_crossings),
                Query("右侧区域查询", (width - 3, 0, 1), {}),
            ]
        )
    return Scenario(name, layout, graph, goals, tuple(steps))


def _seconds(ticks: Cost) -> float | None:
    return None if ticks == inf else ticks / 10


def _show_map(layout: Layout, graph: PoseGraph, route: Route) -> None:
    path = {state[:2] for state in route.poses}
    goals = {goal[:2] for goal in route.goals}
    closed = {
        (v[0], v[1])
        for (u, v), cost in crossing_edges(graph, layout.seam).items()
        if u[0] < v[0] and cost == inf
    }
    for y in range(layout.height):
        row = []
        for x in range(layout.width):
            cell = x, y
            if cell == route.start[:2]:
                char = "S"
            elif cell in goals:
                char = "G"
            elif cell in closed:
                char = "X"
            elif cell in path:
                char = "*"
            elif cell not in graph.cells:
                char = "#"
            elif cell in layout.slow:
                char = "~"
            else:
                char = "."
            row.append(char)
        print("".join(row))


def run_case(name: str, seed: int, key: str, demo: bool = False) -> dict:
    case = scenario(name, seed)
    start = perf_counter_ns()
    planner = DStarLite(
        case.graph, case.steps[0].start, case.goals, seed_dijkstra=(key == "dijkstra_dstar")
    )
    setup_ns = perf_counter_ns() - start
    records = []
    if demo:
        print(f"空间层 · {VARIANTS[key]}")
        print("S 起点  G 泊位目标  * 路径  X 封闭过街边  # 货架或过窄  ~ 慢速地板")
        print("同一有向路网内查询；数值为合成场景的无交通等待通行时间。")
    for query in case.steps:
        start = perf_counter_ns()
        planner.update_edges(query.changes)
        update_ns = perf_counter_ns() - start
        start = perf_counter_ns()
        result = planner.query(query.start)
        query_ns = perf_counter_ns() - start
        verify(case.graph, result)
        records.append(
            {
                "event": query.label,
                "cost_s": _seconds(result.cost),
                "update_ms": update_ns / 1_000_000,
                "query_ms": query_ns / 1_000_000,
                "expanded": result.expanded,
                "reachable": result.reachable,
            }
        )
        if demo and query.label not in ("前进一格", "封路后再查询", "右侧区域查询"):
            route_duration = f"{_seconds(result.cost):.1f} 秒" if result.reachable else "不可达"
            print(f"\n{query.label} | {route_duration} | 展开 {result.expanded} 个状态")
            _show_map(case.layout, case.graph, result)
    warm = [row["update_ms"] + row["query_ms"] for row in records[1:]]
    if demo:
        print(f"\n验收：{len(records)} 次结果均匹配从头正向 Dijkstra。")
        print(f"初始化 {setup_ns / 1_000_000:.3f} ms，初始化展开 {planner.seed_expansions}。")
    return {
        "scenario": name,
        "seed": seed,
        "metrics": {
            "states": len(case.graph.out),
            "queries": len(records),
            "oracle_matches": len(records),
            "reachable": sum(row["reachable"] for row in records),
            "init_ms": setup_ns / 1_000_000,
            "first_result_ms": setup_ns / 1_000_000 + records[0]["query_ms"],
            "warm_median_ms": median(warm),
            "warm_p95_ms": sorted(warm)[ceil(0.95 * len(warm)) - 1],
            "seed_expanded": planner.seed_expansions,
            "repair_expanded": planner.expanded,
            "graph_versions": case.graph.version,
            "free_flow_costs_s": [row["cost_s"] for row in records],
        },
        "events": records,
    }


def test_variant(key: str) -> list[dict]:
    checks = [
        run_case(name, 17, key)
        for name in ("demonstration", "static_many_starts", "gate_repair", "large_warehouse")
    ]
    events = checks[0]["events"]
    assert events[2]["cost_s"] > events[1]["cost_s"], "gate closure must cost a detour"
    assert not events[4]["reachable"], "all crossings closed must disconnect the graph"
    assert events[5]["reachable"] and events[5]["cost_s"] < events[3]["cost_s"]

    # A known asymmetric orientation graph avoids an oracle that only verifies
    # both solvers used the same (possibly misconfigured) warehouse fixture.
    layout = Layout(2, 2, frozenset(), 1, frozenset(), {(0, 0): 1}, frozenset(),
                    {((1, 0), (1, 1)): 7}, {})
    graph = layout.graph(PROFILES["balanced"], True)
    start = (1, 0, 1)
    goal = (1, 1, 0)
    planner = DStarLite(graph, start, frozenset((goal,)), seed_dijkstra=(key == "dijkstra_dstar"))
    forward = planner.query(start)
    verify(graph, forward)
    assert forward.cost == 13 + 5 + 7 + 5, "uphill slope, loaded rate, and terminal turn must count"
    reverse = DStarLite(graph, goal, frozenset((start,)), seed_dijkstra=(key == "dijkstra_dstar"))
    backward = reverse.query(goal)
    verify(graph, backward)
    assert backward.cost == 13 + 5 + 4 + 5, "reverse drive must carry its own time"
    heavy = layout.graph(PROFILES["heavy"], True)
    assert (0, 0, 1) not in heavy.out and (0, 0, 1) in graph.out
    checks.append({"scenario": "known_pose_costs", "seed": 0, "metrics": {
        "queries": 2, "oracle_matches": 2, "forward_cost_s": _seconds(forward.cost),
        "reverse_cost_s": _seconds(backward.cost)
    }})

    # Small deterministic fuzz cases include one-way edits, decreases,
    # disconnected starts, multiple valid terminal orientations and new starts.
    rng = Random(501)
    for seed in range(5):
        layout = make_layout(11, 9, seed)
        graph = layout.graph(PROFILES["heavy"], bool(seed % 2))
        start = (1, 4, 0)
        goals = frozenset(((10, 4, 0), (10, 4, 3)))
        planner = DStarLite(graph, start, goals, seed_dijkstra=(key == "dijkstra_dstar"))
        nominal_edges = [
            (u, v, ticks) for u, adjacent in graph.out.items() for v, ticks in adjacent.items()
        ]
        poses = list(graph.out)
        verify(graph, planner.query(start))
        for step in range(30):
            update = {}
            for u, v, ticks in rng.sample(nominal_edges, 10):
                update[u, v] = inf if (step % 3 == 0) else ticks + (10 if step % 3 == 1 else 0)
            planner.update_edges(update)
            verify(graph, planner.query(rng.choice(poses)))
        old_version = graph.version
        u, v, _ = next(edge for edge in nominal_edges if edge[0][:2] != edge[1][:2])
        unchanged_u, unchanged_v, _ = nominal_edges[0]
        old_cost = graph.out[unchanged_u][unchanged_v]
        try:
            planner.update_edges({(unchanged_u, unchanged_v): 100, (u, v): 1})
        except ValueError:
            pass
        else:
            raise AssertionError("update accepted a weight below the heuristic minimum")
        assert graph.version == old_version and graph.out[unchanged_u][unchanged_v] == old_cost
    checks.append({"scenario": "directed_incremental_fuzz", "seed": 501, "metrics": {
        "queries": 155, "oracle_matches": 155, "invalid_edits_rejected": 5
    }})
    return checks


def main() -> None:
    parser = ArgumentParser(description="CoPatrol directed warehouse spatial search")
    parser.add_argument("--variant", choices=VARIANTS, required=True)
    parser.add_argument("--mode", choices=("demo", "test", "bench"), default="demo")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if args.mode == "demo":
        rows = [run_case("demonstration", 17, args.variant, not args.json)]
    elif args.mode == "test":
        rows = test_variant(args.variant)
    else:
        rows = [
            run_case(name, seed, args.variant)
            for name in ("static_many_starts", "gate_repair", "large_warehouse")
            for seed in (17, 73, 103)
        ]
    if args.json:
        print(json.dumps({"variant": args.variant, "mode": args.mode, "rows": rows},
                         ensure_ascii=False, allow_nan=False))
    elif args.mode != "demo":
        print(VARIANTS[args.variant])
        for row in rows:
            data = row["metrics"]
            timing = ""
            if "first_result_ms" in data:
                timing = (
                    f" | 首次 {data['first_result_ms']:.3f} ms"
                    f" | 后续 P95 {data['warm_p95_ms']:.3f} ms"
                    f" | 初始化与修复展开 {data['seed_expanded']} + {data['repair_expanded']}"
                )
            print(f"{row['scenario']} seed={row['seed']} | "
                  f"独立核对 {data['oracle_matches']}/{data['queries']}{timing}")


if __name__ == "__main__":
    main()
