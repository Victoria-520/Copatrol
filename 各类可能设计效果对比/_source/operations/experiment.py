"""Small event-replay comparison for dispatch batching and physical relay handoff."""
import argparse
from collections import deque
from dataclasses import dataclass
import heapq
import itertools
import json
from random import Random
from statistics import mean
from time import perf_counter


KEYS = ("depart_now", "depart_bounded", "direct_only", "relay_optional")
HORIZON = 210
HOLD_LIMIT = 5
STATIONS = ("in0", "in1", "out0", "out1", "hub", "corridor")
HUB_CAPACITY = 3


@dataclass(frozen=True)
class Parcel:
    id: int
    release: int
    port: int
    zone: int
    weight: int
    volume: int


@dataclass
class Vehicle:
    id: str
    weight: int
    volume: int
    pace: int
    role: str
    position: str
    ready: int = 0
    energy: int = 130


def run(key, scenario, seed):
    rng = Random(seed)
    orders = []
    for t in range(8, 176):
        if rng.random() < (0.47 if 60 < t < 106 else 0.23):
            orders.append(Parcel(len(orders), t, rng.choices((0,1), (3,1))[0],
                                 rng.choices((0,1), (3,2))[0], rng.randint(1,4), rng.randint(1,4)))
    vehicles = [Vehicle("fast",5,6,1,"direct","in0"),
                Vehicle("balanced",8,8,2,"direct","in1"),
                Vehicle("large",12,11,3,"direct","in0"),
                Vehicle("feeder",8,8,2,"feeder","in0"),
                Vehicle("trunk",9,9,2,"trunk","hub")]
    state = []
    owners = {}
    waiting = []
    actions = []
    observations = []
    actual_load = {v.id: set() for v in vehicles}
    assumed_gate = {name: 0 for name in STATIONS}
    hub_slots = []
    ledger = {}
    sequence = itertools.count()
    travel = loaded_trips = held_ticks = empty_approach = charge_count = 0
    begin = perf_counter()

    def timing(v, points, parcel_group, book):
        """Stage departure-to-ready; station timestamps include tail clearance."""
        def transit(start, src, dst):
            if src == dst:
                return start, 0
            on = src.startswith("out") != dst.startswith("out")
            travel_ticks = (4 if on else 2)*v.pace
            if scenario == "long_circuit" and on and "hub" not in (src,dst):
                travel_ticks += 16
            if on:
                start = max(start, book["corridor"])
                book["corridor"] = start+travel_ticks
            return start+travel_ticks, travel_ticks

        now = tick
        out = []
        moved = 0
        left = v.position
        for phase, station in points:
            now, drive = transit(now, left, station)
            moved += drive
            now = max(now,book[station]) + 1  # docking / positive setup time
            for p in parcel_group:
                now += 1
                out.append((now,phase,p.id,v.id))
            book[station] = now+1  # clear the station after last parcel
            now += 1
            left = station
        empty_leg = 0 if v.position == points[0][1] else (4 if v.position.startswith("out") != points[0][1].startswith("out") else 2)*v.pace
        return now, moved, empty_leg, out

    def commit(candidates, parcels):
        nonlocal assumed_gate, travel, loaded_trips, empty_approach
        if not candidates:
            return False
        _, plans, candidate_book, reserved = min(candidates, key=lambda item: item[0])
        assumed_gate = candidate_book
        hub_slots.extend(reserved)
        for v, end, distance, empty, events, final in plans:
            v.ready = end
            v.position = final
            v.energy -= distance + len(events)
            travel += distance
            empty_approach += empty
            loaded_trips += 1
            for when, phase, parcel, robot in events:
                heapq.heappush(actions,(when,next(sequence),phase,parcel,robot))
        for p in parcels:
            waiting.remove(p)
            ledger[p.id] = "assigned"
        return True

    def direct_options(batch):
        pickup, destination = f"in{batch[0].port}",f"out{batch[0].zone}"
        options = []
        for v in vehicles:
            if v.ready > tick or not fits(v,batch):
                continue
            # All vehicles may run direct. This keeps fleet composition identical.
            candidate = assumed_gate.copy()
            end,distance,empty,events = timing(v,(("take",pickup),("deliver",destination)),batch,candidate)
            if v.energy-distance-len(events) >= 10:
                options.append((end,[(v,end,distance,empty,events,destination)],candidate,[]))
        return options

    def relay_options(p):
        # Limit to one physical handoff. Both dock operations and a finite
        # committed future buffer interval must have capacity.
        options = []
        f, t = vehicles[-2:]
        if max(f.ready,t.ready) > tick or not (fits(f,[p]) and fits(t,[p])):
            return options
        pickup, destination = f"in{p.port}", f"out{p.zone}"
        candidate = assumed_gate.copy()
        first_end,d1,e1,a1 = timing(f,(("take",pickup),("unload_hub","hub")),[p],candidate)
        end,d2,e2,a2 = timing(t,(("take_hub","hub"),("deliver",destination)),[p],candidate)
        stored_start, stored_end = a1[-1][0], a2[0][0]
        proposed = [(a,b) for a,b in hub_slots if b > tick] + [(stored_start,stored_end)]
        peak = max((sum(a <= x < b for a,b in proposed) for x,_ in proposed),default=0)
        if (f.energy-d1-len(a1) >= 10 and t.energy-d2-len(a2) >= 10 and
                stored_start < stored_end and peak <= HUB_CAPACITY):
            options.append((end,[(f,first_end,d1,e1,a1,"hub"),(t,end,d2,e2,a2,destination)],
                            candidate,[(stored_start,stored_end)]))
        return options

    def fits(v, group):
        return sum(p.weight for p in group) <= v.weight and sum(p.volume for p in group) <= v.volume

    catalog = {p.id:p for p in orders}
    fleet = {v.id:v for v in vehicles}
    incoming = deque(orders)
    hub_peaks = 0
    transfers = delivered = pending_area = 0
    oldest = 0
    for tick in range(HORIZON+1):
        # Complete physical actions before evaluating another dispatch at this tick.
        while actions and actions[0][0] == tick:
            when,_,phase,pid,vid = heapq.heappop(actions)
            if phase == "take" or phase == "take_hub":
                assert ledger[pid] == ("assigned" if phase == "take" else "hub")
                actual_load[vid].add(pid)
                owners[pid] = vid
                ledger[pid] = "onboard"
            else:
                assert ledger[pid] == "onboard" and owners.pop(pid) == vid
                actual_load[vid].remove(pid)
                if phase == "deliver":
                    ledger[pid] = "delivered"
                    state.append(when-catalog[pid].release)
                    delivered += 1
                else:
                    ledger[pid] = "hub"
                    transfers += 1
            assert fits(fleet[vid],[catalog[x] for x in actual_load[vid]])
            occupancy = sum(v == "hub" for v in ledger.values())
            assert occupancy <= HUB_CAPACITY
            hub_peaks = max(hub_peaks,occupancy)
            if len(observations) < 20:
                observations.append((when,vid,phase,pid))
        if tick == HORIZON:
            break
        while incoming and incoming[0].release == tick:
            p = incoming.popleft()
            waiting.append(p)
            ledger[p.id] = "waiting"
        for v in vehicles:
            if v.ready <= tick and v.energy < 31:
                assert not actual_load[v.id]
                # A per-vehicle dedicated service pad is assumed in this experiment.
                v.ready = tick+12
                v.energy = 130
                charge_count += 1
        for p in waiting[:]:
            if p not in waiting:
                continue
            if key in ("depart_now","depart_bounded"):
                matching = [x for x in waiting if (x.port,x.zone)==(p.port,p.zone)]
                feasible = []
                for count in range(min(3,len(matching)),0,-1):
                    batch = matching[:count]
                    options = direct_options(batch)
                    if options:
                        feasible = options
                        break
                if not feasible:
                    continue
                if key == "depart_bounded" and count == 1 and tick-p.release < HOLD_LIMIT:
                    held_ticks += 1
                    continue
                commit(feasible,batch)
            else:
                options = direct_options([p])
                if key == "relay_optional":
                    options += relay_options(p)
                commit(options,[p])
        if waiting:
            oldest = max(oldest,tick-waiting[0].release)
        pending_area += len(ledger)-delivered
        assert set(owners) == {x for group in actual_load.values() for x in group}
        assert sum(v == "delivered" for v in ledger.values()) == delivered
        assert len(incoming)+len(ledger) == len(orders)
    result = {"released":len(orders),"delivered":delivered,"unfinished":len(orders)-delivered,
              "mean_completed_s":round(mean(state),3) if state else None,
              "backlog_parcel_seconds":pending_area,"oldest_wait_s":oldest,
              "planned_travel_s":travel,"empty_approach_proxy_s":empty_approach,"committed_legs":loaded_trips,
              "hub_handoffs":transfers,"peak_hub_parcels":hub_peaks,
              "batched_wait_ticks":held_ticks,"recharges":charge_count,
              "wall_ms":round((perf_counter()-begin)*1000,3)}
    return result, observations


