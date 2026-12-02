"""Appointment calendar and learned ETA under identical exogenous demand."""
import argparse
from collections import defaultdict, deque
from dataclasses import dataclass
import json
from random import Random
from statistics import mean
from time import perf_counter


KEYS = ("eta_base", "eta_rolling", "eta_boosted")
TRAVEL = ((5, 8, 12), (11, 6, 8), (8, 10, 5))
PORTS = 3
HORIZON = 460


@dataclass(frozen=True)
class Stump:
    feature: int
    cut: float
    below: float
    above: float

    def predict(self, row):
        return self.below if row[self.feature] <= self.cut else self.above


def fit_boosted(samples, rounds=32, rate=0.18):
    """Squared-error boosting with regression stumps on forecast residuals."""
    rows, labels = zip(*samples)
    initial = mean(labels)
    trees = []
    error = [v - initial for v in labels]
    orders = [sorted(range(len(rows)), key=lambda i: rows[i][f]) for f in range(len(rows[0]))]
    for _ in range(rounds):
        best_loss = float("inf")
        tree = None
        total = sum(error)
        for f, order in enumerate(orders):
            left_sum = 0.0
            for n, i in enumerate(order[:-1], 1):
                left_sum += error[i]
                if n < 5 or len(rows)-n < 5 or rows[i][f] == rows[order[n]][f]:
                    continue
                right_sum = total-left_sum
                gain = left_sum*left_sum/n + right_sum*right_sum/(len(rows)-n)
                if -gain < best_loss:
                    best_loss = -gain
                    tree = Stump(f, rows[i][f], rate*left_sum/n, rate*right_sum/(len(rows)-n))
        if tree is None:
            break
        trees.append(tree)
        error = [r-tree.predict(x) for r,x in zip(error, rows)]
    return initial, trees


def predict(model, features):
    baseline, trees = model
    return baseline + sum(t.predict(features) for t in trees)


def workload(seed, scenario):
    rng = Random(seed)
    releases = []
    for release in range(HORIZON):
        rush = int(135 <= release < 275)
        if rng.random() < (0.38 if rush else 0.17):
            pickup = rng.choices(range(PORTS), weights=(4, 2, 1))[0]
            weight = rng.randrange(1, 5)
            # Each job carries an independent potential disturbance per alternative.
            # This is generated outside the policy and remains hidden until dispatch.
            hidden_noise = tuple(rng.choice((0, 0, 1, 2, 4)) for _ in range(PORTS))
            releases.append((release, pickup, weight, rush, hidden_noise))
    return releases


