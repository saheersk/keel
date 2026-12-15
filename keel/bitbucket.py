"""Bitbucket Cloud Pipelines adapter for the shared Keel impact report."""

import argparse
import http.client
import json
import os
import re
import tempfile
from pathlib import Path

from . import git, pr

HOST = "api.bitbucket.org"
MARKER = "<!-- keel-impact -->"


def request(method, path, body=None):
    """Use one fixed origin. Never forward the bearer token through redirects."""
    conn = http.client.HTTPSConnection(HOST, timeout=25)
    headers = {"Authorization": "Bearer " + os.environ["KEEL_BITBUCKET_TOKEN"], "Accept": "application/json"}
    payload = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        payload = json.dumps({"content": {"raw": body}}).encode()
    try:
        conn.request(method, path, payload, headers)
        response = conn.getresponse()
        if response.status not in (200, 201):
            raise RuntimeError(f"Bitbucket {method} failed (HTTP {response.status})")
        return json.loads(response.read())
    finally:
        conn.close()


def publish(repo, number, head, destination, report, bot):
    if not re.fullmatch(r"[\w-]+/[\w.-]+", repo) or not re.fullmatch(r"[1-9][0-9]*", number) or not bot:
        raise ValueError("Expected workspace/repository, numeric PR ID and bot UUID")
    path = f"/2.0/repositories/{repo}/pullrequests/{number}"
    info = request("GET", path)
    if info["state"] != "OPEN":
        raise RuntimeError("PR is no longer open")
    for side, sha in (("source", head), ("destination", destination)):
        ref = info[side]
        if (ref.get("repository") or {}).get("full_name") != repo or ref["commit"]["hash"] != sha:
            raise RuntimeError("PR from another repository or outdated checkout. Skipping publication.")
    comments = path + "/comments"
    page = comments
    seen = set()
    while page:
        if page in seen:
            raise RuntimeError("Bitbucket returned a repeated page")
        seen.add(page)
        result = request("GET", page)
        for item in result["values"]:
            if item.get("deleted") or item.get("parent") or (item.get("user") or {}).get("uuid") != bot:
                continue
            raw = item["content"]["raw"]
            if raw.startswith(MARKER):
                if raw != report:
                    request("PUT", f"{comments}/{int(item['id'])}", report)
                return
        url = result.get("next")
        if url and not url.startswith(f"https://{HOST}{comments}?"):
            raise RuntimeError("Unexpected Bitbucket pagination URL")
        page = url.removeprefix(f"https://{HOST}") if url else None
    request("POST", comments, report)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--comment", action="store_true", help="Update a bot comment on a trusted same-repository PR")
    parser.add_argument("--fail-on", choices=("breaking", "risky"))
    args = parser.parse_args(argv)
    dest, head = (os.getenv(k, "") for k in ("BITBUCKET_PR_DESTINATION_COMMIT", "BITBUCKET_COMMIT"))
    if not all(re.fullmatch("[0-9a-f]{40}", sha) for sha in (dest, head)):
        parser.error("Run in a pull request pipeline with source and destination commit hashes")
    repo = Path.cwd()
    base = git.run(repo, "merge-base", dest, head)
    if not base:
        parser.error("Missing merge base. Use clone depth full.")
    with tempfile.TemporaryDirectory() as tmp:
        gate = Path(tmp) / "gate"
        opts = ["--fail-on", args.fail_on] if args.fail_on else []
        report = pr.main([str(repo), base, head, *opts, "--gate", str(gate)])
        failed = int(gate.read_text())
    if args.comment:
        try:
            publish(os.environ["BITBUCKET_REPO_FULL_NAME"], os.environ["BITBUCKET_PR_ID"], head, dest, report,
                    os.environ["KEEL_BITBUCKET_BOT_UUID"])
        except (KeyError, RuntimeError, ValueError, OSError, http.client.HTTPException) as exc:
            parser.error(str(exc))
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
