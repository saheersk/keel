"""SARIF 2.1.0 output (GitHub code scanning, GitLab, Azure DevOps) and the CI exit-code check."""

from __future__ import annotations

from . import __version__, identity

LEVEL = {"high": "error", "medium": "warning", "low": "note"}
RANK = {"high": 0, "medium": 1, "low": 2}
SCORE = {"high": "8.0", "medium": "5.0", "low": "2.0"}  # GitHub shows security-severity as critical/high/medium/low


def gate(g: dict, fail_on: str | None) -> list:
    """Findings that should fail the build: at or above `fail_on`, not name-only guesses, live code only.
    With --base, only findings the change introduced, so an old problem does not block every PR."""
    if not fail_on:
        return []
    new = set((g.get("diff") or {}).get("newFindings") or []) if g.get("diff") else None
    return [
        f
        for f in g.get("findings", [])
        if RANK[f["severity"]] <= RANK[fail_on] and f.get("confidence") != "name-only" and f.get("scope") != "dev" and (new is None or f["id"] in new)
    ]


def render(g: dict) -> dict:
    findings = [f for f in g.get("findings", []) if f.get("confidence") != "name-only"]
    rules = {}
    for f in findings:
        rules.setdefault(
            f["rule"],
            {
                "id": f["rule"],
                "name": f["rule"].split(".")[-1].replace("-", " "),
                "shortDescription": {"text": f["title"].replace("`", "")[:200]},
                "fullDescription": {"text": f.get("plain") or f["title"]},
                "help": {"text": f.get("fix") or "", "markdown": f.get("fix") or ""},
                "properties": {"tags": [f["category"]], **({"security-severity": SCORE[f["severity"]]} if f["category"] == "security" else {})},
            },
        )
    results = []
    for f, fingerprint in zip(findings, identity.fingerprints(findings), strict=True):
        r = {
            "ruleId": f["rule"],
            "level": LEVEL[f["severity"]],
            "message": {"text": f"{f['title'].replace('`', '')}. {f.get('tech') or ''}".strip()},
            "partialFingerprints": {"keelFinding/v2": fingerprint},
            "properties": {"confidence": f.get("confidence", "likely"), "severity": f["severity"]},
        }
        if f.get("file"):
            r["locations"] = [{"physicalLocation": {"artifactLocation": {"uri": f["file"]}, "region": {"startLine": max(1, int(f.get("line") or 1))}}}]
        results.append(r)
    return {
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [
            {
                "tool": {"driver": {"name": "keel", "version": __version__, "informationUri": "https://github.com/saheersk/keel", "rules": list(rules.values())}},
                "results": results,
            }
        ],
    }
