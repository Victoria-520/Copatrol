"""Reproducible time/geometry cases shared by the four coordination variants."""
from __future__ import annotations

from dataclasses import replace

from model import Reservation, Vehicle, World


def make_world(name, drawing, vehicles, horizon, fixed=()):
    floor = frozenset((x, y) for y, row in enumerate(drawing)
                      for x, c in enumerate(row) if c != "#")
    slow = frozenset((x, y) for y, row in enumerate(drawing)
                     for x, c in enumerate(row) if c == ":")
    return World(name, floor, tuple(vehicles), horizon, tuple(fixed), slow)


def scenarios(seed: int = 0) -> tuple[World, ...]:
    # Seed selects deterministic timing variants while retaining each topology.
    pace = 1 + seed % 2
    hold = 3 + (seed // 2) % 3
    head_to_head = make_world(
        "narrow_yield",
        ("####", "....", "#.##"),
        (Vehicle("A", (0, 1), (3, 1), pace),
         Vehicle("B", (1, 1), (1, 2), 1)),
        20,
    )
    locked = make_world(
        "committed_move",
        ("#.#", ".:.", "#.#"),
        (Vehicle("A", (0, 1), (2, 1), pace),), 20,
        (Reservation("ongoing", 0, hold, frozenset({(1, 0), (1, 1), (1, 2)})),)
    )
    wide = make_world(
        "wide_two_blockers",
        ("###..", ".....", ".....", "###.."),
        (
            Vehicle("W", (0, 1), (3, 1), 2, ((0, 0), (0, 1), (1, 0), (1, 1))),
            Vehicle("B", (2, 1), (4, 0), 1),
            Vehicle("C", (2, 2), (4, 3), pace),
        ), 24,
    )
    # A neighboring vehicle temporarily blocks the direct exit of B.
    multi_step = make_world(
        "wide_multistep_escape",
        ("##...", ".....", ".....", ".....", "##..."),
        (
            Vehicle("W", (0, 1), (3, 1), 2,
                    ((0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2))),
            Vehicle("B", (2, 2), (4, 0), 1),

            Vehicle("C", (3, 2), (4, 4), pace),
        ), 26,
    )
    crossing = make_world(
        "different_speeds",
        ("##.##", ".....", "##.##", "##.##"),
        (Vehicle("A", (0, 1), (4, 1), pace), Vehicle("B", (2, 0), (2, 3), 2 + (seed // 2) % 2)),
        22,
    )
    blocked = make_world(
        "disabled_blocks_aisle", (".....",),
        (Vehicle("A", (0, 0), (4, 0), pace),), 10,
        (Reservation("disabled", 0, 11, frozenset({(2, 0)})),)
    )
    return head_to_head, locked, wide, multi_step, crossing, blocked


def scenario_by_name(name: str, seed: int = 0) -> World:
    worlds = {world.name: world for world in scenarios(seed)}
    if name == "short_horizon":
        return replace(worlds["committed_move"], name=name, horizon=2)
    return worlds[name]
