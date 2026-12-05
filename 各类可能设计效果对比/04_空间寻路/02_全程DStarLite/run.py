from pathlib import Path
import runpy
import sys

folder = Path(__file__).resolve().parent
experiment = folder.parents[1] / "_source" / 'spatial' / "experiment.py"
sys.path.insert(0, str(experiment.parent))
sys.argv = [str(experiment), *sys.argv[1:], "--variant", 'dstar_lite']
runpy.run_path(str(experiment), run_name="__main__")
