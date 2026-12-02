"""Executable coordination probes on the common CoPatrol time/geometry model."""
from __future__ import annotations

import argparse
from collections import deque
from dataclasses import replace
import json
import random
from time import perf_counter

from joint import solve_joint
from model import Budget, Outcome, Reservation, Vehicle, World
from model import overlap, summarize, validate
from priority import fixed_priority, lazy_cpbs, sipp
from scenarios import scenarios, scenario_by_name


VARIANTS = {
    "fixed_priority": fixed_priority,
    "lazy_cpbs": lazy_cpbs,
    "async_joint": lambda world, budget: solve_joint(world, budget, guided=False),
    "multi_footprint": lambda world, budget: solve_joint(world, budget, guided=True),
}
BUDGET_SECONDS = 1.0
EXPANSION_CAP = 20_000


def run(world: World, variant: str) -> tuple[Outcome, dict]:
    start = perf_counter()
    budget = Budget(start + BUDGET_SECONDS, EXPANSION_CAP)
    outcome = VARIANTS[variant](world, budget)
    search_finish = perf_counter()
    if outcome.plan is not None:
        validate(world, outcome.plan)
    finish = perf_counter()
    result = {
        "status": outcome.status, "valid": outcome.plan is not None,
        "horizon_ticks": world.horizon, "robots": len(world.vehicles),
        "search_ms": (search_finish - start) * 1000,
        "elapsed_ms": (finish - start) * 1000, "expansions": budget.expansions,
        **outcome.metrics,
    }
    if outcome.plan is not None:
        result.update(summarize(outcome.plan))
    return outcome, result


def show(world: World, outcome: Outcome):
    print("  # wall, : slower tile, X protected, letters = initial anchor")
    width = max(x for x, _ in world.floor) + 1
    height = max(y for _, y in world.floor) + 1
    starts = {v.start: v.name for v in world.vehicles}
    occupied = set().union(*(item.cells for item in world.fixed if item.begin == 0))
    for y in range(height):
        print(" ", "".join(starts.get((x, y), "X" if (x, y) in occupied else
                                   ":" if (x, y) in world.slow else
                                   "." if (x, y) in world.floor else "#")
                           for x in range(width)))
    for vehicle in world.vehicles:
        print(f"  {vehicle.name} {vehicle.start} -> {vehicle.goal}, "
              f"move={vehicle.ticks} tick(s), body={len(vehicle.body)} cell(s)")
        if outcome.plan is not None:
            actions = outcome.plan[vehicle.name]
            print("    ", "  ".join(
                f"{a.begin}-{a.end}:{a.source}" +
                (f">{a.target}" if a.source != a.target else " wait")
                for a in actions
            ) or "hold goal")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def brute_solo(world, vehicle):
    """Explicit tick-state breadth-first oracle; keeps time in the state."""
    todo = deque([(vehicle.start, 0)])
    seen = {(vehicle.start, 0)}
    best = world.horizon + 1
    while todo:
        cell, now = todo.popleft()
        if now >= best:
            continue
        if cell == vehicle.goal and not any(
            overlap(world.action(vehicle, cell, cell, now, world.horizon + 1), r) for r in world.fixed
        ):
            best = min(best, now)
        if now == world.horizon:
            continue
        for target in set(world.neighbors(vehicle, cell)) | {cell}:
            action = world.action(vehicle, cell, target, now, now + 1 if cell == target else None)
            key = target, action.end
            if (
                action.end <= world.horizon
                and key not in seen
                and not any(overlap(action, reservation) for reservation in world.fixed)
            ):
                todo.append(key)
                seen.add(key)
    return best if best <= world.horizon else None


def test_sipp_reference() -> int:
    rng = random.Random(521)
    floor = frozenset((x, y) for x in range(4) for y in range(3))
    for number in range(60):
        v = Vehicle("A", (0, 1), (3, 1), 1 + number % 2)
        available = sorted(floor - {v.start})
        fixed = []
        for _ in range(5):
            begin = rng.randrange(1, 8)
            fixed.append(Reservation("frozen", begin, begin + rng.randrange(1, 4),
                                     frozenset({rng.choice(available)})))
        world = World("oracle", floor, (v,), 12, tuple(fixed), frozenset({(1, 1)}))
        expected = brute_solo(world, v)
        path = sipp(world, v, world.fixed, Budget(perf_counter() + 2, 10_000))
        actual = None if path is None else (path[-1].end if path else 0)
        require(actual == expected, f"SIPP oracle case {number}: {actual} != {expected}")
        if path is not None:
            validate(world, {v.name: path})
    return 60


