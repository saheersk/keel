// TypeScript/JavaScript analyzer: components, pages, hooks, functions, calls, JSX renders, and HTTP calls.
// Uses the TypeScript compiler's parser only (no type-check): fast, and the target project needs no install.
// usage: node typescript.mjs <repo>  -> JSON on stdout
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ts = require(fs.existsSync(new URL("./typescript.cjs", import.meta.url)) ? "./typescript.cjs" : "typescript");

// sample and fixture folders hold code that never runs in the product (test fixtures, code-fix examples)
const SKIP = new Set(["node_modules", "dist", "build", ".next", ".expo", "android", "ios", "coverage", "legacy", ".git", "public", "vendor", "fixtures", "__fixtures__", "__mocks__", "testdata", "codefixes", "snippets", "samples"]);
const EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const HTTP_VERBS = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", del: "DELETE", delete: "DELETE", upload: "POST" };
const STATIC_FILE = /\.(mp3|wav|ogg|png|jpe?g|gif|svg|ico|webp|avif|css|woff2?|ttf|otf|mp4|webm|pdf|txt)(\?|$)/i;
const HTTP_CLIENTS = new Set(["api", "http", "client", "axios", "apiClient", "request"]);
const TRPC_CALLS = new Set(["useQuery", "useMutation", "useSuspenseQuery", "useInfiniteQuery", "useSuspenseInfiniteQuery", "query", "mutate", "mutateAsync", "fetch", "prefetch", "ensureData", "invalidate"]);

import { frameworks } from "./frameworks.mjs";
// Parsed files, kept between runs in `--serve` mode (keel watch): a run after an edit re-reads only the changed files.
const SOURCES = new Map();
function parseFile(file) {
  const st = fs.statSync(file), key = st.mtimeMs + ":" + st.size, hit = SOURCES.get(file);
  if (hit && hit.key === key) return hit.sf;
  const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  SOURCES.set(file, { key, sf });
  return sf;
}

function run({ files: tracked, config = {} }, repoArg) {
const allowed = tracked && new Set(tracked), visited = new Set(), skippedFiles = [];
// Hand-written files can be large (an 8,000-line service is real), so the limit is high;
// big files that look generated or minified (very long lines) are still skipped.
const MAX_FILE_BYTES = config.limits?.maxFileBytes ?? 1_500_000;
const LOOK_AT = 300_000;
const ALWAYS_READ = new Set(config.limits?.alwaysRead || []);
function looksMinified(p) {
  const text = fs.readFileSync(p, "utf8");
  const lines = text.split("\n");
  return text.length / lines.length > 300 || lines.some((l) => l.length > 20_000);
}

const repo = path.resolve(repoArg);
const files = [], prismaFiles = [];
(function walk(d) {
  const real = fs.realpathSync(d);
  if (visited.has(real)) return;
  if (allowed && path.relative(repo,real).startsWith("..")) return;
  visited.add(real);
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory() || (!allowed && e.isSymbolicLink() && fs.existsSync(p) && fs.statSync(p).isDirectory())) walk(p);
    else if (e.isFile() && p.endsWith(".prisma")) {
      const file = path.relative(repo, p);
      if (!allowed || allowed.has(file)) prismaFiles.push(p);
    }
    else if(e.isFile() && /\.(go|java|rs|rb|php|cs|vue|svelte)$/.test(p)){
      const file=path.relative(repo,p);
      if(!allowed||allowed.has(file))skippedFiles.push({file,reason:"unsupported language"});
    }
    else if (e.isFile() && EXT.includes(path.extname(p))) {
      const file = path.relative(repo,p);
      if (ALWAYS_READ.has(file.split(path.sep).join("/")) && (!allowed || allowed.has(file))) { files.push(p); continue; }
      if (allowed && !path.relative(repo,real).startsWith("..") && !allowed.has(file)) continue;
      const reason = /\.(d|min)\.[jt]sx?$/.test(e.name) ? "generated" :
        /^(eslint|tailwind|vite|jest|webpack|vitest|postcss)\.config\.[mc]?[jt]s$/.test(e.name) ? "tool config" :
        fs.statSync(p).size > MAX_FILE_BYTES ? "size limit" :
        fs.statSync(p).size > LOOK_AT && looksMinified(p) ? "generated" : null;
      if (reason) skippedFiles.push({file, reason});
      else files.push(p);
    }
  }
})(repo);

