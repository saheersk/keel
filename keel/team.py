"""Reconcile a team's exported action file against the latest scan."""

import json
import re

from .identity import fingerprints


def reconcile(g, repo):
    path = repo / "keel-actions.json"
    try:
        entries = json.loads(path.read_text()) if path.exists() else {}
        actions = {}
        for key, action in entries.items():
            owner, state = action.get("owner", ""), action["state"]
            if not re.fullmatch("[a-f0-9]{64}", key) or state not in ("Open", "In progress", "Review") or len(owner) > 80 or "@" in owner:
                raise ValueError
            actions[key] = dict(owner=str(owner), state=state, rule=str(action.get("rule", ""))[:100])
    except (ValueError, KeyError, TypeError, AttributeError, OSError) as e:
        raise RuntimeError("Invalid keel-actions.json. Use an exported action file with names only.") from e
    for f, key in zip(g["findings"], fingerprints(g["findings"]), strict=True):
        f["fingerprint"] = key
        if key in actions and actions[key]["owner"]:
            f.update(owner=actions[key]["owner"], ownerSource="assigned")
    g["actions"] = actions
