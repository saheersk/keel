"""keel 2.3: the System view matches the real setup. Routers from factories and wrappers, route files nobody
mounts, a gateway in front of the servers, outside calls named by their config key, server sizes per server,
and infrastructure parts (load balancer, proxy, cache, database)."""

import json

from keel import pipeline, planning

from .test_stacks import project

FILES = {
    "agent.server.js": """const express = require('express');
const { makeAgentRouter } = require('./modules/agent/Agent.routes');
const app = express();
app.use('/agent', makeAgentRouter({ store }));
app.listen(4003);""",
    "modules/agent/Agent.routes.js": """const express = require('express');
const axios = require('axios');
const config = require('../../config');
function makeAgentRouter({ store }) {
  const router = express.Router();
  router.get('/runs', (req, res) => res.json([]));
  router.post('/runs', async (req, res) => { await axios.post(config.AI_URL + '/v1/events:ingest', req.body); res.json({}); });
  router.get('/runs/:id', (req, res) => res.json({}));
  return router;
}
module.exports = { makeAgentRouter };""",
    "main.server.js": """const express = require('express');
const TemplateRoutes = require('./routes/template.routes');
const app = express();
const router = express.Router();
router.use('/templates', (req, res, next) => TemplateRoutes(req, res, next));
app.use('/api', router);
app.listen(4000);""",
    "routes/template.routes.js": """const router = require('express').Router();
router.get('/', (req, res) => res.json([]));
router.post('/', (req, res) => res.json({}));
module.exports = router;""",
    "routes/old.routes.js": """const router = require('express').Router();
router.get('/old', (req, res) => res.json([]));
router.delete('/old/:id', (req, res) => res.json({}));
module.exports = router;""",
    "dashboard.server.js": """const express = require('express'); const app = express();
app.get('/api/dashboard/stats', (req, res) => res.json({}));
const PORT = process.env.PORT || 4001;
app.listen(PORT);""",
    "short-url.server.js": """const express = require('express'); const app = express();
app.get('/:code', (req, res) => res.redirect('/'));
app.listen(4002);""",
    "gateway.server.js": """const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const config = require('./config');
const app = express();
function createServiceProxy(url) { return createProxyMiddleware({ target: url, changeOrigin: true }); }
app.use('/api/dashboard', createServiceProxy(process.env.DASHBOARD_URL || 'http://localhost:4001'));
app.use('/srt', createServiceProxy(config.SHORT_URL_SERVICE));
app.get('/health', (req, res) => res.json({ ok: true }));
app.listen(8080);""",
    "config.js": "module.exports = { AI_URL: process.env.AI_URL, SHORT_URL_SERVICE: process.env.SHORT_URL_SERVICE };",
}


def build(tmp_path, cfg=None):
    files = dict(FILES)
    if cfg:
        files["keel.json"] = json.dumps(cfg)
    return pipeline.build(project(tmp_path, files))


def eps(g):
    return {n["name"]: n for n in g["nodes"] if n["kind"] == "endpoint"}


def test_factory_wrapper_and_unmounted_routers(tmp_path):
    g = build(tmp_path)
    e = eps(g)
    # I32: a router made by a factory call belongs to the server that mounts it
    assert e["GET /agent/runs"]["server"] == "agent.server.js"
    assert e["POST /agent/runs"]["server"] == "agent.server.js"
    # I33: (req, res, next) => X(req, res, next) mounts X
    assert e["GET /api/templates"]["server"] == "main.server.js"
    assert e["POST /api/templates"]["server"] == "main.server.js"
    # I34: a routes file nothing imports is not mounted, and gets one finding instead of endpoint findings
    assert e["GET /old"]["mounted"] is False and e["DELETE /old/:id"]["mounted"] is False
    assert all(n.get("mounted") is not False for k, n in e.items() if "/old" not in k)
    dead = [f for f in g["findings"] if f["rule"] == "readability.route-not-mounted"]
    assert len(dead) == 1 and dead[0]["file"] == "routes/old.routes.js" and len(dead[0]["endpoints"]) == 2
    assert not [f for f in g["findings"] if f["node"] in ("ep:GET /old", "ep:DELETE /old/:id") and f["rule"] != "readability.route-not-mounted"]


def test_gateway_routes_to_servers(tmp_path):
    g = build(tmp_path)
    (gw,) = g["gateways"]
    assert gw["server"] == "gateway.server.js"
    routes = {r["prefix"]: r for r in gw["routes"]}
    assert routes["/api/dashboard"]["to"] == "dashboard.server.js"
    assert routes["/srt"]["to"] == "short-url.server.js" and routes["/srt"]["how"] == "name"
    assert "DASHBOARD_URL" in routes["/api/dashboard"]["target"]
    # an explicit route in keel.json wins
    g = build(tmp_path / "b", {"gateway": {"routes": {"/srt": "agent.server.js"}}})
    assert {r["prefix"]: r["to"] for r in g["gateways"][0]["routes"]}["/srt"] == "agent.server.js"


def test_outside_call_named_by_config_key(tmp_path):
    g = build(tmp_path)
    ext = [n for n in g["nodes"] if n["kind"] == "external"]
    assert [n["id"] for n in ext] == ["ext:AI_URL"]
    assert ext[0]["configKey"] == "AI_URL" and not ext[0].get("internal")
    g = build(tmp_path / "b", {"externals": {"AI_URL": {"name": "AI service", "internal": True}}})
    (ext,) = [n for n in g["nodes"] if n["kind"] == "external"]
    assert ext["name"] == "AI service" and ext["internal"] is True


def test_profiles_per_server_and_infra_parts(tmp_path):
    g = build(tmp_path, {
        "capacity": {"default": "dev", "profiles": {"dev": {"cores": 2}, "dash": {"cores": 1, "workers": 2, "server": "dashboard.server.js"}}},
        "infra": {"loadBalancer": {"kind": "cloud", "targets": 2}, "database": {"kind": "mongodb", "replicas": 2, "poolPerProcess": 100, "host": "secret"}},
    })
    manifest = tmp_path / "workloads.yaml"
    manifest.write_text("""services:
  dashboard:
    image: node:22
    deploy: {replicas: 2, resources: {limits: {cpus: "1"}}}
  agent-api:
    image: node:22
    labels: ["keel.server=agent.server.js"]
    deploy: {resources: {limits: {cpus: "2"}}}
  redis:
    image: redis:7
    deploy: {resources: {limits: {cpus: "1"}}}
  proxy:
    image: nginx:1.27
""")
    planning.attach(g, manifest)
    profs = g["config"]["capacity"]["profiles"]
    assert profs["dash"]["server"] == "dashboard.server.js" and profs["dash"]["serverMatch"] == "set"
    assert profs["infra/agent-api"]["server"] == "agent.server.js"
    # infra/dashboard would match by name, but keel.json already sized that server
    assert not profs["infra/dashboard"].get("server")
    assert "infra/redis" not in profs and "infra/proxy" not in profs
    infra = g["infra"]
    assert infra["cache"]["kind"] == "redis" and infra["proxy"]["kind"] == "nginx"
    assert infra["loadBalancer"] == {"kind": "cloud", "targets": 2, "source": "keel.json"}
    assert infra["database"]["replicas"] == 2 and infra["database"]["poolPerProcess"] == 100
    assert "secret" not in json.dumps(infra)