const rel = (p) => path.relative(repo, p).split(path.sep).join("/");
// which app a file belongs to: the nearest folder with a package.json
const appDirs = new Map();
const appOf = (file) => {
  const d = path.dirname(file);
  if (appDirs.has(d)) return appDirs.get(d);
  const app = !d.startsWith(repo) || d === repo ? "" : fs.existsSync(path.join(d, "package.json")) ? rel(d) : appOf(d);
  appDirs.set(d, app);
  return app;
};

// a call into a skipped file stops there: show that step on the map instead of ending the flow silently
const skippedAbs = new Map(skippedFiles.map((x) => [path.join(repo, x.file), x.reason]));
const skippedNodes = new Map();
function skippedImport(fromFile, spec) {
  if (!spec) return null;
  const hit = importBases(fromFile, spec).flatMap((base) => [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, "index" + e))]).find((c) => skippedAbs.has(c));
  if (!hit) return null;
  const file = rel(hit), id = "skipped:" + file;
  if (!skippedNodes.has(id)) {
    const reason = skippedAbs.get(hit);
    const node = { id, name: `${path.basename(file)} (not read: ${reason})`, kind: "function", lang: "ts", file, line: 1, group: file.split("/")[0], skipped: reason,
      doc: reason === "size limit"
        ? `keel did not read this file (over the size limit), so the flow stops here. Raise limits.maxFileBytes in keel.json to follow it.`
        : `keel did not read this file (it looks ${reason === "generated" ? "generated or minified" : reason}), so the flow stops here. Add it to limits.alwaysRead in keel.json to read it anyway.` };
    skippedNodes.set(id, node);
    nodes.push(node);
  }
  return id;
}
// tsconfig.json compilerOptions.baseUrl and paths (following "extends"), for imports like 'src/app/x' or '@core/x'
const tsconfigs = new Map();
function readJsonc(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|(^|[^:"'])\/\/.*$/gm, "$1").replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(raw);
  } catch { return null; }
}
function compilerOptions(file, depth = 0) {
  const json = depth < 5 && readJsonc(file);
  if (!json) return {};
  let parent = {};
  if (typeof json.extends === "string" && json.extends.startsWith(".")) {
    const ext = path.resolve(path.dirname(file), json.extends);
    parent = compilerOptions(ext.endsWith(".json") ? ext : ext + ".json", depth + 1);
  }
  const own = json.compilerOptions || {};
  const dir = path.dirname(file);
  return {
    baseUrl: own.baseUrl !== undefined ? path.resolve(dir, own.baseUrl) : parent.baseUrl,
    paths: own.paths ? { base: own.baseUrl !== undefined ? path.resolve(dir, own.baseUrl) : dir, map: own.paths } : parent.paths,
  };
}
function tsconfigFor(fromFile) {
  const d = path.dirname(fromFile);
  if (tsconfigs.has(d)) return tsconfigs.get(d);
  const f = path.join(d, "tsconfig.json");
  const o = !d.startsWith(repo) ? {} : fs.existsSync(f) ? compilerOptions(f) : d === repo ? {} : tsconfigFor(d);
  tsconfigs.set(d, o);
  return o;
}
// monorepo packages: each package.json "name" -> its folder, for imports like '@acme/features/bookings/x'
let workspacePkgs = null;
function packageTargets(spec) {
  if (!workspacePkgs) {
    workspacePkgs = new Map();
    for (const dir of new Set(files.map((f) => appOf(f)).filter(Boolean))) {
      const json = readJsonc(path.join(repo, dir, "package.json"));
      if (json && typeof json.name === "string" && !workspacePkgs.has(json.name)) workspacePkgs.set(json.name, { dir: path.join(repo, dir), json });
    }
  }
  let name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
  const pkg = workspacePkgs.get(name);
  if (!pkg) return [];
  const sub = spec.slice(name.length).replace(/^\//, "");
  const out = [];
  // "exports": { ".": "./src/index.ts", "./*": "./src/*.ts" } or { "./x": { "import": "./x.js" } }
  const pick = (t) => typeof t === "string" ? t : t && typeof t === "object" ? pick(t.source ?? t.import ?? t.default ?? t.require ?? t.types) : null;
  const exp = pkg.json.exports;
  if (exp && typeof exp === "object" && !Array.isArray(exp)) {
    const want = sub ? "./" + sub : ".";
    for (const [key, target] of Object.entries(exp)) {
      const t = pick(target);
      if (!t) continue;
      const star = key.indexOf("*");
      if (star < 0 ? key === want : want.startsWith(key.slice(0, star)) && want.endsWith(key.slice(star + 1)))
      {
        const built = path.resolve(pkg.dir, star < 0 ? t : t.replace("*", want.slice(star, want.length - (key.length - star - 1)))).replace(/\.d\.ts$|\.[mc]?js$/, "");
        // a package published from dist/ is read from its sources: dist/x -> src/x, then x
        out.push(built, ...(built.includes(path.sep + "dist" + path.sep) ? [built.replace(path.sep + "dist" + path.sep, path.sep + "src" + path.sep), built.replace(path.sep + "dist" + path.sep, path.sep)] : []));
      }
    }
  } else if (typeof exp === "string" && !sub) out.push(path.resolve(pkg.dir, exp).replace(/\.[mc]?js$/, ""));
  if (sub) out.push(path.join(pkg.dir, sub), path.join(pkg.dir, "src", sub));
  else for (const f of [pkg.json.source, pkg.json.module, pkg.json.main, pkg.json.types].filter((x) => typeof x === "string"))
    out.push(path.resolve(pkg.dir, f).replace(/\.d\.ts$|\.[mc]?js$/, ""));
  if (!sub) out.push(path.join(pkg.dir, "index"), path.join(pkg.dir, "src", "index"));
  return out;
}
function importBases(fromFile, spec) {
  if (spec.startsWith(".")) return [path.resolve(path.dirname(fromFile), spec)];
  const out = [];
  const o = tsconfigFor(fromFile);
  for (const [pattern, targets] of Object.entries(o.paths?.map || {})) {
    const star = pattern.indexOf("*");
    const hit = star < 0 ? (spec === pattern ? "" : null) : spec.startsWith(pattern.slice(0, star)) && spec.endsWith(pattern.slice(star + 1)) ? spec.slice(star, spec.length - (pattern.length - star - 1)) : null;
    if (hit !== null) for (const t of targets) out.push(path.resolve(o.paths.base, t.replace("*", hit)));
  }
  if (o.baseUrl) out.push(path.resolve(o.baseUrl, spec));
  if (spec.startsWith("@/") || spec.startsWith("~/")) out.push(path.join(repo, appOf(fromFile), "src", spec.slice(2)));
  out.push(...packageTargets(spec));
  return out;
}
function resolveImport(fromFile, spec) {
  for (const base of importBases(fromFile, spec))
    for (const c of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => path.join(base, "index" + e))]) {
      if (fileDecls.has(c)) return c;
    }
  return null;
}

