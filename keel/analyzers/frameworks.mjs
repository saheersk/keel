// Resolve framework conventions on the existing TS syntax trees. Never import target modules.
import path from "node:path";
import fs from "node:fs";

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
}) {
  const byFile = new Map(parsed.map((p) => [p.file, p])),
    byId = new Map(nodes.map((n) => [n.id, n]));
  const tests = [],
    classes = new Map(),
    selectors = new Map(),
    mounts = [],
    routes = [],
    pages = [],
    lazy = new Map();
  const line = (n) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const text = (n) => n?.getText() || "";
  const join = (...s) => "/" + s.join("/").split("/").filter(Boolean).join("/");
  function walk(n, fn) {
    fn(n);
    ts.forEachChild(n, (c) => {
      walk(c, fn);
    });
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
    const bind = (name, s, member = "default") => {
      const other = source(p, s);
      if (other) p.refs.set(name, [other, member]);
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
          if (ts.isNewExpression(v)) p.alias.set(d.name.text, text(v.expression));
        }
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
  function resolve(p, expr, owner) {
    const parts = expr.replace(/\?\.(?=\w)/g, ".").split(".");
    let name = parts.shift();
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
  function handler(p, n) {
    if (!n) return;
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n))
      return unit(p, "callback@" + line(n) + "-" + n.pos, n, "handler");
    return resolve(p, text(n).split(".bind(")[0]);
  }
  for (const p of parsed) {
    const { sf } = p;
    walk(sf, (n) => {
      if (ts.isObjectLiteralExpression(n)) {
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
        link(add("job:" + q.text, q.text, "job", p, n), handler(p, fn), "runs", n);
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
      const route = expr.match(/^(\w+)\.(use|get|post|patch|put|delete)$/);
      if (!route || !first) return;
      const [, obj, verb] = route;
      if (!/^(app|router|server)$/i.test(obj) && !sf.text.includes(obj + " = express(")) return;
      const router = key(p, obj);
      if (verb === "use") {
        const last = n.arguments.at(-1);
        const other = p.refs.get(text(last))?.[0] || source(p, text(last).match(/^require\(['"]([^'"]+)/)?.[1]);
        if (
          (other && /\bRouter\s*\(|\b(?:app|router)\.(?:get|post|patch|delete|put|use)\(/.test(other.sf.text)) ||
          (/router$/i.test(text(last)) && first.text?.startsWith("/"))
        ) {
          mounts.push({
            p,
            n,
            router,
            child: other ? key(other, other.alias.get("default") || "router") : key(p, text(last)),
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
        routes.push({ p, n, router, path: first.text, method: HTTP_VERBS[verb], target: handler(p, args.pop()), mw: args });
    });
  }
  function emit(r, current, url, mw, seen = new Set()) {
    if (seen.has(current.router)) return;
    const { p, n, router } = current;
    const guards = p.guards
      .filter((g) => g.router === router && g.n.pos < n.pos && url.startsWith(g.prefix))
      .flatMap((g) => g.mw);
    const chain = [...guards, ...current.mw]
      .map((x) => ({ name: text(x), id: resolve(p, text(x).split("(")[0]) }))
      .concat(mw);
    const parents = mounts.filter((m) => m.child === router);
    if (parents.length) {
      for (const m of parents) emit(r, m, join(m.prefix, url), chain, new Set([...seen, router]));
      return;
    }
    const name = r.method + " " + url;
    if (!r.target) {
      const last = r.n.arguments.at(-1);
      r.target = add("ts:" + key(r.p, text(last)), text(last), "handler", r.p, last, { unresolved: true });
    }
    const id = add("ep:" + name + (byId.has("ep:" + name) ? "@" + p.r : ""), name, "endpoint", r.p, r.n, {
      method: r.method,
      path: url,
      server: p.r,
      framework: "express",
      guards: chain.map((x) => x.name),
    });
    if (r.target) byId.get(r.target).kind = "handler";
    link(id, r.target, "handles", r.n);
    for (const g of chain) link(id, g.id, "depends", r.n);
  }
  for (const r of routes) emit(r, r, join(r.path), []);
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
    const guards = parts.flatMap((x) => x.guards);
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
  for (const p of parsed)
    walk(p.sf, (n) => {
      if (!ts.isCallExpression(n) || !text(n.expression).endsWith(".model") || !n.arguments[0]?.text) return;
      const schema = n.arguments[1];
      const initializer =
        schema &&
        p.sf.statements
          .filter(ts.isVariableStatement)
          .flatMap((st) => st.declarationList.declarations)
          .find((d) => text(d.name) === text(schema))?.initializer;
      const collection =
        n.arguments[2]?.text ||
        text(initializer || schema).match(/collection\s*:\s*['"]([^'"]+)/)?.[1] ||
        n.arguments[0].text;
      const connection = text(n.expression.expression);
      const model = { collection, connection };
      p.models.set(text(n.parent.name) || "default", model);
      add("table:" + collection, collection, "table", p, n, { connections: [] });
    });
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
        link(add("job:socket:" + event, event, "job", p, call), handler(p, call.arguments[1]), "runs", call);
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
          item.floating = true;
        const [other, symbol] = binding(p, object);
        const model = other.models.get(symbol);
        if (
          model &&
          /^(find\w*|aggregate|countDocuments|create|insert\w*|update\w*|delete\w*|bulkWrite|replaceOne)$/.test(method)
        ) {
          const table = "table:" + model.collection,
            conns = byId.get(table).connections;
          if (!conns.includes(model.connection)) conns.push(model.connection);
          const kind = /update|delete|insert|write|create|replace/i.test(method) ? "writes" : "reads";
          edges.push({ source: t.id, target: table, kind, line: line(n), connection: model.connection });
        }
        const q = p.queues.get(object) || other.queues.get(symbol);
        if (method === "add" && q) link(t.id, add("job:" + q, q, "job", p, n), "enqueues", n);
        if (method === "emit" && n.arguments[0]?.text)
          link(t.id, add("job:socket:" + n.arguments[0].text, n.arguments[0].text, "job", p, n), "enqueues", n);
        if (/^(cron|agenda)\.(schedule|define)$/.test(expr) && n.arguments.length) {
          const job = n.arguments[0].text || expr;
          link(add("job:" + job, job, "job", p, n), handler(p, n.arguments.at(-1)), "runs", n);
        }
        const verb =
          expr === "fetch" ? text(n.arguments[1]).match(/method\s*:\s*['"]([A-Z]+)/)?.[1] || "GET" : HTTP_VERBS[method];
        if (
          !verb ||
          !(
            expr === "fetch" ||
            ["axios", "http", "api", "client", "apiClient", ...(config.http?.clients || [])].includes(
              object.replace(/^this\./, ""),
            ) ||
            fields?.get(object.split(".")[1]) === "HttpClient"
          )
        )
          return;
        let arg = n.arguments[0];
        const ref = text(arg).match(/^this\.(\w+)\.(\w+)$/);
        if (ref && typeof fields?.get(ref[1]) === "string") {
          const [mod, cls] = binding(p, fields.get(ref[1]));
          arg = classes.get(key(mod, cls))?.fields.get(ref[2]) || arg;
        }
        if (!arg || typeof arg === "string") return;
        let url = pathOfArg(arg, new Map());
        if (!url) return;
        const base = text(arg).match(/^\x60\$\{([^}]+)\}/)?.[1];
        if (
          base &&
          !/^(config\.|process\.env\.|environment\.|this\.)/.test(base) &&
          !config.http?.baseUrlVars?.includes(base)
        )
          return;
        const service =
          base && !config.http?.baseUrlVars?.includes(base) && /(URL|HOST)$/.test(base) ? base.split(".").at(-1) : null;
        if (base) url = url.replace(/^\{\}/, "");
        if (
          !base &&
          !server &&
          !/^https?:/.test(url) &&
          !object.startsWith("this.") &&
          !config.http?.clients?.includes(object)
        )
          return;
        httpCalls.push({ source: t.id, path: url, service, method: verb, line: line(n), server });
      });
    }
  }
  const servers = parsed
    .filter(
      (p) => config.entrypoints?.includes(p.r) || (/\bexpress\s*\(/.test(p.sf.text) && /\.listen\s*\(/.test(p.sf.text)),
    )
    .map((p) => p.r);
  return { tests, servers };
}
