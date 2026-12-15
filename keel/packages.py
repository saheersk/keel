"""The project's own packages and the outside libraries they use.

Packages come from package.json, pyproject.toml and requirements files. A link counts only the files that
import it, so a dependency that is declared but never imported does not draw a pipe."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from .analyzers import workspace
from .cache import NOT_READ

try:  # Python 3.11+
    import tomllib
except ImportError:  # pragma: no cover - Python 3.10 reads requirements files only
    tomllib = None

JS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte")
JS_IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"'\n]+)["']""", re.M)
PY_IMPORT = re.compile(r"^\s*(?:from\s+([A-Za-z_][\w]*)[\w.]*\s+import\b|import\s+([A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*))", re.M)
REQUIREMENT = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)")
# distributions imported under another name
PY_MODULES = {"pyyaml": "yaml", "beautifulsoup4": "bs4", "pillow": "PIL", "scikit-learn": "sklearn", "python-dateutil": "dateutil",
              "python-dotenv": "dotenv", "psycopg2-binary": "psycopg2", "psycopg-binary": "psycopg", "opencv-python": "cv2",
              "pyjwt": "jwt", "python-jose": "jose", "python-multipart": "multipart", "google-cloud-storage": "google",
              "attrs": "attr", "protobuf": "google", "pymysql": "pymysql", "msgpack-python": "msgpack"}
TEST_TOOLS = re.compile(r"^(vitest|jest|mocha|chai|sinon|cypress|supertest|nock|msw|playwright|pytest|hypothesis|factory[-_]boy|faker|"
                        r"@testing-library/.+|@playwright/test|@jest/.+|@vitest/.+|jest-.+|vitest-.+|pytest-.+)$", re.I)
MAX_FILE = 400_000
MAX_LIBRARIES = 150


def _py_name(name: str) -> str:
    return re.sub(r"[-_.]+", "_", name).lower()


def _js_package(spec: str) -> str | None:
    """The package a bare import names: 'react-dom/client' -> 'react-dom', '@scope/pkg/x' -> '@scope/pkg'."""
    if spec.startswith((".", "/", "~", "#", "node:", "@/")) or ":" in spec:
        return None
    parts = spec.split("/")
    if spec.startswith("@"):
        return "/".join(parts[:2]) if len(parts) > 1 and parts[1] else None
    return parts[0] or None


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _manifests(root: Path):
    """(folder, kind, path) for every manifest outside dependency and build folders."""
    for directory, dirs, files in workspace.walk(root):
        dirs[:] = [d for d in dirs if d not in NOT_READ and not d.startswith(".")]
        rel = os.path.relpath(directory, root).replace(os.sep, "/")
        rel = "" if rel == "." else rel
        for f in files:
            if f == "package.json":
                yield rel, "npm", Path(directory) / f
            elif f == "pyproject.toml":
                yield rel, "pypi", Path(directory) / f
            elif re.fullmatch(r"requirements(?:[-_.][\w.-]+)?\.(?:txt|in)", f):
                yield rel, "pypi", Path(directory) / f


def _pyproject(path: Path) -> tuple[str | None, dict]:
    if tomllib is None:
        return None, {}
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, {}
    project, poetry = data.get("project") or {}, (data.get("tool") or {}).get("poetry") or {}
    deps = {}
    for spec in [*(project.get("dependencies") or []), *[d for group in (project.get("optional-dependencies") or {}).values() for d in group]]:
        m = REQUIREMENT.match(spec)
        if m:
            deps[m.group(1)] = spec[m.end():].strip() or "*"
    for table in (poetry.get("dependencies") or {}, poetry.get("dev-dependencies") or {}):
        for k, v in table.items():
            if k.lower() != "python":
                deps[k] = v if isinstance(v, str) else (v.get("version", "*") if isinstance(v, dict) else "*")
    return project.get("name") or poetry.get("name"), deps


def _requirements(path: Path) -> dict:
    deps = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        return deps
    for line in lines:
        line = line.split("#", 1)[0].strip()
        if not line or line.startswith(("-", "git+", "http")):
            continue
        m = REQUIREMENT.match(line)
        if m:
            deps[m.group(1)] = line[m.end():].strip() or "*"
    return deps


