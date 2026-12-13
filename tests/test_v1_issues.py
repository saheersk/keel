"""One small project per issue from the keel 1.x field report (I1 to I17). Each shows the expected result."""

import json

from keel import pipeline

from .test_stacks import names, project


def node(g, name):
    return next(n for n in g["nodes"] if n["name"] == name)


def rules(g, rule=None):
    fs = g["findings"]
    return [f for f in fs if f["rule"] == rule] if rule else {f["rule"] for f in fs}


def test_i1_arrow_wrapped_auth_middleware(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "routes.js": """const router=express.Router(); const AuthMiddleware=require('./auth'); const C=require('./c');
router.get('/', (req, res, next) => AuthMiddleware.verifyToken(req, res, next), C.list);
router.delete('/:id', (req, res, next) => AuthMiddleware.verifyToken(req, res, next), (req, res, next) => requireRole(['ADMIN'])(req, res, next), C.remove);
router.get('/open', C.list);
module.exports=router;""",
                "auth.js": "module.exports={verifyToken(req,res,next){return next()}};",
                "c.js": "module.exports={list(req,res){return 1}, remove(req,res){return 2}};",
                "keel.json": json.dumps({"auth": {"middleware": ["verifyToken"]}}),
            },
        )
    )
    assert node(g, "GET /")["access"] == "Signed in"
    assert node(g, "DELETE /:id")["access"] == "ADMIN only"
    assert [f["node"] for f in rules(g, "security.no-auth-check")] == ["ep:GET /open"]
    assert ("GET /", "depends", "verifyToken") in names(g)


def test_i1_name_fallback_without_config(tmp_path):
    g = pipeline.build(
        project(tmp_path, {"r.js": "const router=express.Router();\nrouter.get('/a',(req,res,next)=>Auth.authenticate(req,res,next),(req,res)=>res.send(getToken()));"})
    )
    assert not rules(g, "security.no-auth-check")


def test_i2_fastapi_jwtbearer(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {"main.py": "from fastapi import FastAPI,Depends\napp=FastAPI()\nclass JWTBearer:\n    pass\n@app.get('/items',dependencies=[Depends(JWTBearer())])\ndef items():\n    return []\n"},
        )
    )
    assert not rules(g, "security.no-auth-check")


OWNER = {
    "keel.json": json.dumps({"tenancy": {"requestConnection": ["conn"], "checkOwner": True}}),
    "r.js": "const router=express.Router(); const S=require('./s');\nrouter.get('/orders/:id', verifyToken, (req,res)=>S.getById(tenantConnection(req), req.params.id));\nmodule.exports=router;",
}


def test_i3_owner_check_ignores_comments_and_names(tmp_path):
    files = dict(OWNER, **{"s.js": "module.exports={async getById(conn, id){\n const Order = conn.model('orders', OrderSchema);\n return Order.findById(id); // no owner check, tenant db\n}};"})
    assert rules(pipeline.build(project(tmp_path / "a", files)), "security.owner-check")
    scoped = dict(OWNER, **{"s.js": "module.exports={async getById(conn, id, user){\n const Order = conn.model('orders', OrderSchema);\n return Order.findOne({ _id: id, ownerId: user.id });\n}};"})
    assert not rules(pipeline.build(project(tmp_path / "b", scoped)), "security.owner-check")


def test_i4_angular_url_registry_object(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "src/environments/environment.ts": "export const environment = { apiDomain: 'https://api.example.com/api' };",
                "src/app/api-urls.service.ts": "import { environment } from '../environments/environment';\nexport const domain = environment.apiDomain;\nexport const ApiUrls = { ORDERS: `${domain}/orders` };",
                "src/app/order.service.ts": "import { ApiUrls } from './api-urls.service';\nexport class OrderService { private http = inject(HttpClient);\n list() { return this.http.get(ApiUrls.ORDERS); } }",
            },
        )
    )
    assert any(a == "OrderService.list" and b == "GET /api/orders" for a, _, b in names(g))


