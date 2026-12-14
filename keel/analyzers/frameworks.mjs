// Resolve framework conventions on the existing TS syntax trees. Never import target modules.
import path from "node:path";
import fs from "node:fs";
import { taint } from "./taint.mjs";

export function frameworks({
  ts,
  parsed,
  nodes,
  edges,
  httpCalls,
  resolveImport,
  config,
  hash,
  codeOf,
  pathOfArg,
  HTTP_VERBS,
  repo,
  exportsOf,
  skippedImport,
  prismaFiles = [],
}) {
  const byFile = new Map(parsed.map((p) => [p.file, p])),
    byId = new Map(nodes.map((n) => [n.id, n]));
  const tests = [],
    classes = new Map(),
    selectors = new Map(),
    mounts = [],
    proxies = [],
    routes = [],
    autoRoutes = [],
    pages = [],
    lazy = new Map();
  const line = (n) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
  // test files may build their own express() apps: those routes are not the product's endpoints
  const isTestFile = (r) => /(^|\/)(tests?|__tests__|spec|e2e)\//.test(r) || /\.(test|spec)\.[mc]?[jt]sx?$/.test(r);
  const text = (n) => n?.getText() || "";
  const join = (...s) => "/" + s.join("/").split("/").filter(Boolean).join("/");
  function walk(n, fn) {
    fn(n);
    ts.forEachChild(n, (c) => {
      walk(c, fn);
    });
  }
  // http.baseUrlVars: a list of names, or {name: "/path prefix"}
  const baseVars = Array.isArray(config.http?.baseUrlVars)
    ? Object.fromEntries(config.http.baseUrlVars.map((v) => [v, ""]))
    : config.http?.baseUrlVars || {};
  // string values in environment files (environment.ts, environment.prod.ts): apiDomain -> 'https://x/api'
  const envValues = new Map();
  for (const p of parsed)
    if (/(^|\/)environment[\w.-]*\.[jt]s$/.test(p.r))
      walk(p.sf, (n) => {
        if (ts.isPropertyAssignment(n) && n.initializer && ts.isStringLiteral(n.initializer) && !envValues.has(text(n.name)))
          envValues.set(text(n.name), n.initializer.text);
      });
  function basePath(base) {
    const v = envValues.get(base.split(".").at(-1));
    if (!v) return "";
    if (v.startsWith("/")) return v.replace(/\/$/, "");
    try {
      return new URL(v).pathname.replace(/\/$/, "");
    } catch {
      return "";
    }
  }
  function add(id, name, kind, p, n, extra = {}) {
    if (!byId.has(id)) {
      const item = {
        id,
        name,
        kind,
        lang: "ts",
        group: p.r.split("/")[0],
        file: p.r,
        line: line(n),
        hash: hash(text(n)),
        ...extra,
      };
      byId.set(id, item);
      nodes.push(item);
    }
    return id;
  }
  function link(source, target, kind, n) {
    if (source && target && source !== target) edges.push({ source, target, kind, line: line(n) });
  }
  const source = (p, s) => byFile.get(s && resolveImport(p.file, s));
  const key = (p, name) => p.r + "#" + name;
  // the Router a module builds: `const router = express.Router()` (the routes inside a factory hang off this name)
  const routerVar = (p) => p.sf.text.match(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:express\s*\.\s*)?Router\s*\(/)?.[1] || "router";
  // proxy middleware: http-proxy-middleware, express-http-proxy, or a local wrapper around one; more names in keel.json → gateway.proxyCalls
  const PROXY_PKG = /['"](http-proxy-middleware|express-http-proxy|http-proxy|@fastify\/http-proxy)['"]/;
  function isProxyCall(p, callee) {
    if (config.gateway?.proxyCalls?.includes(callee) || config.gateway?.proxyCalls?.includes(callee.split(".").at(-1))) return true;
    if (/^(createProxyMiddleware|createProxyServer|proxy|httpProxy|legacyCreateProxyMiddleware)$/.test(callee) && PROXY_PKG.test(p.sf.text)) return true;
    const other = p.refs.get(callee)?.[0];
    if (/proxy/i.test(callee) && (PROXY_PKG.test(p.sf.text) || (other && PROXY_PKG.test(other.sf.text)))) return true;
    return false;
  }
  // where a proxy sends requests: a literal URL, or the config / env name that holds it
  function proxyTarget(p, call) {
    let a = call.arguments[0];
    if (a && ts.isObjectLiteralExpression(a)) a = a.properties.find((x) => text(x.name) === "target")?.initializer;
    if (!a) return "";
    if (ts.isIdentifier(a) && p.consts.get(a.text)) a = p.consts.get(a.text);
    return text(a).replace(/\s+/g, " ").slice(0, 120);
  }
  function unit(p, name, n, kind = "function") {
    const id = add("ts:" + key(p, name), name, kind, p, n, {
      code: codeOf(n, p.sf),
      endLine: p.sf.getLineAndCharacterOfPosition(n.end).line + 1,
    });
    p.decls.set(name, id);
    p.tops.push({ name, id, node: n });
    return id;
  }
  for (const p of parsed) {
    p.refs = new Map();
    p.alias = new Map();
    p.fields = new Map();
    p.models = new Map();
    p.queues = new Map();
    p.guards = [];
    p.objects = new Map(); // top-level `const X = { ... }` object literals, for X.KEY lookups
    p.consts = new Map(); // top-level `const x = <expression>` (strings and aliases like environment.apiDomain)
    p.skipRefs = new Map(); // names imported from a file keel skipped (too big): calls stop at a marked step
    const bind = (name, s, member = "default") => {
      const other = source(p, s);
      if (other) p.refs.set(name, [other, member]);
      else if (s && skippedImport) {
        const id = skippedImport(p.file, s);
        if (id) p.skipRefs.set(name, id);
      }
    };
    for (const st of p.sf.statements) {
      if (ts.isImportDeclaration(st)) {
        const c = st.importClause,
          s = st.moduleSpecifier.text;
        if (c?.name) bind(c.name.text, s);
        for (const el of c?.namedBindings?.elements || []) bind(el.name.text, s, (el.propertyName || el.name).text);
      }
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) {
          const v = d.initializer;
          if (!v) continue;
          if (ts.isCallExpression(v) && text(v.expression) === "require") {
            if (d.name.elements)
              for (const el of d.name.elements) bind(el.name.text, v.arguments[0]?.text, (el.propertyName || el.name).text);
            else bind(d.name.text, v.arguments[0]?.text);
          }
          if (/^new (?:\w+\.)?Queue\(/.test(text(v))) p.queues.set(d.name.text, v.arguments[0]?.text);
          if (ts.isIdentifier(d.name)) {
            if (ts.isObjectLiteralExpression(v)) p.objects.set(d.name.text, v);
            else if (!ts.isCallExpression(v) || text(v.expression) !== "require") p.consts.set(d.name.text, v);
          }
          if (ts.isNewExpression(v)) p.alias.set(d.name.text, text(v.expression));
        }
      // export { User as UserModel }: importers ask for UserModel and mean User
      if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause))
        for (const el of st.exportClause.elements) if (el.propertyName) p.alias.set(el.name.text, el.propertyName.text);
      if (ts.isClassDeclaration(st) && st.name) {
        const name = st.name.text,
          fields = new Map();
        classes.set(key(p, name), { p, name, base: text(st.heritageClauses?.[0]?.types[0]?.expression), fields });
        if (st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) p.alias.set("default", name);
        for (const m of st.members) {
          if (m.name && m.initializer)
            fields.set(text(m.name), text(m.initializer).match(/^inject\((\w+)/)?.[1] || m.initializer);
          if (ts.isConstructorDeclaration(m)) for (const arg of m.parameters) fields.set(text(arg.name), text(arg.type));
        }
        const selector = text(st).match(/selector\s*:\s*['"]([\w-]+)/)?.[1];
        if (selector) selectors.set(selector, p.decls.get(name));
      }
      if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression)) continue;
      const { left, right } = st.expression;
      const m = text(left).match(/^(?:module\.)?exports(?:\.(\w+))?$/);
      if (!m) continue;
      function expose(name, value) {
        if (ts.isIdentifier(value) || ts.isNewExpression(value)) p.alias.set(name, text(value.expression || value));
        else if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isMethodDeclaration(value))
          unit(p, name, value);
      }
      if (ts.isObjectLiteralExpression(right)) p.objects.set(m[1] || "default", right);
      if (ts.isObjectLiteralExpression(right))
        for (const prop of right.properties)
          expose(text(prop.name), prop.initializer || (ts.isMethodDeclaration(prop) ? prop : prop.name));
      else expose(m[1] || "default", right);
    }
  }
  function binding(p, name) {
    const [other, symbol] = p.refs.get(name) || [p, name];
    return [other, other.alias.get(symbol) || symbol];
  }
  // what a constant expression stands for, across imports: X.KEY in an exported object, a const string, an alias.
  // Returns [file, node] or null when it cannot be known (a function parameter, a computed value).
  function constValue(p, expr, depth = 0) {
    if (!expr || depth > 6) return null;
    while (ts.isParenthesizedExpression(expr) || ts.isAsExpression?.(expr)) expr = expr.expression;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) || ts.isTemplateExpression(expr) || ts.isObjectLiteralExpression(expr)) return [p, expr];
    if (ts.isIdentifier(expr)) {
      const local = p.consts.get(expr.text) || p.objects.get(expr.text);
      if (local) return constValue(p, local, depth + 1);
      const ref = p.refs.get(expr.text);
      if (!ref) return null;
      const [other, member] = ref;
      const sym = other.alias.get(member) || member;
      const v = other.objects.get(sym) || other.consts.get(sym);
      return v ? constValue(other, v, depth + 1) : null;
    }
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const obj = constValue(p, expr.expression, depth + 1);
      const k = ts.isPropertyAccessExpression(expr) ? expr.name.text : expr.argumentExpression?.text;
      if (!obj || !k || !ts.isObjectLiteralExpression(obj[1])) return null;
      const prop = obj[1].properties.find((x) => x.name && text(x.name).replace(/^['"]|['"]$/g, "") === k);
      if (!prop) return null;
      return constValue(obj[0], prop.initializer || prop.name, depth + 1);
    }
    return null;
  }
  const constString = (p, expr) => {
    const v = constValue(p, expr);
    return v && (ts.isStringLiteral(v[1]) || ts.isNoSubstitutionTemplateLiteral(v[1])) ? v[1].text : null;
  };
  // the function a middleware stands for: `(req, res, next) => Auth.verifyToken(req, res, next)` -> Auth.verifyToken,
  // `(req, res, next) => requireRole(['ADMIN'])(req, res, next)` -> requireRole
  function expandMiddleware(p, x, depth = 0) {
    if (depth > 6) return [];
    if (ts.isSpreadElement(x)) return expandMiddleware(p,x.expression,depth+1);
    if (ts.isArrayLiteralExpression(x)) return x.elements.flatMap(el=>expandMiddleware(p,el,depth+1));
    if (ts.isIdentifier(x)) {
      const [module, member] = p.refs.get(x.text) || [p,x.text];
      const local = module.consts.get(module.alias.get(member) || member);
      if (local && local !== x && (ts.isIdentifier(local) || ts.isArrayLiteralExpression(local))) return expandMiddleware(module,local,depth+1);
    }
    const name = guardCallee(x);
    return [{name:text(x), id:resolve(p,name)}];
  }
  function guardCallee(x) {
    let body = x;
    if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) {
      body = x.body;
      if (ts.isBlock(body) && body.statements.length === 1) {
        const st = body.statements[0];
        body = ts.isReturnStatement(st) ? st.expression : ts.isExpressionStatement(st) ? st.expression : body;
      }
      while (body && ts.isAwaitExpression(body)) body = body.expression;
      if (!body || !ts.isCallExpression(body)) return text(x).split("(")[0];
    }
    while (ts.isCallExpression(body)) body = body.expression;
    return text(body);
  }
  function resolve(p, expr, owner) {
    const parts = expr.replace(/\?\.(?=\w)/g, ".").split(".");
    let name = parts.shift();
    if (p.skipRefs.has(name)) return p.skipRefs.get(name);
    if (name === "this") {
      name = owner;
      const field = classes.get(key(p, name))?.fields.get(parts[0]);
      if (typeof field === "string") {
        name = field;
        parts.shift();
      }
    }
    [p, name] = binding(p, name);
    if (!parts.length) return p.decls.get(name) || exportsOf(p.file).get(name);
    const method = parts.at(-1);
    if (name === "default") return p.decls.get(p.alias.get(method) || method);
    const seen = new Set();
    while (!seen.has(key(p, name))) {
      seen.add(key(p, name));
      const id = p.decls.get(name + "." + method);
      if (id) return id;
      const base = classes.get(key(p, name))?.base;
      if (!base) break;
      [p, name] = binding(p, base);
    }
  }
  // a path inside `for (const { name } of models)`: one path per array element (`/api/${name}s` -> /api/Users, /api/Products)
  function loopValues(e) {
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
    if (!ts.isTemplateExpression(e)) return null;
    let loop = e.parent;
    while (loop && !ts.isForOfStatement(loop)) loop = loop.parent;
    const decl = loop && ts.isVariableDeclarationList(loop.initializer) ? loop.initializer.declarations[0] : null;
    if (!decl || !ts.isIdentifier(loop.expression)) return null;
    let arr = null;
    (function find(n) {
      if (!arr && ts.isVariableDeclaration(n) && text(n.name) === loop.expression.text && n.initializer && ts.isArrayLiteralExpression(n.initializer)) arr = n.initializer;
      if (!arr) ts.forEachChild(n, find);
    })(loop.getSourceFile());
    if (!arr) return null;
    const names = ts.isObjectBindingPattern(decl.name) ? decl.name.elements.map((b) => text(b.name)) : [];
    const out = [];
    for (const el of arr.elements) {
      if (!ts.isObjectLiteralExpression(el)) return null;
      const vals = Object.fromEntries(el.properties.filter((x) => x.initializer && (ts.isStringLiteral(x.initializer) || ts.isNoSubstitutionTemplateLiteral(x.initializer))).map((x) => [text(x.name), x.initializer.text]));
      let s = e.head.text;
      for (const span of e.templateSpans) {
        const k = text(span.expression);
        if (!names.includes(k) || vals[k] == null) return null;
        s += vals[k] + span.literal.text;
      }
      out.push(s);
    }
    return out;
  }
  // unnamed handlers are named after what they serve ("GET /orders/:id handler"), never by line number,
  // so deleting a line above them does not mark them as changed
  function handler(p, n, hint) {
    if (!n) return;
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const base = hint ? hint + " handler" : "callback";
      let name = base;
      for (let i = 2; p.decls.has(name); i++) name = base + " #" + i;
      return unit(p, name, n, "handler");
    }
    return resolve(p, text(n).split(".bind(")[0]);
  }
  for (const p of parsed) {
    const { sf } = p;
    walk(sf, (n) => {
      if (ts.isObjectLiteralExpression(n) && n.properties.some((x) => x.name && (ts.isIdentifier(x.name) || ts.isStringLiteral(x.name)) && x.name.text === "path")) {
        const props = Object.fromEntries(n.properties.map((x) => [text(x.name), x.initializer]));
        if (props.path?.text == null) return;
        const guards = ["canActivate", "canMatch", "canActivateChild"].flatMap((k) => props[k]?.elements?.map(text) || []);
        const part = { p, n, path: props.path.text, guards };
        const load = props.loadChildren || props.loadComponent;
        const other = source(p, text(load).match(/import\(['"]([^'"]+)/)?.[1]);
        if (props.loadChildren && other) lazy.set(other, part);
        const id = props.component
          ? resolve(p, text(props.component))
          : other?.decls.get(text(load).match(/=>\s*\w+\.(\w+)/)?.[1] || "default");
        if (id) pages.push({ ...part, id });
        if (props.children) (p.parents ??= new Map()).set(n, part);
      }
      if (ts.isNewExpression(n) && /(^|\.)Worker$/.test(text(n.expression)) && n.arguments?.[0]?.text) {
        const [q, fn] = n.arguments;
        link(add("job:" + q.text, q.text, "job", p, n), handler(p, fn, "job " + q.text), "runs", n);
      }
      if (!ts.isCallExpression(n)) return;
      const expr = text(n.expression),
        [first, ...args] = n.arguments;
      if (/^(it|test)(\.(only|skip))?$/.test(expr) && args.length) {
        const fn = args.at(-1),
          name = first.text || text(first);
        const t = {
          id: "test:" + key(p, name) + "@" + n.pos,
          name,
          kind: "test",
          file: p.r,
          lang: "ts",
          group: "tests",
          line: line(n),
          code: codeOf(n, sf),
          calls: [],
          http: [],
        };
        walk(fn, (c) => {
          if (!ts.isCallExpression(c)) return;
          const call = text(c.expression),
            verb = HTTP_VERBS[call.split(".").at(-1)];
          if (verb && /^request\(/.test(call) && c.arguments[0]?.text)
            t.http.push({ method: verb, path: c.arguments[0].text, line: line(c) });
          const target = resolve(p, call);
          if (target) t.calls.push(target);
          if (call === "TestBed.inject" && c.arguments.length) {
            const [mod, cls] = binding(p, text(c.arguments[0]));
            // Injection alone checks construction. Don't mark every method as exercised.
            if (classes.has(key(mod, cls))) {
              const root =
                mod.decls.get(cls) || add("ts:" + key(mod, cls), cls, "function", mod, mod.sf, { injection: true });
              t.calls.push(root);
              if (ts.isPropertyAccessExpression(c.parent)) {
                const method = mod.decls.get(cls + "." + c.parent.name.text);
                if (method) t.calls.push(method);
              }
            }
          }
        });
        tests.push(t);
      }
      // finale-rest / epilogue: resource({ model, endpoints: ['/api/Users', '/api/Users/:id'] }) serves list + item routes
      if (/\.resource$/.test(expr) && /['"](finale-rest|epilogue)['"]/.test(sf.text) && first && ts.isObjectLiteralExpression(first)) {
        const eps = first.properties.find((x) => text(x.name) === "endpoints")?.initializer;
        if (eps && ts.isArrayLiteralExpression(eps)) {
          const [list, item] = eps.elements.map((e) => loopValues(e));
          (list || []).forEach((path, i) => {
            const target = add("ts:" + key(p, "auto REST " + path), "auto REST " + path, "handler", p, n);
            for (const m of ["GET", "POST"]) autoRoutes.push({ p, n, router: key(p, "app"), path, method: m, target, mw: [] });
            const one = item?.[i];
            const itemTarget = one && add("ts:" + key(p, "auto REST " + one), "auto REST " + one, "handler", p, n);
            if (one) for (const m of ["GET", "PUT", "DELETE"]) autoRoutes.push({ p, n, router: key(p, "app"), path: one, method: m, target: itemTarget, mw: [] });
          });
        }
        return;
      }
      const route = expr.match(/^(\w+)\.(use|get|post|patch|put|delete)$/);
      if (!route || !first || isTestFile(p.r)) return;
      const [, obj, verb] = route;
      if (!/^(app|router|server)$/i.test(obj) && !sf.text.includes(obj + " = express(")) return;
      const router = key(p, obj);
      if (verb === "use") {
        let last = n.arguments.at(-1);
        // (req, res, next) => X(req, res, next): a wrapper that mounts X (I33)
        if ((ts.isArrowFunction(last) || ts.isFunctionExpression(last)) && last.parameters.length) {
          const st = ts.isBlock(last.body) && last.body.statements.length === 1 ? last.body.statements[0] : null;
          const body = st ? (ts.isReturnStatement(st) || ts.isExpressionStatement(st) ? st.expression : null) : last.body;
          if (body && ts.isCallExpression(body) && body.arguments.length === last.parameters.length &&
              body.arguments.every((a, i) => text(a) === text(last.parameters[i].name)))
            last = body.expression;
        }
        const prefix = first.text?.startsWith("/") ? first.text : "";
        // app.use('/x', createProxyMiddleware({ target })) or a local wrapper around it: a gateway route (I35)
        if (ts.isCallExpression(last) && isProxyCall(p, text(last.expression))) {
          proxies.push({ p, n, router, prefix, target: proxyTarget(p, last) });
          return;
        }
        // makeAgentRouter({ store }) or require('./x')(deps): a factory that returns a Router (I32)
        const factory = ts.isCallExpression(last) && text(last.expression) !== "require" ? last.expression : null;
        const name = text(factory || last);
        const other = p.refs.get(name)?.[0] || source(p, name.match(/^require\(['"]([^'"]+)/)?.[1]);
        if (
          (other && /\bRouter\s*\(|\b(?:app|router)\.(?:get|post|patch|delete|put|use)\(/.test(other.sf.text)) ||
          (/router$/i.test(name) && prefix)
        ) {
          mounts.push({
            p,
            n,
            router,
            child: other ? key(other, factory ? routerVar(other) : other.alias.get("default") || "router") : key(p, name),
            prefix: first.text?.startsWith("/") ? first.text : "",
            mw: n.arguments.slice(first.text?.startsWith("/") ? 1 : 0, -1),
          });
        } else
          p.guards.push({
            router,
            n,
            mw: n.arguments.slice(first.text?.startsWith("/") ? 1 : 0),
            prefix: first.text?.startsWith("/") ? first.text : "",
          });
      } else if (first.text?.startsWith("/") && args.length)
        routes.push({ p, n, router, path: first.text, method: HTTP_VERBS[verb], target: handler(p, args.pop(), HTTP_VERBS[verb] + " " + first.text), mw: args });
    });
  }
  // files that start a server: an express() app, or an entry point named in keel.json
  const isApp = (p) => config.entrypoints?.includes(p.r) || /\bexpress\s*\(\s*\)/.test(p.sf.text) || /\.listen\s*\(/.test(p.sf.text);
  // files some other file imports or requires: a routes file nobody imports is never mounted (I34)
  const imported = new Set();
  for (const p of parsed)
    for (const m of p.sf.text.matchAll(/(?:require|import)\s*\(\s*['"]([^'"]+)['"]|\bfrom\s+['"]([^'"]+)['"]/g)) {
      const other = source(p, m[1] || m[2]);
      if (other && other !== p) imported.add(other.r);
    }
  // only a repo that starts a server somewhere can have a routes file left out of it; a library of routes cannot
  const hasServer = parsed.some((p) => !isTestFile(p.r) && /\bexpress\s*\(\s*\)/.test(p.sf.text) && /\.listen\s*\(/.test(p.sf.text));
  const epByHandler = new Map();
  function emit(r, current, url, mw, seen = new Set()) {
    if (seen.has(current.router)) return;
    const { p, n, router } = current;
    const guards = p.guards
      .filter((g) => g.router === router && g.n.pos < n.pos && url.startsWith(g.prefix))
      .flatMap((g) => g.mw);
    const chain = [...guards, ...current.mw]
      .flatMap(x => expandMiddleware(p, x))
      .concat(mw);
    const parents = mounts.filter((m) => m.child === router);
    if (parents.length) {
      for (const m of parents) emit(r, m, join(m.prefix, url), chain, new Set([...seen, router]));
      return;
    }
    const name = r.method + " " + url;
    // the same handler with the same middleware mounted under another prefix (/api/meta and /meta):
    // one endpoint with an "also mounted at" list, so its findings and counts are not repeated per path
    const guardKey = chain.map((x) => x.name).join("|");
    const twin = r.target && epByHandler.get(r.method + " " + r.target + " " + guardKey);
    if (twin && twin.path !== url) {
      if (!(twin.alsoAt ||= []).includes(url)) twin.alsoAt.push(url);
      return;
    }
    if (!r.target) {
      const last = r.n.arguments.at(-1);
      r.target = add("ts:" + key(r.p, text(last)), text(last), "handler", r.p, last, { unresolved: true });
    }
    const id = add("ep:" + name + (byId.has("ep:" + name) ? "@" + p.r : ""), name, "endpoint", r.p, r.at || r.n, {
      method: r.method,
      path: url,
      server: p.r,
      framework: "express",
      guards: chain.map((x) => x.name),
      ...(hasServer && !isApp(p) && !imported.has(p.r) ? { mounted: false } : {}),
    });
    if (r.target) {
      byId.get(r.target).kind = "handler";
      if (!epByHandler.has(r.method + " " + r.target + " " + guardKey)) epByHandler.set(r.method + " " + r.target + " " + guardKey, byId.get(id));
    }
    link(id, r.target, "handles", r.n);
    for (const g of chain) link(id, g.id, "depends", r.n);
  }
  // NgModule lazy routes: loadChildren points at users.module.ts, whose routes live in the
  // users-routing.module.ts it imports (RouterModule.forChild). Those routes sit under the parent path too.
  for (const [mod, part] of [...lazy]) {
    for (const st of mod.sf.statements) {
      if (!ts.isImportDeclaration(st)) continue;
      const other = source(mod, st.moduleSpecifier.text);
      if (other && other !== mod && !lazy.has(other) && /RouterModule\.forChild\s*\(/.test(other.sf.text)) lazy.set(other, part);
    }
  }
  // an auto REST route whose path also has `app.post('/api/Products', isAuthorized())` with no handler of its own:
  // that call is the route's guard, not a second route
  for (const a of autoRoutes) routes.push({ ...a, auto: true });
  // app.post('/x', check) then app.post('/x', handler) on one router: Express runs them in order, so the earlier
  // ones are middleware of the last. One endpoint; an auto REST route is always last (it is the one that answers)
  const chains = new Map();
  for (const r of routes) {
    const k = r.router + " " + r.method + " " + r.path;
    if (!chains.has(k)) chains.set(k, []);
    chains.get(k).push(r);
  }
  const merged = [];
  for (const group of chains.values()) {
    group.sort((a, b) => (a.auto ?? 0) - (b.auto ?? 0) || a.n.pos - b.n.pos);
    const last = group.at(-1);
    last.mw = [...group.slice(0, -1).flatMap((r) => [...r.n.arguments].slice(1)), ...last.mw];
    if (group.length > 1) last.at = group[0].n; // the endpoint sits on the first line written for it
    merged.push(last);
  }
  for (const r of merged) emit(r, r, join(r.path), []);
  for (const page of pages) {
    const item = byId.get(page.id);
    if (!item) continue;
    const parts = [],
      seen = new Set();
    for (let part = page; part && !seen.has(part); part = lazy.get(part.p)) {
      seen.add(part);
      parts.unshift(part);
      for (let x = part.n.parent; x; x = x.parent) if (part.p.parents?.has(x)) parts.unshift(part.p.parents.get(x));
    }
    const guards = [...new Set(parts.flatMap((x) => x.guards))];
    Object.assign(item, {
      kind: "page",
      path: join(...parts.map((x) => x.path)),
      guards,
      access: guards.some((g) => /admin|permission|role/i.test(g))
        ? "Role guarded"
        : guards.some((g) => /auth|login|session/i.test(g))
          ? "Signed in"
          : guards.length
            ? "Guarded"
            : "Open",
    });
  }
  for (const { p, name } of classes.values()) {
    const id = p.decls.get(name),
      item = byId.get(id);
    if (!item) continue;
    const file = item.code.match(/templateUrl\s*:\s*['"]([^'"]+)/)?.[1];
    let html = item.code.match(/template\s*:\s*[`'"]([\s\S]*?)[`'"]/)?.[1] || "";
    if (file) {
      const f = path.resolve(path.dirname(p.file), file);
      if (
        f.endsWith(".html") &&
        fs.existsSync(f) &&
        fs.realpathSync(f).startsWith(fs.realpathSync(repo) + path.sep) &&
        fs.statSync(f).size < 1e6
      )
        html = fs.readFileSync(f, "utf8");
    }
    for (const m of html.matchAll(/<([\w-]+)/g)) link(id, selectors.get(m[1]), "renders", p.sf);
    for (const m of html.matchAll(/\([^)]+\)\s*=\s*['"]\s*(\w+)\(/g))
      link(id, p.decls.get(name + "." + m[1]), "calls", p.sf);
    link(id, p.decls.get(name + ".ngOnInit"), "calls", p.sf);
  }
  // Persist the connection alongside each query, including imported global models.
  // (a per-run table, not a property on the parsed node: keel watch reuses parsed files between runs)
  const inlineModel = new WeakMap();
  // Prisma: every `model X { ... }` in a .prisma schema is a table (named by @@map when it has one), and
  // prisma.x.findMany() / tx.x.update() calls read and write it. The client accessor is the model name in lowerCamel.
  const prismaModels = new Map(); // accessor -> table id
  for (const f of prismaFiles) {
    let src;
    try { src = fs.readFileSync(f, "utf8"); } catch { continue; }
    const r = path.relative(repo, f).split(path.sep).join("/");
    for (const m of src.matchAll(/^[ \t]*model\s+(\w+)\s*\{([\s\S]*?)^[ \t]*\}/gm)) {
      const model = m[1], name = m[2].match(/@@map\(\s*(?:name\s*:\s*)?["']([^"']+)/)?.[1] || model;
      const id = "table:" + name, ln = src.slice(0, m.index).split("\n").length;
      if (!byId.has(id)) {
        const item = { id, name, kind: "table", lang: "ts", group: r.split("/")[0], file: r, line: ln, endLine: ln + m[0].split("\n").length - 1, hash: hash(m[0]), connections: ["prisma"], orm: "prisma", model, code: m[0] };
        byId.set(id, item);
        nodes.push(item);
      }
      prismaModels.set(model[0].toLowerCase() + model.slice(1), id);
    }
  }
  const PRISMA_CLIENT = /(^|\.)(prisma\w*|\w*Prisma|tx|trx|transaction|db|dbRead|dbWrite|client|prismaClient|\$tx)$/i;
  const PRISMA_READ = /^(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|count|aggregate|groupBy)$/;
  const PRISMA_WRITE = /^(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)$/;
  for (const p of parsed)
    walk(p.sf, (n) => {
      if (!ts.isCallExpression(n) || !text(n.expression).endsWith(".model") || !n.arguments[0]) return;
      // the name must resolve to a string: `conn.model(modelName)` inside a helper is not a table
      const name = constString(p, n.arguments[0]);
      if (!name) return;
      const schema = n.arguments[1];
      const initializer =
        schema &&
        p.sf.statements
          .filter(ts.isVariableStatement)
          .flatMap((st) => st.declarationList.declarations)
          .find((d) => text(d.name) === text(schema))?.initializer;
      const collection =
        (n.arguments[2] && constString(p, n.arguments[2])) ||
        text(initializer || schema).match(/collection\s*:\s*['"]([^'"]+)/)?.[1] ||
        name;
      const connection = text(n.expression.expression);
      const model = { collection, connection };
      inlineModel.set(n, model); // inline use: conn.model('x').findOne()
      if (ts.isVariableDeclaration(n.parent)) p.models.set(text(n.parent.name), model);
      else if (ts.isBinaryExpression(n.parent) && /^module\.exports$/.test(text(n.parent.left))) p.models.set("default", model);
      add("table:" + collection, collection, "table", p, n, { connections: [] });
    });
  // raw MongoDB driver (db.collection('users')) and Redis / ioredis clients are data stores too
  const remember = (p, n, model) => {
    inlineModel.set(n, model);
    const par = n.parent;
    if (ts.isVariableDeclaration(par)) p.models.set(text(par.name), model);
    else if (ts.isBinaryExpression(par) && par.operatorToken.kind === ts.SyntaxKind.EqualsToken && (ts.isIdentifier(par.left) || ts.isPropertyAccessExpression(par.left)))
      p.models.set(text(par.left).replace(/^this\./, ""), model);
  };
  for (const p of parsed)
    walk(p.sf, (n) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "collection" && n.arguments[0]) {
        const name = constString(p, n.arguments[0]);
        if (!name) return;
        remember(p, n, { collection: name, connection: text(n.expression.expression) });
        add("table:" + name, name, "table", p, n, { connections: [] });
      }
      // Sequelize: User.init({...}, { sequelize, tableName: 'Users' }) and sequelize.define('User', {...}, { tableName })
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const m = n.expression.name.text, opts = m === "init" ? n.arguments[1] : m === "define" ? n.arguments[2] : null;
        const isInit = m === "init" && ts.isIdentifier(n.expression.expression) && opts && ts.isObjectLiteralExpression(opts) && /\bsequelize\b/.test(text(opts));
        const isDefine = m === "define" && /sequelize|db/i.test(text(n.expression.expression)) && n.arguments[0] && constString(p, n.arguments[0]);
        if (isInit || isDefine) {
          const cls = isInit ? n.expression.expression.text : constString(p, n.arguments[0]);
          const name = (opts && text(opts).match(/tableName\s*:\s*['"]([^'"]+)/)?.[1]) || cls;
          const model = { collection: name, connection: "sequelize" };
          if (isInit) p.models.set(cls, model); else remember(p, n, model);
          add("table:" + name, name, "table", p, n, { connections: [] });
        }
      }
      const redisNew = (ts.isNewExpression(n) && /^(Redis|IORedis|Cluster|Redis\.Cluster)$/.test(text(n.expression)))
        || (ts.isCallExpression(n) && /(^|\.)createClient$/.test(text(n.expression)) && /\bredis\b|ioredis/.test(p.sf.text));
      if (redisNew) {
        remember(p, n, { collection: "redis", connection: "redis", store: "redis" });
        add("table:redis", "Redis", "table", p, n, { connections: [], store: "redis" });
      }
    });
  const REDIS_READ = /^(get|mget|hget|hgetall|hmget|exists|keys|scan|smembers|sismember|lrange|zrange\w*|ttl|getAsync|hgetallAsync)$/;
  const REDIS_WRITE = /^(set|setex|setnx|mset|del|unlink|incr\w*|decr\w*|hset|hmset|hdel|expire\w*|lpush|rpush|lpop|rpop|sadd|srem|zadd|zrem|publish|setAsync|delAsync)$/;
  for (const p of parsed) {
    const server = /\b(express|mongoose|bullmq)\b/.test(p.sf.text);
    for (const st of p.sf.statements) {
      if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
      const call = st.expression,
        label = text(call.expression);
      if (/^(cron|agenda)\.(schedule|define)$/.test(label) && call.arguments.length) {
        const job = call.arguments[0].text || label;
        link(add("job:" + job, job, "job", p, call), handler(p, call.arguments.at(-1)), "runs", call);
      }
      if (/^(?:io|socket)\.on$/.test(label) && call.arguments[0]?.text) {
        const event = call.arguments[0].text;
        link(add("job:socket:" + event, event, "job", p, call), handler(p, call.arguments[1], "socket " + event), "runs", call);
      }
    }
    for (const t of p.tops) {
      const item = byId.get(t.id),
        owner = t.name.split(".")[0];
      const fields = classes.get(key(p, owner))?.fields;
      walk(t.node, (n) => {
        if (!ts.isCallExpression(n)) return;
        const expr = text(n.expression),
          object = text(n.expression.expression),
          method = n.expression.name?.text;
        const target = resolve(p, expr, owner);
        link(t.id, target, "calls", n);
        if (
          target &&
          ts.isExpressionStatement(n.parent) &&
          /^\s*(?:public |private |static )*async\b/.test(byId.get(target)?.code || "")
        )
          (item.floating ||= []).push({ line: line(n), call: text(n).replace(/\s+/g, " ").slice(0, 80) });
        const [other, symbol] = binding(p, object);
        const model = inlineModel.get(n.expression.expression) || other.models.get(symbol) || p.models.get(object.replace(/^this\./, ""));
        if (model?.store === "redis" && (REDIS_READ.test(method) || REDIS_WRITE.test(method))) {
          const conns = byId.get("table:redis").connections;
          if (!conns.includes("redis")) conns.push("redis");
          edges.push({ source: t.id, target: "table:redis", kind: REDIS_WRITE.test(method) ? "writes" : "reads", line: line(n), connection: "redis" });
        } else if (
          model && !model.store &&
          /^(find\w*|aggregate|count\w*|create|bulkCreate|insert\w*|update\w*|upsert|delete\w*|destroy|increment|decrement|bulkWrite|replaceOne)$/.test(method)
        ) {
          const table = "table:" + model.collection,
            conns = byId.get(table).connections;
          if (!conns.includes(model.connection)) conns.push(model.connection);
          const kind = /update|delete|insert|write|create|replace|upsert|destroy|increment|decrement/i.test(method) ? "writes" : "reads";
          edges.push({ source: t.id, target: table, kind, line: line(n), connection: model.connection });
        }
        if (prismaModels.size && (PRISMA_READ.test(method) || PRISMA_WRITE.test(method)) && ts.isPropertyAccessExpression(n.expression.expression)) {
          const acc = n.expression.expression;
          const table = prismaModels.get(acc.name.text);
          if (table && PRISMA_CLIENT.test(text(acc.expression).replace(/\s+/g, "").replace(/\?/g, "")))
            edges.push({ source: t.id, target: table, kind: PRISMA_WRITE.test(method) ? "writes" : "reads", line: line(n), connection: "prisma" });
        }
        const q = p.queues.get(object) || other.queues.get(symbol);
        if (method === "add" && q) link(t.id, add("job:" + q, q, "job", p, n), "enqueues", n);
        if (method === "emit" && n.arguments[0]?.text)
          link(t.id, add("job:socket:" + n.arguments[0].text, n.arguments[0].text, "job", p, n), "enqueues", n);
        if (/^(cron|agenda)\.(schedule|define)$/.test(expr) && n.arguments.length) {
          const job = n.arguments[0].text || expr;
          link(add("job:" + job, job, "job", p, n), handler(p, n.arguments.at(-1), "job " + job), "runs", n);
        }
        // request(url, cb), request.post(url), got(url), needle('get', url), superagent.get(url)
        const fnClient = /^(request|got|needle|superagent|rp|requestPromise|nodeFetch)$/.test(expr) || /^require\(['"](request|got|node-fetch|axios)['"]\)$/.test(expr);
        const verb =
          expr === "fetch" || fnClient
            ? text(n.arguments[1]).match(/method\s*:\s*['"]([A-Za-z]+)/)?.[1]?.toUpperCase() || "GET"
            : HTTP_VERBS[method];
        if (
          !verb ||
          !(
            expr === "fetch" || fnClient || /^(request|got|superagent|needle)$/.test(object) ||
            ["axios", "http", "api", "client", "apiClient", ...(config.http?.clients || [])].includes(
              object.replace(/^this\./, ""),
            ) ||
            fields?.get(object.split(".")[1]) === "HttpClient"
          )
        )
          return;
        let arg = n.arguments[0],
          argFile = p;
        const ref = text(arg).match(/^this\.(\w+)\.(\w+)$/);
        if (ref && typeof fields?.get(ref[1]) === "string") {
          const [mod, cls] = binding(p, fields.get(ref[1]));
          arg = classes.get(key(mod, cls))?.fields.get(ref[2]) || arg;
        }
        if (!arg || typeof arg === "string") return;
        // ApiUrls.ORDERS from an exported URL registry object, or a const holding the URL
        if (ts.isPropertyAccessExpression(arg) || ts.isIdentifier(arg)) {
          const cv = constValue(p, arg);
          if (cv && !ts.isObjectLiteralExpression(cv[1])) [argFile, arg] = cv;
        }
        // `${ApiUrls.X}/${id}` or ApiUrls.X + '/a': put the registry value in front
        let head = null;
        if (ts.isTemplateExpression(arg) && arg.head.text === "") head = arg.templateSpans[0].expression;
        else if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          // ApiUrls.X + '/' + id parses as (ApiUrls.X + '/') + id: the registry value is the leftmost operand (I29)
          let left = arg.left;
          while (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.PlusToken) left = left.left;
          if (!ts.isStringLiteral(left)) head = left;
        }
        const headValue = head && (ts.isPropertyAccessExpression(head) || ts.isIdentifier(head)) ? constValue(p, head) : null;
        // this.host = this.hostServer + '/api/Products': the class's own fields resolve `${this.host}/${id}`
        const own = new Map();
        for (const [k, v] of fields || []) if (v && typeof v === "object") own.set("this." + k, v);
        let url = pathOfArg(arg, own);
        if (headValue && !ts.isObjectLiteralExpression(headValue[1])) {
          const inner = pathOfArg(headValue[1], new Map());
          if (inner !== null && url) {
            url = inner + url.replace(/^\{\}/, "");
            [argFile, arg] = headValue;
          }
        }
        if (!url || (object === "request" && method === "get" && !url.includes("/"))) return;
        // 'http://' + catalogueHost + ':8080/product/' + sku: another service, named by its host variable's default
        let hostService = null;
        const hostMatch = url.match(/^https?:\/\/\{\}(?::\d+)?(\/.*)?$/);
        if (hostMatch) {
          const hostExpr = ts.isBinaryExpression(arg) ? (function first(e) { return ts.isBinaryExpression(e) ? (ts.isStringLiteral(e.left) && /^https?:\/\/$/.test(e.left.text) ? e.right : first(e.left)) : e; })(arg)
            : ts.isTemplateExpression(arg) ? arg.templateSpans[0]?.expression : null;
          const hostName = hostExpr && (ts.isBinaryExpression(hostExpr) ? hostExpr.left : hostExpr);
          // var catalogueHost = process.env.CATALOGUE_HOST || 'catalogue' -> "catalogue"
          const init = hostName && ts.isIdentifier(hostName) ? p.consts.get(hostName.text) : null;
          const lit = init && text(init).match(/(?:\|\||\?\?)\s*['"]([\w.-]+)['"]/)?.[1];
          hostService = lit || (hostName ? text(hostName).split(".").at(-1).replace(/_?(host|url|addr|address)$/i, "").toLowerCase() : null) || null;
          url = hostMatch[1] || "/";
        }
        let base = text(arg).match(/^\x60\$\{([^}]+)\}/)?.[1];
        // config.AI_URL + '/v1/x': the base is the config key, like `${config.AI_URL}/v1/x` (I38)
        if (!base && head && ts.isBinaryExpression(arg) && url.startsWith("{}") && /^(config\.|process\.env\.|environment\.)/.test(text(head)))
          base = text(head);
        // `const domain = environment.apiDomain` in the registry file: follow the alias
        const alias = base && argFile.consts.get(base);
        if (alias && (ts.isPropertyAccessExpression(alias) || ts.isIdentifier(alias))) base = text(alias);
        if (base && !/^(config\.|process\.env\.|environment\.|this\.)/.test(base) && !(base in baseVars)) return;
        const service = base && !(base in baseVars) && (/(URL|HOST)$/.test(base) ||
          (/^(config|process\.env)\./.test(base) && /(url|uri|host|endpoint|addr|address)$/i.test(base))) ? base.split(".").at(-1) : null;
        if (base) {
          url = url.replace(/^\{\}/, "");
          // the base may carry a path, e.g. https://api.example.com/api: keep that part
          const prefix = base in baseVars ? baseVars[base] : !service ? basePath(base) : "";
          if (prefix) url = join(prefix, url);
        }
        if (
          !base &&
          !server &&
          !/^https?:/.test(url) &&
          !object.startsWith("this.") &&
          !config.http?.clients?.includes(object)
        )
          return;
        if (hostService) { httpCalls.push({ source: t.id, path: url, service: null, serviceHost: hostService, method: verb, line: line(n), server }); return; }
        httpCalls.push({ source: t.id, path: url, service, method: verb, line: line(n), server });
      });
    }
  }
  // NestJS: @Controller('users') classes whose methods carry @Get(':id'), @Post() ... Guards come from @UseGuards on the
  // class or the method, and from a global guard (APP_GUARD, useGlobalGuards) unless a @Public()-style decorator opts out.
  const NEST_VERBS = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE", All: "ALL", Head: "HEAD", Options: "OPTIONS" };
  const NEST_PUBLIC = /^(Public|IsPublic|SkipAuth|AllowAnonymous|NoAuth|Unprotected|PublicRoute|AuthOptional|OptionalAuth)$/;
  const decos = (n) => (ts.canHaveDecorators?.(n) ? ts.getDecorators(n) : n.decorators) || [];
  const decoName = (d) => (ts.isCallExpression(d.expression) ? text(d.expression.expression) : text(d.expression));
  const decoArgs = (d) => (ts.isCallExpression(d.expression) ? [...d.expression.arguments] : []);
  const decoPath = (p, d) => {
    const a = decoArgs(d)[0];
    if (!a) return "";
    if (ts.isObjectLiteralExpression(a)) {
      const prop = a.properties.find((x) => x.name && text(x.name) === "path");
      return (prop && constString(p, prop.initializer)) || "";
    }
    if (ts.isArrayLiteralExpression(a)) return constString(p, a.elements[0]) || "";
    return constString(p, a) || "";
  };
  const isPublicDeco = (d) => NEST_PUBLIC.test(decoName(d)) || (decoName(d) === "SetMetadata" && /public|skip.?auth/i.test(text(decoArgs(d)[0])));
  const guardsOf = (list) => list.filter((d) => decoName(d) === "UseGuards").flatMap((d) => decoArgs(d).map(text));
  const rolesOf = (list) => list.filter((d) => /^(Roles|HasRoles|RequireRoles|Permissions|RequirePermissions)$/.test(decoName(d))).map((d) => text(d.expression));
  const nestFiles = parsed.filter((p) => !isTestFile(p.r) && p.sf.text.includes("@nestjs/"));
  if (nestFiles.length) {
    const all = nestFiles.map((p) => p.sf.text).join("\n");
    const globalPrefix = all.match(/setGlobalPrefix\(\s*['"`]([^'"`]+)/)?.[1] || "";
    const globalGuards = [...all.matchAll(/APP_GUARD[\s\S]{0,160}?useClass\s*:\s*(\w+)|useGlobalGuards\(\s*(?:new\s+)?(\w+)/g)].map((m) => (m[1] || m[2]) + " (global)");
    for (const p of nestFiles)
      for (const st of p.sf.statements) {
        if (!ts.isClassDeclaration(st) || !st.name) continue;
        const cd = decos(st),
          ctl = cd.find((d) => decoName(d) === "Controller");
        if (!ctl) continue;
        const base = decoPath(p, ctl),
          classPublic = cd.some(isPublicDeco);
        for (const m of st.members) {
          if (!ts.isMethodDeclaration(m) || !m.name) continue;
          const md = decos(m),
            verb = md.find((d) => NEST_VERBS[decoName(d)]);
          if (!verb) continue;
          const method = NEST_VERBS[decoName(verb)],
            url = join(globalPrefix, base, decoPath(p, verb)),
            open = classPublic || md.some(isPublicDeco);
          const guards = [...(open ? [] : globalGuards), ...guardsOf(cd), ...guardsOf(md), ...rolesOf(cd), ...rolesOf(md)];
          const name = method + " " + url;
          const id = add("ep:" + name + (byId.has("ep:" + name) ? "@" + p.r : ""), name, "endpoint", p, m, {
            method,
            path: url,
            server: p.r,
            framework: "nest",
            guards,
            ...(open ? { public: true } : {}),
          });
          const target = p.decls.get(st.name.text + "." + text(m.name));
          if (target) {
            byId.get(target).kind = "handler";
            link(id, target, "handles", m);
          }
          for (const g of guards) if (!g.endsWith("(global)")) link(id, resolve(p, g.replace(/^new\s+/, "").split("(")[0] + ".canActivate"), "depends", m);
        }
      }
  }
  // request data -> dangerous use, per function and across resolved calls
  const fnUnits = [];
  // Pages Router default exports dispatch multiple verbs. Preserve that uncertainty.
  for (const p of parsed) {
    const route = p.r.match(/^(.*?)(?:src\/)?pages\/(api\/.+)\.[jt]sx?$/);
    if (!route || route[2].endsWith(".d")) continue;
    const stmt = p.sf.statements.find(s => ts.isExportAssignment(s) || s.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword));
    if (!stmt) continue;
    const path = "/" + route[2].replace(/\/index$/, "").replace(/\[([\w-]+)\]/g,"{$1}");
    const name = "ANY " + path;
    const id = add("ep:" + name + (byId.has("ep:" + name) ? "@" + p.r : ""),name,"endpoint",p,stmt,
      {method:"ANY",path,server:route[1].replace(/\/$/,"") || "next",framework:"next-pages"});
    const target = p.decls.get(stmt.expression?.text || stmt.name?.text || "default");
    if (target) {
      if (byId.has(target)) byId.get(target).kind = "handler";
      link(id, target, "handles", stmt);
    } else if (stmt.expression && ts.isCallExpression(stmt.expression)) {
      // export default defaultResponder(handler) / withAuth(handler) / createNextApiHandler(router)
      const names = [];
      (function args(call) {
        for (const a of call.arguments) { if (ts.isIdentifier(a)) names.push(a.text); else if (ts.isCallExpression(a)) args(a); }
        if (ts.isCallExpression(call.expression)) args(call.expression);
      })(stmt.expression);
      for (const name of names) {
        const local = p.decls.get(name), found = local ?? resolve(p, name);
        if (!found || !byId.has(found)) continue;
        if (local && ["function", "hook"].includes(byId.get(local).kind)) byId.get(local).kind = "handler";
        link(id, found, "handles", stmt);
      }
    }
  }
  // Next.js App Router. Route groups do not appear in the URL.
  for (const p of parsed) {
    const match = p.r.match(/^(.*?)(?:src\/)?app\/(api(?:\/.*?)?)\/route\.[jt]sx?$/);
    if (!match) continue;
    const path = "/" + match[2].split("/").filter(x => !x.startsWith("(")).map(x =>
      x.replace(/^\[([\w-]+)\]$/, "{$1}")).join("/");
    for (const stmt of p.sf.statements) {
      if (!stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const declarations = ts.isVariableStatement(stmt) ? stmt.declarationList.declarations : [stmt];
      for (const decl of declarations) {
        const method = decl.name?.text;
        if (!/^(GET|POST|PATCH|DELETE|PUT|OPTIONS|HEAD)$/.test(method)) continue;
        const name = method + " " + path;
        const id = add("ep:" + name + (byId.has("ep:" + name) ? "@" + p.r : ""), name, "endpoint", p, decl,
          {method, path, server: match[1].replace(/\/$/, "") || "next", framework:"next"});
        const init = decl.initializer;
        const fn = init && ts.isCallExpression(init) && init.arguments.find(ts.isIdentifier);
        const target = (fn && p.decls.get(fn.text)) || p.decls.get(method);
        if (target) {
          if (byId.has(target)) byId.get(target).kind = "handler";
          link(id, target, "handles", decl);
        }
      }
    }
  }
  for (const p of parsed)
    for (const t of p.tops) {
      const node = t.node?.parameters ? t.node : t.node?.initializer?.parameters ? t.node.initializer : null;
      if (node) fnUnits.push({ id: t.id, node, p, owner: t.name.split(".")[0], handler: byId.get(t.id)?.kind === "handler" });
    }
  const flows = taint({
    ts,
    units: fnUnits,
    line,
    resolveCall: (u, n) => {
      const id = resolve(u.p, text(n.expression), u.owner);
      return id && id !== u.id ? id : null;
    },
  });
  for (const [id, hits] of flows) {
    const item = byId.get(id);
    if (item && hits.length) item.taint = hits.slice(0, 20);
  }
  const servers = parsed
    .filter(
      (p) =>
        config.entrypoints?.includes(p.r) ||
        (!isTestFile(p.r) && /\bexpress\s*\(/.test(p.sf.text) && /\.listen\s*\(/.test(p.sf.text)),
    )
    .map((p) => p.r);
  // the server file a router ends up in, and the full path prefix there
  function roots(router, prefix, seen = new Set()) {
    if (seen.has(router)) return [];
    const parents = mounts.filter((m) => m.child === router);
    if (!parents.length) return [{ file: router.split("#")[0], prefix }];
    return parents.flatMap((m) => roots(m.router, join(m.prefix, prefix), new Set([...seen, router])));
  }
  const gateway = proxies.flatMap((x) =>
    roots(x.router, x.prefix || "/").map((r) => ({ server: r.file, prefix: r.prefix, target: x.target, line: line(x.n) })));
  // the port each server listens on: listen(4001) or listen(process.env.PORT || 4001)
  const ports = {};
  for (const p of parsed) {
    if (isTestFile(p.r)) continue;
    const arg = p.sf.text.match(/\.listen\s*\(\s*([^,)]+)/)?.[1]?.trim();
    if (!arg) continue;
    let num = arg.match(/\b(\d{2,5})\b/)?.[1];
    if (!num && /^\w+$/.test(arg)) num = p.sf.text.match(new RegExp("\\b" + arg + "\\s*=\\s*[^;\\n]*?\\b(\\d{2,5})\\b"))?.[1];
    if (num) ports[p.r] = +num;
  }
  return { tests, servers, proxies: gateway, ports };
}
