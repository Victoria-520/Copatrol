"""Compare fixed execution dependencies and safe switchable resource precedence."""
import argparse
from dataclasses import dataclass
import itertools
import json
from random import Random
from time import perf_counter


KEYS = ("tpg_fixed", "switchable_precedence")


@dataclass(frozen=True)
class Action:
    id: int
    car: str
    release: int
    time: int
    resources: frozenset


def acyclic(count, edges):
    followers = [[] for _ in range(count)]
    degree = [0]*count
    for a,b in set(edges):
        followers[a].append(b)
        degree[b] += 1
    ready = [i for i,n in enumerate(degree) if not n]
    processed = 0
    while ready:
        v = ready.pop()
        processed += 1
        for w in followers[v]:
            degree[w] -= 1
            if not degree[w]:
                ready.append(w)
    return processed == count


def stable_choices(count, chain, ordered, maximum=10):
    """Admit a pair only when every resolution of admitted switches stays acyclic."""
    fixed = set(ordered)
    flexible = []
    for pair in ordered:
        if len(flexible) == maximum:
            break
        fixed.remove(pair)
        trial = flexible + [pair]
        if all(acyclic(count, chain + list(fixed) + list(resolution))
               for resolution in itertools.product(*((p,p[::-1]) for p in trial))):
            flexible = trial
        else:
            fixed.add(pair)
    return fixed, flexible


def replay(actions, chain, ordered, flexible):
    assert [a.id for a in actions] == list(range(len(actions)))
    began = {}
    done = {}
    pending = set(range(len(actions)))
    active = {}
    selected = {}
    t = min(a.release for a in actions)
    while pending or active:
        for index,end in list(active.items()):
            if end == t:
                done[index] = end
                del active[index]
        for index in sorted(pending, key=lambda i: (actions[i].release,i)):
            item = actions[index]
            if item.release > t or any(b == index and a not in done for a,b in chain+list(ordered)):
                continue
            if any(index in pair and pair in selected and selected[pair] != index
                   and selected[pair] not in done for pair in flexible):
                continue
            if any(item.resources.intersection(actions[j].resources) for j in active):
                continue
            for pair in flexible:
                if index in pair:
                    selected.setdefault(pair, index)
            pending.remove(index)
            began[index] = t
            active[index] = t+item.time
        remaining = list(active.values()) + [actions[i].release for i in pending if actions[i].release > t]
        if remaining:
            t = min(remaining)
        elif pending:
            raise RuntimeError("no legal ready action")
    for a,b in itertools.combinations(actions,2):
        if a.resources.intersection(b.resources) or a.car == b.car:
            assert done[a.id] <= began[b.id] or done[b.id] <= began[a.id]
    for a,b in chain+list(ordered):
        assert done[a] <= began[b]
    for pair, first in selected.items():
        second = next(i for i in pair if i != first)
        assert done[first] <= began[second]
    return began, done, selected


def example(seed, scenario):
    rng = Random(seed)
    delayed = 0 if scenario == "nominal" else 6+rng.randrange(6)
    shuffled = 0 if scenario != "overlapping_dependencies" else 5
    actions = [
        Action(0,"A",0,2+delayed,frozenset({"A-pullout"})),
        Action(1,"A",0,3,frozenset({"intersection-X"})),
        Action(2,"B",1,2,frozenset({"intersection-X"})),
        Action(3,"B",1,3+shuffled,frozenset({"intersection-Y"})),
        Action(4,"A",0,2,frozenset({"intersection-Y"})),
        Action(5,"C",4,2,frozenset({"intersection-X","tail-sweep"})),
        Action(6,"C",4,3,frozenset({"intersection-Y"})),
    ]
    chains = [(0,1),(1,4),(2,3),(5,6)]
    precedence = [(a.id,b.id) for a,b in itertools.combinations(actions,2)
                  if a.car != b.car and a.resources.intersection(b.resources)]
    return actions, chains, precedence


def measure(key, seed, scenario):
    actions, chains, pairs = example(seed, scenario)
    frame = perf_counter()
    locked, flexible = (set(pairs), []) if key == "tpg_fixed" else stable_choices(len(actions), chains, pairs)
    began, done, switches = replay(actions, chains, locked, flexible)
    ends = {a.car: done[a.id] for a in actions}
    return {"scenario":scenario,"seed":seed,
            "metrics":{"finish_s":max(ends.values()),"sum_robot_finish_s":sum(ends.values()),
                       "switchable_pairs":len(flexible),
                       "reversals":sum(first != pair[0] for pair,first in switches.items()),
                       "wall_ms":round((perf_counter()-frame)*1000,4)},
            "trace":[(began[a.id],done[a.id],a.car,a.id,sorted(a.resources)) for a in actions]}


def test():
    # Individual switch might create a directed cycle even when the original
    # order is feasible: 0 -> 1 -> 2 cannot allow 2 -> 0.
    fixed, flex = stable_choices(3, [(0,1),(1,2)], [(0,2)])
    assert fixed == {(0,2)} and not flex
    a = measure("tpg_fixed",11,"late_approach")["metrics"]
    b = measure("switchable_precedence",11,"late_approach")["metrics"]
    assert b["reversals"] and b["finish_s"] < a["finish_s"]
    for seed in (11,29,43):
        for scenario in ("nominal","overlapping_dependencies"):
            for mode in KEYS:
                measure(mode,seed,scenario)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--variant", required=True, choices=KEYS)
    parser.add_argument("--mode", choices=("demo","test","bench"), default="demo")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    test()
    rows = [] if args.mode == "test" else [measure(args.variant,seed,s)
            for s in ("late_approach","nominal","overlapping_dependencies") for seed in (11,29,43)]
    if args.json:
        print(json.dumps({"variant":args.variant,"mode":args.mode,"passed":True,"rows":rows}))
    else:
        print(f"CoPatrol / {args.variant} / {args.mode}\nInvariant checks passed.")
        for row in rows:
            print(row["scenario"],row["seed"],row["metrics"])
        if rows and args.mode == "demo":
            print("\nFirst sample: [start, end) / vehicle / action / protected resources")
            for a,b,car,label,places in sorted(rows[0]["trace"]):
                print(f"  [{a:2},{b:2})  {car} / {label} / {', '.join(places)}")