def test_i5_collection_constant_and_no_parameter_tables(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "constants/collections.js": "const COLLECTION_NAMES = { ORDERS: 'orders' };\nmodule.exports = { COLLECTION_NAMES };",
                "Order.service.js": "const { COLLECTION_NAMES } = require('./constants/collections');\nmodule.exports={async list(conn){ const Order = conn.model(COLLECTION_NAMES.ORDERS); return Order.find({}).limit(5); }};",
                "model.utils.js": "function getModel(conn, modelName) { return conn.model(modelName); }\nmodule.exports={getModel};",
            },
        )
    )
    assert {n["name"] for n in g["nodes"] if n["kind"] == "table"} == {"orders"}
    assert ("list", "reads", "orders") in names(g)


def test_i6_ngmodule_lazy_routes(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "src/app/app-routing.module.ts": """const routes = [{ path: '', component: LayoutComponent, canActivate: [authGuard], canActivateChild: [authGuard],
  children: [{ path: 'users', loadChildren: () => import('./users/users.module').then((m) => m.UsersModule) }] }];
@NgModule({ imports: [RouterModule.forRoot(routes)] }) export class AppRoutingModule {}
@Component({selector:'app-layout',template:''}) export class LayoutComponent {}""",
                "src/app/users/users.module.ts": "import { UsersRoutingModule } from './users-routing.module';\n@NgModule({ imports: [UsersRoutingModule] }) export class UsersModule {}",
                "src/app/users/users-routing.module.ts": """import { UserListComponent } from './user-list.component';
const routes = [{ path: 'list', component: UserListComponent }];
@NgModule({ imports: [RouterModule.forChild(routes)] }) export class UsersRoutingModule {}""",
                "src/app/users/user-list.component.ts": "@Component({selector:'app-user-list',template:''}) export class UserListComponent {}",
            },
        )
    )
    users = node(g, "UserListComponent")
    assert users["path"] == "/users/list" and users["access"] == "Signed in"
    assert node(g, "LayoutComponent")["guards"] == ["authGuard"]


def test_i7_routes_in_test_files_are_not_endpoints(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "server.js": "const app = express();\napp.get('/real', (req,res)=>res.send('ok'));\napp.listen(3000);",
                "tests/errors.test.js": "const app = express();\napp.get('/boom', () => { throw new Error('boom'); });\napp.listen(0);",
            },
        )
    )
    assert {n["name"] for n in g["nodes"] if n["kind"] == "endpoint"} == {"GET /real"}
    assert g["servers"] == ["server.js"]


def test_i8_injection_needs_request_data(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "Order.stats.js": "module.exports={async stats(Order){\n const query = { status: 'ACTIVE' };\n return Order.find(query).limit(1000).lean();\n}};",
                "r.js": "const router=express.Router();\nrouter.get('/s', verifyToken, async (req,res)=>{ const filter = req.query; return Order.find(filter).limit(5); });\nmodule.exports=router;",
                "helper.js": "module.exports={byQuery(Order, query){ return Order.find(query).limit(5); }};",
            },
        )
    )
    found = {f["node"].split("#")[-1]: f["severity"] for f in rules(g, "security.nosql-operator-injection")}
    assert found == {"GET /s handler": "high", "byQuery": "low"}


def test_i9_floating_promise_names_the_call(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "Order.service.js": "class OrderService {\n async audit(ids){ return 1 }\n async notifyAll(ids) {\n  const x = 1;\n  this.audit(ids);\n  return x;\n }\n}\nmodule.exports=new OrderService();",
            },
        )
    )
    f = rules(g, "reliability.floating-promise")[0]
    assert f["line"] == 5 and "this.audit(ids)" in f["tech"]


