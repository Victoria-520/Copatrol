"""Run the exact same Windows entry points offered to the user."""
import argparse
from collections import defaultdict
import csv
import json
import math
import os
from pathlib import Path
from statistics import mean
import subprocess
import sys
from time import perf_counter


ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "manifest.json"
RESULTS = ROOT / "实测结果"


def load_manifest():
    records = json.loads(MANIFEST.read_text(encoding="utf-8"))
    seen = set()
    for case in records:
        key = case["key"]
        assert key not in seen
        seen.add(key)
        folder = ROOT / case["group"] / case["name"]
        for name in ("README.md", "start.cmd", "run.py"):
            if not (folder / name).is_file():
                raise FileNotFoundError(folder / name)
        if not (ROOT / "_source" / case["module"] / "experiment.py").is_file():
            raise FileNotFoundError(case["module"])
    return records


def smoke(case):
    folder = ROOT / case["group"] / case["name"]
    if os.name == "nt":
        cmd = os.environ.get("COMSPEC", r"C:\Windows\System32\cmd.exe")
        argv = [cmd, "/d", "/c", "start.cmd"]
    else:
        argv = [sys.executable, "run.py"]
    result = subprocess.run(argv, cwd=folder,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, encoding="utf-8", errors="replace", timeout=180)
    if result.returncode or not result.stdout.strip() or result.stderr.strip():
        raise RuntimeError(f"{case['key']} default launcher exit {result.returncode}\n"
                           f"{result.stdout}\n{result.stderr}")
    print(f"  default demo: {len(result.stdout.splitlines())} lines", flush=True)


def call_case(case, mode):
    folder = ROOT / case["group"] / case["name"]
    environment = os.environ.copy()
    environment["PYTHONUTF8"] = "1"
    # Do not use shell string interpolation for the user-supplied case name.
    if os.name == "nt":
        cmd = os.environ.get("COMSPEC", r"C:\Windows\System32\cmd.exe")
        argv = [cmd, "/d", "/c", "start.cmd", "--mode", mode, "--json"]
    else:
        argv = [sys.executable, "run.py", "--mode", mode, "--json"]
    started = perf_counter()
    result = subprocess.run(argv,
                            cwd=folder, env=environment, capture_output=True, encoding="utf-8",
                            errors="replace", timeout=180)
    if result.returncode:
        raise RuntimeError(f"{case['key']} {mode} exit {result.returncode}\n{result.stdout}\n{result.stderr}")
    try:
        obj = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{case['key']} {mode} emitted invalid JSON\n{result.stdout}\n{result.stderr}") from exc
    assert obj["variant"] == case["key"] and obj.get("passed") is not False, obj
    if mode == "bench":
        assert obj["rows"], case["key"]
        signatures = [(r["scenario"],r["seed"]) for r in obj["rows"]]
        assert len(signatures) == len(set(signatures)), case["key"]
        for row in obj["rows"]:
            assert isinstance(row["metrics"],dict) and row["metrics"], case["key"]
            assert all(math.isfinite(v) for v in row["metrics"].values() if isinstance(v,float))
    obj["process_seconds"] = round(perf_counter()-started,4)
    return obj


def verify_pairs(records):
    groups = defaultdict(list)
    for case,obj in records:
        groups[case["group"]].append({(r["scenario"],r["seed"]):r["metrics"] for r in obj["rows"]})
    for group, alternatives in groups.items():
        if any(set(a) != set(alternatives[0]) for a in alternatives[1:]):
            raise ValueError(f"{group}: scenario/seed matrix differs")
        for key in alternatives[0]:
            for metric in ("released","arrived","orders","queries","total_orders"):
                values = [a[key][metric] for a in alternatives if metric in a[key]]
                if values and len(set(values)) > 1:
                    raise ValueError(f"{group}/{key}: inconsistent workload metric {metric}: {values}")


def save(records, name):
    RESULTS.mkdir(exist_ok=True)
    out = RESULTS / name
    out.mkdir(exist_ok=True)
    raw = [{"case":case,"result":obj} for case,obj in records]
    (out / "runs.json").write_text(json.dumps(raw,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    with (out / "metrics.csv").open("w",encoding="utf-8-sig",newline="") as handle:
        csv_out = csv.writer(handle)
        csv_out.writerow(("comparison","variant","scenario","seed","metric","value"))
        for case,obj in records:
            for row in obj["rows"]:
                for key, value in row["metrics"].items():
                    csv_out.writerow((case["group"],case["key"],row["scenario"],row["seed"],key,
                                      json.dumps(value,ensure_ascii=False) if isinstance(value,(dict,list)) else value))
    lines = ["# CoPatrol 实验结果", "",
             "同组使用相同场景与随机种子。结果取自本机执行，业务时间为合成场景时间，计算时间为本机墙钟时间。",
             "下表汇总同一场景各随机种子的数值指标；原始 JSON 和 CSV 保留逐次运行数据。不同组的值使用各自口径。",
             ""]
    for group in dict.fromkeys(case["group"] for case,_ in records):
        lines.extend((f"## {group}", ""))
        methods = [(case,obj) for case,obj in records if case["group"] == group]
        for scenario in dict.fromkeys(r["scenario"] for _,obj in methods for r in obj["rows"]):
            rows_by_method = [(c, [r["metrics"] for r in o["rows"] if r["scenario"] == scenario]) for c,o in methods]
            metrics = list(dict.fromkeys(k for _,rows in rows_by_method for row in rows for k,v in row.items()
                                         if isinstance(v,(bool,int,float))))
            lines.extend((f"### {scenario}", "", "| 指标 | " + " | ".join(c["name"][3:] for c,_ in rows_by_method) + " |",
                          "|---|" + "---:|"*len(rows_by_method)))
            for metric in metrics:
                values = [[r[metric] for r in rows if isinstance(r.get(metric),(bool,int,float))]
                          for _,rows in rows_by_method]
                lines.append("| " + metric + " | " + " | ".join(f"{mean(v):.4g}" if v else "—" for v in values) + " |")
            lines.append("")
    (out / "README.md").write_text("\n".join(lines).rstrip()+"\n",encoding="utf-8")
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("list","test","bench","smoke"), default="list")
    parser.add_argument("--group")
    args = parser.parse_args()
    records = load_manifest()
    if args.group:
        records = [case for case in records if case["group"] == args.group]
        if not records:
            parser.error("unknown comparison group")
    if args.mode == "list":
        for case in records:
            print(case["group"], case["name"], "\t", case["algorithm"])
        return
    results = []
    for case in records:
        print(f"[{len(results)+1:02}/{len(records):02}] {case['group']} / {case['name']}",flush=True)
        if args.mode == "smoke":
            smoke(case)
            results.append(case)
        else:
            results.append((case,call_case(case,args.mode)))
    if args.mode == "bench":
        verify_pairs(results)
        out = save(results,args.group or "全部")
        print(f"\n{len(results)} variants, {sum(len(obj['rows']) for _,obj in results)} rows.")
        print(out)
    elif args.mode == "smoke":
        print(f"\n{len(results)} Windows launchers ran with their default double-click arguments.")
    else:
        print(f"\n{len(results)} Windows launchers passed all selected scenario checks.")


if __name__ == "__main__":
    main()
