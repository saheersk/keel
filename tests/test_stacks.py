"""Small synthetic projects exercise framework boundaries without installing their runtimes."""

import json

import pytest

from keel import coverage, pipeline


def project(root, files):
    for name, code in files.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(code)
    return root


def names(g):
    nodes = {n["id"]: n["name"] for n in g["nodes"]}
    return {(nodes[e["source"]], e["kind"], nodes[e["target"]]) for e in g["edges"]}


@pytest.fixture
def api(tmp_path):
    return project(
        tmp_path / "api",
        {
            "app.js": """const app=express(); const routes=require('./routes'); app.use('/api',routes); app.listen(3000);""",
            "routes/index.js": """const router=express.Router();router.use('/orders',require('../orders'));module.exports=router;""",
            "orders.js": """const router=express.Router(); const C=require('./controller');
router.get('/', verifyToken, C.list);
router.post('/', verifyToken,C.create);
router.get('/health', C.health);
router.delete('/:id',verifyToken,requireRole(['ADMIN']),C.remove);
module.exports=router;""",
            "controller.js": """const S=require('./service');
class OrderController {
 async list(req,res){return S.list(req.query)}
 async create(req,res){return S.create(req.db)}
 health(req,res){return res.send('ok')}
 remove(req,res){return S.remove(req.params.id)}
}
module.exports=new OrderController();""",
            "base.js": "class Base { getTimezone(user){return user.timezone} } module.exports=Base;",
            "model.js": "const GlobalOrder=mongoose.model('orders',schema);module.exports=GlobalOrder;",
            "service.js": """const Base=require('./base');const GlobalOrder=require('./model');
const queue=new Queue('order-sync');
class OrderService extends Base {
 list(query){return GlobalOrder.find(query)}
 async audit(ids){return axios.post(`${config.SEARCH_SERVICE_URL}/api/index`,{ids})}
 async create(conn){
  const Order=conn.model('orders',schema);
  await Order.create({});
  queue.add('sync',{});
  this.audit(ids);
  ids.forEach(async id=>await axios.post('https://api.stripe.com/v1/charges',{}));
  return Promise.all(ids.map(id=>GlobalOrder.findById(id)));
 }
 remove(id){return GlobalOrder.deleteOne({_id:id})}
 when(user){return this.getTimezone(user)}
}
module.exports=new OrderService();
new Worker('order-sync',async job=>processOrder(job));""",
            "orders.test.js": "describe('orders',()=>it('lists',async()=>await request(app).get('/api/orders')));",
            "keel.json": json.dumps({"tenancy": {"requestConnection": ["conn"]}, "customRules": [{"id": "audit", "whenWrites": ["orders"], "mustAlsoWrite": ["audit_logs"]}]}),
        },
    )


@pytest.fixture
def web(tmp_path):
    return project(
        tmp_path / "web",
        {
            "orders.ts": """@Component({selector:'app-orders',templateUrl:'./orders.html'})
export class Orders {svc=inject(OrderService);save(){this.svc.create()} ngOnInit(){this.svc.list()}}
@Component({selector:'order-row',template:''}) export class Row {}
class Registry {readonly orders=`${environment.baseUrl}/api/orders`;}
export class OrderService {private http=inject(HttpClient); private endpoints=inject(Registry);
list(){return this.http.get(this.endpoints.orders)}
create(){return this.http.post(this.endpoints.orders,{})}}""",
            "orders.html": """<order-row/><button (click)="save()">Save</button>""",
            "app.routes.ts": """import {Orders} from './orders';export const routes=[{path:'orders',component:Orders,canActivate:[authGuard]},{path:'shop',loadChildren:()=>import('./row.routes').then(m=>m.routes)}]""",
            "row.routes.ts": """import {Row} from './orders';export const routes=[{path:'row',component:Row}]""",
            "orders.spec.ts": """import {OrderService} from './orders';it('injects',()=>expect(TestBed.inject(OrderService)).toBeTruthy());""",
        },
    )