def test_i11_i12_i13_node_rules(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "r.js": "const router=express.Router(); const S=require('./s');\nrouter.post('/hook', verifyToken, (req,res)=>S.handle(req.body));\nmodule.exports=router;",
                "s.js": """module.exports={async handle(body){
  eval(body.code);
  const accessToken = 'EAABwzLixnjYBAHZCZBq9';
  await axios.get(body.callbackUrl);
}};""",
            },
        )
    )
    found = {f["rule"]: f for f in g["findings"]}
    assert found["security.eval"]["severity"] == "high" and found["security.eval"]["line"] == 2
    assert found["security.hardcoded-secret"]["line"] == 3
    assert found["security.ssrf"]["line"] == 4 and "reliability.no-timeout" in found


def test_i12_public_keys_and_hashes_are_not_secrets(tmp_path):
    g = pipeline.build(project(tmp_path, {"c.js": "module.exports={c(){ const passwordHash = 'abcdefghijklmnop'; const stripeApiKey = 'pk_live_abcdefghijklmno'; }};"}))
    assert not rules(g, "security.hardcoded-secret")


def test_i14_inline_model_query(tmp_path):
    g = pipeline.build(
        project(tmp_path, {"s.js": "module.exports={async run(conn, ids){\n for (const id of ids) { await conn.model('orders').findOne({ _id: id }); }\n}};"})
    )
    assert ("run", "reads", "orders") in names(g)
    assert rules(g, "performance.query-in-loop")


def test_i15_unnamed_handlers_keep_their_id(tmp_path):
    def build(extra):
        return {n["id"] for n in pipeline.build(project(tmp_path / str(len(extra)), {"r.js": extra + "const router=express.Router();\nrouter.get('/a',(req,res)=>res.send(1));\nrouter.get('/b',(req,res)=>res.send(2));"}))["nodes"]}

    assert build("") == build("// a new line above\n\n")


def test_i16_webhook_without_signature(tmp_path):
    files = {"r.js": "const router=express.Router();\nrouter.post('/webhook', async (req,res)=>{\n // verifySignature(req.headers['x-hub-signature-256'])\n return handle(req.body);\n});\nmodule.exports=router;"}
    assert rules(pipeline.build(project(tmp_path / "a", files)), "security.webhook-signature")
    signed = {"r.js": "const router=express.Router();\nrouter.post('/webhook', async (req,res)=>{\n const sig = req.headers['x-hub-signature-256'];\n return handle(req.body, sig);\n});\nmodule.exports=router;"}
    assert not rules(pipeline.build(project(tmp_path / "b", signed)), "security.webhook-signature")


def test_i17_big_file_is_read_and_skipped_file_shows_in_the_flow(tmp_path):
    body = "\n".join(f"  m{i}(x) {{ return x + {i}; }}," for i in range(12000))
    g = pipeline.build(
        project(
            tmp_path / "a",
            {
                "big.service.js": "module.exports = {\n" + body + "\n  handle(x) { return x; },\n};",
                "c.js": "const S = require('./big.service');\nmodule.exports={run(x){ return S.handle(x); }};",
            },
        )
    )
    assert ("run", "calls", "handle") in names(g)  # 400 KB of normal code is read
    g = pipeline.build(
        project(
            tmp_path / "b",
            {
                "big.service.js": "module.exports = { handle(x) { return x; } };" + " " * 300,
                "c.js": "const S = require('./big.service');\nmodule.exports={run(x){ return S.handle(x); }};",
                "keel.json": '{"limits":{"maxFileBytes":200}}',
            },
        )
    )
    step = next(n for n in g["nodes"] if n.get("skipped"))
    assert step["skipped"] == "size limit" and ("run", "calls", step["name"]) in names(g)


