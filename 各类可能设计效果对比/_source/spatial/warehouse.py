"""Directed, integral-duration pose graph for synthetic warehouse experiments."""

from dataclasses import dataclass
from math import inf
from random import Random

Position = tuple[int, int]
Pose = tuple[int, int, int]
Key = tuple[int | float, int | float]
Cost = int | float
Edge = tuple[Pose, Pose]
DIRECTIONS = ((1, 0), (0, 1), (-1, 0), (0, -1))


@dataclass(frozen=True)
class Profile:
    name: str
    travel_ticks: int
    turn_ticks: int
    loaded_surcharge: int
    minimum_clearance: int
    reverse_ticks: int


PROFILES = {
    "fast": Profile("fast", 10, 4, 3, 1, 3),
    "balanced": Profile("balanced", 13, 5, 5, 1, 4),
    "heavy": Profile("heavy", 16, 6, 7, 2, 5),
}


class PoseGraph:
    """An immutable topology plus versioned changes to existing directed edges.

    Times are positive integer tenths of a second. Infinite cost closes an
    edge; its endpoints remain registered so that later reopening is possible.
    """

    def __init__(self, cells: set[Position], profile: Profile, loaded: bool) -> None:
        self.cells = frozenset(cells)
        self.profile = profile
        self.loaded = loaded
        self.minimum_move_ticks = profile.travel_ticks + loaded * profile.loaded_surcharge
        self.out: dict[Pose, dict[Pose, Cost]] = {
            (x, y, heading): {} for x, y in sorted(cells) for heading in range(4)
        }
        self.pred: dict[Pose, list[Pose]] = {pose: [] for pose in self.out}
        self.version = 0

    def _add_edge(self, u: Pose, v: Pose, ticks: int) -> None:
        if v in self.out[u] or ticks <= 0 or ticks < self.lower_bound(u, v):
            raise ValueError("invalid or duplicate nominal edge")
        self.out[u][v] = ticks
        self.pred[v].append(u)

    def lower_bound(self, a: Pose, b: Pose) -> int:
        # Translation edges cover one cell; turns leave the position fixed.
        # The minimum move cost holds both before and after all permitted edits.
        return (abs(a[0] - b[0]) + abs(a[1] - b[1])) * self.minimum_move_ticks

    def apply(self, changes: dict[Edge, Cost]) -> set[Pose]:
        for (u, v), ticks in changes.items():
            if v not in self.out.get(u, {}):
                raise ValueError(f"edge outside registered topology: {u} -> {v}")
            if ticks != inf and (
                not isinstance(ticks, int) or ticks <= 0 or ticks < self.lower_bound(u, v)
            ):
                raise ValueError("edge cost must preserve the heuristic lower bound")
        sources = set()
        for (u, v), ticks in changes.items():
            if self.out[u][v] != ticks:
                self.out[u][v] = ticks
                sources.add(u)
        if sources:
            self.version += 1
        return sources


@dataclass(frozen=True)
class Layout:
    width: int
    height: int
    corridors: frozenset[int]
    seam: int
    shelves: frozenset[Position]
    widths: dict[Position, int]
    slow: frozenset[Position]
    grades: dict[tuple[Position, Position], int]
    one_way: dict[int, int]

    def graph(self, profile: Profile, loaded: bool) -> PoseGraph:
        cells = {
            (x, y)
            for x in range(self.width)
            for y in range(self.height)
            if (x, y) not in self.shelves
            and self.widths.get((x, y), 2) >= profile.minimum_clearance
        }
        g = PoseGraph(cells, profile, loaded)
        for state in g.out:
            x, y, heading = state
            for turn in (-1, 1):
                g._add_edge(state, (x, y, (heading + turn) % 4), profile.turn_ticks)
            dx, dy = DIRECTIONS[heading]
            for step in (1, -1):
                target = x + step * dx, y + step * dy
                if target not in cells:
                    continue
                if dy and self.one_way.get(x, step * dy) != step * dy:
                    continue
                rough = 6 if target in self.slow else 0
                slope = self.grades.get(((x, y), target), 0)
                reverse = profile.reverse_ticks if step == -1 else 0
                g._add_edge(
                    state,
                    (*target, heading),
                    g.minimum_move_ticks + rough + slope + reverse,
                )
        return g


def make_layout(width: int, height: int, seed: int) -> Layout:
    rng = Random(seed)
    corridors = frozenset((0, height // 2, height - 1))
    shelves = {
        (x, y)
        for x in range(2, width - 2)
        for y in range(height)
        if x % 4 in (2, 3) and y not in corridors
    }
    seam = width // 2
    cells = [
        (x, y)
        for x in range(width)
        for y in range(height)
        if (x, y) not in shelves
    ]
    widths = {(0, y): 1 for y in range(1, height - 1) if y not in corridors}
    slow = frozenset(cell for cell in cells if cell[1] not in corridors and rng.random() < 0.23)
    grades = {}
    for x, y in cells:
        if y not in corridors and rng.random() < 0.14:
            destination = x, y + 1
            if destination not in shelves and destination[1] < height:
                grades[((x, y), destination)] = 4
    one_way = {
        x: (1 if x % 3 else -1)
        for x in range(4, width - 4)
        if x % 4 == 0
    }
    return Layout(width, height, corridors, seam, frozenset(shelves), widths, slow, grades, one_way)


def crossing_edges(g: PoseGraph, seam: int, rows: set[int] | None = None) -> dict[Edge, Cost]:
    """Capture pre-event costs on both directions of a vertical map cut."""
    return {
        (u, v): ticks
        for u, adjacent in g.out.items()
        if u[0] in (seam - 1, seam) and (rows is None or u[1] in rows)
        for v, ticks in adjacent.items()
        if {u[0], v[0]} == {seam - 1, seam}
    }
