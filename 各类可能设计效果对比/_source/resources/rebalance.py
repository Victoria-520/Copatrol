"""Unit-capacity min-cost flow and parcel stream replay."""
from collections import deque
from dataclasses import dataclass
from random import Random
from time import perf_counter


@dataclass
class Arc:
    to: int
    back: int
    free: int
    cost: int


class Network:
    def __init__(self, n):
        self.arcs = [[] for _ in range(n)]

    def add(self, left, right, capacity, cost):
        forward = Arc(right, len(self.arcs[right]), capacity, cost)
        reverse = Arc(left, len(self.arcs[left]), 0, -cost)
        self.arcs[left].append(forward)
        self.arcs[right].append(reverse)
        return forward

    def flow(self, source, sink, units):
        """Successive shortest augmenting paths on the residual graph."""
        for _ in range(units):
            dist = [float("inf")] * len(self.arcs)
            prev = [None] * len(self.arcs)
            dist[source] = 0
            for _ in range(len(self.arcs) - 1):
                changed = False
                for node, edges in enumerate(self.arcs):
                    for pos, arc in enumerate(edges):
                        if arc.free and dist[node] + arc.cost < dist[arc.to]:
                            dist[arc.to] = dist[node] + arc.cost
                            prev[arc.to] = (node, pos)
                            changed = True
                if not changed:
                    break
            if prev[sink] is None:
                raise ValueError("insufficient residual capacity")
            node = sink
            while node != source:
                parent, pos = prev[node]
                arc = self.arcs[parent][pos]
                arc.free -= 1
                self.arcs[node][arc.back].free += 1
                node = parent


@dataclass
class Vehicle:
    zone: int
    ready: int = 0
    energy: int = 180
    loaded: bool = False


TRAVEL = ((0, 5, 11), (5, 0, 6), (11, 6, 0))
PARKING = (5, 5, 5)
RESERVE = 15
CHARGE_SECONDS = 10


def destinations(vehicles, now, demand):
    # Idle cars are the only source. Keep enough battery to drive and then return
    # via the always-available depot charger in this reduced model.
    idle = [i for i,v in enumerate(vehicles) if v.ready <= now and not v.loaded]
    source, sink = 0, len(idle) + 4
    first_zone = len(idle) + 1
    net = Network(sink+1)
    arcs = {}
    for k, i in enumerate(idle, 1):
        net.add(source, k, 1, 0)
        v = vehicles[i]
        for zone in range(3):
            trip = TRAVEL[v.zone][zone]
            if zone == v.zone or v.energy >= trip + TRAVEL[zone][0] + RESERVE:
                arcs[i, zone] = net.add(k, first_zone+zone, 1, trip)
    for zone in range(3):
        # Non-idle cars have committed destination positions.
        slots = PARKING[zone] - sum(v.zone == zone and i not in idle
                                     for i,v in enumerate(vehicles))
        occupied = sum(vehicles[i].zone == zone for i in idle)
        if slots < occupied:
            raise ValueError("parking already over capacity")
        # Increasing marginal cost beyond forecast demand. Leaving demand unmet
        # is allowed and staying is one of the candidate arcs.
        for place in range(slots):
            benefit = 17 - 3*place if place < demand[zone] else 0
            net.add(first_zone+zone, sink, 1, -max(0, benefit))
    net.flow(source, sink, len(idle))
    return {i: z for (i,z), arc in arcs.items() if not arc.free}


