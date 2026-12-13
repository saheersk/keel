import copy

from keel import coverage, findings


def test_static_coverage_counts_endpoints(analysis):
    a = copy.deepcopy(analysis)
    cov = coverage.compute(a["nodes"], a["edges"])
    assert cov["tests"] == 2
    assert cov["endpoints"]["covered"] == 2
    untested = {r["id"] for r in cov["untestedEndpoints"]}
    assert "ep:DELETE /api/orders/{order_id}" in untested
    assert "ep:GET /api/orders" not in untested


def scan(a, **kw):
    a = copy.deepcopy(a)
    return a, findings.scan(a["nodes"], a["edges"], **kw)


def test_route_without_auth_is_flagged(analysis):
    _, found = scan(analysis)
    rules = {(f["rule"], f["node"]) for f in found}
    assert ("security.no-auth-check", "ep:DELETE /api/orders/{order_id}") in rules
    assert ("security.no-auth-check", "ep:GET /api/orders") not in rules


def test_public_endpoints_are_not_flagged(analysis):
    _, found = scan(analysis, public={"DELETE /api/orders/{order_id}"})
    assert not any(f["node"] == "ep:DELETE /api/orders/{order_id}" and f["rule"] == "security.no-auth-check" for f in found)


def test_query_in_loop_is_flagged(analysis):
    _, found = scan(analysis)
    assert any(f["rule"] == "performance.query-in-loop" and f["node"] == "py:api.routers.orders.order_owners" for f in found)


def test_rules_can_be_turned_off_or_downgraded(analysis):
    _, off = scan(analysis, rules={"security.no-auth-check": "off"})
    assert not any(f["rule"] == "security.no-auth-check" for f in off)
    _, low = scan(analysis, rules={"performance": {"severity": "low"}})
    assert all(f["severity"] == "low" for f in low if f["category"] == "performance")


def test_custom_rule_and_ignore(analysis):
    rule = {"id": "outbound-timeout", "category": "reliability", "severity": "medium", "pattern": r"\.SMTP\(",
            "title": "Mail without a timeout", "plain": "It can hang.", "fix": "Pass timeout=."}
    _, found = scan(analysis, custom=[rule])
    hits = [f for f in found if f["category"] == "reliability"]
    assert [f["node"] for f in hits] == ["py:api.mailer.send_receipt"]
    assert findings.drop_ignored(found, {"custom.outbound-timeout", hits[0]["id"]}) == [f for f in found if f is not hits[0]]


def test_mark_sets_worst_severity(analysis):
    a, found = scan(analysis)
    findings.mark(a["nodes"], found)
    assert a["nodes"]["ep:DELETE /api/orders/{order_id}"]["worst"] in ("high", "medium")
