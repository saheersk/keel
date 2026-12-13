"""keel 2.2: why an endpoint has no front-end caller, URLs from class fields and versioned base URLs,
finale-rest resources, Express routes registered twice, and issue owners from `git blame`."""

import subprocess

from keel import pipeline, reach

from .test_stacks import project
from .test_v21 import http_links

SERVER = """const express = require('express'); const app = express();
app.get('/api/products/:id', (req, res) => res.json({}));
app.get('/api/products', (req, res) => res.json([]));
app.delete('/api/products/:id', (req, res) => res.json({}));
app.post('/api/stripe/webhook', (req, res) => res.json({}));
app.get('/api/reports', (req, res) => res.json([]));
app.get('/api/unused', (req, res) => res.json([]));
app.listen(3000);"""

SERVICE = """import { environment } from '../environments/environment';
export class ProductService {
  private readonly hostServer = environment.hostServer;
  private readonly host = this.hostServer + '/api/products';
  constructor(private http: HttpClient) {}
  get(id: number) { return this.http.get(`${this.host}/${id}`); }
  find() { return this.http.get(this.host + '/'); }
  remove(id: number) { return this.http.put(`${this.host}/${id}`, {}); }
}"""


def app(tmp_path, extra=None):
    files = {
        "server/app.js": SERVER,
        "web/src/app/product.service.ts": SERVICE,
        "web/src/app/products.component.ts": "@Component({ selector: 'app-products', template: '' })\nexport class ProductsComponent { constructor(private s: ProductService) {} }",
        "server/test/reports.test.js": "const request = require('supertest'); it('lists reports', () => request(app).get('/api/reports'));",
        **(extra or {}),
    }
    return pipeline.build(project(tmp_path, files))


def test_angular_class_field_base_urls_link(tmp_path):
    links = http_links(app(tmp_path))
    assert ("ProductService.get", "endpoint", "GET /api/products/:id") in links
    assert ("ProductService.find", "endpoint", "GET /api/products") in links


def test_why_endpoints_have_no_caller(tmp_path):
    g = app(tmp_path)
    c = g["callers"]
    why = {n["path"] + " " + n["method"]: n.get("noCaller") for n in g["nodes"] if n["kind"] == "endpoint"}
    assert why["/api/products/:id GET"] is None and why["/api/products GET"] is None
    assert why["/api/products/:id DELETE"] == "method"  # the front end calls PUT on this address
    assert why["/api/stripe/webhook POST"] == "system"
    assert why["/api/reports GET"] == "tests-only"
    assert why["/api/unused GET"] == "unknown"
    assert (c["linked"], c["endpoints"]) == (2, 6)
    assert c["reasons"]["system"]["examples"] == ["ep:POST /api/stripe/webhook"]


def test_report_shows_the_link_rate(tmp_path):
    from keel import report

    text = report.render(app(tmp_path))
    assert "Front-end link rate: 2 of 6 endpoints (33%)" in text
    assert "- 1: Only tests call it" in text


def test_breakdown_counts_trpc_and_server_callers():
    nodes = {
        "ep:ANY /api/trpc/{trpc}": {"id": "ep:ANY /api/trpc/{trpc}", "kind": "endpoint", "method": "ANY", "path": "/api/trpc/{trpc}"},
        "ep:GET /api/me": {"id": "ep:GET /api/me", "kind": "endpoint", "method": "GET", "path": "/api/me"},
        "svc": {"id": "svc", "kind": "function", "servers": True},
        "page": {"id": "page", "kind": "page"},
    }
    edges = [{"source": "svc", "target": "ep:GET /api/me", "kind": "http"}]
    c = reach.breakdown(nodes, edges)
    assert c["reasons"]["trpc"]["count"] == 1 and c["reasons"]["server"]["count"] == 1 and c["linked"] == 0


def test_versioned_base_url_links(tmp_path):
    g = pipeline.build(project(tmp_path, {
        "api/src/bookings.controller.ts": """import { Controller, Get, Post } from '@nestjs/common';
@Controller('v2/bookings')
export class BookingsController { @Get() list() { return []; } @Post() create() { return {}; } }""",
        "web/src/lib/http.ts": "export const http = axios.create({ baseURL: `${API_URL}/v2` });",
        "web/src/bookings.tsx": """import { http } from './lib/http';
export function Bookings() { const load = () => http.get('/bookings'); return <div onClick={load} />; }""",
    }))
    targets = {e["target"] for e in g["edges"] if e["kind"] == "http"}
    assert "ep:GET /v2/bookings" in targets
    assert not [n for n in g["nodes"] if n["kind"] == "missing_endpoint"]


def test_header_reads_and_static_files_are_not_api_calls(tmp_path):
    g = pipeline.build(project(tmp_path, {
        "server/app.js": "const express = require('express'); const app = express(); app.get('/api/x', (req, res) => res.json({})); app.listen(1);",
        "web/src/guard.ts": "export function token(request) { return request.get('Authorization'); }",
        "web/src/sound.tsx": "export function Ring() { const play = () => fetch('/ring.mp3'); return <button onClick={play} />; }",
    }))
    assert not [n for n in g["nodes"] if n["kind"] == "missing_endpoint"]