def test_node(api):
    g = pipeline.build(api)
    edges = names(g)
    assert ("GET /api/orders", "handles", "OrderController.list") in edges
    assert ("OrderController.list", "calls", "OrderService.list") in edges
    assert ("OrderService.list", "reads", "orders") in edges
    assert ("OrderService.when", "calls", "Base.getTimezone") in edges
    assert ("OrderService.create", "enqueues", "order-sync") in edges
    assert any(a == "order-sync" and b == "runs" for a, b, _ in edges)
    assert ("OrderService.create", "external", "Stripe") in edges
    assert ("OrderService.audit", "external", "SEARCH_SERVICE_URL") in edges
    assert ("lists", "tests", "GET /api/orders") in edges
    assert not g["issues"]["missingEndpoints"] and not g["issues"]["endpointsWithoutClient"]
    assert [f["node"] for f in g["findings"] if f["rule"] == "security.no-auth-check"] == ["ep:GET /api/orders/health"]
    assert next(n for n in g["nodes"] if n["name"] == "DELETE /api/orders/:id")["access"] == "ADMIN only"
    assert {
        "custom.audit",
        "security.global-model",
        "security.write-without-role",
        "security.nosql-operator-injection",
        "performance.unbounded-fanout",
        "reliability.foreach-async",
        "reliability.floating-promise",
    } <= {f["rule"] for f in g["findings"]}


def test_angular(web):
    g = pipeline.build(web)
    assert {n["path"] for n in g["nodes"] if n["kind"] == "page"} == {"/orders", "/shop/row"}
    assert ("Orders", "renders", "Row") in names(g)
    assert ("Orders", "calls", "Orders.save") in names(g)
    assert ("injects", "tests", "OrderService") in names(g)
    assert ("injects", "tests", "OrderService.list") not in names(g)
    assert ("OrderService.list", "external", "GET /api/orders") in names(g)
    assert not g["issues"]["missingEndpoints"]


def test_combined(api, web):
    g = pipeline.build(web, repos=[api])
    assert ("OrderService.list", "http", "GET /api/orders") in names(g)
    assert ("OrderService.create", "http", "POST /api/orders") in names(g)


def test_python(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "main.py": """from fastapi import FastAPI,Depends,APIRouter
app=FastAPI()
r=APIRouter(dependencies=[Depends(TokenAuth())])
@app.post('/summary',dependencies=[Depends(TokenAuth())])
async def summary(url:str):
    time.sleep(2)
    requests.get(url)
    return list(client["db"]["orders"].find({}))
@r.post('/save')
def save():
    get_db(prefix)["uploads"].insert_one({})
    subprocess.run("date",shell=True)
@app.get('/test')
def test(token=Depends(TokenAuth())):
    return 1
"""
            },
        )
    )
    rules = [f["rule"] for f in g["findings"]]
    assert rules.count("performance.blocking-in-async") == 3
    assert "security.ssrf" in rules and "reliability.no-timeout" in rules
    assert "security.no-auth-check" not in rules
    assert ("save", "writes", "uploads") in names(g)
    assert next(f for f in g["findings"] if f["rule"] == "security.shell")["severity"] == "medium"


@pytest.mark.parametrize(
    "raw",
    ["SF:src/a.ts\nDA:1,3\nDA:2,0\nend_of_record", json.dumps({"src/a.ts": {"statementMap": {"0": {"start": {"line": 1}}, "1": {"start": {"line": 2}}}, "s": {"0": 3, "1": 0}}})],
)
def test_measured(tmp_path, raw):
    report = tmp_path / "coverage"
    report.write_text(raw)
    n = {"file": "src/a.ts", "lang": "ts", "line": 1, "endLine": 3}
    coverage.apply_measured({"x": n}, coverage.read_report(report))
    assert n["lineCoverage"] == 0.5 and n["missingLines"] == [2]


