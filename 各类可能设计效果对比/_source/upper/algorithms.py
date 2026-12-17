"""Feasible constructors and bounded adaptive large-neighborhood search."""
from __future__ import annotations

from itertools import combinations
from math import exp, inf, log, sqrt
from random import Random
from time import perf_counter

from model import (
    Budget, Evaluation, Plan, Route, angular_order, base_leg, can_carry,
    parcel_pair, set_route,
)

CONSTRUCTORS = (
    "sweep_2opt", "sweep_oropt", "sweep_alternate", "savings_2opt",
    "sweep_savings", "pair_insert",
)
SELECTORS = ("roulette_rrt", "ucb_rrt", "roulette_sa", "ucb_sa")
FAULTS = ("fault_local", "fault_sisr")


def placement(ev: Evaluation, plan: Plan, order: int, budget: Budget, append: bool = False):
    """Best feasible pickup/delivery placement per distinct active vehicle."""
    pick, drop = parcel_pair(order)
    parcel = ev.orders[order]
    options: list[tuple[float, int, Route]] = []
    for vid, route in enumerate(plan):
        state = ev.vehicles[vid]
        if state.disabled or not can_carry(state.profile, parcel):
            continue
        if budget.expired():
            break
        prior, _ = ev.route(vid, route)
        best = (inf, ())
        # Cold sweep seeds prefer an end insertion, optionally grouping with
        # an immediately preceding trip. General regret-2 checks the full suffix.
        indices = range(max(0, len(route) - 4), len(route) + 1) if append else range(len(route) + 1)
        for i in indices:
            if budget.expired():
                break
            with_pick = route[:i] + (pick,) + route[i:]
            for j in range(i + 1, len(with_pick) + 1):
                trial = with_pick[:j] + (drop,) + with_pick[j:]
                cost, _ = ev.route(vid, trial)
                # Keep the first feasible optimum; enumerate in stable order.
                if cost < best[0]:
                    best = cost, trial
        if best[0] < inf:
            options.append((best[0] - prior, vid, best[1]))
    return sorted(options)


def insert(ev: Evaluation, plan: Plan, available: set[int], budget: Budget, method: str = "regret"):
    """Insert intact pairs, with regret measured across vehicles rather than positions."""
    pending = set(available)
    while pending and not budget.expired():
        choices = []
        for oid in sorted(pending):
            if budget.expired():
                break
            options = placement(ev, plan, oid, budget)
            if not options:
                continue
            best, vid, route = options[0]
            if method == "regret":
                sole = len(options) == 1
                regret = 0.0 if sole else options[1][0] - best
                key = (not sole, -regret, ev.orders[oid].release, best, oid)
            else:
                key = (best, ev.orders[oid].release, oid)
            choices.append((key, oid, vid, route))
        if not choices:
            break
        _, oid, vid, route = min(choices)
        plan = set_route(plan, vid, route)
        pending.remove(oid)
    return plan, pending


