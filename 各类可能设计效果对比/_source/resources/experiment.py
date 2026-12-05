import argparse
import json
from random import Random

from station_calendar import Visit, schedule, tight_case, validate, test as test_calendar
from rebalance import replay, test as test_flow

KEYS = ("calendar_greedy", "calendar_exact", "borrow_reactive", "rebalance_flow")


def run(key, mode):
    if key.startswith("calendar"):
        test_calendar()
        if mode != "test":
            for seed, scenario in ((0, "tight_windows"), (11, "station_surge"), (29, "station_surge")):
                if seed == 0:
                    visits, locked = tight_case()
                else:
                    rng = Random(seed)
                    visits = [Visit(f"R{i}", start := rng.randrange(6), rng.randrange(1,4),
                                    start + rng.randrange(4,12), ("A","B") if i%3 else ("A",))
                              for i in range(7)]
                    locked = {"A": [(0, 2)]}
                plan, metrics = schedule(visits, locked, key == "calendar_exact")
                validate(visits, locked, plan)
                yield {"scenario": scenario, "seed": seed, "metrics": metrics,
                       "schedule": sorted((start, name, bay, end) for name,(start,bay,end) in plan.items())}
    else:
        test_flow()
        if mode != "test":
            for scenario in ("persistent_hotspot", "moving_hotspot", "overloaded"):
                for seed in (11, 29, 43):
                    yield {"scenario": scenario, "seed": seed,
                           "metrics": replay(seed, scenario, key == "rebalance_flow")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--variant", choices=KEYS, required=True)
    parser.add_argument("--mode", choices=("demo","test","bench"), default="demo")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    rows = list(run(args.variant, args.mode))
    if args.json:
        print(json.dumps({"variant": args.variant, "mode": args.mode, "passed": True, "rows": rows}))
    else:
        print(f"CoPatrol / {args.variant} / {args.mode}")
        print("Invariant checks passed.")
        for row in rows:
            print(f"\n{row['scenario']} (seed {row['seed']})")
            for start, vehicle, bay, end in row.get("schedule", ()):
                print(f"  {vehicle:12} {bay:10} [{start:2}, {end:2})  includes exit/tail clearance")
            for name,value in row["metrics"].items():
                print(f"  {name:24} {value}")
