"""Deterministic upper-layer pickup-and-delivery model.

All times and energy/capacity units are synthetic. A stop includes travel and a
nonzero service action. This layer has no road or shared-bay reservations.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from functools import lru_cache
from math import atan2, inf
from typing import Iterable

POINTS = (
    (1, 2), (1, 8), (4, 0), (2, 10),  # conveyors
    (10, 2), (9, 8), (5, 10), (5, 3),  # distribution zones
    (2, 4), (4, 7), (6, 1), (2, 9),  # initial parking
)


@dataclass(frozen=True)
class Parcel:
    number: int
    pickup: int
    delivery: int
    weight: int
    volume: int
    release: float
    special: bool = False


@dataclass(frozen=True)
class Profile:
    name: str
    speed: float
    weight: int
    volume: int
    special: bool


PROFILES = (
    Profile("fast", 2.2, 8, 7, False),
    Profile("balanced", 1.65, 13, 11, True),
    Profile("heavy", 1.28, 21, 18, True),
    Profile("balanced", 1.65, 13, 11, True),
)


@dataclass(frozen=True, order=True)
class Visit:
    order: int
    pickup: bool


Route = tuple[Visit, ...]
Plan = tuple[Route, ...]


@dataclass(frozen=True)
class Vehicle:
    profile: Profile
    site: int
    ready: float
    battery: float = 175.0
    cargo: tuple[int, ...] = ()
    disabled: bool = False


@dataclass(frozen=True)
class Action:
    start: float
    arrival: float
    end: float
    travel: float
    turns: float
    service: float
    stop: Visit
    result: Vehicle


def parcel_pair(number: int) -> Route:
    return (Visit(number, True), Visit(number, False))


@lru_cache(maxsize=256)
def base_leg(origin: int, goal: int) -> tuple[float, float]:
    """Synthetic directed travel length and turn time; fixed per station pair."""
    if origin == goal:
        return 0.0, 0.0
    x, y = POINTS[origin]
    gx, gy = POINTS[goal]
    dx, dy = gx - x, gy - y
    length = abs(dx) * (1.22 if dx < 0 else 1.0)
    length += abs(dy) * (1.12 if dy > 0 else 1.0)
    return length, 0.25 + (0.22 if dx and dy else 0.0)


def can_carry(profile: Profile, parcel: Parcel) -> bool:
    return (
        parcel.weight <= profile.weight
        and parcel.volume <= profile.volume
        and (not parcel.special or profile.special)
    )


class Evaluation:
    """Evaluate the same feasible upper-layer schedule for every variant."""

    def __init__(
        self, orders: dict[int, Parcel], vehicles: tuple[Vehicle, ...],
        outstanding: Iterable[int], now: float,
    ) -> None:
        self.orders = orders
        self.vehicles = vehicles
        self.outstanding = frozenset(outstanding)
        self.now = now
        self.cache: dict[tuple[int, Route], tuple[float, float]] = {}
        self.route_checks = 0

    def action(self, state: Vehicle, stop: Visit) -> Action | None:
        return action_for(self.orders, state, stop)

    def route(self, vid: int, route: Route) -> tuple[float, float]:
        key = (vid, route)
        if key in self.cache:
            return self.cache[key]
        result = self._route(vid, route)
        if len(self.cache) < 24_000:
            self.cache[key] = result
        return result

    def _route(self, vid: int, route: Route) -> tuple[float, float]:
        self.route_checks += 1
        vehicle = self.vehicles[vid]
        if vehicle.disabled:
            return (inf, inf) if route else (0.0, 0.0)
        cost = 0.0
        served: set[int] = set()
        for stop in route:
            if stop.order in served:
                return inf, inf
            move = self.action(vehicle, stop)
            if move is None:
                return inf, inf
            if not stop.pickup:
                served.add(stop.order)
                cost += max(0.0, move.end - self.now)
            vehicle = move.result
        if vehicle.cargo:
            return inf, inf
        return cost, vehicle.ready

    def score(self, plan: Plan) -> float:
        if len(plan) != len(self.vehicles):
            return inf
        assigned: set[int] = set()
        objective = 0.0
        for vid, route in enumerate(plan):
            term, _ = self.route(vid, route)
            if term == inf:
                return inf
            deliveries = {v.order for v in route if not v.pickup}
            if deliveries & assigned or not deliveries <= self.outstanding:
                return inf
            assigned.update(deliveries)
            objective += term
        for oid in self.outstanding - assigned:
            # Equal missing-order accounting in each candidate; longer waiting is
            # more costly, with no invented deadline.
            objective += 180.0 + min(180.0, self.now - self.orders[oid].release)
        return objective


def action_for(orders: dict[int, Parcel], state: Vehicle, stop: Visit) -> Action | None:
    parcel = orders[stop.order]
    carried = stop.order in state.cargo
    if state.disabled or stop.pickup == carried or not can_carry(state.profile, parcel):
        return None
    origin_weight = sum(orders[oid].weight for oid in state.cargo)
    origin_volume = sum(orders[oid].volume for oid in state.cargo)
    load = max(origin_weight / state.profile.weight, origin_volume / state.profile.volume)
    site = parcel.pickup if stop.pickup else parcel.delivery
    length, turns = base_leg(state.site, site)
    travel = length / (state.profile.speed / (1.0 + 0.26 * load))
    arrival = state.ready + travel + turns
    start_service = max(arrival, parcel.release) if stop.pickup else arrival
    service = (0.66 if stop.pickup else 0.55) + 0.04 * parcel.weight
    end = start_service + service
    if stop.pickup:
        if origin_weight + parcel.weight > state.profile.weight:
            return None
        if origin_volume + parcel.volume > state.profile.volume:
            return None
        cargo = tuple(sorted((*state.cargo, stop.order)))
    else:
        cargo = tuple(oid for oid in state.cargo if oid != stop.order)
    energy = travel * (0.42 + 0.11 * load) + turns * 0.28 + service * 0.24
    energy += (start_service - arrival) * 0.08
    if state.battery - energy < 3.0:
        return None
    result = replace(state, site=site, ready=end, battery=state.battery - energy, cargo=cargo)
    return Action(state.ready, arrival, end, travel, turns, service, stop, result)


def angular_order(order: Parcel) -> tuple[float, int, int]:
    x, y = POINTS[order.delivery]
    return atan2(y - 5, x - 4), order.pickup, order.number


def set_route(plan: Plan, index: int, route: Route) -> Plan:
    return plan[:index] + (route,) + plan[index + 1:]


@dataclass
class Work:
    used: int = 0


@dataclass
class Budget:
    """Shared deterministic checkpoints; this unit is not a wall millisecond."""

    work: Work
    start: int
    limit: int

    @classmethod
    def milliseconds(cls, value: float) -> Budget:
        # Retain legacy option spelling; 100 checkpoints per nominal unit.
        return cls(Work(), 0, max(1, int(value * 100)))

    def expired(self) -> bool:
        if self.work.used >= self.limit:
            return True
        self.work.used += 1
        return False

    def fraction(self) -> float:
        return max(0.0, min(1.0, (self.work.used - self.start) / max(1, self.limit - self.start)))

    def slice(self, proportion: float) -> Budget:
        now = self.work.used
        return Budget(self.work, now, min(self.limit, now + max(1, int((self.limit - now) * proportion))))