def replay(seed, scenario, optimize):
    rng = Random(seed)
    orders = deque()
    finished = []
    vehicles = [Vehicle(0), Vehicle(0), Vehicle(1), Vehicle(1), Vehicle(2)]
    in_service = {}
    recent = [deque() for _ in range(3)]
    releases = empty = reposition = 0
    transfer_calls = 0
    begin = perf_counter()
    horizon = 240
    ages = []
    oldest_pending = 0
    pending_area = 0
    for now in range(horizon):
        for i, finish in list(in_service.items()):
            if finish[0] == now:
                finished.append(now-finish[1])
                del in_service[i]
                vehicles[i].loaded = False
        hot = 1 if scenario != "moving_hotspot" else 1 + ((now // 60) % 2)
        # Identical exogenous release stream for both policies.
        for zone in range(3):
            if rng.random() < ((0.35 if zone == hot else 0.10) if scenario == "overloaded" else (0.20 if zone == hot else 0.045)):
                orders.append((now, zone, rng.choice([z for z in range(3) if z != zone])))
                recent[zone].append(now)
                releases += 1
            while recent[zone] and recent[zone][0] < now-24:
                recent[zone].popleft()
        pending = deque()
        while orders:
            created, pickup, delivery = orders.popleft()
            service_time = TRAVEL[pickup][delivery]+4
            options = [(TRAVEL[v.zone][pickup], i) for i,v in enumerate(vehicles)
                       if v.ready <= now and not v.loaded and
                       v.energy >= TRAVEL[v.zone][pickup]+service_time+TRAVEL[delivery][0]+RESERVE]
            if not options:
                pending.append((created, pickup, delivery))
                continue
            deadhead, i = min(options)
            vehicle = vehicles[i]
            vehicle.ready = now + deadhead + service_time
            vehicle.energy -= deadhead + service_time
            vehicle.zone = delivery
            vehicle.loaded = True
            in_service[i] = (vehicle.ready, created)
            ages.append(now+deadhead-created)
            empty += deadhead
        orders = pending
        for i,v in enumerate(vehicles):
            if v.ready <= now and not v.loaded and v.energy < 55:
                trip = TRAVEL[v.zone][0]
                v.ready = now + trip + CHARGE_SECONDS
                v.zone = 0
                v.energy = 180  # unusable until ready; proxy charger has unlimited bay capacity here
                empty += trip
        if optimize and now >= 24 and now % 12 == 0:
            demands = [min(4, len(times)//2) for times in recent]
            if max(demands) > min(demands):
                transfer_calls += 1
                for i, destination in destinations(vehicles, now, demands).items():
                    v = vehicles[i]
                    trip = TRAVEL[v.zone][destination]
                    if trip:
                        v.energy -= trip
                        v.ready = now + trip
                        v.zone = destination
                        empty += trip
                        reposition += 1
        # The work-in-process count includes parcels being carried.
        pending_area += len(orders)+len(in_service)
        if orders:
            oldest_pending = max(oldest_pending, now-orders[0][0])
        assert all(v.energy >= 0 for v in vehicles)
        assert releases == len(finished)+len(orders)+len(in_service)
    return {"released": releases, "delivered": len(finished), "waiting_or_in_transit": releases-len(finished),
            "mean_delivery_s": round(sum(finished)/max(1,len(finished)), 3),
            "mean_pickup_wait_s": round(sum(ages)/max(1,len(ages)), 3),
            "backlog_parcel_seconds": pending_area, "oldest_queue_s": oldest_pending,
            "empty_travel_s": empty, "repositions": reposition, "flow_calls": transfer_calls,
            "wall_ms": round((perf_counter()-begin)*1000, 3)}


def test():
    g = Network(6)
    for left in (1, 2):
        g.add(0, left, 1, 0)
    a, b = g.add(1, 3, 1, 0), g.add(1, 4, 1, 1)
    c = g.add(2, 3, 1, 0)
    g.add(2, 4, 1, 100)
    for right in (3, 4):
        g.add(right, 5, 1, 0)
    g.flow(0, 5, 2)
    assert a.free == 1 and b.free == 0 and c.free == 0, "must reroute residual assignment"
    cars = [Vehicle(0), Vehicle(0, energy=16), Vehicle(1, loaded=True), Vehicle(2, ready=100)]
    assignment = destinations(cars, 0, [0, 3, 0])
    assert assignment == {0: 1, 1: 0}
    simple = replay(11, "persistent_hotspot", False)
    flow = replay(11, "persistent_hotspot", True)
    assert simple["released"] == flow["released"]
    assert flow["flow_calls"] and flow["repositions"] > 0
