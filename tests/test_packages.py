"""Packages and outside libraries for Keel Skyline: who imports what, and which libraries have known vulnerabilities."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from keel import packages
from keel.analyzers import _merge_packages

FIXTURE = Path(__file__).parent / "fixtures" / "packages"
needs_toml = pytest.mark.skipif(sys.version_info < (3, 11), reason="pyproject.toml needs tomllib")


def scan():
    return packages.scan(FIXTURE)


def by(items, key="name"):
    return {x[key]: x for x in items}


def test_packages_count_the_files_that_import_each_other():
    local = by(scan()["local"])
    assert set(local) == {"shop-mono", "@shop/web", "@shop/core", "api"}
    web = local["@shop/web"]
    assert web["dir"] == "apps/web" and web["files"] == 3
    assert web["uses"] == {"@shop/core": 2}  # '@shop/core' and '@shop/core/math'
    assert web["declares"] == ["@shop/core"]
    assert local["@shop/core"]["uses"] == {}


def test_libraries_are_weighed_by_real_imports_not_declarations():
    data = scan()
    libs = by(data["libraries"])
    assert libs["lodash"]["usedBy"] == {"@shop/web": 1, "@shop/core": 1}  # 'lodash/sumBy' counts as lodash
    assert libs["lodash"]["versions"] == ["4.17.20", "^4.17.21"]  # two versions asked for
    assert libs["react"]["files"] == 2
    assert libs["vitest"]["role"] == "test" and libs["react"]["role"] is None
    assert "typescript" not in libs and "flask" not in libs  # declared, never imported
    assert data["declaredUnused"] == 2
    # path aliases are not libraries
    assert not any(name.startswith("@/") for name in libs)


def test_python_imports_match_distribution_names():
    libs = by(scan()["libraries"])
    assert libs["requests"]["ecosystem"] == "pypi" and libs["requests"]["usedBy"] == {"api": 1}
    assert libs["PyYAML"]["usedBy"] == {"api": 1}  # imported as `yaml`


@needs_toml
def test_pyproject_dependencies(tmp_path):
    (tmp_path / "pyproject.toml").write_text('[project]\nname = "svc"\ndependencies = ["httpx>=0.27", "beautifulsoup4"]\n')
    (tmp_path / "svc.py").write_text("import httpx\nfrom bs4 import BeautifulSoup\n")
    data = packages.scan(tmp_path)
    assert by(data["local"])["svc"]["ecosystem"] == "pypi"
    assert {x["name"] for x in data["libraries"]} == {"httpx", "beautifulsoup4"}


def test_a_repo_without_package_files_has_no_packages(tmp_path):
    (tmp_path / "a.ts").write_text("import x from 'left-pad';\n")
    assert packages.scan(tmp_path) == {"local": [], "libraries": []}


def test_osv_scanner_report_marks_the_library():
    g = {"packages": scan()}
    packages.attach_audit(g, [FIXTURE / "audit.json"])
    lib = by(g["packages"]["libraries"])["lodash"]
    assert lib["advisories"] == ["GHSA-35jh-r3h4-6jhm"] and lib["severity"] == "high"
    [a] = g["packages"]["advisories"]
    assert a["fixed"] == ["4.17.21"] and a["direct"] is True
    assert a["url"] == "https://github.com/advisories/GHSA-35jh-r3h4-6jhm"
    assert g["packages"]["audited"] == ["audit.json"]


def test_npm_yarn_and_pip_audit_reports(tmp_path):
    npm = tmp_path / "npm.json"
    npm.write_text(json.dumps({"auditReportVersion": 2, "vulnerabilities": {
        "lodash": {"name": "lodash", "severity": "high", "isDirect": True, "range": "<4.17.21",
                   "via": [{"source": 1, "title": "Prototype Pollution in lodash", "url": "https://github.com/advisories/GHSA-p6mc-m468-83gw", "severity": "high"}],
                   "fixAvailable": {"name": "lodash", "version": "4.17.21"}},
        "minimist": {"name": "minimist", "severity": "moderate", "isDirect": False, "via": ["mkdirp"], "fixAvailable": True}}}))
    [lodash, minimist] = packages.read_audit(npm)
    assert (lodash["id"], lodash["fixed"], lodash["direct"]) == ("GHSA-p6mc-m468-83gw", ["4.17.21"], True)
    assert minimist["severity"] == "medium" and "mkdirp" in minimist["summary"]

    yarn = tmp_path / "yarn.json"
    yarn.write_text(json.dumps({"value": "axios", "children": {"ID": 1094, "Issue": "SSRF in axios", "URL": "https://github.com/advisories/GHSA-x",
                                                               "Severity": "high", "Vulnerable Versions": "<1.7.4", "Tree Versions": ["1.6.0"]}}) + "\n")
    [axios] = packages.read_audit(yarn)
    assert (axios["library"], axios["severity"], axios["version"]) == ("axios", "high", "1.6.0")

    pip = tmp_path / "pip.json"
    pip.write_text(json.dumps({"dependencies": [{"name": "requests", "version": "2.19.0", "vulns": [
        {"id": "PYSEC-2018-28", "fix_versions": ["2.20.0"], "aliases": ["CVE-2018-18074"], "description": "Leaks credentials on redirect."}]}]}))
    g = {"packages": scan()}
    packages.attach_audit(g, [pip])
    assert by(g["packages"]["libraries"])["requests"]["advisories"] == ["PYSEC-2018-28"]
    assert g["packages"]["advisories"][0]["fixed"] == ["2.20.0"]


def test_unknown_report_is_refused(tmp_path):
    bad = tmp_path / "x.json"
    bad.write_text('{"hello": 1}')
    with pytest.raises(RuntimeError, match="osv-scanner"):
        packages.read_audit(bad)


def test_several_repositories_merge_their_libraries():
    result = {}
    part = scan()
    _merge_packages(result, part, "shop")
    _merge_packages(result, part, "shop2")
    assert {p["dir"] for p in result["packages"]["local"]} >= {"shop/apps/web", "shop2/apps/web", "shop", "shop2"}
    lodash = by(result["packages"]["libraries"])["lodash"]
    assert lodash["files"] == 4 and lodash["usedBy"] == {"@shop/web": 2, "@shop/core": 2}


def test_the_map_carries_packages(tmp_path):
    from keel.analyzers import analyze_tree

    assert by(analyze_tree(FIXTURE)["packages"]["local"])["@shop/web"]["uses"] == {"@shop/core": 2}
