"""Run upper-layer plan/effect comparisons from identical exogenous event streams."""
from __future__ import annotations

import argparse
from dataclasses import replace
import json
from math import ceil, inf, isfinite
from random import Random
from statistics import mean, pvariance
from time import perf_counter

from algorithms import CONSTRUCTORS, FAULTS, SELECTORS, alns, construct, insert, order_ids, sisr_repair
from model import Action, Budget, Evaluation, PROFILES, POINTS, Parcel, Plan, Vehicle, Visit, action_for, base_leg, parcel_pair

HORIZON = 190.0
VARIANTS = CONSTRUCTORS + SELECTORS + FAULTS
LABELS = {
    "sweep_2opt": "Angular sweep + 2-opt",
    "sweep_oropt": "Angular sweep + Or-opt",
    "sweep_alternate": "Angular sweep + alternating 2-opt / Or-opt",
    "savings_2opt": "Multi-lambda open-route savings + 2-opt",
    "sweep_savings": "Angular sweep + neighboring savings merges",
    "pair_insert": "Cheapest feasible pickup/delivery pair insertion",
    "roulette_rrt": "Rolling ALNS: adaptive roulette + record-to-record",
    "ucb_rrt": "Rolling ALNS: UCB + record-to-record",
    "roulette_sa": "Rolling ALNS: adaptive roulette + simulated annealing",
    "ucb_sa": "Rolling ALNS: UCB + simulated annealing",
    "fault_local": "Fault: return unpicked orders to queue + regret-2 reinsert",
    "fault_sisr": "Fault: regret-2 + SISR-inspired contiguous removal and repair",
}


def family(variant: str) -> str:
    if variant in CONSTRUCTORS:
        return "cold_start"
    if variant in SELECTORS:
        return "alns"
    return "fault_repair"


def quantile(values, fraction):
    if not values:
        return None
    return sorted(values)[ceil(len(values) * fraction) - 1]


def workload(name: str, seed: int) -> tuple[dict[int, Parcel], float | None, float | None]:
    rng = Random(seed)
    high_load = name in ("busy", "fault_busy", "sustained", "fault_sustained")
    releases = [0.0] * (12 if high_load else 9)
    if high_load:
        releases += [4.0, 7.0, 7.0, 7.0, 11.0, 11.0, 11.0, 14.0, 19.0, 24.0, 36.0, 45.0]
    else:
        releases += [5.0, 11.0, 17.0, 23.0, 30.0, 36.0, 45.0, 54.0]
    if name.endswith("sustained"):
        # Extend the identical peak workload with a hot-port stream until
        # the observation window closes, leaving any unfinished work visible.
        releases += [float(t) for t in range(48, 190, 4)]
    parcels = {}
    for oid, release in enumerate(releases, start=1):
        origin = rng.choices(range(4), weights=(5, 4, 2, 1), k=1)[0]
        goal = rng.choices(range(4, 8), weights=(5, 4, 2, 3), k=1)[0]
        weight = rng.randint(2, 7)
        volume = rng.randint(2, 8)
        special = rng.random() < 0.3
        if high_load and oid % 6 == 0:
            weight, volume, special = 15, 15, True
        parcels[oid] = Parcel(oid, origin, goal, weight, volume, release, special)
    return parcels, (6.0 if name.startswith("fault_") else None), (
        48.0 if name.startswith("fault_") else None
    )