def sweep(ev: Evaluation, plan: Plan, available: set[int], budget: Budget) -> Plan:
    ordered = sorted(available, key=lambda oid: angular_order(ev.orders[oid]))
    active = [i for i, state in enumerate(ev.vehicles) if not state.disabled]
    if not active:
        return plan
    for rank, oid in enumerate(ordered):
        if budget.expired():
            break
        section = min(len(active) - 1, rank * len(active) // len(ordered))
        options = placement(ev, plan, oid, budget, append=True)
        if options:
            _, vid, route = min(options, key=lambda item: (abs(active.index(item[1]) - section), item))
            plan = set_route(plan, vid, route)
    return plan


def local_improve(ev: Evaluation, plan: Plan, budget: Budget, operation: str, passes: int = 1) -> Plan:
    """Apply route-local 2-opt reversals or Or-opt relocations of 1–3 stops."""
    for _ in range(passes):
        for vid, route in enumerate(plan):
            if budget.expired():
                return plan
            best = route
            best_cost, _ = ev.route(vid, route)
            for i in range(len(route)):
                if budget.expired():
                    break
                if operation == "2opt":
                    trials = (
                        route[:i] + route[i:j][::-1] + route[j:]
                        for j in range(i + 2, len(route) + 1)
                    )
                else:
                    trials = (
                        shortened[:j] + route[i:i + size] + shortened[j:]
                        for size in range(1, min(3, len(route) - i) + 1)
                        for shortened in (route[:i] + route[i + size:],)
                        for j in range(len(shortened) + 1) if i != j
                    )
                for trial in trials:
                    cost, _ = ev.route(vid, trial)
                    if cost < best_cost - 1e-8:
                        best_cost = cost
                        best = trial
            plan = set_route(plan, vid, best)
    return plan


def merge_savings(
    ev: Evaluation, groups: list[Route], budget: Budget, factor: float, adjacent_only: bool,
) -> list[Route]:
    """Open directed route savings using a feasible fleet-dependent route duration."""
    cost_cache: dict[Route, float] = {}

    def expense(group: Route) -> float:
        if group not in cost_cache:
            values = []
            for vid, state in enumerate(ev.vehicles):
                _, finish = ev.route(vid, group)
                if not state.disabled and finish < inf:
                    values.append(finish - state.ready)
            cost_cache[group] = min(values, default=inf)
        return cost_cache[group]

    while len(groups) > 1 and not budget.expired():
        best: tuple[float, int, int, Route] | None = None
        for i, j in combinations(range(len(groups)), 2):
            if budget.expired():
                break
            if adjacent_only and j - i > 1:
                continue
            first, second = groups[i], groups[j]
            if len(first) + len(second) > 12:
                continue
            a, b = expense(first), expense(second)
            if a == inf or b == inf:
                continue
            for lhs, rhs in ((first, second), (second, first)):
                def site(visit):
                    parcel = ev.orders[visit.order]
                    return parcel.pickup if visit.pickup else parcel.delivery

                # Generalized directional savings vary only the cost of
                # connections between fragments, not that of the entire route.
                trials = [(lhs + rhs, (lhs[-1], rhs[0]))]
                if ev.orders[lhs[0].order].pickup == ev.orders[rhs[0].order].pickup:
                    trials.append((lhs[:1] + rhs[:1] + lhs[1:] + rhs[1:], (rhs[0], lhs[1])))
                    trials.append((lhs[:1] + rhs[:1] + rhs[1:] + lhs[1:], (rhs[-1], lhs[1])))
                for merged, (source, target) in trials:
                    distance, turn = base_leg(site(source), site(target))
                    connection = min(
                        distance / state.profile.speed + turn for state in ev.vehicles
                        if not state.disabled
                    )
                    saving = a + b - expense(merged) - (factor - 1) * connection
                    if saving > 1e-8 and (best is None or saving > best[0] + 1e-8):
                        best = (saving, i, j, merged)
        if best is None:
            break
        _, i, j, route = best
        groups = [route if k == i else old for k, old in enumerate(groups) if k != j]
    return groups


def assign_groups(ev: Evaluation, plan: Plan, groups: list[Route], budget: Budget) -> Plan:
    for group in groups:
        if budget.expired():
            break
        options = []
        for vid, existing in enumerate(plan):
            merged = existing + group
            after, _ = ev.route(vid, merged)
            if after < inf:
                before, _ = ev.route(vid, existing)
                options.append((after - before, vid, merged))
        if options:
            _, vid, route = min(options)
            plan = set_route(plan, vid, route)
        else:
            plan, _ = insert(ev, plan, order_ids(group), budget)
    return plan


def construct(ev: Evaluation, plan: Plan, pending: set[int], budget: Budget, variant: str) -> Plan:
    if variant == "pair_insert":
        return insert(ev, plan, pending, budget, "cheapest")[0]
    if variant.startswith("sweep_") and variant != "sweep_savings":
        result = sweep(ev, plan, pending, budget)
        if variant == "sweep_alternate":
            for operator in ("2opt", "oropt", "2opt", "oropt"):
                result = local_improve(ev, result, budget, operator)
            return result
        return local_improve(ev, result, budget, "2opt" if variant.endswith("2opt") else "oropt")
    ordered = sorted(pending, key=lambda oid: angular_order(ev.orders[oid]))
    if variant == "sweep_savings":
        sweep_plan = sweep(ev, plan, pending, budget)
        groups = [route for route in sweep_plan if route]
        used = {oid for route in groups for oid in order_ids(route)}
        groups.extend(parcel_pair(oid) for oid in ordered if oid not in used)
        groups = merge_savings(ev, groups, budget, 1.0, adjacent_only=True)
        candidate = assign_groups(ev, plan, groups, budget)
        return min((candidate, sweep_plan), key=ev.score)
    if variant == "savings_2opt":
        singletons = [parcel_pair(oid) for oid in ordered]
        best = plan
        for factor in (0.85, 1.0, 1.25):
            if budget.expired():
                break
            now = perf_counter()
            merge_budget = Budget(now, now + max(0.001, (budget.deadline - now) * 0.45))
            groups = merge_savings(ev, singletons, merge_budget, factor, adjacent_only=False)
            trial = assign_groups(ev, plan, groups, budget)
            trial = local_improve(ev, trial, budget, "2opt")
            if ev.score(trial) < ev.score(best):
                best = trial
        return best
    raise ValueError(variant)


def order_ids(route: Route) -> set[int]:
    return {stop.order for stop in route}


def removable(plan: Plan) -> list[tuple[int, int]]:
    return [(vid, stop.order) for vid, route in enumerate(plan) for stop in route if stop.pickup]


def remove_orders(plan: Plan, identifiers: set[int]) -> Plan:
    return tuple(tuple(stop for stop in route if stop.order not in identifiers) for route in plan)


def relation(ev: Evaluation, a: int, b: int) -> float:
    x, y = ev.orders[a], ev.orders[b]
    return (
        base_leg(x.pickup, y.pickup)[0] + base_leg(x.delivery, y.delivery)[0]
        + abs(x.release - y.release) * 0.10 + abs(x.weight - y.weight) * 0.15
        + (2.0 if x.special != y.special else 0.0)
    )


def choose_removal(ev: Evaluation, plan: Plan, rng: Random, operator: int, limit: int) -> set[int]:
    members = removable(plan)
    if not members:
        return set()
    if operator == 0:
        _, pivot = rng.choice(members)
        return set(sorted((oid for _, oid in members), key=lambda oid: (relation(ev, pivot, oid), oid))[:limit])
    scored = []
    for vid, oid in members:
        old, _ = ev.route(vid, plan[vid])
        shortened, _ = ev.route(vid, tuple(stop for stop in plan[vid] if stop.order != oid))
        scored.append((old - shortened, oid))
    return {oid for _, oid in sorted(scored, reverse=True)[:limit]}


def alns(
    ev: Evaluation, plan: Plan, pending: set[int], budget: Budget,
    rng: Random, variant: str, statistics: dict,
) -> Plan:
    current = best = plan
    current_score = best_score = ev.score(current)
    scale = max(0.5, best_score * 0.035)
    use_ucb = variant.startswith("ucb")
    accept_rng = Random(rng.getrandbits(64))
    counts = [0, 0]
    rewards = [0.0, 0.0]
    weights = [1.0, 1.0]
    for iteration in range(32):
        if budget.expired() or not removable(current):
            break
        if use_ucb:
            operator = next((idx for idx, count in enumerate(counts) if not count), None)
            if operator is None:
                operator = max(
                    range(2),
                    key=lambda i: rewards[i] / counts[i] + sqrt(1.8 * log(iteration + 1) / counts[i]),
                )
        else:
            operator = rng.choices(range(2), weights=weights, k=1)[0]
        removed = choose_removal(ev, current, rng, operator, 1 + rng.randrange(2))
        outside_route = ev.outstanding - {n for route in current for n in order_ids(route)}
        needs_repair = set(removed) | (pending & outside_route)
        reduced = remove_orders(current, removed)
        candidate, left = insert(ev, reduced, needs_repair, budget)
        candidate_score = ev.score(candidate)
        progress = budget.fraction()
        accepted = improved = False
        if not left & removed and candidate_score < inf:
            improved = candidate_score < best_score - 1e-8
            if variant.endswith("rrt"):
                accepted = candidate_score <= best_score + scale * (1 - progress)
            else:
                temperature = max(scale * 0.03, scale * (1 - progress))
                accepted = candidate_score <= current_score or accept_rng.random() < exp(
                    (current_score - candidate_score) / temperature
                )
        reward = 5 if improved else 3 if accepted and candidate_score < current_score - 1e-8 else 1 if accepted else 0
        counts[operator] += 1
        rewards[operator] += reward
        weights[operator] = max(0.1, weights[operator] * 0.75 + 0.25 * reward)
        statistics["alns_iterations"] += 1
        statistics["shaw_calls" if operator == 0 else "worst_calls"] += 1
        statistics["accepted"] += int(accepted)
        statistics["accepted_worse"] += int(accepted and candidate_score > current_score + 1e-8)
        statistics["alns_best_updates"] += int(improved)
        if accepted:
            current, current_score = candidate, candidate_score
        if improved:
            best, best_score = candidate, candidate_score
    return best


def sisr_repair(
    ev: Evaluation, current: Plan, pending: set[int], focus: int,
    budget: Budget, statistics: dict,
) -> Plan:
    """Remove continuous nearby strands, expanding each removal to intact unpicked pairs."""
    best = current
    focus_parcel = ev.orders[focus]
    for vid, route in enumerate(current):
        if budget.expired():
            break
        movable = {stop.order for stop in route if stop.pickup}
        if not movable:
            continue
        _, anchor = min(
            (relation(ev, focus_parcel.number, stop.order), pos)
            for pos, stop in enumerate(route) if stop.order in movable
        )
        for width in (2, 4):
            if budget.expired():
                break
            beginning = max(0, anchor - width // 2)
            removed = order_ids(route[beginning:beginning + width]) & movable
            if not removed:
                continue
            statistics["sisr_strands"] += 1
            trial, not_inserted = insert(
                ev, remove_orders(current, removed), pending | removed, budget,
            )
            if not removed & not_inserted and ev.score(trial) < ev.score(best) - 1e-8:
                best = trial
                statistics["sisr_improvements"] += 1
    return best
