"""Build-time check: import everything the TRELLIS worker needs and report every failure."""
import importlib
import sys
import traceback

MODULES = [
    "torch",
    "numpy",
    "xformers",
    "spconv.pytorch",
    "kaolin",
    "nvdiffrast.torch",
    "diffoctreerast",
    "diff_gaussian_rasterization",
    "utils3d",
    "open3d",
    "rembg",
    "trimesh",
    "xatlas",
    "pyvista",
    "pymeshfix",
    "igraph",
    "trellis.pipelines",
    "trellis.utils.postprocessing_utils",
]

failed = []
for name in MODULES:
    try:
        importlib.import_module(name)
        print(f"ok   {name}")
    except Exception as e:  # noqa: BLE001 - we want every failure listed
        failed.append(name)
        print(f"FAIL {name}: {type(e).__name__}: {e}")
        traceback.print_exc(limit=3)

if failed:
    print("missing or broken:", ", ".join(failed))
    sys.exit(1)
print("imports ok")