class Warehouse:
    def __init__(self, variant: str, scenario: str, seed: int, round_ms: float, *,
                 constructor: str | None = None, fault_repair: str | None = None):
        self.variant = variant
        self.constructor = constructor or (variant if variant in CONSTRUCTORS else "pair_insert")
        self.fault_repair = fault_repair or (variant if variant in FAULTS else None)
        self.scenario = scenario
        self.seed = seed
        self.rng = Random(seed + 2_049)
        self.round_ms = round_ms
        self.orders, self.fault_at, self.recover_at = workload(scenario, seed)
        self.clock = 0.0
        self.routes: Plan = tuple(() for _ in PROFILES)
        self.vehicles = tuple(Vehicle(profile, 8 + i, 0.0) for i, profile in enumerate(PROFILES))
        self.active: dict[int, Action] = {}
        self.arrived: set[int] = set()
        self.loaded_once: set[int] = set()
        self.delivered: dict[int, float] = {}
        self.broken: int | None = None
        self.disable_pending: int | None = None
        self.fault_processed = False
        self.recover_processed = False
        self.search_time: list[float] = []
        self.stats = dict.fromkeys(
            ("route_checks", "alns_iterations", "shaw_calls", "worst_calls", "accepted",
             "accepted_worse", "alns_best_updates",
             "sisr_strands", "sisr_improvements", "dispatched", "timed_out_rounds",
             "fault_displaced", "fault_held_cargo", "cold_assigned"), 0
        )
        self.events: list[str] = []
        self.initial_routes: list[tuple[Visit, ...]] = []
        self.peak_backlog = 0
        self.backlog_area = 0.0
        self.moved_time = 0.0
        self.service_time = 0.0
        self.empty_time = 0.0
        self.distances = [0.0] * len(PROFILES)
        self.weight_distances = [0.0] * len(PROFILES)
        self.volume_distances = [0.0] * len(PROFILES)
        self.sectors: list[set[tuple[bool, bool]]] = [set() for _ in PROFILES]
        self.cross_sector_legs = [0] * len(PROFILES)

    def note(self, message: str):
        self.events.append(f"{self.clock:7.2f}s  {message}")

    def tick(self, target: float):
        self.backlog_area += (target - self.clock) * (len(self.arrived) - len(self.delivered))
        self.clock = target

    def _future_actions(self):
        projected = []
        finished_in_active = set()
        for vid, vehicle in enumerate(self.vehicles):
            if vid in self.active:
                action = self.active[vid]
                new = action.result
                if not action.stop.pickup:
                    finished_in_active.add(action.stop.order)
                if vid == self.disable_pending:
                    new = replace(new, disabled=True)
                projected.append(new)
            else:
                projected.append(replace(vehicle, ready=self.clock))
        outstanding = self.arrived - self.delivered.keys() - finished_in_active
        pending = outstanding - {oid for route in self.routes for oid in order_ids(route)}
        pending -= {oid for vehicle in projected for oid in vehicle.cargo}
        return tuple(projected), outstanding, pending

    def _safe_update(self, plan: Plan, ev: Evaluation):
        if not isfinite(ev.score(plan)):
            raise AssertionError("The upper-layer candidate cannot legally execute its projected suffix.")
        self.routes = plan

    def plan(self, first: bool, fault_focus: int | None):
        start = perf_counter()
        future, outstanding, pending = self._future_actions()
        if not pending and not first and fault_focus is None:
            return
        ev = Evaluation(self.orders, future, outstanding, self.clock)
        # Leave the last 10% of the round for final structural validation and
        # application. The measured elapsed time always includes that work.
        budget = Budget.milliseconds(self.round_ms * 0.9)
        source = self.routes
        if first:
            candidate = construct(ev, source, pending, budget, self.constructor)
            self.initial_routes = list(candidate)
            self.stats["cold_assigned"] = len({oid for route in candidate for oid in order_ids(route)})
        else:
            candidate, unresolved = insert(ev, source, pending, budget)
            if fault_focus is not None and self.fault_repair == "fault_sisr":
                candidate = sisr_repair(ev, candidate, unresolved, fault_focus, budget, self.stats)
            if self.variant in SELECTORS and not budget.expired():
                candidate = alns(ev, candidate, unresolved, budget, self.rng, self.variant, self.stats)
        self._safe_update(candidate, ev)
        elapsed = (perf_counter() - start) * 1_000
        self.search_time.append(elapsed)
        self.stats["route_checks"] += ev.route_checks
        self.stats["timed_out_rounds"] += int(budget.work.used >= budget.limit)
        self.note(
            f"Dispatch: {len(pending)} pending before planning / "
            f"{sum(len(r) for r in candidate)} future visits, {elapsed:.2f} ms"
        )

    def _finish_actions(self) -> None:
        completed = [vid for vid, action in self.active.items() if abs(action.end - self.clock) <= 1e-7]
        for vid in completed:
            action = self.active.pop(vid)
            previous = self.vehicles[vid]
            distance, _ = base_leg(previous.site, action.result.site)
            self.distances[vid] += distance
            self.weight_distances[vid] += distance * sum(
                self.orders[oid].weight for oid in previous.cargo
            ) / previous.profile.weight
            self.volume_distances[vid] += distance * sum(
                self.orders[oid].volume for oid in previous.cargo
            ) / previous.profile.volume
            x, y = POINTS[previous.site]
            gx, gy = POINTS[action.result.site]
            source_sector, target_sector = (x >= 5, y >= 5), (gx >= 5, gy >= 5)
            if distance:
                self.sectors[vid].update((source_sector, target_sector))
                self.cross_sector_legs[vid] += source_sector != target_sector
            self.vehicles = self.vehicles[:vid] + (action.result,) + self.vehicles[vid + 1:]
            self.moved_time += action.travel + action.turns
            self.service_time += action.service
            oid = action.stop.order
            if action.stop.pickup:
                if oid not in self.arrived or oid in self.loaded_once:
                    raise AssertionError("Pickup must be unique and follow actual arrival.")
                self.loaded_once.add(oid)
                verb = "picked"
            else:
                if oid not in self.loaded_once or oid in self.delivered:
                    raise AssertionError("Delivery must follow a unique pickup.")
                self.delivered[oid] = self.clock
                verb = "delivered"
            self.note(f"R{vid + 1} {verb} parcel {oid}, cargo={list(action.result.cargo)}, battery={action.result.battery:.1f}")
            if vid == self.disable_pending:
                self._disable(vid)
                self.disable_pending = None

    def _disable(self, vid: int):
        state = replace(self.vehicles[vid], disabled=True)
        self.vehicles = self.vehicles[:vid] + (state,) + self.vehicles[vid + 1:]
        self.stats["fault_held_cargo"] = len(state.cargo)
        self.note(f"R{vid + 1} immobilized at B{state.site}; holds cargo {list(state.cargo)}")

    def _fault(self) -> int | None:
        # R2 is a fixed exogenous failure for all alternatives. Any current
        # indivisible stop runs to a boundary; uncommitted suffix is invalidated now.
        vid = 1
        self.broken = vid
        displaced = sorted(
            stop.order for stop in self.routes[vid] if stop.pickup
        )
        self.stats["fault_displaced"] = len(displaced)
        self.routes = self.routes[:vid] + ((),) + self.routes[vid + 1:]
        if vid in self.active:
            self.disable_pending = vid
        else:
            self._disable(vid)
        self.note(f"Fault for R{vid + 1}: returned unpicked parcels {displaced}; active stop is frozen")
        vid_action = self.active.get(vid)
        held = self.vehicles[vid].cargo
        return next(iter(displaced or list(held) or (
            [vid_action.stop.order] if vid_action else self.arrived - self.delivered.keys()
        )), None)

    def _restore(self):
        vid = self.broken
        if vid is None or vid in self.active:
            raise AssertionError("The synthetic recovery event requires a stopped failed vehicle.")
        state = replace(self.vehicles[vid], disabled=False, ready=self.clock)
        self.vehicles = self.vehicles[:vid] + (state,) + self.vehicles[vid + 1:]
        self.routes = self.routes[:vid] + (tuple(Visit(oid, False) for oid in state.cargo),) + self.routes[vid + 1:]
        self.note(f"R{vid + 1} restored and resumes retained cargo {list(state.cargo)}")

    def _start_actions(self):
        for vid, route in enumerate(self.routes):
            if vid in self.active or not route:
                continue
            state = replace(self.vehicles[vid], ready=self.clock)
            action = action_for(self.orders, state, route[0])
            if action is None:
                raise AssertionError("Committed next stop failed revalidation.")
            if not state.cargo:
                self.empty_time += action.travel + action.turns
            self.active[vid] = action
            self.routes = self.routes[:vid] + (route[1:],) + self.routes[vid + 1:]
            self.stats["dispatched"] += 1

    def _check_custody(self):
        owned = [oid for state in self.vehicles for oid in state.cargo]
        if len(owned) != len(set(owned)) or set(owned) & self.delivered.keys():
            raise AssertionError("Every parcel has one owner until final delivery.")
        if set(owned) | self.delivered.keys() != self.loaded_once:
            raise AssertionError("Loaded parcels are conserved through faults and service.")
        for vehicle in self.vehicles:
            weights = sum(self.orders[oid].weight for oid in vehicle.cargo)
            volume = sum(self.orders[oid].volume for oid in vehicle.cargo)
            if weights > vehicle.profile.weight or volume > vehicle.profile.volume:
                raise AssertionError("Actual cargo exceeds dual capacity.")
            if vehicle.battery < 3 - 1e-8:
                raise AssertionError("Energy floor violated.")

    def run(self) -> dict:
        while self.clock < HORIZON:
            self._finish_actions()
            new = {oid for oid, order in self.orders.items() if oid not in self.arrived and order.release <= self.clock}
            self.arrived.update(new)
            if new:
                self.note(f"Conveyors released parcels {sorted(new)}")
            fault_focus = None
            fault_now = self.fault_at is not None and self.clock == self.fault_at and not self.fault_processed
            recover_now = self.recover_at is not None and self.clock == self.recover_at and not self.recover_processed
            if fault_now:
                self.fault_processed = True
                fault_focus = self._fault()
            if recover_now:
                self.recover_processed = True
                self._restore()
            _, _, pending = self._future_actions()
            any_idle = any(
                vid not in self.active and not route and not self.vehicles[vid].disabled
                for vid, route in enumerate(self.routes)
            )
            if new or fault_now or recover_now or (pending and any_idle):
                self.plan(first=self.clock == 0, fault_focus=fault_focus)
            self._start_actions()
            self._check_custody()
            self.peak_backlog = max(self.peak_backlog, len(self.arrived) - len(self.delivered))
            event_times = [HORIZON, *(action.end for action in self.active.values())]
            event_times.extend(order.release for oid, order in self.orders.items() if oid not in self.arrived)
            if self.fault_at is not None and not self.fault_processed:
                event_times.append(self.fault_at)
            if self.recover_at is not None and not self.recover_processed:
                event_times.append(self.recover_at)
            next_time = min(event_times)
            if not next_time > self.clock:
                raise AssertionError("Every event must advance the common business clock.")
            self.tick(next_time)
        self._finish_actions()
        self._check_custody()
        waiting = self.arrived - self.delivered.keys()
        latency = [time - self.orders[oid].release for oid, time in self.delivered.items()]
        latest_delivery = max(self.delivered.values(), default=None)
        weight_utilization = [
            used / distance if distance else 0.0 for used, distance in zip(self.weight_distances, self.distances)
        ]
        volume_utilization = [
            used / distance if distance else 0.0 for used, distance in zip(self.volume_distances, self.distances)
        ]
        data = {
            "weight_utilization_variance": round(pvariance(weight_utilization), 6),
            "volume_utilization_variance": round(pvariance(volume_utilization), 6),
            "mean_endpoint_sectors_per_vehicle": mean(len(sectors) for sectors in self.sectors),
            "cross_sector_legs": sum(self.cross_sector_legs),
            "arrived": len(self.arrived), "delivered": len(self.delivered),
            "backlog": len(waiting), "peak_backlog": self.peak_backlog,
            "backlog_parcel_seconds": round(self.backlog_area, 4),
            "oldest_pending_s": round(max((self.clock - self.orders[oid].release for oid in waiting), default=0), 4),
            "mean_delivery_s": round(mean(latency), 4) if latency else None,
            "p95_delivery_s": round(quantile(latency, 0.95), 4) if latency else None,
            "last_delivery_s": round(latest_delivery, 4) if latest_delivery is not None else None,
            "throughput_per_100s": round(len(self.delivered) * 100 / HORIZON, 4),
            "travel_turn_s": round(self.moved_time, 4),
            "empty_travel_turn_s": round(self.empty_time, 4),
            "service_s": round(self.service_time, 4),
            "dispatch_calls": len(self.search_time),
            "total_planning_ms": round(sum(self.search_time), 4),
            "p95_planning_ms": round(quantile(self.search_time, 0.95) or 0.0, 4),
            **self.stats,
        }
        if data["arrived"] != data["delivered"] + data["backlog"]:
            raise AssertionError("Arrival = delivered + backlog.")
        return data