def simulate(seed, scenario, policy, model=None):
    rng = Random(seed+23057)
    actual_tail = [0] * PORTS
    book = [deque() for _ in range(PORTS)]
    history = defaultdict(lambda: deque(maxlen=12))
    all_history = deque(maxlen=50)
    pending_feedback = []
    observations = []
    timings = []
    actual_ends = []
    delay = []
    errors = []
    trace = []
    total_wall = perf_counter()
    for release, pickup, weight, rush, noise in workload(seed, scenario):
        elapsed = [(finish, key, y) for finish,key,y in pending_feedback if finish <= release]
        pending_feedback = [(finish,key,y) for finish,key,y in pending_feedback if finish > release]
        for _,key,y in sorted(elapsed):
            history[key].append(y)
            all_history.append(y)
        start_wall = perf_counter()
        service = 3+weight
        options = []
        for port in range(PORTS):
            freeflow = TRAVEL[pickup][port]+(weight >= 3)
            queue = book[port]
            while queue and queue[0][2] <= release:
                queue.popleft()
            predicted_tail = release
            for arrival, duration, _ in queue:
                predicted_tail = max(predicted_tail, arrival) + duration + 1
            nominal_begin = max(release+freeflow, predicted_tail)
            wait = nominal_begin-release-freeflow
            features = (port, pickup, weight, rush, wait)
            key = port, rush
            rolling = mean(history[key] or all_history or (0,))
            extra = 0
            if policy == "eta_rolling":
                extra = rolling
            elif policy == "eta_boosted":
                extra = predict(model, features)
            eta = max(release + freeflow + service, nominal_begin + service + extra)
            options.append((eta, port, nominal_begin, features, key, release+freeflow))
        estimate, port, nominal_begin, features, key, arrival = (
            rng.choice(options) if policy == "logging" else min(options)
        )
        timings.append((perf_counter()-start_wall)*1000)
        # Ground truth is fixed for a job and alternative. Blocking at this station
        # depends on choices made earlier in this very run. None of these future
        # delays is copied into the prediction or training features.
        sensitivity = (2, 10, 1) if scenario != "shifted_hotspot" else (10, 1, 4)
        residual = noise[port] + sensitivity[port]*rush + (weight-1)*(port == 1)
        actual_start = max(arrival, actual_tail[port]) + residual
        finish = actual_start + service
        assert actual_start >= actual_tail[port]
        actual_tail[port] = finish+1  # independent of predictor; release upon tail clearance
        book[port].append((arrival, service, actual_tail[port]))
        residual = actual_start - nominal_begin
        pending_feedback.append((finish, key, residual))
        observations.append((features, residual))
        actual_ends.append((release, finish))
        if finish <= HORIZON:
            delay.append(finish-release)
        errors.append(abs(finish-estimate))
        if len(trace) < 8:
            trace.append({"release": release, "station": port, "predicted_end": round(estimate, 2),
                          "actual_end": finish})
    delivered = len(delay)
    backlog = len(actual_ends)-delivered
    assert delivered + backlog == len(observations)
    percentiles = sorted(timings)
    stats = {"released": len(actual_ends), "delivered": delivered, "backlog": backlog,
             "backlog_parcel_seconds": sum(min(f,HORIZON)-r for r,f in actual_ends),
             "mean_completed_s": round(mean(delay),3), "eta_mae_s": round(mean(errors),3),
             "decision_p95_ms": round(percentiles[int(0.95*(len(percentiles)-1))],4),
             "wall_ms": round((perf_counter()-total_wall)*1000,3)}
    return stats, observations, trace


def model_for_bench():
    start = perf_counter()
    samples = [x for n in (101, 103, 107, 109)
               for x in simulate(n,"normal","logging")[1]]
    model = fit_boosted(samples)
    return model, len(samples), (perf_counter()-start)*1000


def test(model):
    raw = [((x,y), 3 if x < 10 else 23) for x in range(20) for y in (0,1)]
    learned = fit_boosted(raw)
    assert abs(predict(learned,(2,1))-3) < 0.1
    assert abs(predict(learned,(15,0))-23) < 0.1
    rows = [simulate(11,"normal",key,model)[0] for key in KEYS]
    assert len({r["released"] for r in rows}) == 1
    assert all(r["backlog"] >= 0 and r["eta_mae_s"] >= 0 for r in rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--variant", required=True, choices=KEYS)
    parser.add_argument("--mode", default="demo", choices=("demo","test","bench"))
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    model, count, training_ms = model_for_bench() if args.variant == "eta_boosted" or args.mode == "test" else (None,0,0)
    rows = []
    if args.mode == "test":
        test(model)
    else:
        for scenario in ("normal", "shifted_hotspot"):
            for seed in (11,29,43):
                metrics, _, trace = simulate(seed, scenario, args.variant, model)
                rows.append({"scenario": scenario, "seed": seed, "metrics": metrics, "trace": trace})
    if args.json:
        print(json.dumps({"variant":args.variant,"mode":args.mode,"passed":True,"rows":rows,
                          "training_samples":count,"offline_training_ms":round(training_ms,3)}))
    else:
        print(f"CoPatrol / {args.variant} / {args.mode}")
        if count:
            print(f"Offline training: {count} samples, {training_ms:.1f} ms. Test seeds separate.")
        if args.mode == "test":
            print("Invariant checks passed.")
        for row in rows:
            print(f"\n{row['scenario']} (seed {row['seed']})")
            for key, value in row["metrics"].items():
                print(f"  {key:25} {value}")
        if rows and args.mode == "demo":
            print("\nFirst dispatch decisions (simulated seconds):")
            for event in rows[0]["trace"]:
                print(" ", event)


if __name__ == "__main__":
    main()
