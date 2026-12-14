"""Check the distributed sources, receipts and copy builder offline."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from zipfile import ZipFile
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("builder", "build-copy.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
sha = builder.sha
checklist = json.loads(Path("before/versions.json").read_text(encoding="utf8"))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def rejected(source, destination):
    try:
        builder.build(source, destination)
    except ValueError:
        return True
    raise ValueError("Expected an input guard rejection")


def verify():
    public = Path("../current-materials-20261214/当前资料.zip")
    require(sha(public.read_bytes()) == checklist["archive"], "public archive")
    with ZipFile(public) as package:
        for name, digest in checklist["hashes"].items():
            require(sha(package.read(name)) == digest, name)
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            copy = Path(tmp)
            original = copy / "original"
            (original / "engine").mkdir(parents=True)
            (original / "web").mkdir()
            for name in builder.BASE:
                if name.startswith(builder.ENGINE):
                    (original / "engine" / Path(name).name).write_bytes(package.read(name))
            # Synthetic wrapper exercises packaging only. Its hash is scoped to this process.
            shell = b'"use strict";\n' + builder.MARK
            fixture = shell + package.read(builder.ASSET)
            worker = original / "web/worker.js"
            worker.write_bytes(fixture)
            target = copy / "built"
            require(rejected(original, target) and not target.exists(), "unknown Worker")
            expected = builder.WORKER
            try:
                builder.WORKER = sha(fixture)
                hashes = builder.build(original, target)
                require(worker.read_bytes() == fixture, "source changed")
                require((target / "web/worker.js").read_bytes() == shell + (ROOT / "src" / builder.ASSET).read_bytes(), "asset")
                require(rejected(original, target), "existing destination")
                require(rejected(original, original / "nested"), "nested destination")
                (original / "engine/simulation.js").write_bytes(b"version drift")
                require(rejected(original, copy / "bad"), "engine drift")
            finally:
                builder.WORKER = expected
    print("Verified public archive, isolation, version gates and synthetic packaging", hashes)
    subprocess.run(["node","checks.cjs","evidence/test3.json"],check=True)
    script = """
    const assert=require('node:assert/strict');
    const {boot,cases,plain}=require('./cases.cjs');
    const r=require('./evidence/test3.json');
    const sha=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
    assert.equal(r.source,sha(boot));assert.equal(r.base,sha(plain.boot));
    for(const [k,v] of Object.entries(r.cases)){
      const source=k.startsWith('base_')?plain.cases[k.slice(5)]:cases[k];
      assert.equal(sha(source),v.caseDigest,k);
    }
    assert.equal(Object.keys(r.cases).length,Object.keys(cases).length+Object.keys(plain.cases).length);
    assert.deepEqual(require('./checks.cjs')(r.cases),r.checks);
    console.log('Verified engine, scenario hashes and stored checks');
    """
    subprocess.run(["node", "-e", script], check=True)


if __name__ == "__main__":
    verify()
