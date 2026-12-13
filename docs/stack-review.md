# Reviewing a service stack

Run `keel analyze web api search --out .keel --serve` from the parent directory. Use distinct directory names. The first root supplies review rules and corrections. Each repository contributes its own Git history, file inventory and parser settings. Use `--base main` for a shared ref or `--base web=main,api=dev,search=main` for separate refs. The same syntax works for `--head`.

For repeated runs, this example belongs in the first root’s `keel.json`. Review paths before analyzing an unfamiliar checkout. Local service paths add repositories to the analysis. Keel never fetches remote graphs.

```json
{
  "repos": ["../api"],
  "services": {"SEARCH_SERVICE_URL": "../search"},
  "auth": {"middleware": ["verifyToken"], "roleMiddleware": ["requireRole", "require_admin"]},
  "tenancy": {"requestConnection": ["req.db", "conn"], "pythonDb": ["get_db"], "checkOwner": true},
  "http": {"clients": ["transport"], "baseUrlVars": ["environment.baseUrl"]},
  "limits": {"maxFileBytes": 600000},
  "customRules": [
    {"id": "audit-orders", "whenWrites": ["orders"], "mustAlsoWrite": ["audit_logs"], "severity": "medium"}
  ]
}
```

The viewer shows inferred access under each endpoint and page, connection names under collections and process names in System. Add server file paths to `entrypoints` for processes without a recognizable listener. The simulated load is an aggregate estimate. Use a load test for real capacity.

These checks use syntax, names and reachable calls. A guard can exist outside the map. A connection alias can look like a global. A paired write on one branch does not prove that every execution writes an audit record. Confirm findings in source before changing production code. Use `rules` to tune severity or disable a check. Tests that only inject a service do not count as calls to all its methods.

Pass one report with `--coverage coverage-final.json`, `--coverage lcov.info` or `--coverage coverage.json`. Istanbul counts statement start lines. Static reach and measured line hits answer different questions.

The default overview limits large scenes to roughly 800 objects and 4,000 links. Search includes all indexed units. Selecting **All** can be expensive. The graph payload still loads in full. Check `skippedFiles` and `parseErrors` for gaps. Git checkouts respect ignored files and external directory links are skipped there. A non-Git workspace can group local directories with symlinks.