# ---------------------------------------------------------------- step 2: findings people trust (A3, A4, A7)
def test_a7_traces_request_data_across_calls(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "r.js": """const router = express.Router(); const S = require('./s');
router.post('/inbound', verifyToken, async (req, res) => {
  const { entry } = req.body;
  const parts = entry[0];
  await S.handle(parts, req.query.q);
  res.json(await Lead.create(req.body));
});
router.get('/safe', verifyToken, async (req, res) => Lead.find({ status: String(req.query.status) }).limit(5));
module.exports = router;""",
                "s.js": """module.exports = {
  async handle(parts, q) {
    const filter = { phone: parts.from };
    await Lead.find(filter).limit(5);
    const re = new RegExp(q);
    await axios.get(parts.callbackUrl, { timeout: 5000 });
  },
  async unrelated(Model) { const query = { status: 'ACTIVE' }; return Model.find(query).limit(5); },
};""",
            },
        )
    )
    got = {(f["rule"], f["line"]): f for f in g["findings"] if f["category"] == "security" and f["rule"] != "security.write-without-role"}
    assert {k for k in got} == {
        ("security.nosql-operator-injection", 4),
        ("security.regex-injection", 5),
        ("security.ssrf", 6),
        ("security.mass-assignment", 6),
    }
    f = got[("security.nosql-operator-injection", 4)]
    assert f["confidence"] == "exact" and f["severity"] == "high"
    assert f["path"][0] == "req.body" and "S.handle()" in f["path"]


def test_a3_confidence_and_root_cause_grouping(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "keel.json": json.dumps({"tenancy": {"requestConnection": ["req.db"]}}),
                "r.js": """const router = express.Router(); const S = require('./s');
router.get('/a', verifyToken, (req, res) => S.list());
router.get('/b', verifyToken, (req, res) => S.list());
module.exports = router;""",
                "s.js": "const Global = mongoose.model('orders', schema);\nmodule.exports = { list() { return Global.find({}).limit(5); } };",
            },
        )
    )
    model = [f for f in g["findings"] if f["rule"] == "security.global-model"]
    assert len(model) == 1 and len(model[0]["endpoints"]) == 2 and model[0]["file"] == "s.js"
    assert all(f["confidence"] in ("exact", "likely", "name-only") for f in g["findings"])


def test_a4_one_endpoint_for_one_handler_mounted_twice(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "app.js": "const app = express(); const meta = require('./meta');\napp.use('/api/meta', meta);\napp.use('/meta', meta);\napp.listen(1);",
                "meta.js": "const router = express.Router();\nrouter.get('/list', verifyToken, (req, res) => res.json([]));\nmodule.exports = router;",
                "web/src/app/x.service.ts": "export class X { private http = inject(HttpClient); load() { return this.http.get('/meta/list'); } }",
            },
        )
    )
    eps = [n for n in g["nodes"] if n["kind"] == "endpoint"]
    assert len(eps) == 1 and eps[0]["alsoAt"] == ["/meta/list"]
    assert ("X.load", "http", eps[0]["name"]) in names(g)


# ---------------------------------------------------------------- 1.2 retest (I18 to I23)
def test_i18_app_wide_middleware_is_not_sign_in(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "app.js": """const app = express();
app.use(require('morgan')('dev'));
app.use(passport.initialize());
app.use(passport.session());
app.use(express.json());
app.post('/api/login', (req, res) => res.json({}));
app.post('/api/webhook', (req, res) => res.json({}));
app.get('/api/orders', (req, res, next) => AuthMiddleware.verifyToken(req, res, next), (req, res) => res.json([]));
app.listen(1);""",
            },
        )
    )
    assert node(g, "POST /api/login")["access"] == "No sign-in detected"
    assert node(g, "POST /api/webhook")["access"] == "No sign-in detected"
    assert node(g, "GET /api/orders")["access"] == "Signed in"