def scan(root: Path) -> dict:
    """{"local": [...], "libraries": [...]}: each package with the packages and libraries its files import."""
    local: dict[str, dict] = {}  # folder -> package
    for folder, kind, path in _manifests(root):
        pkg = local.setdefault(folder, {"name": None, "dir": folder, "ecosystem": kind, "deps": {}})
        if kind == "npm":
            data = _read_json(path)
            pkg["name"] = data.get("name") if isinstance(data.get("name"), str) else pkg["name"]
            pkg["ecosystem"] = "npm"
            for field in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
                for k, v in (data.get(field) or {}).items() if isinstance(data.get(field), dict) else ():
                    pkg["deps"].setdefault(k, ("npm", str(v)))
        elif path.name == "pyproject.toml":
            name, deps = _pyproject(path)
            pkg["name"] = pkg["name"] or name
            for k, v in deps.items():
                pkg["deps"].setdefault(k, ("pypi", str(v)))
        else:
            for k, v in _requirements(path).items():
                pkg["deps"].setdefault(k, ("pypi", v))
    if not local:
        return {"local": [], "libraries": []}
    for pkg in local.values():
        pkg["name"] = pkg["name"] or (pkg["dir"].rsplit("/", 1)[-1] if pkg["dir"] else root.name)

    by_name = {p["name"]: p for p in local.values()}
    py_local = {_py_name(p["dir"].rsplit("/", 1)[-1]): p for p in local.values() if p["dir"]}
    # every library any manifest declares; an import that matches none is a path alias or a built-in
    declared: dict[tuple, dict] = {}
    for pkg in local.values():
        for name, (eco, version) in pkg["deps"].items():
            if name in by_name:
                continue
            entry = declared.setdefault((eco, name), {"name": name, "ecosystem": eco, "versions": set()})
            entry["versions"].add(version)
    py_modules = {}
    for (eco, name) in declared:
        if eco == "pypi":
            py_modules[_py_name(PY_MODULES.get(name.lower(), name))] = name

    folders = sorted(local, key=len, reverse=True)

    def owner(rel: str) -> dict | None:
        for f in folders:
            if not f or rel.startswith(f + "/"):
                return local[f]
        return None

    uses: dict[str, dict[str, int]] = {}  # package dir -> other package name -> files
    libs: dict[tuple, dict[str, int]] = {}  # (eco, library) -> package dir -> files
    files: dict[str, int] = {}
    for directory, dirs, names in workspace.walk(root):
        dirs[:] = [d for d in dirs if d not in NOT_READ and not d.startswith(".")]
        rel_dir = os.path.relpath(directory, root).replace(os.sep, "/")
        for f in names:
            is_js, is_py = f.endswith(JS), f.endswith(".py")
            if not (is_js or is_py):
                continue
            rel = f if rel_dir == "." else rel_dir + "/" + f
            pkg = owner(rel)
            if pkg is None:
                continue
            path = Path(directory) / f
            try:
                if path.stat().st_size > MAX_FILE:
                    continue
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            files[pkg["dir"]] = files.get(pkg["dir"], 0) + 1
            found_local, found_lib = set(), set()
            if is_js:
                for m in JS_IMPORT.finditer(text):
                    name = _js_package(m.group(1))
                    if not name:
                        continue
                    if name in by_name and by_name[name] is not pkg:
                        found_local.add(name)
                    elif ("npm", name) in declared:
                        found_lib.add(("npm", name))
            else:
                for m in PY_IMPORT.finditer(text):
                    for mod in ([m.group(1)] if m.group(1) else [x.strip() for x in m.group(2).split(",")]):
                        key = _py_name(mod)
                        if key in py_modules:
                            found_lib.add(("pypi", py_modules[key]))
                        elif key in py_local and py_local[key] is not pkg:
                            found_local.add(py_local[key]["name"])
            for name in found_local:
                bucket = uses.setdefault(pkg["dir"], {})
                bucket[name] = bucket.get(name, 0) + 1
            for key in found_lib:
                bucket = libs.setdefault(key, {})
                bucket[pkg["dir"]] = bucket.get(pkg["dir"], 0) + 1

    out_local = []
    for pkg in sorted(local.values(), key=lambda p: p["dir"]):
        out_local.append({
            "name": pkg["name"], "dir": pkg["dir"], "ecosystem": pkg["ecosystem"], "files": files.get(pkg["dir"], 0),
            "uses": dict(sorted(uses.get(pkg["dir"], {}).items(), key=lambda kv: -kv[1])),
            "declares": sorted(n for n in pkg["deps"] if n in by_name and n != pkg["name"]),
        })
    names = {p["dir"]: p["name"] for p in local.values()}
    out_libs = []
    for (eco, name), used in libs.items():
        out_libs.append({
            "name": name, "ecosystem": eco, "versions": sorted(declared[(eco, name)]["versions"])[:4],
            "role": "test" if TEST_TOOLS.match(name) else None,
            "files": sum(used.values()),
            "usedBy": {names[d]: n for d, n in sorted(used.items(), key=lambda kv: -kv[1])},
        })
    out_libs.sort(key=lambda x: (-x["files"], x["name"]))
    unused = sum(1 for key in declared if key not in libs)
    return {"local": out_local, "libraries": out_libs[:MAX_LIBRARIES], "librariesTotal": len(out_libs), "declaredUnused": unused}