const MAX_CODE_LINES = 90;
function codeOf(node, sf) {
  const lines = node.getText(sf).split("\n");
  return lines.length > MAX_CODE_LINES ? [...lines.slice(0, MAX_CODE_LINES), `  // … ${lines.length - MAX_CODE_LINES} more lines`].join("\n") : lines.join("\n");
}
function docOf(node, sf) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
  const txt = ranges.map((r) => sf.text.slice(r.pos, r.end)
    .replace(/^\/\*\*?|\*\/$/g, "").replace(/^\s*\*\s?/gm, "").replace(/^\/\/\s?/gm, "").trim()).filter(Boolean).join(" ");
  return txt || null;
}
const hash = (s) => crypto.createHash("sha1").update(s.replace(/\s+/g, " ")).digest("hex").slice(0, 12);

// `base` or `this.host`: the key a string constant or class field is stored under
const constKey = (e) => ts.isIdentifier(e) ? e.text
  : ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword ? "this." + e.name.text : null;

// a URL argument -> "/w/{}/projects": literals, templates, `a + b`, local string constants (`const base = `/r/${t}``)
// and class fields (`private readonly host = this.hostServer + '/api/Products'`, used as `${this.host}/${id}`)
function pathOfArg(arg, consts, depth = 0) {
  if (!arg || depth > 6) return null;
  if (ts.isParenthesizedExpression(arg)) return pathOfArg(arg.expression, consts, depth + 1);
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  const key = constKey(arg);
  if (key) return consts.has(key) ? pathOfArg(consts.get(key), consts, depth + 1) : null;
  if (ts.isTemplateExpression(arg)) {
    let s = arg.head.text;
    for (const span of arg.templateSpans) {
      const k = constKey(span.expression);
      const inner = k && consts.has(k) && s === "" ? pathOfArg(consts.get(k), consts, depth + 1) : null;
      s += (inner ?? "{}") + span.literal.text;
    }
    return s;
  }
  if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = pathOfArg(arg.left, consts, depth + 1);
    const r = pathOfArg(arg.right, consts, depth + 1);
    return (l ?? "{}") + (r ?? "{}");
  }
  return null;
}