def test_i19_tsconfig_base_url_and_template_urls(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "tsconfig.json": '{ // base config\n "compilerOptions": { "baseUrl": "./", "paths": { "@core/*": ["src/app/core/*"] }, },\n}',
                "src/environments/environment.ts": "export const environment = { apiDomain: 'https://api.example.com/api' };",
                "src/app/core/api-urls.service.ts": "import { environment } from 'src/environments/environment';\nexport const domain = environment.apiDomain;\nexport const ApiUrls = { ORDERS: `${domain}/orders`, USERS: `${domain}/users` };",
                "src/app/order.service.ts": """import { ApiUrls } from 'src/app/core/api-urls.service';
import { ApiUrls as U } from '@core/api-urls.service';
export class OrderService { private http = inject(HttpClient);
 list() { return this.http.get(ApiUrls.ORDERS); }
 one(id) { return this.http.get(`${ApiUrls.ORDERS}/${id}`); }
 users() { return this.http.get(U.USERS + '/active'); } }""",
            },
        )
    )
    linked = {(a, b) for a, _, b in names(g)}
    assert {("OrderService.list", "GET /api/orders"), ("OrderService.one", "GET /api/orders/{}"), ("OrderService.users", "GET /api/users/active")} <= linked


def test_i20_every_cause_is_kept(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "keel.json": json.dumps({"tenancy": {"requestConnection": ["req.db"]}}),
                "r.js": "const router = express.Router(); const S = require('./s');\nrouter.get('/o/:id', verifyToken, async (req, res) => { await S.loadSettings(); return S.readOrder(req.params.id); });\nmodule.exports = router;",
                "s.js": """const Settings = mongoose.model('settings', a);
const Order = mongoose.model('orders', b);
module.exports = { loadSettings() { return Settings.findOne({ key: 'x' }); }, readOrder(id) { return Order.findOne({ _id: id }); } };""",
            },
        )
    )
    causes = {f["tech"].split(" uses")[0] for f in rules(g, "security.global-model")}
    assert causes == {"loadSettings", "readOrder"}


def test_i21_unbounded_list_needs_a_returned_unkeyed_list(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "keel.json": json.dumps({"tenancy": {"requestConnection": ["conn"]}}),
                "r.js": "const router = express.Router(); const S = require('./s');\nrouter.get('/a', verifyToken, (req, res) => S.all(req.db));\nrouter.get('/b', verifyToken, (req, res) => S.mine(req.db, req.user));\nrouter.get('/c', verifyToken, (req, res) => S.role(req.db, req.user));\nmodule.exports = router;",
                "s.js": """module.exports = {
  all(conn) { const M = conn.model('orders'); return M.find({ status: 'open' }); },
  mine(conn, user) { const M = conn.model('notes'); return M.find({ userId: user.id }); },
  role(conn, user) { const M = conn.model('roles'); const r = M.find({}); return r.some(x => x.ok) ? 1 : 0; },
};""",
            },
        )
    )
    assert [f["file"] + ":" + f["tech"] for f in rules(g, "performance.unbounded-list")] == ["s.js:all"]


def test_i22_generated_file_hint(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "vendor.bundle.js": "module.exports={handle(x){return x}};" + "var a=1;" * 60000,
                "c.js": "const S = require('./vendor.bundle');\nmodule.exports={run(x){ return S.handle(x); }};",
            },
        )
    )
    step = next(n for n in g["nodes"] if n.get("skipped"))
    assert step["skipped"] == "generated" and "alwaysRead" in step["doc"]


def test_i23_route_params_are_strings(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {"r.js": "const router = express.Router();\nrouter.get('/t/:id', verifyToken, async (req, res) => res.json(await Tx.findOne({ transactionId: req.params.id })));\nrouter.get('/u', verifyToken, async (req, res) => res.json(await Tx.findOne({ euid: req.query.euid })));\nmodule.exports = router;"},
        )
    )
    found = {f["node"]: f["severity"] for f in rules(g, "security.nosql-operator-injection")}
    assert found == {"ts:r.js#GET /u handler": "high"}