def scoped(data: dict, label: str) -> dict:
    """The same scan for one repository of several: folders gain the repository's name."""
    return {
        "local": [{**p, "dir": label + ("/" + p["dir"] if p["dir"] else "")} for p in data.get("local", [])],
        "libraries": data.get("libraries", []),
        "librariesTotal": data.get("librariesTotal", 0),
        "declaredUnused": data.get("declaredUnused", 0),
    }


# Known vulnerabilities, read from an audit tool's JSON report: keel itself never looks them up online.
SEVERITY = {"critical": 4, "high": 3, "medium": 2, "moderate": 2, "low": 1}


def _level(value) -> str:
    v = str(value or "").lower()
    return "medium" if v == "moderate" else v if v in SEVERITY else "unknown"


def _osv_fixed(vuln: dict, name: str) -> list:
    fixed = []
    for affected in vuln.get("affected") or []:
        if (affected.get("package") or {}).get("name") not in (None, name):
            continue
        for r in affected.get("ranges") or []:
            fixed += [e["fixed"] for e in r.get("events") or [] if e.get("fixed")]
    return sorted(set(fixed))


def _from_osv(data: dict) -> list:
    out = []
    for result in data.get("results") or []:
        for item in result.get("packages") or []:
            pkg = item.get("package") or {}
            levels = {i: g.get("max_severity") for g in item.get("groups") or [] for i in g.get("ids") or []}
            for v in item.get("vulnerabilities") or []:
                spec = v.get("database_specific") or {}
                level = _level(spec.get("severity"))
                if level == "unknown" and levels.get(v.get("id")):
                    score = float(levels[v["id"]] or 0)
                    level = "critical" if score >= 9 else "high" if score >= 7 else "medium" if score >= 4 else "low"
                refs = [r.get("url") for r in v.get("references") or [] if r.get("type") in ("ADVISORY", "WEB")]
                out.append({"library": pkg.get("name"), "ecosystem": "pypi" if str(pkg.get("ecosystem")).lower() == "pypi" else "npm",
                            "version": pkg.get("version"), "id": v.get("id"), "aliases": v.get("aliases") or [], "severity": level,
                            "summary": v.get("summary") or (v.get("details") or "")[:240], "fixed": _osv_fixed(v, pkg.get("name")),
                            "url": refs[0] if refs else f"https://osv.dev/vulnerability/{v.get('id')}"})
    return out