def test():
    rows = [run(k,"long_circuit",11)[0] for k in KEYS]
    assert len({r["released"] for r in rows}) == 1
    assert rows[1]["batched_wait_ticks"]
    assert rows[3]["hub_handoffs"] and rows[3]["peak_hub_parcels"] <= HUB_CAPACITY
    assert all(r["released"] == r["delivered"]+r["unfinished"] for r in rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--variant", required=True, choices=KEYS)
    parser.add_argument("--mode", choices=("demo","test","bench"), default="demo")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    test()
    rows = []
    if args.mode != "test":
        for scenario in ("regular","long_circuit"):
            for seed in (11,29,43):
                metrics, trace = run(args.variant,scenario,seed)
                rows.append({"scenario":scenario,"seed":seed,"metrics":metrics,"trace":trace})
    if args.json:
        print(json.dumps({"variant":args.variant,"mode":args.mode,"passed":True,"rows":rows}))
    else:
        print(f"CoPatrol / {args.variant} / {args.mode}\nInvariant checks passed.")
        for row in rows:
            print(row["scenario"], row["seed"], row["metrics"])
        if rows and args.mode == "demo":
            print("\nFirst parcel movements: t / vehicle / confirmation / parcel")
            for t,vehicle,phase,p in rows[0]["trace"]:
                print(f"  {t:3} {vehicle:9} {phase:12} parcel {p}")


if __name__ == "__main__":
    main()