# ---------------------------------------------------------------- found on open-source apps (Juice Shop, Robot Shop)
def test_sql_injection_and_sequelize_filters(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {"r.js": """const router = express.Router();
router.post('/login', async (req, res) => res.json(await models.sequelize.query(`SELECT * FROM Users WHERE email = '${req.body.email}'`)));
router.post('/w', verifyToken, async (req, res) => res.json(await WalletModel.findOne({ where: { UserId: req.body.UserId } })));
router.get('/s', verifyToken, async (req, res) => res.json(await models.sequelize.query('SELECT * FROM P WHERE name = ?', { replacements: [req.query.q] })));
module.exports = router;"""},
        )
    )
    assert [(f["rule"], f["line"]) for f in rules(g, "security.sql-injection")] == [("security.sql-injection", 2)]
    assert not rules(g, "security.nosql-operator-injection")


def test_flask_routes(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {"payment.py": "from flask import Flask, Blueprint\napp = Flask(__name__)\nbp = Blueprint('x', __name__, url_prefix='/admin')\n\n@app.route('/pay/<int:id>', methods=['POST'])\ndef pay(id):\n    return 'ok'\n\n@app.route('/health')\ndef health():\n    return 'ok'\n\n@bp.route('/stats')\ndef stats():\n    return 'ok'\n"},
        )
    )
    eps = {n["name"] for n in g["nodes"] if n["kind"] == "endpoint"}
    assert {"POST /pay/{id}", "GET /health", "GET /admin/stats"} <= eps


# ---------------------------------------------------------------- microservices (Robot Shop shapes)
def test_raw_mongo_redis_and_service_calls(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "catalogue/server.js": """const express = require('express'); const app = express(); var collection;
mongoClient.connect(url, (e, client) => { const db = client.db('catalogue'); collection = db.collection('products'); });
app.get('/product/:sku', (req, res) => { collection.findOne({ sku: req.params.sku }).then((p) => res.json(p)); });
app.listen(8080);""",
                "cart/server.js": """const express = require('express'); const request = require('request'); const redis = require('redis');
var catalogueHost = process.env.CATALOGUE_HOST || 'catalogue';
const redisClient = redis.createClient({ host: 'redis' });
const app = express();
app.get('/add/:id/:sku', (req, res) => {
  request('http://' + catalogueHost + ':8080/product/' + req.params.sku, (err, r, body) => { redisClient.set(req.params.id, body); res.json({}); });
});
app.get('/cart/:id', (req, res) => redisClient.get(req.params.id, (e, d) => res.send(d)));
app.listen(8080);""",
                "payment/payment.py": """import os
import requests
from flask import Flask
USER = os.getenv('USER_HOST', 'user')
app = Flask(__name__)

class Publisher:
    EXCHANGE = 'robot-shop'
    ROUTING_KEY = 'orders'

    def publish(self, msg):
        self._channel.basic_publish(exchange=self.EXCHANGE, routing_key=self.ROUTING_KEY, body=msg)

@app.route('/pay/<id>', methods=['POST'])
def pay(id):
    requests.get('http://{user}:8080/check/{id}'.format(user=USER, id=id))
    Publisher().publish('x')
    return 'ok'
""",
                "user/server.js": "const express = require('express'); const app = express();\napp.get('/check/:id', (req, res) => res.send('ok'));\napp.listen(8080);",
            },
        )
    )
    tables = {n["name"] for n in g["nodes"] if n["kind"] == "table"}
    assert {"products", "Redis"} <= tables
    e = names(g)
    assert ("GET /add/:id/:sku handler", "http", "GET /product/:sku") in e
    assert ("pay", "http", "GET /check/:id") in e
    assert ("GET /add/:id/:sku handler", "writes", "Redis") in e and ("GET /cart/:id handler", "reads", "Redis") in e
    assert any(n["kind"] == "job" and n["name"] == "job: orders" for n in g["nodes"])