def _from_npm(data: dict) -> list:
    out = []
    for name, v in (data.get("vulnerabilities") or {}).items():
        fix = v.get("fixAvailable")
        advisories = [x for x in v.get("via") or [] if isinstance(x, dict)]
        through = [x for x in v.get("via") or [] if isinstance(x, str)]
        for a in advisories or [{}]:
            out.append({"library": name, "ecosystem": "npm", "version": v.get("range"), "severity": _level(a.get("severity") or v.get("severity")),
                        "id": (a.get("url") or "").rsplit("/", 1)[-1] or f"npm-{name}", "aliases": [], "summary": a.get("title") or f"Vulnerable through {', '.join(through)}",
                        "fixed": [fix["version"]] if isinstance(fix, dict) and fix.get("name") == name and fix.get("version") else [],
                        "url": a.get("url"), "direct": bool(v.get("isDirect")), "through": through})
    return out


def _from_yarn(lines: list) -> list:
    out = []
    for row in lines:
        c = row.get("children") or {}
        if not c:
            continue
        out.append({"library": row.get("value"), "ecosystem": "npm", "version": ", ".join(c.get("Tree Versions") or []) or None,
                    "severity": _level(c.get("Severity")), "id": str(c.get("ID")), "aliases": [], "summary": c.get("Issue"),
                    "fixed": [], "vulnerable": c.get("Vulnerable Versions"), "url": c.get("URL")})
    return out


def _from_pip(data) -> list:
    deps = data.get("dependencies") if isinstance(data, dict) else data
    out = []
    for d in deps or []:
        for v in d.get("vulns") or []:
            out.append({"library": d.get("name"), "ecosystem": "pypi", "version": d.get("version"), "severity": "unknown",
                        "id": v.get("id"), "aliases": v.get("aliases") or [], "summary": (v.get("description") or "")[:240],
                        "fixed": v.get("fix_versions") or [], "url": f"https://osv.dev/vulnerability/{v.get('id')}"})
    return out


def read_audit(path: Path) -> list:
    """Vulnerabilities from osv-scanner, npm audit, yarn npm audit or pip-audit JSON."""
    text = path.read_text(encoding="utf-8")
    try:
        data = json.loads(text)
    except ValueError:
        try:  # yarn writes one JSON object per line
            return _from_yarn([json.loads(line) for line in text.splitlines() if line.strip()])
        except ValueError as exc:
            raise RuntimeError(f"{path}: not an osv-scanner, npm audit, yarn npm audit or pip-audit JSON report") from exc
    if isinstance(data, dict) and "results" in data:
        return _from_osv(data)
    if isinstance(data, dict) and "vulnerabilities" in data:
        return _from_npm(data)
    if isinstance(data, dict) and "dependencies" in data or isinstance(data, list) and data and "vulns" in data[0]:
        return _from_pip(data)
    if isinstance(data, dict) and "children" in data:
        return _from_yarn([data])
    raise RuntimeError(f"{path}: not an osv-scanner, npm audit, yarn npm audit or pip-audit JSON report")


def attach_audit(g: dict, paths) -> None:
    """Mark each library with its known vulnerabilities and keep the list for the viewer."""
    found, seen = [], set()
    for path in paths:
        for a in read_audit(Path(path)):
            key = (a["ecosystem"], a["library"], a["id"])
            if a["library"] and key not in seen:
                seen.add(key)
                found.append(a)
    pk = g.setdefault("packages", {"local": [], "libraries": []})
    libs = {(x["ecosystem"], x["name"].lower() if x["ecosystem"] == "pypi" else x["name"]): x for x in pk["libraries"]}
    for a in found:
        lib = libs.get((a["ecosystem"], a["library"].lower() if a["ecosystem"] == "pypi" else a["library"]))
        a["direct"] = lib is not None or a.get("direct", False)
        if lib is not None:
            lib.setdefault("advisories", []).append(a["id"])
            if SEVERITY.get(a["severity"], 0) >= SEVERITY.get(lib.get("severity"), 0):
                lib["severity"] = a["severity"]
    found.sort(key=lambda a: (-SEVERITY.get(a["severity"], 0), not a["direct"], a["library"]))
    pk["advisories"] = found
    pk["audited"] = [Path(p).name for p in paths]
