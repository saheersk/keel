"""Line-independent finding identity, including duplicate occurrences."""
import hashlib
import re
from collections import Counter


def key(f: dict) -> str:
    """Stable identity of one finding across versions of the code."""
    code = re.findall(r"`([^`]+)`", f.get("tech") or "")
    expr = re.sub(r"\s+", "", code[0]) if code else ""
    return f"{f['rule']}|{f.get('cause') or f['node']}|{expr}"


def fingerprints(items):
    seen = Counter()
    for item in items:
        signature = key(item)
        seen[signature] += 1
        yield hashlib.sha256(f"{signature}|{seen[signature]}".encode()).hexdigest()


def introduced(before, after):
    old = set(fingerprints(before))
    return [f["id"] for f, signature in zip(after, fingerprints(after), strict=True) if signature not in old]