const stringish = (e) => ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isTemplateExpression(e) ||
  (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken && (stringish(e.left) || stringish(e.right)));

// string-ish `const x = ...` declarations inside a node (and at file level)
function stringConsts(root, into = new Map()) {
  (function walk(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && stringish(n.initializer))
      into.set(n.name.text, n.initializer);
    ts.forEachChild(n, walk);
  })(root);
  return into;
}

// the fields of the class a method sits in, as `this.name` -> initializer (any expression: a base URL may come from config)
function classFields(node, into) {
  let c = node.parent;
  while (c && !ts.isClassLike(c)) c = c.parent;
  if (c) for (const m of c.members)
    if (ts.isPropertyDeclaration(m) && m.initializer && ts.isIdentifier(m.name)) into.set("this." + m.name.text, m.initializer);
  return into;
}

const nodes = [];
const edges = [];
const fileDecls = new Map(); // file -> Map(name -> id)
// the URL a file-based screen answers on: app/(group)/bookings/[status]/page.tsx -> /bookings/[status]
const GENERIC_PAGE = /^(page|server_?page|client_?page|index|index_?page|default|default_?page|component|screen|route|root|main|wrapper|view)$/i;
function routeOf(r) {
  const m = r.match(/(?:^|\/)(pages|app|routes|screens|views)\/(.+)$/);
  if (!m) return null;
  const all = m[2].replace(/\.[^./]+$/, "").split("/");
  const layout = /^(_layout|layout|__root|_root|root)$/.test(all.at(-1));
  const parts = all.filter((x) => !/^\(.*\)$/.test(x) && !x.startsWith("@") && !x.startsWith("_"));
  if (/^(page|index|layout|route|default|root)$/.test(parts.at(-1) ?? "")) parts.pop();
  return "/" + parts.join("/") + (layout ? " layout" : "");
}
// classes by name, and what functions say they return: `const s = getService(); s.create()` -> Service.create
const classes = new Map(); // name -> [{file, name, parent, fields: Map(field -> class name)}]
const returns = new Map(); // function id -> {name: class name, file: where the function is}
const renamed = new Map(); // file -> Map(local name -> imported name), for `import { A as B }` then `extends B`
const typeName = (t) => {
  if (!t) return null;
  if (ts.isTypeReferenceNode(t)) {
    const n = t.typeName.getText();
    return n === "Promise" && t.typeArguments?.length ? typeName(t.typeArguments[0]) : /^[A-Z]\w*$/.test(n) ? n : null;
  }
  return null;
};
const newName = (e) => e && ts.isNewExpression(e) && ts.isIdentifier(e.expression) ? e.expression.text : null;
const parsed = [];
const parseErrors = [];

