"""Stage the local renderer and only the assets needed by the Tauri window."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
out = root / "frontend"
if out.exists():
    shutil.rmtree(out)
out.mkdir()
for name in ("src", "assets", "vendor"):
    shutil.copytree(root / name, out / name)
shutil.copy2(root / "index.html", out / "index.html")
print("Staged local frontend:", out)