def validate_model():
    a = Parcel(1, 0, 4, 5, 5, 0.0)
    too_wide = Parcel(2, 0, 4, 2, 8, 0.0)
    overweight = Parcel(3, 0, 4, 7, 2, 0.0)
    overlap_volume = Parcel(4, 0, 4, 2, 3, 0.0)
    fast = Vehicle(PROFILES[0], 0, 0.0)
    all_orders = {q.number: q for q in (a, too_wide, overweight, overlap_volume)}
    ev = Evaluation(all_orders, (fast, Vehicle(PROFILES[2], 0, 0.0)), all_orders, 0.0)
    assert ev.route(0, parcel_pair(2))[0] == inf
    assert ev.route(1, parcel_pair(2))[0] < inf
    assert ev.route(0, (Visit(1, True), Visit(3, True), Visit(1, False), Visit(3, False)))[0] == inf
    assert ev.route(0, (Visit(1, True), Visit(4, True), Visit(1, False), Visit(4, False)))[0] == inf
    assert ev.route(0, (Visit(1, False), Visit(1, True)))[0] == inf
    assert ev.score((parcel_pair(1), parcel_pair(1))) == inf
    loaded = action_for(all_orders, fast, Visit(1, True))
    assert loaded is not None and loaded.result.cargo == (1,) and loaded.end > 0.0
    carried = Evaluation(all_orders, (loaded.result, Vehicle(PROFILES[2], 0, 0.0)), {1}, loaded.end)
    assert carried.route(0, (Visit(1, False),))[0] < inf
    assert carried.route(1, (Visit(1, False),))[0] == inf
    assert carried.route(0, ())[0] == inf
    assert action_for(all_orders, replace(fast, battery=3.0), Visit(1, True)) is None
    assert action_for(all_orders, replace(fast, disabled=True), Visit(1, True)) is None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--variant", required=True, choices=VARIANTS)
    parser.add_argument("--mode", choices=("demo", "test", "bench"), default="demo")
    parser.add_argument("--json", action="store_true", help="machine-readable measurements")
    parser.add_argument("--budget-ms", type=float, default=45.0)
    parser.add_argument("--seed", type=int, action="append", help="repeat to select multiple seeds")
    parser.add_argument("--scenario", choices=("steady", "busy", "sustained", "fault_steady", "fault_busy", "fault_sustained"))
    parser.add_argument("--constructor", choices=CONSTRUCTORS)
    parser.add_argument("--fault-repair", choices=FAULTS)
    options = parser.parse_args()
    if not isfinite(options.budget_ms) or options.budget_ms <= 0:
        parser.error("--budget-ms must be positive and finite")
    variant_family = family(options.variant)
    scenarios = (["fault_steady", "fault_busy", "fault_sustained"] if variant_family == "fault_repair"
                 else ["steady", "busy", "sustained"])
    if options.fault_repair and variant_family != "fault_repair":
        scenarios += ["fault_steady", "fault_busy", "fault_sustained"]
    if options.scenario:
        if options.scenario not in scenarios:
            parser.error("selected scenario is outside this comparison family")
        scenarios = [options.scenario]
    elif options.mode == "demo":
        scenarios = [scenarios[1]]
    seeds = options.seed or ([23, 41] if options.mode == "bench" else [23])
    if options.mode == "test":
        validate_model()
    rows = []
    demo: Warehouse | None = None
    for scenario in scenarios:
        for seed in seeds:
            sim = Warehouse(options.variant, scenario, seed, options.budget_ms,
                            constructor=options.constructor, fault_repair=options.fault_repair)
            result = sim.run()
            if options.mode == "test":
                assert result["cold_assigned"] > 0, "Constructor must schedule actual work."
                assert result["delivered"] > 0 and result["arrived"] > result["cold_assigned"]
                assert result["service_s"] > 0 and result["travel_turn_s"] > 0
                if options.variant in SELECTORS:
                    assert result["alns_iterations"] > 0 and result["dispatched"] > 0
                    if options.variant.startswith("ucb"):
                        assert result["shaw_calls"] > 0 and result["worst_calls"] > 0
                if options.variant in FAULTS:
                    assert sim.fault_processed and sim.recover_processed
                    assert result["fault_displaced"] > 0
                    if options.variant == "fault_sisr":
                        assert result["sisr_strands"] > 0
            rows.append({"scenario": scenario, "seed": seed, "metrics": result})
            demo = sim
    bundle = {"variant": options.variant, "family": variant_family, "rows": rows}
    if options.constructor or options.fault_repair:
        bundle["configuration"] = {"constructor": sim.constructor, "fault_repair": sim.fault_repair}
    if options.json:
        print(json.dumps(bundle, ensure_ascii=False, allow_nan=False))
        return
    print(f"CoPatrol | {LABELS[options.variant]}")
    print(f"Upper scheduling comparison | horizon={HORIZON:.0f} simulated s | {options.budget_ms:g} nominal work-ms per planning round")
    if options.mode == "demo" and demo is not None:
        print("\nInitial schedule (P=pickup, D=final unload)")
        for vid, route in enumerate(demo.initial_routes):
            labels = " > ".join(("P" if stop.pickup else "D") + str(stop.order) for stop in route)
            print(f"  R{vid + 1} [{PROFILES[vid].name:8}] {labels or 'idle'}")
        print("\nEvent timeline")
        for event in demo.events[:28]:
            print(event)
        if len(demo.events) > 28:
            print(f"  ... {len(demo.events) - 28} more trace events ...")
            for event in demo.events[-8:]:
                print(event)
    print("\nScenario          Seed  Arrived  Delivered  Backlog  Area parcel*s  P95 delivery(s)  P95 planning(ms)")
    for row in rows:
        data = row["metrics"]
        delivery = f'{data["p95_delivery_s"]:.2f}' if data["p95_delivery_s"] is not None else "-"
        print(
            f'{row["scenario"]:16} {row["seed"]:4}  {data["arrived"]:7}  {data["delivered"]:9}  '
            f'{data["backlog"]:7}  {data["backlog_parcel_seconds"]:13.2f}  '
            f'{delivery:>15}  {data["p95_planning_ms"]:16.2f}'
        )
        if variant_family == "cold_start":
            print(
                f'  Weight/volume utilization variance: {data["weight_utilization_variance"]:.6f} / '
                f'{data["volume_utilization_variance"]:.6f}; '
                f'cross-sector legs={data["cross_sector_legs"]}'
            )
        if variant_family == "alns":
            print(
                f'  Shaw={data["shaw_calls"]}, worst={data["worst_calls"]}, accepted={data["accepted"]}, '
                f'worse accepted={data["accepted_worse"]}, improved best={data["alns_best_updates"]}; '
                f'{data["timed_out_rounds"]} planning rounds exhausted the logical checkpoint budget'
            )
        if variant_family == "fault_repair":
            print(
                f'  Returned={data["fault_displaced"]}, held={data["fault_held_cargo"]}, '
                f'SISR strands tried={data["sisr_strands"]}, improved={data["sisr_improvements"]}'
            )
    print("\nSynthetic business clock and upper-layer estimates; timed CPU decisions measured separately.")
    if options.mode == "test":
        print("PASS | executed simulations, capacity/precedence/custody checks, and variant activity assertions.")


if __name__ == "__main__":
    main()