// pass 1: declarations
for (const file of files) {
  const sf = parseFile(file);
  const r = rel(file);
  for(const diag of sf.parseDiagnostics) parseErrors.push({file:r,line:sf.getLineAndCharacterOfPosition(diag.start).line+1,message:ts.flattenDiagnosticMessageText(diag.messageText," ")});
  const app = appOf(file);
  const decls = new Map();
  const tops = [];
  const aliases = new Map();
  for (const st of sf.statements)
    if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings))
      for (const el of st.importClause.namedBindings.elements) if (el.propertyName) aliases.set(el.name.text, el.propertyName.text);
  renamed.set(file, aliases);
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const endOf = (n) => sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1;
  const isPageFile = !/(^|\/)pages\/api\/|(^|\/)app\/api\//.test(r) && /(^|\/)(pages|app|routes|screens|views)\//.test(r);
  let defaultName = null;

  const addDecl = (name, node, body, exported) => {
    const id = `ts:${r}#${name}`;
    const fn = ts.isFunctionLike(body) ? body : null;
    const ret = fn && typeName(fn.type);
    if (ret) returns.set(id, { name: ret, file });
    const usesJsx = (function has(n) { return ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n) || ts.forEachChild(n, has); })(body);
    let kind = "function";
    if (/^use[A-Z]/.test(name)) kind = "hook";
    else if (/^[A-Z]/.test(name) && usesJsx) kind = isPageFile && exported && !ts.isObjectLiteralExpression(body) ? "page" : "component";
    decls.set(name, id);
    tops.push({ id, name, node: body, kind });
    nodes.push({ id, name, kind, lang: "ts", file: r, line: lineOf(node), endLine: endOf(node), group: app || r.split("/")[0], app, hash: hash(node.getText(sf)), exported, doc: docOf(node, sf), code: codeOf(node, sf) });
  };

  for (const st of sf.statements) {
    const exported = !!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = !!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(st) && st.body) {
      const name = st.name?.text ?? (isDefault ? path.basename(file).replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_]/g, "_") : null);
      if (name) { addDecl(name, st, st, exported); if (isDefault) defaultName = name; }
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        let init = d.initializer;
        while (ts.isCallExpression(init) && init.arguments.length && (ts.isArrowFunction(init.arguments[0]) || ts.isFunctionExpression(init.arguments[0]))) init = init.arguments[0]; // memo(() => ..), forwardRef(..)
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) addDecl(d.name.text, st, init, exported);
        else if (ts.isObjectLiteralExpression(init) || ts.isCallExpression(init)) {
          // `export const api = { get: ... }` or `const x = createSomething(...)`: keep as a module-level node so its calls count
          addDecl(d.name.text, st, init, exported);
        }
      }
    } else if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression)) defaultName = st.expression.text;
    else if (ts.isClassDeclaration(st) && st.name) {
      const name = st.name.text;
      if (/@Component\s*\(/.test(st.getText(sf))) {
        addDecl(name, st, st, exported);
        nodes.at(-1).kind = "component";
        tops.pop();
      }
      const info = { file, name, parent: st.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText(sf) ?? null, fields: new Map() };
      for (const m of st.members) {
        if (m.name && (m.body || (m.initializer && ts.isArrowFunction(m.initializer))))
          addDecl(name+"."+m.name.getText(sf), m, m, exported);
        if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name)) { const c = typeName(m.type) ?? newName(m.initializer); if (c) info.fields.set(m.name.text, c); }
        if (ts.isConstructorDeclaration(m)) for (const prm of m.parameters)
          if (prm.modifiers?.length && ts.isIdentifier(prm.name) && typeName(prm.type)) info.fields.set(prm.name.text, typeName(prm.type));
      }
      if (!classes.has(name)) classes.set(name, []);
      classes.get(name).push(info);
    }
  }
  if (defaultName) decls.set("default", decls.get(defaultName));
  // expo-router / file-based pages: the default export of a page file is the screen
  if (defaultName && isPageFile) {
    const n = nodes.find((x) => x.id === decls.get(defaultName));
    if (n && (n.kind === "component" || n.kind === "function")) n.kind = "page";
  }
  // a screen called Page, ServerPage or index says nothing: name it by its route (/bookings/[status])
  const route = isPageFile && routeOf(r);
  if (route) for (const t of tops) {
    const n = nodes.find((x) => x.id === t.id);
    if (n?.kind !== "page") continue;
    n.route = route;
    if (GENERIC_PAGE.test(n.name)) { n.symbol = n.name; n.name = route; }
  }
  fileDecls.set(file, decls);
  parsed.push({ file, sf, r, tops, decls });
}

