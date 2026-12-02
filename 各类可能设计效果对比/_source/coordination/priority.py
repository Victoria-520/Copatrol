"""Safe Interval Path Planning and lazy precedence-tree local repair."""
from __future__ import annotations

from collections import defaultdict
from heapq import heappop, heappush
from itertools import count

from model import Action, Budget, Outcome, Plan, SearchLimit, Vehicle, World
from model import distance, first_conflict, with_terminal


class SafeIntervals:
    """Calendar of protected swept-cell occupancies with merged half-open intervals."""

    def __init__(self, horizon: int, reservations):
        self.end = horizon + 1
        per_cell = defaultdict(list)
        for item in reservations:
            for cell in item.cells:
                per_cell[cell].append((item.begin, item.end))
        self._per_cell = per_cell
        self._cache = {}

    def blocked(self, footprint: frozenset) -> tuple[tuple[int, int], ...]:
        if footprint not in self._cache:
            joined: list[tuple[int, int]] = []
            for left, right in sorted({period for cell in footprint for period in self._per_cell[cell]}):
                if joined and joined[-1][1] >= left:
                    joined[-1] = (joined[-1][0], max(right, joined[-1][1]))
                else:
                    joined.append((left, right))
            self._cache[footprint] = tuple(joined)
        return self._cache[footprint]

    def gaps(self, footprint: frozenset) -> tuple[tuple[int, int], ...]:
        left, gaps = 0, []
        for begin, end in self.blocked(footprint):
            if left < min(self.end, begin):
                gaps.append((left, min(self.end, begin)))
            left = max(left, end)
        if left < self.end:
            gaps.append((left, self.end))
        return tuple(gaps)

    def earliest(self, footprint: frozenset, start: int, stop: int, duration: int) -> int | None:
        for begin, end in self.blocked(footprint):
            if start + duration <= begin:
                break
            if start < end:
                start = end
                if start > stop:
                    return None
        return start if start <= stop else None


def sipp(world: World, vehicle: Vehicle, reservations, budget: Budget) -> tuple[Action, ...] | None:
    calendar = SafeIntervals(world.horizon, reservations)
    start_gap = next((gap for gap in calendar.gaps(vehicle.footprint(vehicle.start)) if gap[0] == 0), None)
    if start_gap is None:
        return None
    initial = (vehicle.start, start_gap)
    serial = count()
    queue = [(distance(vehicle.start, vehicle.goal) * vehicle.ticks, 0, next(serial), initial)]
    best = {initial: 0}
    parent = {}
    while queue:
        _, arrival, _, state = heappop(queue)
        if best[state] != arrival:
            continue
        budget.charge()
        cell, (_, source_end) = state
        if cell == vehicle.goal and source_end == world.horizon + 1:
            result = []
            while state != initial:
                old, step = parent[state]
                result.extend(reversed(step))
                state = old
            return tuple(reversed(result))
        for target in world.neighbors(vehicle, cell):
            duration = world.move_ticks(vehicle, target)
            footprint = vehicle.footprint(cell) | vehicle.footprint(target)
            for gap in calendar.gaps(vehicle.footprint(target)):
                left, right = gap
                # Swept occupancy includes the destination for the full traversal.
                earliest = max(arrival, left)
                latest = min(source_end - duration, right - duration - 1, world.horizon - duration)
                departure = calendar.earliest(footprint, earliest, latest, duration)
                if departure is None:
                    continue
                successor = (target, gap)
                finish = departure + duration
                if finish >= best.get(successor, world.horizon + 1):
                    continue
                move = world.action(vehicle, cell, target, departure)
                actions = (move,)
                if departure > arrival:
                    actions = (world.action(vehicle, cell, cell, arrival, departure), move)
                best[successor], parent[successor] = finish, (state, actions)
                rank = finish + distance(target, vehicle.goal) * vehicle.ticks
                heappush(queue, (rank, finish, next(serial), successor))
    return None


def fixed_priority(world: World, budget: Budget) -> Outcome:
    plans: Plan = {}
    reservations = list(world.fixed)
    calls = 0
    try:
        for vehicle in world.vehicles:
            calls += 1
            actions = sipp(world, vehicle, reservations, budget)
            if actions is None:
                return Outcome("no_plan_for_fixed_priority", metrics={"sipp_calls": calls})
            reservations.extend(with_terminal(world, vehicle, actions))
            plans[vehicle.name] = actions
        return Outcome("solved", plans, {"sipp_calls": calls})
    except SearchLimit:
        return Outcome("budget_exhausted", metrics={"sipp_calls": calls})


def closure(names: tuple[str, ...], edges: frozenset[tuple[str, str]]) -> dict[str, set[str]]:
    """Map each lower-priority vehicle to all higher-priority predecessors."""
    before: dict[str, set[str]] = {name: set() for name in names}
    for higher, lower in edges:
        before[lower].add(higher)
    for k in names:
        for other in names:
            if k in before[other]:
                before[other].update(before[k])
    return before


def lazy_cpbs(world: World, budget: Budget) -> Outcome:
    """Bounded lazy CPBS-style partial-order search on the shared integer-time model.

    A child records a new priority edge plus the parent paths. The pivot and its
    lower-priority descendants are only replanned if that child is selected.
    """
    vehicles = {vehicle.name: vehicle for vehicle in world.vehicles}
    names = tuple(vehicles)
    metrics = {"sipp_calls": 0, "created_priority_nodes": 1, "expanded_priority_nodes": 0,
               "pruned_cycles": 0}
    queue: list[tuple[Plan, frozenset[tuple[str, str]], str | None]] = [(dict(), frozenset(), None)]
    try:
        while queue:
            budget.charge()
            inherited, edges, pivot = queue.pop()
            metrics["expanded_priority_nodes"] += 1
            before = closure(names, edges)
            affected = [name for name in names if pivot is None or name == pivot or pivot in before[name]]
            affected.sort(key=lambda name: (len(before[name]), name))
            plan = dict(inherited)
            for name in affected:
                reservations = list(world.fixed)
                for higher in sorted(before[name]):
                    reservations.extend(with_terminal(world, vehicles[higher], plan[higher]))
                metrics["sipp_calls"] += 1
                actions = sipp(world, vehicles[name], reservations, budget)
                if actions is None:
                    break
                plan[name] = actions
            else:
                collision = first_conflict(world, plan)
                if collision is None:
                    return Outcome("solved", plan, metrics)
                a, b = collision
                children = []
                for higher, lower in ((a, b), (b, a)):
                    if higher in before[lower] or lower in before[higher]:
                        metrics["pruned_cycles"] += 1
                    else:
                        descendants = sum(lower in before[name] for name in names)
                        children.append((descendants, lower, edges | {(higher, lower)}))
                for _, lower, new_edges in sorted(children, key=lambda child: child[:2], reverse=True):
                    queue.append((plan, new_edges, lower))
                    metrics["created_priority_nodes"] += 1
        return Outcome("no_plan_in_priority_search", metrics=metrics)
    except SearchLimit:
        return Outcome("budget_exhausted", metrics=metrics)