def test_sequelize_models_and_export_aliases(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "models/user.ts": "import { Model } from 'sequelize'\nclass User extends Model {}\nconst init = (sequelize) => { User.init({}, { tableName: 'Users', sequelize }) }\nexport { User as UserModel, init }",
                "routes/login.ts": "import { UserModel } from '../models/user'\nexport function find () { return UserModel.findOne({ where: { id: 1 } }) }\nexport function drop (id) { return UserModel.destroy({ where: { id } }) }",
            },
        )
    )
    assert {("find", "reads", "Users"), ("drop", "writes", "Users")} <= names(g)


# ---------------------------------------------------------------- 1.3 retest (I24)
def test_i24_string_methods_clear_operator_injection(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "r.js": """const router = express.Router(); const S = require('./s');
router.get('/ids', verifyToken, async (req, res) => { const ids = req.query.ids.split(','); res.json(await Item.find({ _id: { $in: ids } }).limit(5)); });
router.post('/a', verifyToken, async (req, res) => res.json(await S.byEmail(req.body.email.trim().toLowerCase())));
router.post('/b', verifyToken, async (req, res) => res.json(await S.byEmail(req.body.email)));
router.get('/re', verifyToken, async (req, res) => res.json(await Item.find({ name: new RegExp(req.query.q.trim()) }).limit(5)));
module.exports = router;""",
                "s.js": "module.exports = { byEmail(email) { return User.findOne({ email }); } };",
            },
        )
    )
    nosql = rules(g, "security.nosql-operator-injection")
    assert [f["file"] for f in nosql] == ["s.js"]  # only the helper, reached from /b
    assert "req.body.email" in nosql[0]["tech"] and ".trim()" not in nosql[0]["tech"]
    assert rules(g, "security.regex-injection")  # trim() does not make a pattern safe


def test_legacy_mongo_update_is_a_filter_but_sequelize_update_is_not(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "r.js": """const router = express.Router();
router.patch('/rev', verifyToken, (req, res) => db.reviews.update({ _id: req.body.id }, { $set: { message: req.body.message } }, { multi: true }).then((r) => res.json(r)));
router.patch('/u', verifyToken, async (req, res) => res.json(await User.update({ name: req.body.name }, { where: { id: req.body.id } })));
module.exports = router;""",
            },
        )
    )
    lines = [f["line"] for f in rules(g, "security.nosql-operator-injection")]
    assert lines == [2]


def test_fixed_host_is_not_ssrf_and_allow_list_and_test_secrets(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "cart.js": """const express = require('express'); const request = require('request'); const app = express();
var host = process.env.CATALOGUE_HOST || 'catalogue';
app.get('/p/:sku', (req, res) => request('http://' + host + ':8080/product/' + req.params.sku, (e, r, b) => res.send(b)));
app.get('/t/:sku', (req, res) => request(`http://${host}/product/${req.params.sku}`, (e, r, b) => res.send(b)));
app.post('/go', (req, res) => request(req.body.url, (e, r, b) => res.send(b)));
app.post('/img', (req, res) => { const u = req.body.u; const ext = ['jpg', 'png'].includes(u.split('.').pop()) ? u.split('.').pop() : 'jpg'; fs.createWriteStream('up/x.' + ext); res.end(); });
app.listen(1);""",
                "pay.py": """import requests
from flask import Flask
app = Flask(__name__)
USER = 'user'

@app.route('/pay/<id>')
def pay(id):
    requests.get('http://{user}:8080/check/{id}'.format(user=USER, id=id), timeout=3)
    requests.get(f'http://{USER}/x/{id}', timeout=3)
    return 'ok'

@app.route('/fetch/<path:u>')
def fetch(u):
    return requests.get(u, timeout=3).text
""",
                "test/api/login.test.js": "const ACCOUNT = { password: 'FeuLJY3w9zXsGas9HeDNK2aD' };",
            },
        )
    )
    ssrf = sorted((f["file"], f["line"]) for f in rules(g, "security.ssrf"))
    assert ssrf == [("cart.js", 5), ("pay.py", 14)], ssrf
    assert not rules(g, "security.path-traversal")
    assert [f["severity"] for f in rules(g, "security.hardcoded-secret")] == ["low"]
