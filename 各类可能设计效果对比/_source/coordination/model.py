"""Shared time-interval and vehicle geometry model for CoPatrol probes."""
from __future__ import annotations

from dataclasses import dataclass, field
from time import perf_counter

Cell = tuple[int, int]
DELTAS = ((1, 0), (0, 1), (-1, 0), (0, -1))


@dataclass(frozen=True)
class Vehicle:
    name: str
    start: Cell
    goal: Cell
    ticks: int = 1
    body: tuple[Cell, ...] = ((0, 0),)

    def footprint(self, anchor: Cell) -> frozenset[Cell]:
        x, y = anchor
        return frozenset((x + dx, y + dy) for dx, dy in self.body)


@dataclass(frozen=True)
class Action:
    source: Cell
    target: Cell
    begin: int
    end: int
    cells: frozenset[Cell]


@dataclass(frozen=True)
class Reservation:
    name: str
    begin: int
    end: int
    cells: frozenset[Cell]


@dataclass(frozen=True)
class World:
    name: str
    floor: frozenset[Cell]
    vehicles: tuple[Vehicle, ...]
    horizon: int
    fixed: tuple[Reservation, ...] = ()
    slow: frozenset[Cell] = frozenset()

    def neighbors(self, vehicle: Vehicle, cell: Cell):
        x, y = cell
        for dx, dy in DELTAS:
            target = x + dx, y + dy
            if vehicle.footprint(target) <= self.floor:
                yield target

    def move_ticks(self, vehicle: Vehicle, target: Cell) -> int:
        return vehicle.ticks + int(target in self.slow)

    def action(
        self, vehicle: Vehicle, source: Cell, target: Cell, begin: int, end: int | None = None
    ) -> Action:
        if end is None:
            end = begin + self.move_ticks(vehicle, target)
        return Action(source, target, begin, end,
                      vehicle.footprint(source) | vehicle.footprint(target))


Plan = dict[str, tuple[Action, ...]]


@dataclass
class Outcome:
    status: str
    plan: Plan | None = None
    metrics: dict[str, int | float] = field(default_factory=dict)


@dataclass
class Budget:
    deadline: float
    max_expansions: int
    expansions: int = 0

    def check(self):
        if self.expansions >= self.max_expansions or perf_counter() >= self.deadline:
            raise SearchLimit

    def charge(self):
        self.check()
        self.expansions += 1


class SearchLimit(Exception):
    """A shared finite CPU/expansion limit was reached."""


def overlap(a: Action | Reservation, b: Action | Reservation) -> bool:
    return a.begin < b.end and b.begin < a.end and not a.cells.isdisjoint(b.cells)


def distance(a: Cell, b: Cell) -> int:
    return abs(a[0] - b[0]) + abs(a[1] - b[1])


def with_terminal(world: World, vehicle: Vehicle, actions: tuple[Action, ...]) -> tuple[Action, ...]:
    arrival = actions[-1].end if actions else 0
    final = actions[-1].target if actions else vehicle.start
    return actions + (world.action(vehicle, final, final, arrival, world.horizon + 1),)


def first_conflict(world: World, plan: Plan) -> tuple[str, str] | None:
    keyed = [(vehicle.name, with_terminal(world, vehicle, plan[vehicle.name]))
             for vehicle in world.vehicles]
    conflicts = [(max(a.begin, b.begin), n, m)
                 for i, (n, path) in enumerate(keyed)
                 for m, other in keyed[i + 1:]
                 for a in path for b in other if overlap(a, b)]
    return min(conflicts)[1:] if conflicts else None


def validate(world: World, plan: Plan) -> None:
    """Verify action continuity, true duration, geometry, reservations and final holding."""
    if set(plan) != {vehicle.name for vehicle in world.vehicles}:
        raise ValueError("Missing or extra vehicle")
    for vehicle in world.vehicles:
        cell, stamp = vehicle.start, 0
        actions = plan[vehicle.name]
        for action in actions:
            if action.source != cell or action.begin != stamp:
                raise ValueError(f"{vehicle.name} has a discontinuous path")
            if not (stamp < action.end <= world.horizon):
                raise ValueError(f"{vehicle.name} has an invalid action interval")
            if action.target != cell:
                if action.target not in world.neighbors(vehicle, cell):
                    raise ValueError(f"{vehicle.name} has an illegal move")
                if action.end - stamp != world.move_ticks(vehicle, action.target):
                    raise ValueError(f"{vehicle.name} has an incorrect movement duration")
            legitimate_cells = vehicle.footprint(cell) | vehicle.footprint(action.target)
            if action.cells != legitimate_cells or not action.cells <= world.floor:
                raise ValueError(f"{vehicle.name} has an incorrect swept footprint")
            cell, stamp = action.target, action.end
        if cell != vehicle.goal or not vehicle.footprint(cell) <= world.floor:
            raise ValueError(f"{vehicle.name} did not reach its legal goal")
        if any(overlap(action, fixed)
               for action in with_terminal(world, vehicle, actions) for fixed in world.fixed):
            raise ValueError(f"{vehicle.name} overlaps a protected action")
    collision = first_conflict(world, plan)
    if collision:
        raise ValueError(f"Conflicting trajectories: {collision}")


def arrival_time(actions: tuple[Action, ...]) -> int:
    """Time of final movement completion; terminal waiting is free in the travel metric."""
    return max((action.end for action in actions if action.source != action.target), default=0)


def summarize(plan: Plan) -> dict[str, int]:
    arrivals = [arrival_time(path) for path in plan.values()]
    return {
        "makespan_ticks": max(arrivals, default=0),
        "sum_arrival_ticks": sum(arrivals),
        "moves": sum(action.source != action.target for path in plan.values() for action in path),
        "waiting_ticks": sum(
            action.end - action.begin for path in plan.values() for action in path
            if action.source == action.target and action.end <= arrival_time(path)
        ),
    }