FINALE = """import * as finale from 'finale-rest'
import express from 'express'
const app = express()
app.post('/api/Products', security.isAuthorized())
app.delete('/api/Products/:id', security.denyAll())
app.post('/api/Feedbacks', verify.captcha())
app.post('/api/Feedbacks', verify.forgedFeedback())
export function start () {
  finale.initialize({ app, sequelize })
  const autoModels = [
    { name: 'Product', exclude: [], model: ProductModel },
    { name: 'Feedback', exclude: [], model: FeedbackModel }
  ]
  for (const { name, exclude, model } of autoModels) {
    finale.resource({ model, endpoints: [`/api/${name}s`, `/api/${name}s/:id`], excludeAttributes: exclude })
  }
}
app.listen(3000)"""


def test_finale_rest_resources_and_repeated_routes(tmp_path):
    g = pipeline.build(project(tmp_path, {"server.ts": FINALE}))
    eps = {n["name"]: n for n in g["nodes"] if n["kind"] == "endpoint"}
    for name in ["GET /api/Products", "POST /api/Products", "GET /api/Products/:id", "PUT /api/Products/:id", "DELETE /api/Products/:id",
                 "GET /api/Feedbacks", "POST /api/Feedbacks"]:
        assert name in eps, name
    assert not [n for n in eps if "@" in eps[n]["id"]]  # one endpoint per route, not one per registration
    assert eps["POST /api/Products"]["guards"][-1] == "security.isAuthorized()"
    assert eps["DELETE /api/Products/:id"]["guards"][-1] == "security.denyAll()"
    assert eps["POST /api/Feedbacks"]["guards"][-2:] == ["verify.captcha()", "verify.forgedFeedback()"]
    assert eps["POST /api/Products"]["line"] == 4  # on the line the developer wrote, not the generated one


def test_issue_owner_is_who_wrote_the_flagged_line(tmp_path):
    files = {"app.py": "from fastapi import FastAPI\napp = FastAPI()\n\n@app.get('/a')\ndef a():\n    return 1\n"}
    root = project(tmp_path, files)
    git = ["git", "-C", str(root), "-c", "user.email=a@example.invalid", "-c", "commit.gpgsign=false"]
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    subprocess.run([*git, "-c", "user.name=Asha", "add", "."], check=True)
    subprocess.run([*git, "-c", "user.name=Asha", "commit", "-qm", "a"], check=True)
    (root / "app.py").write_text(files["app.py"] + "\n@app.get('/run')\ndef run(cmd: str):\n    import os\n    return os.system(cmd)\n")
    subprocess.run([*git, "-c", "user.name=Ben", "commit", "-qam", "run"], check=True)
    for i in range(3):  # Asha has more commits on the file; Ben wrote the flagged line
        with (root / "app.py").open("a") as f:
            f.write(f"# note {i}\n")
        subprocess.run([*git, "-c", "user.name=Asha", "commit", "-qam", "n"], check=True)
    g = pipeline.build(root)
    flagged = [f for f in g["findings"] if f["file"] == "app.py" and f["line"] >= 8]
    assert flagged and all(f["owner"] == "Ben" and f["ownerSource"] == "line" for f in flagged)


def test_i29_registry_url_joined_with_plus(tmp_path):
    g = pipeline.build(project(tmp_path, {
        "server/app.js": """const express = require('express'); const app = express();
app.put('/api/orders/:id', (req, res) => res.json({}));
app.delete('/api/orders/:id', (req, res) => res.json({}));
app.get('/api/orders/:id/items', (req, res) => res.json([]));
app.get('/api/orders/:id/lines/:line', (req, res) => res.json({}));
app.listen(3000);""",
        "web/src/environments/environment.ts": "export const environment = { apiDomain: 'https://api.example.com/api' };",
        "web/src/app/api-urls.service.ts": "import { environment } from '../environments/environment';\nexport const domain = environment.apiDomain;\nexport const ApiUrls = { ORDERS: `${domain}/orders` };",
        "web/src/app/order.service.ts": """import { ApiUrls } from './api-urls.service';
export class OrderService { private http = inject(HttpClient);
  update(id, body) { return this.http.put(ApiUrls.ORDERS + '/' + id, body); }
  remove(id) { return this.http.delete(ApiUrls.ORDERS + `/${id}`); }
  items(id) { return this.http.get(`${ApiUrls.ORDERS}/${id}/items`); }
  line(id, n) { return this.http.get(ApiUrls.ORDERS + '/' + id + '/lines/' + n); } }""",
    }))
    links = http_links(g)
    for method, ep in [("update", "PUT /api/orders/:id"), ("remove", "DELETE /api/orders/:id"),
                       ("items", "GET /api/orders/:id/items"), ("line", "GET /api/orders/:id/lines/:line")]:
        assert ("OrderService." + method, "endpoint", ep) in links, method
