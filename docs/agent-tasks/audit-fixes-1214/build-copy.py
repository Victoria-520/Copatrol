"""Create a new Windows simulation copy from a verified 2026-12-14 2B installation."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
WORKER = "757c644fb8d92ce50655417821c78009c980d12c80c76a7ce72c1b54bfebf065"
MARK = b"// CO-PATROL 04 BROWSER BOOTSTRAP\n"
ASSET = "实现/ETA2B/warehouse-04-eta2b.opt-in.js"
ENGINE = "实现/Windows已核引擎/"
BASE = json.loads((ROOT / "before/versions.json").read_text(encoding="utf8"))["hashes"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked(file, expected):
    data = file.read_bytes()
    if sha(data) != expected:
        raise ValueError(f"版本不匹配，停止构建 {file.name}")
    return data


def combine(raw, asset):
    prefix, mark, previous = raw.partition(MARK)
    if not prefix or not mark or MARK in previous or sha(previous) != BASE[ASSET]:
        raise ValueError("Worker 内嵌脚本版本不匹配")
    return prefix + mark + asset


def build(source, destination):
    source = source.resolve(strict=True)
    destination = destination.resolve()
    if destination.exists() or source in destination.parents:
        raise ValueError("请指定原目录之外的新目录")
    for file in source.rglob("*"):
        if file.is_symlink() or getattr(file, "is_junction", lambda: False)():
            raise ValueError("输入含链接或联接点，请使用独立的普通文件副本")
    raw = checked(source / "web/worker.js", WORKER)
    changes = {"web/worker.js": combine(raw, (ROOT / "src" / ASSET).read_bytes())}
    for name, expected in BASE.items():
        if not name.startswith(ENGINE):
            continue
        relative = "engine/" + Path(name).name
        checked(source / relative, expected)
        if Path(name).name in {"simulation.js", "coordination-world.js"}:
            changes[relative] = (ROOT / "src" / name).read_bytes()

    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "simulation"
        shutil.copytree(source, stage, ignore=shutil.ignore_patterns(".git"))
        checked(stage / "web/worker.js", WORKER)
        for name, expected in BASE.items():
            if name.startswith(ENGINE):
                checked(stage / "engine" / Path(name).name, expected)
        for relative, data in changes.items():
            target = stage / relative
            target.write_bytes(data)
            checked(target, sha(data))
            subprocess.run(["node", "--check", str(target)], check=True)
        if os.path.lexists(destination):
            raise FileExistsError(destination)
        stage.rename(destination)
    return {file: sha(data) for file, data in changes.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.source, args.destination), indent=2))
