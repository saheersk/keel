"""keel 2.1: one route mounted by two server files (I28), and Prisma models as tables."""

from keel import pipeline

from .test_stacks import project

ORDERS = {
    "server/routes/orders.js": """const express = require('express'); const router = express.Router(); const C = require('../controllers/orders');
router.get('/', C.list);
router.post('/', C.create);
module.exports = router;""",
    "server/controllers/orders.js": "module.exports = { list(req, res) { res.json([]); }, create(req, res) { res.json({}); } };",
    "server/app.js": """const express = require('express'); const app = express(); const orders = require('./routes/orders');
app.use('/api/orders', orders);
app.listen(3000);""",
    "server/orders.server.js": """const express = require('express'); const app = express(); const orders = require('./routes/orders');
app.use('/api/orders', orders);
app.listen(3001);""",
    "web/src/app/order.service.ts": """export class OrderService { private http = inject(HttpClient);
  list() { return this.http.get('/api/orders'); }
  create(o: any) { return this.http.post('/api/orders', o); } }""",
    "web/src/app/orders.component.ts": "@Component({ selector: 'app-orders', template: '' })\nexport class OrdersComponent { constructor(private s: OrderService) {} }",
}


def http_links(g):
    by = {n["id"]: n for n in g["nodes"]}
    return {(by[e["source"]]["name"], by[e["target"]]["kind"], by[e["target"]]["name"]) for e in g["edges"] if e["kind"] == "http"}


def test_i28_same_route_two_servers_is_linked(tmp_path):
    g = pipeline.build(project(tmp_path, ORDERS))
    links = http_links(g)
    assert ("OrderService.list", "endpoint", "GET /api/orders") in links
    assert ("OrderService.create", "endpoint", "POST /api/orders") in links
    assert not [n for n in g["nodes"] if n["kind"] == "missing_endpoint"]
    ep = next(n for n in g["nodes"] if n["id"] == "ep:GET /api/orders")
    assert ep["servedBy"] == ["server/app.js", "server/orders.server.js"]


def test_i28_different_code_on_one_route_stays_ambiguous(tmp_path):
    files = dict(ORDERS)
    files["server/orders.server.js"] = """const express = require('express'); const app = express();
app.get('/api/orders', (req, res) => res.json(['legacy']));
app.listen(3001);"""
    g = pipeline.build(project(tmp_path, files))
    missing = [n for n in g["nodes"] if n["kind"] == "missing_endpoint"]
    assert [n["name"] for n in missing] == ["GET /api/orders"] and len(missing[0]["candidates"]) == 2


PRISMA = {
    "packages/prisma/schema.prisma": """generator client {
  provider = "prisma-client-js"
}

model User {
  id       Int       @id @default(autoincrement())
  email    String    @unique
  bookings Booking[]
}

model Booking {
  id     Int  @id
  userId Int
  user   User @relation(fields: [userId], references: [id])

  @@map("bookings")
}

model BookingReference {
  id Int @id
}
""",
    "src/bookings.service.ts": """import { prisma } from './prisma';
export class BookingsService {
  constructor(private readonly dbRead: { prisma: any }) {}
  list(userId: number) { return prisma.booking.findMany({ where: { userId } }); }
  one(id: number) { return this.dbRead.prisma.booking.findUnique({ where: { id } }); }
  async move(id: number) {
    return prisma.$transaction(async (tx) => {
      await tx.bookingReference.deleteMany({ where: { id } });
      return tx.booking.update({ where: { id }, data: {} });
    });
  }
  other(items: any) { return items.booking.findMany(); }
}
export function signUp(email: string) { return prisma.user.create({ data: { email } }); }
""",
}


def test_prisma_models_are_tables_and_calls_read_and_write(tmp_path):
    from .test_stacks import names

    g = pipeline.build(project(tmp_path, PRISMA))
    tables = {n["name"]: n for n in g["nodes"] if n["kind"] == "table"}
    assert set(tables) == {"User", "bookings", "BookingReference"}
    assert tables["bookings"]["file"] == "packages/prisma/schema.prisma" and tables["bookings"]["line"] == 11
    links = names(g)
    assert ("BookingsService.list", "reads", "bookings") in links
    assert ("BookingsService.one", "reads", "bookings") in links
    assert ("BookingsService.move", "writes", "bookings") in links
    assert ("BookingsService.move", "writes", "BookingReference") in links
    assert ("signUp", "writes", "User") in links
    assert not any(a == "BookingsService.other" for a, k, _ in links if k in ("reads", "writes"))  # not a Prisma client


def test_next_route_that_checks_the_session_itself(tmp_path):
    g = pipeline.build(
        project(
            tmp_path,
            {
                "package.json": '{"dependencies": {"next": "15.0.0"}}',
                "app/api/totp/enable/route.ts": """import { getServerSession } from '@acme/auth';
import { NextResponse } from 'next/server';
export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session) return NextResponse.json({ message: 'Not authenticated' }, { status: 401 });
  return NextResponse.json({ ok: true });
}""",
                "app/api/open/route.ts": """import { NextResponse } from 'next/server';
export async function POST(req: Request) { const s = await getSession(); return NextResponse.json({ s }); }""",
            },
        )
    )
    flagged = sorted(f["node"] for f in g["findings"] if f["rule"] == "security.no-auth-check")
    assert flagged == ["ep:POST /api/open"]  # looking up a session without turning anyone away is not a check