def checks(variant: str) -> int:
    count = 0
    yield_world = scenario_by_name("narrow_yield")
    result, stats = run(yield_world, variant)
    if variant == "fixed_priority":
        require(result.status == "no_plan_for_fixed_priority",
                "the fixed A-first route consumes B's starting interval")
    else:
        require(stats["valid"] and stats["makespan_ticks"] == 4,
                "yield alcove must make the ordered pair feasible in four ticks")
        if variant == "lazy_cpbs":
            require(stats["created_priority_nodes"] > 1 and stats["expanded_priority_nodes"] > 1,
                    "the precedence tree must actually resolve a conflict")
    count += 1

    committed = scenario_by_name("committed_move")
    result, stats = run(committed, variant)
    require(stats["valid"] and result.plan is not None
            and result.plan["A"][0].source == result.plan["A"][0].target
            and min(a.begin for a in result.plan["A"] if a.source != a.target) == 3
            and stats["makespan_ticks"] == 6,
            "frozen sweep must be preserved until its half-open right boundary")
    count += 1

    for name in ("disabled_blocks_aisle", "short_horizon"):
        result, _ = run(scenario_by_name(name), variant)
        require(result.plan is None and result.status != "solved",
                f"{name} must stay uncommitted")
        count += 1

    crossing = scenario_by_name("different_speeds")
    result, stats = run(crossing, variant)
    require(stats["valid"] and result.plan is not None, "heterogeneous crossing must succeed")
    active = [(name, a) for name, actions in result.plan.items() for a in actions if a.source != a.target]
    require(any(n != m and a.begin < b.end and b.begin < a.end and a.end != b.end
                for n, a in active for m, b in active), "motion must include asynchronous overlap")
    count += 1

    if variant in ("async_joint", "multi_footprint", "lazy_cpbs"):
        for name in ("wide_two_blockers", "wide_multistep_escape"):
            _, stats = run(scenario_by_name(name), variant)
            require(stats["valid"], f"complete-body plan must solve {name}")
            if variant == "multi_footprint":
                field = "multiple_blocker_events" if name == "wide_two_blockers" else "multi_step_escape_count"
                require(stats[field] > 0, f"must exercise {field}")
            count += 1

    swap = replace(yield_world, vehicles=(
        Vehicle("A", (0, 1), (1, 1)), Vehicle("B", (1, 1), (0, 1)),
    ))
    bad = {v.name: (swap.action(v, v.start, v.goal, 0),) for v in swap.vehicles}
    try:
        validate(swap, bad)
    except ValueError as err:
        require("Conflicting" in str(err), f"wrong validator error: {err}")
    else:
        raise AssertionError("validator accepted a head-on swap")
    count += 1

    # A goal that looks reachable now must not be held across a later frozen action.
    later = replace(committed, fixed=(
        Reservation("future_crossing", 4, 6, frozenset({committed.vehicles[0].goal})),
    ))
    result, stats = run(later, variant)
    require(stats["valid"] and result.plan is not None,
            "late goal occupancy must be resolvable")
    require(stats["makespan_ticks"] >= 7,
            "a held goal must account for reservations beginning after first arrival")
    count += 1

    # The large robot's trailing cells still conflict while its anchor moves away.
    wide = scenario_by_name("wide_two_blockers")
    carrier = wide.vehicles[0]
    action = wide.action(carrier, carrier.start, (1, 1), 1)
    tail = Reservation("rear_crossing", 2, 3, frozenset({carrier.start}))
    exactly_after = replace(tail, begin=3, end=4)
    require(action.target != carrier.start and overlap(action, tail) and not overlap(action, exactly_after),
            "rear footprint must stay occupied until the complete action ends")
    count += 1

    # Same yard and order, changing the protected occupancy must trigger a valid later rebuild.
    for seed in (0, 1, 2):
        world = scenario_by_name("committed_move", seed)
        result, stats = run(world, variant)
        require(stats["valid"] and result.plan is not None
                and next(a.begin for a in result.plan["A"] if a.source != a.target) == world.fixed[0].end,
                "reservation boundary must be honored under every timing variant")
        count += 1
    budget = Budget(perf_counter() - 1, 1)
    expiry = VARIANTS[variant](crossing, budget)
    require(expiry.status == "budget_exhausted" and expiry.plan is None,
            "expired search must not produce an executable plan")
    count += 1
    return count + (test_sipp_reference() if variant in ("fixed_priority", "lazy_cpbs") else 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--variant", choices=VARIANTS, required=True)
    parser.add_argument("--mode", choices=("demo", "test", "bench"), default="demo")
    parser.add_argument("--json", action="store_true", dest="as_json")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--scenario", choices=[world.name for world in scenarios()])
    args = parser.parse_args()

    if args.mode == "test":
        result = {"variant": args.variant, "mode": args.mode, "passed": True,
                  "assertion_cases": checks(args.variant), "rows": []}
        if args.as_json:
            print(json.dumps(result, allow_nan=False))
        else:
            print(f"{args.variant}: {result['assertion_cases']} verification cases passed")
        return

    rows = []
    seeds = (args.seed,) if args.mode == "demo" else tuple(range(args.seed, args.seed + 3))
    for seed in seeds:
        worlds = scenarios(seed) if not args.scenario else (scenario_by_name(args.scenario, seed),)
        for world in worlds:
            outcome, metrics = run(world, args.variant)
            rows.append({"scenario": world.name, "seed": seed, "metrics": metrics})
            if not args.as_json:
                print(f"\n{world.name} (seed {seed})  {outcome.status}  "
                      f"{metrics['elapsed_ms']:.3f} ms  {metrics['expansions']} expansions")
                if outcome.plan is not None:
                    print(f"  makespan={metrics['makespan_ticks']} ticks  "
                          f"wait={metrics['waiting_ticks']} ticks  moves={metrics['moves']}")
                if args.mode == "demo":
                    show(world, outcome)
    if args.as_json:
        print(json.dumps({"variant": args.variant, "mode": args.mode, "passed": True, "rows": rows},
                         allow_nan=False))


if __name__ == "__main__":
    main()
