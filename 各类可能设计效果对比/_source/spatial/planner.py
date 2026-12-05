"""D* Lite with either lazy initialization or a full reverse Dijkstra seed."""

from dataclasses import dataclass
from heapq import heapify, heappop, heappush
from itertools import count
from math import inf

from warehouse import Cost, Edge, Key, Pose, PoseGraph


@dataclass(frozen=True)
class Route:
    start: Pose
    goals: frozenset[Pose]
    cost: Cost
    poses: tuple[Pose, ...]
    graph_version: int
    expanded: int

    @property
    def reachable(self) -> bool:
        return self.cost != inf


def reverse_dijkstra(graph: PoseGraph, goals: frozenset[Pose]) -> tuple[dict[Pose, Cost], int]:
    """Return exact distances to the goal set, retaining original edge costs."""
    distance: dict[Pose, Cost] = dict.fromkeys(goals, 0)
    queue = [(0, goal) for goal in sorted(goals)]
    heapify(queue)
    expanded = 0
    while queue:
        cost, v = heappop(queue)
        if cost != distance[v]:
            continue
        expanded += 1
        for u in graph.pred[v]:
            candidate = cost + graph.out[u][v]
            if candidate < distance.get(u, inf):
                distance[u] = candidate
                heappush(queue, (candidate, u))
    return distance, expanded


class DStarLite:
    """Maintain a fixed goal set on one owned graph while the start moves.

    An exact reverse field can initialize both g and rhs. With a cold start,
    only the goals have rhs=0. Both options use the same incremental repair.
    Distances are certified only for starts processed by query(), at the
    returned graph version.
    """

    def __init__(
        self, graph: PoseGraph, start: Pose, goals: frozenset[Pose], *, seed_dijkstra: bool
    ) -> None:
        if start not in graph.out or not goals or not goals.issubset(graph.out):
            raise ValueError("start and goals must be legal poses")
        self.graph = graph
        self.start = start
        self.goals = goals
        self.version = graph.version
        self.km = 0
        self._ticket = count()
        self._heap: list[tuple[Key, int, Pose]] = []
        self._active: dict[Pose, tuple[Key, int]] = {}
        self.expanded = 0
        if seed_dijkstra:
            self._g, self.seed_expansions = reverse_dijkstra(graph, goals)
            self._rhs = self._g.copy()
        else:
            self._g = {}
            self._rhs = dict.fromkeys(goals, 0)
            self.seed_expansions = 0
            for goal in sorted(goals):
                self._push(goal, self._key(goal))

    def _key(self, u: Pose) -> Key:
        value = min(self._g.get(u, inf), self._rhs.get(u, inf))
        return value + self.graph.lower_bound(self.start, u) + self.km, value

    def _push(self, u: Pose, key: Key) -> None:
        serial = next(self._ticket)
        self._active[u] = key, serial
        heappush(self._heap, (key, serial, u))

    def _top(self) -> Key:
        while self._heap:
            key, ticket, u = self._heap[0]
            if self._active.get(u) == (key, ticket):
                return key
            heappop(self._heap)
        return inf, inf

    def _update(self, u: Pose) -> None:
        if u not in self.goals:
            value = min(
                (weight + self._g.get(v, inf) for v, weight in self.graph.out[u].items()),
                default=inf,
            )
            if value == inf:
                self._rhs.pop(u, None)
            else:
                self._rhs[u] = value
        if self._g.get(u, inf) != self._rhs.get(u, inf):
            self._push(u, self._key(u))
        else:
            self._active.pop(u, None)

    def _check_version(self) -> None:
        if self.version != self.graph.version:
            raise ValueError("graph changed outside its D* Lite context")

    def update_edges(self, changes: dict[Edge, Cost]) -> None:
        self._check_version()
        for source in sorted(self.graph.apply(changes)):
            self._update(source)
        self.version = self.graph.version

    def _compute(self) -> None:
        while self._top() < self._key(self.start) or (
            self._g.get(self.start, inf) != self._rhs.get(self.start, inf)
        ):
            old_key, _, u = heappop(self._heap)
            del self._active[u]
            new_key = self._key(u)
            if old_key < new_key:
                self._push(u, new_key)
            elif self._g.get(u, inf) > self._rhs.get(u, inf):
                self.expanded += 1
                self._g[u] = self._rhs[u]
                for predecessor in self.graph.pred[u]:
                    self._update(predecessor)
            else:
                self.expanded += 1
                self._g.pop(u, None)
                self._update(u)
                for predecessor in self.graph.pred[u]:
                    self._update(predecessor)
        # Reclaim stale heap entries even when the queried state is already solved.
        if len(self._heap) > 2 * len(self._active) + 128:
            self._heap = [(key, ticket, u) for u, (key, ticket) in self._active.items()]
            heapify(self._heap)

    def query(self, start: Pose) -> Route:
        self._check_version()
        if start not in self.graph.out:
            raise ValueError("start is not a legal pose")
        self.km += self.graph.lower_bound(self.start, start)
        self.start = start
        previous_expanded = self.expanded
        self._compute()
        cost = self._g.get(start, inf)
        if cost == inf:
            return Route(start, self.goals, cost, (), self.version, self.expanded - previous_expanded)

        path = [start]
        while path[-1] not in self.goals:
            u = path[-1]
            best, v = min(
                (weight + self._g.get(v, inf), v)
                for v, weight in self.graph.out[u].items()
            )
            if best != self._g[u] or self._g.get(v, inf) >= best:
                raise RuntimeError("path reconstruction violates repaired distances")
            path.append(v)
        return Route(start, self.goals, cost, tuple(path), self.version, self.expanded - previous_expanded)


def fresh_forward_cost(graph: PoseGraph, start: Pose, goals: frozenset[Pose]) -> Cost:
    """Independent point-query oracle. Uses forward edges and no reused state."""
    distance = {start: 0}
    queue = [(0, start)]
    while queue:
        cost, u = heappop(queue)
        if cost != distance[u]:
            continue
        if u in goals:
            return cost
        for v, edge_cost in graph.out[u].items():
            next_cost = cost + edge_cost
            if next_cost < distance.get(v, inf):
                distance[v] = next_cost
                heappush(queue, (next_cost, v))
    return inf


def verify(graph: PoseGraph, route: Route) -> None:
    assert route.graph_version == graph.version, "result is stale"
    assert route.cost == fresh_forward_cost(graph, route.start, route.goals), route
    if route.reachable:
        assert route.poses[0] == route.start and route.poses[-1] in route.goals, route
        assert sum(graph.out[u][v] for u, v in zip(route.poses, route.poses[1:])) == route.cost
        assert min(graph.lower_bound(route.start, goal) for goal in route.goals) <= route.cost
    else:
        assert route.poses == ()
