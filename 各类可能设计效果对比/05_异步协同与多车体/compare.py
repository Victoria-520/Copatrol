from pathlib import Path
import runpy
import sys

suite = Path(__file__).resolve().parents[1] / "suite.py"
sys.argv = [str(suite), "--mode", "bench", *sys.argv[1:], "--group", '05_异步协同与多车体']
runpy.run_path(str(suite), run_name="__main__")
