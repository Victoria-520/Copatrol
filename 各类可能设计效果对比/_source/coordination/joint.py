"""Bounded joint-action search with optional multi-body evacuation guidance."""
from __future__ import annotations

from collections import deque
from heapq import heappop, heappush
from itertools import count

from model import Action, Budget, Cell, Outcome, Plan, SearchLimit, World, distance, overlap

State = tuple[tuple[Cell, Cell, int], ...]


def evacuation_path(world: World, index: int, current: Cell, avoid, stationary) -> tuple[Cell, ...]:
    """Find a short escape from the wide action's swept footprint.

    Occupants are obstacles for guidance only. The full event search still explores
    alternate legal actions. This permits temporary reverse/detour maneuvers
    without treating future recommended moves as reservations.
    """
    vehicle = world.vehicles[index]
    queue = deque([(current, ())])
    seen = {current}
    while queue:
        cell, path = queue.popleft()
        if vehicle.footprint(cell).isdisjoint(avoid):
            return path
        if len(path) >= 5:
            continue
        for target in world.neighbors(vehicle, cell):
            if target not in seen and vehicle.footprint(target).isdisjoint(stationary):
                seen.add(target)
                queue.append((target, path + (target,)))
    return ()


def evacuation_hints(world: World, state: State, now: int, idle: list[int], metrics) -> dict[int, Cell]:
    active_footprints = {
        index: vehicle.footprint(source) | vehicle.footprint(target)
        if end > now else vehicle.footprint(target)
        for index, (vehicle, (source, target, end)) in enumerate(zip(world.vehicles, state))
    }
    protected_cells = frozenset().union(
        *(item.cells for item in world.fixed if item.begin <= now < item.end)
    )
    hints = {}
    for index in sorted(idle, key=lambda i: (-len(world.vehicles[i].body), i)):
        vehicle = world.vehicles[index]
        here = state[index][1]
        next_cells = sorted(world.neighbors(vehicle, here), key=lambda p: distance(p, vehicle.goal))
        if len(vehicle.body) == 1 or not next_cells or distance(here, vehicle.goal) == 0:
            continue
        next_cell = next_cells[0]
        if distance(next_cell, vehicle.goal) >= distance(here, vehicle.goal):
            continue
        swept = vehicle.footprint(here) | vehicle.footprint(next_cell)
        blockers = [i for i in idle if i != index and not active_footprints[i].isdisjoint(swept)]
        if len(blockers) >= 2:
            metrics["multiple_blocker_events"] += 1
        for other in blockers:
            remaining_cells = frozenset().union(
                *(body for k, body in active_footprints.items() if k != other)
            )
            path = evacuation_path(world, other, state[other][1], swept, remaining_cells | protected_cells)
            if path:
                hints.setdefault(other, path[0])
                metrics["evacuation_guidance"] += 1
                metrics["multi_step_escape_count"] += int(len(path) > 1)
    return hints


def solve_joint(world: World, budget: Budget, guided: bool) -> Outcome:
    """Generate simultaneous starts at motion events, keeping ongoing actions frozen."""
    initial: State = tuple((v.start, v.start, 0) for v in world.vehicles)
    serial = count()
    queue = [(0, 0, 0, next(serial), initial)]
    seen = {(0, initial)}
    parents: dict[tuple[int, State], tuple[tuple[int, State], tuple[tuple[int, Action], ...]]] = {}
    metrics = {"multiple_blocker_events": 0, "evacuation_guidance": 0, "multi_step_escape_count": 0}
    try:
        while queue:
            _, _, neg_now, _, state = heappop(queue)
            now = -neg_now
            budget.charge()
            idle = [i for i, (_, _, completion) in enumerate(state) if completion == now]
            if len(idle) == len(state) and all(
                curr == vehicle.goal
                and not any(overlap(world.action(vehicle, curr, curr, now, world.horizon + 1), item)
                            for item in world.fixed)
                for (_, curr, _), vehicle in zip(state, world.vehicles)
            ):
                keys = (now, state)
                reversed_steps: list[list[Action]] = [[] for _ in world.vehicles]
                while keys != (0, initial):
                    keys, actions = parents[keys]
                    for i, action in actions:
                        reversed_steps[i].append(action)
                result: Plan = {
                    v.name: tuple(reversed(reversed_steps[i])) for i, v in enumerate(world.vehicles)
                }
                return Outcome("solved", result, metrics)
            if now >= world.horizon:
                continue

            hints = evacuation_hints(world, state, now, idle, metrics) if guided else {}
            occupied = [
                world.action(v, prev, curr, now, completion)
                for i, ((prev, curr, completion), v) in enumerate(zip(state, world.vehicles))
                if i not in idle
            ]
            current = list(state)
            starts: list[tuple[int, Action]] = []
            # Start assignments are generated together, allowing unchosen vehicles to
            # leave a different cell before a later event, but never to overlap now.
            def expand(depth: int, guidance: int):
                budget.check()
                if depth == len(idle):
                    updated = tuple(current)
                    event = min(entry[2] for entry in updated)
                    key = event, updated
                    if key in seen:
                        return
                    seen.add(key)
                    parents[key] = ((now, state), tuple(starts))
                    lower_bound = max(
                        end + distance(cell, v.goal) * v.ticks
                        for (_, cell, end), v in zip(updated, world.vehicles)
                    )
                    heappush(queue, (lower_bound, -guidance, -event, next(serial), updated))
                    return
                index = idle[depth]
                vehicle = world.vehicles[index]
                here = state[index][1]
                targets = set(world.neighbors(vehicle, here)) | {here}
                for target in sorted(targets, key=lambda p: (
                    p != hints.get(index), distance(p, vehicle.goal), p
                )):
                    action = world.action(vehicle, here, target, now, now + 1 if target == here else None)
                    if action.end > world.horizon:
                        continue
                    if any(overlap(action, item) for item in (*occupied, *world.fixed)):
                        continue
                    if any(overlap(action, selected) for _, selected in starts):
                        continue
                    starts.append((index, action))
                    current[index] = here, target, action.end
                    expand(depth + 1, guidance + int(target == hints.get(index)))
                    starts.pop()
                current[index] = state[index]

            expand(0, 0)
        return Outcome("no_plan_within_horizon", metrics=metrics)
    except SearchLimit:
        return Outcome("budget_exhausted", metrics=metrics)
