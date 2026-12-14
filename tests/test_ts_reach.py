"""TypeScript monorepos: workspace packages, class instances, dynamic imports, wrapped routes, HTTP helpers and tRPC.

Each case is the smallest version of a pattern that left cal.com's booking code unconnected to its APIs.
"""

from __future__ import annotations

import json

from keel.analyzers import analyze_tree

from .conftest import needs_node

pytestmark = needs_node


def write(root, files):
    for name, body in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body if isinstance(body, str) else json.dumps(body))
    return root


def calls(result, source, target, kind="calls"):
    return any(e["source"] == source and e["target"] == target and e["kind"] == kind for e in result["edges"])


def pkg(name, **extra):
    return {"name": name, "version": "1.0.0", **extra}


def test_workspace_package_imports_resolve_to_their_folder(tmp_path):
    write(tmp_path, {
        "packages/features/package.json": pkg("@acme/features"),
        "packages/features/bookings/confirm.ts": "export function confirm() { return 1; }\n",
        "packages/lib/package.json": pkg("@acme/lib", exports={"./http": {"import": "./dist/http.js", "types": "./dist/http.d.ts"}}),
        "packages/lib/src/http.ts": "export function send() { return 2; }\n",
        "apps/web/package.json": pkg("web"),
        "apps/web/run.ts": "import { confirm } from '@acme/features/bookings/confirm';\nimport { send } from '@acme/lib/http';\n"
                           "export function run() { confirm(); send(); }\n",
    })
    r = analyze_tree(tmp_path)
    assert calls(r, "ts:apps/web/run.ts#run", "ts:packages/features/bookings/confirm.ts#confirm")
    assert calls(r, "ts:apps/web/run.ts#run", "ts:packages/lib/src/http.ts#send")  # dist/ in exports -> src/


def test_dynamic_import_destructuring_and_bind(tmp_path):
    write(tmp_path, {
        "confirm.handler.ts": "export async function confirmHandler() { return 1; }\n",
        "router.ts": "export async function confirm() {\n  const { confirmHandler } = await import('./confirm.handler');\n  return confirmHandler();\n}\n",
        "service.ts": "async function handler() { return 1; }\nexport class Service {\n  create() { return handler.bind(this)(); }\n}\n",
    })
    r = analyze_tree(tmp_path)
    assert calls(r, "ts:router.ts#confirm", "ts:confirm.handler.ts#confirmHandler")
    assert calls(r, "ts:service.ts#Service.create", "ts:service.ts#handler")


def test_method_calls_follow_this_fields_new_and_return_types(tmp_path):
    write(tmp_path, {
        "repo.ts": "export class BookingRepository {\n  save() { return 1; }\n}\n",
        "service.ts": "import { BookingRepository } from './repo';\n"
                      "export class BookingService {\n"
                      "  constructor(private readonly repo: BookingRepository) {}\n"
                      "  create() { this.check(); return this.repo.save(); }\n"
                      "  check() { return true; }\n"
                      "}\n"
                      "export function getBookingService(): BookingService { return container.get('x'); }\n",
        "route.ts": "import { getBookingService } from './service';\nimport { BookingRepository } from './repo';\n"
                    "export async function viaGetter() { const s = getBookingService(); return s.create(); }\n"
                    "export function viaNew() { const r = new BookingRepository(); return r.save(); }\n",
    })
    r = analyze_tree(tmp_path)
    assert calls(r, "ts:service.ts#BookingService.create", "ts:service.ts#BookingService.check")  # this.check()
    assert calls(r, "ts:service.ts#BookingService.create", "ts:repo.ts#BookingRepository.save")  # typed field
    assert calls(r, "ts:route.ts#viaGetter", "ts:service.ts#BookingService.create")  # declared return type
    assert calls(r, "ts:route.ts#viaNew", "ts:repo.ts#BookingRepository.save")  # new C()


def test_same_class_name_is_told_apart_by_imports_and_renamed_parents(tmp_path):
    write(tmp_path, {
        "packages/core/package.json": pkg("@acme/core"),
        "packages/core/BookingService.ts": "export class BookingService {\n  createBooking() { return 1; }\n}\n",
        "packages/core/index.ts": "export { BookingService } from './BookingService';\n",
        "apps/api/package.json": pkg("api"),
        "apps/api/booking.service.ts": "import { BookingService as Base } from '@acme/core';\nexport class BookingService extends Base {\n  extra() { return 2; }\n}\n",
        "apps/api/controller.ts": "import { BookingService } from './booking.service';\n"
                                  "export class Controller {\n  constructor(private readonly bookingService: BookingService) {}\n"
                                  "  post() { return this.bookingService.createBooking(); }\n}\n",
        "apps/web/package.json": pkg("web"),
        "apps/web/getter.ts": "import type { BookingService } from '@acme/core';\n"
                              "export function getBookingService(): BookingService { return null as never; }\n",
        "apps/web/route.ts": "import { getBookingService } from './getter';\n"
                             "export function book() { const bookingService = getBookingService(); return bookingService.createBooking(); }\n",
    })
    r = analyze_tree(tmp_path)
    core = "ts:packages/core/BookingService.ts#BookingService.createBooking"
    assert calls(r, "ts:apps/api/controller.ts#Controller.post", core)  # through `extends Base`, renamed on import
    assert calls(r, "ts:apps/web/route.ts#book", core)  # the core class, reached through the getter's import


