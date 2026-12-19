"""Reproducible single-stage shared-resource experiments."""
from dataclasses import dataclass
from itertools import product
from time import perf_counter


@dataclass(frozen=True)
class Visit:
    id: str
    arrival: int
    duration: int
    latest_clear: int
    bays: tuple[str, ...]
    tail: int = 1

    @property
    def occupied(self):
        return self.duration + self.tail


def placements(visit, occupied):
    for start in range(visit.arrival, visit.latest_clear - visit.occupied + 1):
        end = start + visit.occupied
        for bay in visit.bays:
            if all(end <= a or start >= b for a, b in occupied.get(bay, ())):
                yield start, bay, end


def schedule(visits, locked, exact, *, max_nodes=4096):
    """Maximize accepted visits, then minimize total start delay."""
    if not isinstance(max_nodes, int) or isinstance(max_nodes, bool) or max_nodes < 0:
        raise ValueError("expected nonnegative integer max_nodes")
    occupied = {bay: list(times) for bay, times in locked.items()}
    greedy = {}
    begins = perf_counter()
    for visit in sorted(visits, key=lambda j: (j.arrival, j.id)):
        option = next(placements(visit, occupied), None)
        if option:
            start, bay, end = option
            occupied.setdefault(bay, []).append((start, end))
            greedy[visit.id] = option
    incumbent = greedy
    by_id = {v.id: v for v in visits}

    def rank(solution):
        return -len(solution), sum(x[0] - by_id[k].arrival for k, x in solution.items())

    floor = rank(incumbent)
    nodes = 0
    stopped = False
    if exact:
        occupied = {bay: list(times) for bay, times in locked.items()}
        ordered = sorted(visits, key=lambda j: (j.latest_clear-j.arrival-j.occupied, j.arrival, j.id))
        current = {}

        def search(index, wait):
            nonlocal incumbent, floor, nodes, stopped
            if nodes >= max_nodes:
                stopped = True
                return
            nodes += 1
            max_count = len(current) + len(ordered) - index
            if max_count < -floor[0] or (max_count == -floor[0] and wait >= floor[1]):
                return
            if index == len(ordered):
                score = (-len(current), wait)
                if score < floor:
                    incumbent, floor = current.copy(), score
                return
            visit = ordered[index]
            for start, bay, end in placements(visit, occupied):
                current[visit.id] = start, bay, end
                times = occupied.setdefault(bay, [])
                times.append((start, end))
                search(index + 1, wait + start - visit.arrival)
                times.pop()
                del current[visit.id]
                if stopped:
                    return
            search(index + 1, wait)

        search(0, 0)
    return incumbent, {"accepted": len(incumbent), "pending": len(visits)-len(incumbent),
                       "queue_seconds": rank(incumbent)[1], "nodes": nodes, "max_nodes": max_nodes, "budget_mode": "logical",
                       "budget_hit": int(stopped), "wall_ms": (perf_counter()-begins)*1000}


def validate(visits, locked, plan):
    by_id = {v.id: v for v in visits}
    all_times = {bay: list(times) for bay, times in locked.items()}
    for key, (start, bay, end) in plan.items():
        v = by_id[key]
        assert v.arrival <= start and end <= v.latest_clear and bay in v.bays
        assert end - start == v.occupied
        all_times.setdefault(bay, []).append((start, end))
    for intervals in all_times.values():
        ordered = sorted(intervals)
        assert all(a[1] <= b[0] for a, b in zip(ordered, ordered[1:]))


def tight_case():
    return [Visit("flexible", 0, 2, 8, ("charger",)),
            Visit("urgent", 1, 1, 3, ("charger",))], {}


def test():
    visits, locked = tight_case()
    simple, _ = schedule(visits, locked, False)
    better, _ = schedule(visits, locked, True)
    validate(visits, locked, better)
    assert len(simple) == 1 and len(better) == 2
    # The tail keeps a bay occupied after service ends.
    assert better["urgent"] == (1, "charger", 3)
    assert better["flexible"][0] == 3
    visits = [Visit("a", 0, 1, 5, ("x",)), Visit("b", 1, 1, 5, ("x", "y"))]
    locked = {"x": [(0, 2)]}
    occupied = schedule(visits, locked, True)[0]
    options = [list(placements(v, locked)) + [None] for v in visits]
    scores = []
    for combo in product(*options):
        plan = {v.id: c for v, c in zip(visits, combo) if c is not None}
        try:
            validate(visits, locked, plan)
        except AssertionError:
            continue
        scores.append((-len(plan), sum(plan[v.id][0]-v.arrival for v in visits if v.id in plan)))
    validate(visits, locked, occupied)
    assert (-len(occupied), sum(occupied[v.id][0]-v.arrival for v in visits)) == min(scores)
    timeout, m = schedule(visits, locked, True, max_nodes=0)
    assert m["budget_hit"] and timeout == schedule(visits, locked, False)[0]