// what a file exports, following `export * from` and `export { a as b } from` (barrel index files)
const exportCache = new Map();
const modules = new Map(parsed.map(p=>[p.file,p]));
function exportsOf(file, seen = new Set()) {
  if (exportCache.has(file)) return exportCache.get(file);
  if (seen.has(file)) return new Map();
  seen.add(file);
  const out = new Map(fileDecls.get(file) ?? []);
  const p = modules.get(file);
  for (const st of p?.sf.statements ?? []) {
    if (!ts.isExportDeclaration(st)) continue;
    const from = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? resolveImport(file, st.moduleSpecifier.text) : null;
    const src = from ? exportsOf(from, seen) : fileDecls.get(file);
    if (!src) continue;
    if (!st.exportClause) for (const [k, v] of src) { if (k !== "default" && !out.has(k)) out.set(k, v); }
    else if (ts.isNamedExports(st.exportClause))
      for (const el of st.exportClause.elements) { const v = src.get((el.propertyName ?? el.name).text); if (v) out.set(el.name.text, v); }
  }
  exportCache.set(file, out);
  return out;
}

// which files each file imports (type imports too), to tell apart two classes with the same name
const fileImports = new Map();
for (const p of parsed) {
  const set = new Set();
  for (const st of p.sf.statements)
    if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) { const f = resolveImport(p.file, st.moduleSpecifier.text); if (f) set.add(f); }
  fileImports.set(p.file, set);
}
// the class `name` as seen from `fromFile`: the only one, or the one its imports reach first (within a few hops)
// names a file imports from outside the repo (npm packages): `GalleryRef` from 'ng-gallery' is never a class of ours,
// even when a mock of it with the same name sits in the repo
const outsideNames = new Map();
function importedFromOutside(file, name) {
  if (!outsideNames.has(file)) {
    const set = new Set();
    for (const st of modules.get(file)?.sf.statements ?? []) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || resolveImport(file, st.moduleSpecifier.text)) continue;
      const clause = st.importClause, nb = clause?.namedBindings;
      if (clause?.name) set.add(clause.name.text);
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) set.add(el.name.text);
    }
    outsideNames.set(file, set);
  }
  return outsideNames.get(file).has(name);
}
const MOCK = /(^|\/)(mocks?|__mocks__|stubs?|fakes?)\/|\.(mock|stub|fake)\.[jt]sx?$/;
function classFor(name, fromFile, not = null) {
  if (!name || importedFromOutside(fromFile, name)) return null;
  const mockCaller = MOCK.test(rel(fromFile));
  const all = classes.get(name)?.filter((c) => c !== not && (mockCaller || !MOCK.test(rel(c.file))));
  if (!all?.length) return null;
  if (all.length === 1) return all[0];
  let level = new Set([fromFile]);
  const seen = new Set(level);
  for (let hop = 0; hop < 4 && level.size; hop++) {
    const hits = all.filter((c) => level.has(c.file));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
    const next = new Set();
    for (const f of level) for (const g of fileImports.get(f) ?? []) if (!seen.has(g)) { seen.add(g); next.add(g); }
    level = next;
  }
  return null;
}