def test_name_matching_stays_conservative(tmp_path):
    # `user.save()` is not linked to class User by name alone, and `app.get()` never to App.get
    write(tmp_path, {
        "models.ts": "export class User {\n  save() { return 1; }\n}\nexport class App {\n  get() { return 2; }\n}\n",
        "use.ts": "export function run(user: any, app: any) { user.save(); app.get('/x'); }\n",
    })
    r = analyze_tree(tmp_path)
    assert not calls(r, "ts:use.ts#run", "ts:models.ts#User.save")
    assert not calls(r, "ts:use.ts#run", "ts:models.ts#App.get")


def test_wrapped_pages_api_export_links_to_its_handler(tmp_path):
    write(tmp_path, {
        "package.json": pkg("web"),
        "lib/responder.ts": "export function defaultResponder(fn: any, _path?: string) { return fn; }\n",
        "pages/api/book/event.ts": "import { defaultResponder } from '../../../lib/responder';\n"
                                   "async function handler(req: any) { return req.body; }\n"
                                   "export default defaultResponder(handler, '/api/book/event');\n",
    })
    r = analyze_tree(tmp_path)
    assert calls(r, "ep:ANY /api/book/event", "ts:pages/api/book/event.ts#handler", "handles")


def test_screens_reach_routes_through_http_helpers_and_trpc(tmp_path):
    write(tmp_path, {
        "package.json": pkg("web"),
        "lib/fetch.ts": "export async function post(path: string, body: unknown) { return fetch(path, { method: 'POST', body: JSON.stringify(body) }); }\n",
        "lib/trpc.ts": "export const trpc: any = {};\n",
        "pages/api/book/event.ts": "async function handler(req: any) { return req.body; }\nexport default handler;\n",
        "pages/api/trpc/viewer/[trpc].ts": "export default function handler() { return 1; }\n",
        "pages/api/trpc/bookings/[trpc].ts": "export default function handler() { return 2; }\n",
        "components/Book.tsx": "import { post } from '../lib/fetch';\nimport { trpc } from '../lib/trpc';\n"
                               "export function Book() {\n  const m = trpc.viewer.bookings.confirm.useMutation();\n"
                               "  return <button onClick={() => post('/api/book/event', {})}>{String(m)}</button>;\n}\n",
    })
    r = analyze_tree(tmp_path)
    src = "ts:components/Book.tsx#Book"
    assert calls(r, src, "ep:ANY /api/book/event", "http")
    assert calls(r, src, "ep:ANY /api/trpc/bookings/{trpc}", "http")  # the deeper router, not /trpc/viewer
    assert not calls(r, src, "ep:ANY /api/trpc/viewer/{trpc}", "http")
    assert not any(n["kind"] == "missing_endpoint" for n in r["nodes"].values())


def test_a_clean_change_with_wide_reach_still_needs_a_look():
    from keel.impact import risk

    def report(reached, screens):
        empty = {"new": [], "fixed": []}
        return {"security": {**empty, "authRemoved": []}, "performance": {**empty, "slower": [], "reached": reached},
                "reliability": {**empty, "missing": []}, "api": {"added": [], "modified": [], "removed": [], "screens": ["s"] * screens},
                "data": {"tables": {"added": [], "modified": [], "removed": []}}, "tests": {"untestedCount": 0, "code": 3}}
    assert risk(report(3, 2))["level"] == "low"
    wide = risk(report(12, 8))
    assert wide["level"] == "medium" and "reaches 20 entry points" in wide["why"][0]


def test_screens_with_generic_names_are_named_by_route(tmp_path):
    write(tmp_path, {
        "package.json": pkg("web"),
        "app/(main)/bookings/[status]/page.tsx": "export default function Page() { return <div />; }\n",
        "app/settings/page.tsx": "export default function SettingsPage() { return <div />; }\n",
    })
    r = analyze_tree(tmp_path)
    generic = r["nodes"]["ts:app/(main)/bookings/[status]/page.tsx#Page"]
    named = r["nodes"]["ts:app/settings/page.tsx#SettingsPage"]
    assert (generic["kind"], generic["name"], generic["symbol"]) == ("page", "/bookings/[status]", "Page")
    assert (named["name"], named["route"]) == ("SettingsPage", "/settings")  # a real name is kept


def test_outside_library_types_never_resolve_to_repo_mocks(tmp_path):
    write(tmp_path, {
        "package.json": pkg("web"),
        "src/mocks/ng-gallery.ts": "export class GalleryRef {\n  addImage() { return 1; }\n}\n",
        "src/about.ts": "import { type GalleryRef } from 'ng-gallery';\n"
                        "export class About {\n  public galleryRef: GalleryRef;\n  show() { this.galleryRef.addImage(); }\n}\n",
    })
    r = analyze_tree(tmp_path)
    assert not calls(r, "ts:src/about.ts#About.show", "ts:src/mocks/ng-gallery.ts#GalleryRef.addImage")


def test_root_layouts_are_not_named_like_the_home_page(tmp_path):
    write(tmp_path, {
        "package.json": pkg("mobile"),
        "app/_layout.tsx": "export default function Root() { return <div />; }\n",
        "app/index.tsx": "export default function Index() { return <div />; }\n",
    })
    r = analyze_tree(tmp_path)
    assert r["nodes"]["ts:app/_layout.tsx#Root"]["name"] == "/ layout"
    assert r["nodes"]["ts:app/index.tsx#Index"]["name"] == "/"
