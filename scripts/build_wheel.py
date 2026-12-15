"""Stage the offline viewer and TypeScript runtime into a clean release wheel after npm ci."""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def build(stage):
    package = stage / "keel"
    shutil.copytree(ROOT / "keel", package, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    shutil.copy(ROOT / "LICENSE", stage)
    shutil.copy(ROOT / "skill/SKILL.md", package)
    assets = package / "viewer"
    assets.mkdir()
    for name in ("index.html", "app.js", "atlas.js", "work.js", "workspace.js", "change.js", "architecture.js", "insights.js", "workspace.css", "system.js", "city.js", "city.css", "failures.js", "vendor.js"):
        shutil.copy(ROOT / "viewer" / name, assets)
    npm = ROOT / "node_modules"
    shutil.copy(npm / "typescript/lib/typescript.js", package / "analyzers/typescript.cjs")
    notices = []
    for module in sorted(json.loads((ROOT / "package-lock.json").read_text())["packages"]):
        if not module.startswith("node_modules/") or "esbuild" in module:
            continue
        for notice in (ROOT / module).glob("*"):
            if notice.name.lower().startswith(("license", "thirdpartynotice")) and notice.is_file():
                notices.append(module + "\n" + notice.read_text(errors="replace"))
    (assets / "NOTICES.txt").write_text("\n\n".join(notices))
    config = (ROOT / "pyproject.toml").read_text().replace('["*.mjs"]', '["*.mjs", "*.cjs"]\nkeel = ["viewer/*", "SKILL.md"]')
    config = config.replace("dependencies = [", 'dependencies = ["nodejs-wheel-binaries>=22,<25", ')
    (stage / "pyproject.toml").write_text(config)
    subprocess.run([sys.executable, "-m", "pip", "wheel", "--no-deps", "--wheel-dir", str(ROOT/"dist"), "."], cwd=stage, check=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        build(Path(tmp))