def test_services(api, tmp_path):
    project(
        tmp_path / "search",
        {
            "main.py": """@app.post('/api/index')
def index(): return db.orders.find_one({})
"""
        },
    )
    config = api / "keel.json"
    config.write_text(json.dumps({"services": {"SEARCH_SERVICE_URL": "../search"}}))
    g = pipeline.build(api)
    assert ("OrderService.audit", "http", "POST /api/index") in names(g)
    assert ("index", "reads", "orders") in names(g)


def test_middleware_and_review(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "app.js": """
const router=express.Router();
router.use(verifyToken);
router.get('/:id',async (req,res)=>{
 const Order=req.db.model('orders', schema);
 try {return await Order.findById(req.params.id)} catch(err){res.status(500).send(err)}
});
router.get('/later',async (req,res)=>{
 const Order=req.db.model('orders', schema);
 for(const id of ids){await Order.findById(id)}
 return Order.find({note:{$regex:text}}).limit(20)
});
""",
                "keel.json": json.dumps({"tenancy": {"requestConnection": ["req.db"], "checkOwner": True}}),
            },
        )
    )
    rules = {f["rule"] for f in g["findings"]}
    assert {"security.owner-check", "security.raw-error-response", "security.regex-injection", "performance.query-in-loop"} <= rules
    assert not {"security.no-auth-check", "security.global-model", "performance.unbounded-list"} & rules


def test_git_inventory_and_limits(tmp_path):
    import subprocess

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    project(
        tmp_path,
        {
            ".gitignore": "out/\n",
            "out/bundle.js": "function ignored(){}",
            "out/ignored.py": "def ignored(): pass",
            "config.js": "function real(){}",
            "big.js": " " * 200,
            "vite.config.ts": "export default {}",
            "keel.json": '{"limits":{"maxFileBytes":100}}',
        },
    )
    g = pipeline.build(tmp_path)
    assert {x["file"] for x in g["skippedFiles"]} == {"big.js", "vite.config.ts"}
    assert {n["name"] for n in g["nodes"]} == {"real"}


def test_symlink_workspace(tmp_path, web, api):
    combined = tmp_path / "combined"
    combined.mkdir()
    (combined / "web").symlink_to(web, target_is_directory=True)
    (combined / "api").symlink_to(api, target_is_directory=True)
    (web / "cycle").symlink_to(combined, target_is_directory=True)
    g = pipeline.build(combined)
    assert ("OrderService.create", "http", "POST /api/orders") in names(g)


def test_commonjs_named_and_angular_constructor(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "lib.js": "function work(){}; module.exports={work};",
                "main.js": "const {work: run}=require('./lib'); exports.start = () => run();",
                "client.ts": "class Client{constructor(private transport: HttpClient){} list(){return this.transport.get('/orders')}}",
                "home.ts": "@Component({selector:'app-home',template:''}) export class Home {} const routes=[{path:'', component:Home}];",
            },
        )
    )
    assert ("start", "calls", "work") in names(g)
    assert ("Client.list", "external", "GET /orders") in names(g)


def test_include_router(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "api.py": """
router=APIRouter()
app.include_router(router,prefix='/private',dependencies=[Depends(require_admin)])
@router.get('/stats')
def stats():return {}
"""
            },
        )
    )
    assert next(n for n in g["nodes"] if n["name"] == "GET /private/stats")["roles"] == ["require_admin"]


def test_checkout_walkthrough_uses_callable_api(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "checkout.ts": """export function useOrders() {
            return api('/api/orders/checkout', {method: 'POST'})
        }""",
                "orders.py": """@app.post('/api/orders/checkout')
def checkout():
    return 1
""",
            },
        )
    )
    assert ("useOrders", "http", "POST /api/orders/checkout") in names(g)
    assert ("POST /api/orders/checkout", "handles", "checkout") in names(g)