// pass 2: imports, calls, renders, http
const httpCalls = [];
const referenced = new Set();
for (const { file, sf, r, tops, decls } of parsed) {
  const imports = new Map(); // local -> id | {file}
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const target = resolveImport(file, st.moduleSpecifier.text);
    if (!target) {
      const skip = skippedImport(file, st.moduleSpecifier.text), clause = st.importClause;
      if (skip && clause) {
        if (clause.name) imports.set(clause.name.text, skip);
        const nb = clause.namedBindings;
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) imports.set(el.name.text, skip);
        if (nb && ts.isNamespaceImport(nb)) imports.set(nb.name.text, skip);
      }
      continue;
    }
    const tdecls = exportsOf(target);
    const clause = st.importClause;
    if (!clause || !tdecls) continue;
    if (clause.name) imports.set(clause.name.text, tdecls.get("default"));
    const nb = clause.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) imports.set(el.name.text, tdecls.get((el.propertyName ?? el.name).text));
    if (nb && ts.isNamespaceImport(nb)) imports.set(nb.name.text, { ns: tdecls });
  }
  (function dynamicImports(n) {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      let init = n.initializer;
      while (ts.isAwaitExpression(init) || ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isCallExpression(init) && init.expression.kind === ts.SyntaxKind.ImportKeyword && init.arguments[0] && ts.isStringLiteral(init.arguments[0])) {
        const target = resolveImport(file, init.arguments[0].text);
        const tdecls = target && exportsOf(target);
        if (tdecls && ts.isObjectBindingPattern(n.name))
          for (const el of n.name.elements) {
            const from = el.propertyName ?? el.name;
            if (ts.isIdentifier(from) && ts.isIdentifier(el.name) && !imports.has(el.name.text) && tdecls.get(from.text)) imports.set(el.name.text, tdecls.get(from.text));
          }
        else if (tdecls && ts.isIdentifier(n.name) && !imports.has(n.name.text)) imports.set(n.name.text, { ns: tdecls });
      }
    }
    ts.forEachChild(n, dynamicImports);
  })(sf);
  const resolve = (name) => decls.get(name) ?? (typeof imports.get(name) === "string" ? imports.get(name) : null);
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const topNodes = new Set(tops.map((t) => t.node));
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) || ts.isFunctionDeclaration(st) || topNodes.has(st)) continue;
    (function refs(n) {
      if (topNodes.has(n)) return;
      if (ts.isIdentifier(n)) { const r = resolve(n.text); if (r) referenced.add(r); }
      ts.forEachChild(n, refs);
    })(st);
  }
  const fileConsts = new Map();
  for (const st of sf.statements) if (ts.isVariableStatement(st)) stringConsts(st, fileConsts);
  const methodOf = (cls, m, depth = 0) => {
    if (!cls || depth > 5) return null;
    const id = fileDecls.get(cls.file)?.get(cls.name + "." + m);
    const parent = cls.parent && (renamed.get(cls.file)?.get(cls.parent) ?? cls.parent);
    return id ?? (parent ? methodOf(classFor(parent, cls.file, cls), m, depth + 1) : null);
  };
  // `regularBookingService` or `this.bookingService` -> the one class named RegularBookingService / BookingService
  const byVarName = (v) => {
    if (!/(Service|Repository|Client|Manager|Controller|Provider|Gateway|Adapter|Handler|Store|Processor)$/.test(v)) return null;
    return classFor(v[0].toUpperCase() + v.slice(1), file);
  };
  for (const t of tops) {
    const consts = stringConsts(t.node, classFields(t.node, new Map(fileConsts)));
    const own = t.name.includes(".") ? classFor(t.name.split(".")[0], file) : null;
    const locals = new Map(); // variable -> its class
    (function bind(n) {
      if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name)) {
        let init = n.initializer;
        while (init && (ts.isAwaitExpression(init) || ts.isParenthesizedExpression(init) || ts.isAsExpression(init))) init = init.expression;
        const called = init && ts.isCallExpression(init) ? init : null;
        const named = typeName(n.type) ?? newName(init) ?? (called && typeName(called.typeArguments?.[0]));
        const ret = !named && called && ts.isIdentifier(called.expression) ? returns.get(resolve(called.expression.text)) : null;
        const c = named ? classFor(named, file) : ret ? classFor(ret.name, ret.file) : null;
        if (c) locals.set(n.name.text, c);
      }
      ts.forEachChild(n, bind);
    })(t.node);
    const receiver = (obj) => {
      if (obj.kind === ts.SyntaxKind.ThisKeyword) return own;
      if (ts.isIdentifier(obj)) return locals.has(obj.text) ? locals.get(obj.text) : imports.has(obj.text) || decls.has(obj.text) ? null : byVarName(obj.text);
      if (ts.isPropertyAccessExpression(obj) && obj.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const f = obj.name.text, typed = own?.fields.get(f);
        return typed ? classFor(typed, own.file) : byVarName(f);
      }
      if (ts.isNewExpression(obj) && ts.isIdentifier(obj.expression)) return classFor(obj.expression.text, file);
      return null;
    };
    const seen = new Set();
    let at = null; // line of the node being visited
    const link = (target, kind) => {
      if (!target || target === t.id) return;
      const k = target + kind;
      if (seen.has(k)) return;
      seen.add(k);
      edges.push({ source: t.id, target, kind, line: at });
    };
    (function visit(n) {
      if (ts.isCallExpression(n) || ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n) || ts.isIdentifier(n)) at = lineOf(n);
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        if (ts.isIdentifier(callee)) {
          link(resolve(callee.text), "calls");
          // an imported HTTP helper: post("/api/book/event", data), get(`/api/users/${id}`)
          if (HTTP_VERBS[callee.text] && imports.has(callee.text)) {
            const p = pathOfArg(n.arguments[0], consts);
            if (p && p.startsWith("/") && !STATIC_FILE.test(p)) httpCalls.push({ source: t.id, method: HTTP_VERBS[callee.text], path: p, line: lineOf(n) });
          }
          if (callee.text === "fetch" || callee.text === "api") {
            const p = pathOfArg(n.arguments[0], consts);
            if (p && p.startsWith("/") && !STATIC_FILE.test(p)) httpCalls.push({ source: t.id, method: n.arguments[1]?.getText().match(/method\s*:\s*['"]([A-Z]+)/)?.[1] || "GET", path: p, line: lineOf(n) });
          }
        } else if (ts.isPropertyAccessExpression(callee)) {
          const obj = callee.expression;
          const prop = callee.name.text;
          if (["bind", "call", "apply"].includes(prop) && ts.isIdentifier(obj)) link(resolve(obj.text), "calls");
          // tRPC client: trpc.viewer.bookings.confirm.useMutation(), api.post.list.useQuery(), client.user.get.query()
          if (TRPC_CALLS.has(prop)) {
            const chain = [];
            let e = obj;
            while (ts.isPropertyAccessExpression(e)) { chain.unshift(e.name.text); e = e.expression; }
            if (ts.isIdentifier(e) && /^(trpc|api|trpcClient|client)$/.test(e.text) && chain.length >= 2 && (e.text !== "api" && e.text !== "client" || /^use/.test(prop) || prop === "mutate" || prop === "query"))
              httpCalls.push({ source: t.id, method: "ANY", path: "/trpc/" + chain.join("."), trpc: chain, line: lineOf(n) });
          }
          else { const cls = receiver(obj); if (cls) link(methodOf(cls, prop), "calls"); }
          if (ts.isIdentifier(obj)) {
            const imp = imports.get(obj.text);
            if (imp && typeof imp === "object" && imp.ns) link(imp.ns.get(prop), "calls");
            else if (typeof imp === "string" && imp.startsWith("skipped:")) link(imp, "calls");
            if (HTTP_CLIENTS.has(obj.text) && HTTP_VERBS[prop]) {
              link(resolve(obj.text), "calls");
              const p = pathOfArg(n.arguments[0], consts);
              // request.get("Authorization") reads a header; fetch("/ring.mp3") loads a file: neither is an API call
              if (p && !(prop === "get" && !p.includes("/")) && !STATIC_FILE.test(p)) httpCalls.push({ source: t.id, method: HTTP_VERBS[prop], path: p, line: lineOf(n) });
            }
          }
        }
      } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName;
        if (ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text)) link(resolve(tag.text), "renders");
      } else if (ts.isIdentifier(n) && resolve(n.text) && resolve(n.text) !== t.id) {
        referenced.add(resolve(n.text));
      }
      if (ts.isIdentifier(n) && n.parent && (ts.isJsxExpression(n.parent) || ts.isPropertyAssignment(n.parent) || ts.isShorthandPropertyAssignment(n.parent) || ts.isArrayLiteralExpression(n.parent))) {
        // functions passed as values: queryFn: fetchX, element={<X/>}, onClick={save}
        const target = resolve(n.text);
        if (target) link(target, "calls");
      }
      ts.forEachChild(n, visit);
    })(t.node);
  }
}

for (const n of nodes) n.referenced = referenced.has(n.id);
const {tests,servers,proxies,ports} = frameworks({ts, parsed, nodes, edges, httpCalls, resolveImport, config, hash, codeOf, pathOfArg, HTTP_VERBS, repo, exportsOf, skippedImport, prismaFiles});
return { nodes, edges, httpCalls, tests, servers, proxies, ports, skippedFiles, parseErrors };
}

if (process.argv[2] === "--serve") {
  // one request per line on stdin: {"repo", "files", "config"}; one JSON answer per line on stdout
  const rl = (await import("node:readline")).createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let out;
    try {
      const req = JSON.parse(line);
      for (const f of SOURCES.keys()) if (!fs.existsSync(f)) SOURCES.delete(f);
      out = run(req, req.repo);
    } catch (e) {
      out = { error: String(e && e.stack || e) };
    }
    process.stdout.write(JSON.stringify(out) + "\n");
  }
} else {
  process.stdout.write(JSON.stringify(run(JSON.parse(fs.readFileSync(0, "utf8") || "{}"), process.argv[2])));
}
