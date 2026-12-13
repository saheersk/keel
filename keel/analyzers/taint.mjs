// Request-data flow ("taint") inside functions, and across the calls keel already resolved.
// Sources: req.body / query / params / headers / cookies (the first parameter of a route handler is the request).
// Sinks: database filters, regex, outbound URLs, eval, shell, file paths, whole-object writes.
// Sanitizers (casts, schema validation, escaping) clear the value for the sinks they protect.
// Each result carries the path the value took, so a finding can show it.

const REQ_PROPS = new Set(["body", "query", "params", "headers", "cookies", "files", "file"]);
const REQ_NAME = /^(req|request)$/;
const DB_FILTER = new Set([
  "find", "findOne", "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "updateOne", "updateMany",
  "deleteOne", "deleteMany", "countDocuments", "count", "exists", "replaceOne", "update", "remove", "findAndModify",
]);
const DB_WRITE_DOC = { create: 0, insertMany: 0, insertOne: 0, updateOne: 1, updateMany: 1, findOneAndUpdate: 1, findByIdAndUpdate: 1 };
const HTTP_FN = /^(axios|fetch|got|request|needle|nodeFetch|superagent|undici\.request)$|^(axios|got|superagent|needle|https?|undici)\.(get|post|put|patch|delete|head|request)$/;
const SHELL_FN = /(^|\.)(exec|execSync|spawn|spawnSync|execFile|execFileSync)$/;
const FS_FN = /^(fs(\.promises)?|fsp|fse)\.(readFile|readFileSync|createReadStream|writeFile|writeFileSync|createWriteStream|unlink|unlinkSync|readdir|rm|appendFile)$|^res\.(sendFile|download)$/;
// value -> fully clean (a number, an id, a boolean)
const CLEAN = /^(Number|parseInt|parseFloat|Boolean|ObjectId|isValidObjectId|(mongoose\.)?(Types\.)?ObjectId|Math\.\w+|Date|moment|dayjs)$|\.(isValid|isValidObjectId|length)$/;
// value -> safe for some sinks
const SAFE_FOR = [
  [/^String$|\.toString$/, ["nosql"]],
  [/(^|\.)(escape\w*|escapeRegExp|escapeStringRegexp|quote)$/i, ["regex", "html", "nosql"]],
  [/(^|\.)(validate|validateAsync|parse|safeParse|parseAsync|sanitize\w*|mongoSanitize|clean|pick|omit)$/, ["nosql", "mass", "eval", "shell"]],
  [/(^|\.)basename$/, ["path"]],
];
// route parameters are always strings: they cannot carry {"$ne": ...} or a whole object
const fromReq = (name, prop) => ({ src: `${name}.${prop}`, exact: true, whole: prop !== "params", path: [], safe: prop === "params" ? ["nosql", "mass"] : [] });
const STRING_ONLY = /^(trim|trimStart|trimEnd|toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|split|substring|substr|replace|replaceAll|padStart|padEnd|normalize|join|charAt|repeat)$/;
const PASS = /^(trim|trimStart|trimEnd|toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|charAt|repeat|split|slice|substring|substr|replace|replaceAll|concat|join|padStart|padEnd|normalize|at|flat|map|filter|values|keys|entries)$/;

export function taint({ ts, units, resolveCall, line }) {
  const text = (n) => n?.getText() || "";
  // NestJS handler parameters: @Body() dto, @Body('email') email, @Query('q') q, @Param('id') id, @Headers('x') h
  const NEST_PARAM = { Body: "body", Query: "query", Param: "params", Params: "params", Headers: "headers" };
  function nestSource(param) {
    const d = (ts.canHaveDecorators?.(param) ? ts.getDecorators(param) : param?.decorators)?.find(
      (x) => ts.isCallExpression(x.expression) && NEST_PARAM[text(x.expression.expression)],
    );
    if (!d) return null;
    const prop = NEST_PARAM[text(d.expression.expression)], field = d.expression.arguments[0]?.text;
    const t = fromReq("@" + text(d.expression.expression) + "()", prop);
    if (field) return { ...t, src: `${prop}.${field}`, whole: false, field };
    // a DTO class with class-validator: the ValidationPipe checks each field and drops unknown ones
    const type = param.type && text(param.type);
    if (prop === "body" && type && /^[A-Z]\w*$/.test(type) && !/^(Object|Record|Any)$/.test(type)) return { ...t, safe: [...t.safe, "nosql", "mass"] };
    return t;
  }
  const summaries = new Map(); // unit id -> {params: [name], sinks: [{param, ...}], calls: [{param, target, arg, path}]}
  const found = new Map(); // unit id -> [sink hits]

  for (const u of units) {
    const fn = u.node;
    if (!fn || !fn.parameters) continue;
    const env = new Map();
    const params = fn.parameters.map((p, i) => {
      const names = [];
      (function names_(b) {
        if (ts.isIdentifier(b)) names.push(b.text);
        else if (b?.elements) for (const el of b.elements) names_(el.name);
      })(p.name);
      return names;
    });
    // the request: first parameter of a route handler, or anything called req/request
    params.forEach((names, i) => {
      const nest = nestSource(fn.parameters[i]);
      for (const name of names) {
        if (nest) env.set(name, nest);
        else if ((u.handler && i === 0 && !fn.parameters.some(nestSource)) || REQ_NAME.test(name)) env.set(name, { req: true, src: name, path: [] });
        else env.set(name, { param: i, src: name, path: [] });
      }
    });
    const guarded = /allow(ed)?_?(list|hosts|domains)|white_?list|isAllowed|ALLOWED_/i.test(text(fn));
    const sum = { sinks: [], calls: [] };
    const hits = [];

    const step = (t, label) => (t ? { ...t, path: [...t.path, label].slice(-6) } : null);
    function T(e) {
      if (!e) return null;
      if (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression?.(e) || ts.isTypeAssertionExpression?.(e)) return T(e.expression);
      if (ts.isIdentifier(e)) return env.get(e.text) || null;
      if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
        const base = T(e.expression);
        const prop = ts.isPropertyAccessExpression(e) ? e.name.text : e.argumentExpression?.text;
        if (base?.req) return REQ_PROPS.has(prop) ? fromReq(base.src, prop) : null;
        if (!base && ts.isIdentifier(e.expression) && REQ_NAME.test(e.expression.text) && REQ_PROPS.has(prop)) return fromReq(e.expression.text, prop);
        if (!base) return null;
        return { ...base, whole: false, src: base.src, path: base.path, field: prop };
      }
      if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
        const callee = text(e.expression);
        const last = callee.split(".").at(-1);
        const args = e.arguments || [];
        if (CLEAN.test(callee)) return null;
        for (const [re, kinds] of SAFE_FOR)
          if (re.test(callee)) {
            const inner = re.source.includes("toString") && ts.isPropertyAccessExpression(e.expression) ? T(e.expression.expression) : args.map(T).find(Boolean);
            return inner ? { ...inner, safe: [...(inner.safe || []), ...kinds], path: [...inner.path, callee + "()"] } : null;
          }
        if (ts.isPropertyAccessExpression(e.expression) && PASS.test(last)) {
          const t = step(T(e.expression.expression), "." + last + "()");
          // only strings have these methods, and they return strings (or arrays of strings): no {"$ne": ...} and no whole object
          return t && STRING_ONLY.test(last) ? { ...t, whole: false, safe: [...new Set([...(t.safe || []), "nosql", "mass"])] } : t;
        }
        if (/^JSON\.parse$|^Object\.assign$|^structuredClone$|^_\.(merge|cloneDeep|clone)$/.test(callee)) return step(args.map(T).find(Boolean), callee + "()");
        return null;
      }
      if (ts.isTemplateExpression(e)) {
        const t = e.templateSpans.map((s) => T(s.expression)).find(Boolean);
        return t ? { ...t, whole: false, inString: true, path: t.path } : null;
      }
      if (ts.isBinaryExpression(e)) {
        const k = e.operatorToken.kind;
        if (k === ts.SyntaxKind.PlusToken) { const t = T(e.left) || T(e.right); return t && { ...t, whole: false, inString: true }; }
        if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) return T(e.left) || T(e.right);
        return null;
      }
      if (ts.isConditionalExpression(e)) {
        // ['jpg', 'png'].includes(x) ? x : 'jpg' : the value is one from the allow-list
        const c = e.condition;
        const allowed = ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === "includes"
          && ts.isArrayLiteralExpression(c.expression.expression) && c.arguments[0] && text(c.arguments[0]) === text(e.whenTrue);
        return (allowed ? null : T(e.whenTrue)) || T(e.whenFalse);
      }
      if (ts.isObjectLiteralExpression(e)) {
        for (const p of e.properties) {
          const t = ts.isSpreadAssignment(p) ? T(p.expression) : ts.isPropertyAssignment(p) ? T(p.initializer) : ts.isShorthandPropertyAssignment(p) ? env.get(p.name.text) : null;
          if (t) return { ...t, whole: ts.isSpreadAssignment(p) && t.whole, inObject: true };
        }
        return null;
      }
      if (ts.isArrayLiteralExpression(e)) return e.elements.map(T).find(Boolean) || null;
      return null;
    }
    function bind(name, init) {
      if (ts.isIdentifier(name)) {
        const t = T(init);
        if (t) env.set(name.text, step(t, name.text));
        else env.delete(name.text);
      } else if (ts.isObjectBindingPattern(name)) {
        const t = T(init);
        for (const el of name.elements) {
          const prop = text(el.propertyName || el.name);
          if (!t) { if (ts.isIdentifier(el.name)) env.delete(el.name.text); continue; }
          const sub = t.req ? (REQ_PROPS.has(prop) ? fromReq(t.src, prop) : null) : { ...t, whole: !!el.dotDotDotToken && t.whole, field: prop };
          if (ts.isIdentifier(el.name)) sub ? env.set(el.name.text, step(sub, el.name.text)) : env.delete(el.name.text);
          else bind(el.name, init);
        }
      } else if (ts.isArrayBindingPattern(name)) {
        const t = T(init);
        for (const el of name.elements) if (el.name && ts.isIdentifier(el.name)) t ? env.set(el.name.text, step(t, el.name.text)) : env.delete(el.name.text);
      }
    }
    // 'http://' + host + '/product/' + sku: the caller picks only the end of the path, not where the request goes
    function hostFixed(e) {
      if (!e) return false;
      const parts = [];
      (function flat(x) {
        if (ts.isParenthesizedExpression(x)) return flat(x.expression);
        if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) { flat(x.left); flat(x.right); return; }
        if (ts.isTemplateExpression(x)) { parts.push(x.head.text); for (const sp of x.templateSpans) { parts.push(sp.expression); parts.push(sp.literal.text); } return; }
        parts.push(ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) ? x.text : x);
      })(e);
      if (parts.length < 2) return false;
      let prefix = "";
      for (const x of parts) {
        if (typeof x === "string") { prefix += x; continue; }
        if (T(x)) return /^\//.test(prefix) || /:\/\/[^/]+\//.test(prefix);
        prefix += "h"; // a fixed value such as a service host variable
      }
      return false;
    }
    function sink(kind, at, t, expr) {
      if (!t || (t.safe || []).includes(kind)) return;
      if (kind === "ssrf" && guarded) return;
      const hit = { kind, line: line(at), expr: text(expr).replace(/\s+/g, " ").slice(0, 90), src: t.src, path: t.path, field: t.field || null };
      if (t.param !== undefined) sum.sinks.push({ ...hit, param: t.param });
      else hits.push({ ...hit, exact: true });
    }
    function call(n) {
      const callee = text(n.expression);
      const last = callee.split(".").at(-1);
      const args = n.arguments || [];
      const a0 = args[0];
      // raw SQL built from request text: sequelize.query(`... ${x}`), knex.raw, prisma.$queryRawUnsafe, pool.query("..." + x)
      if (/(^|\.)(query|raw|execute|\$queryRawUnsafe|\$executeRawUnsafe|unsafe)$/.test(callee) && a0 && (ts.isTemplateExpression(a0) || ts.isBinaryExpression(a0)) && /\b(select|insert|update|delete)\b/i.test(text(a0))) {
        const t = T(a0);
        if (t) sink("sql", n, t, n);
      }
      // a Sequelize/TypeORM filter ({ where: ... }) is SQL with bound values: JSON cannot carry its operators
      // Sequelize's update(values, { where }) and destroy({ where }) put the filter in a `where` object too
      const hasWhere = (x) => x && ts.isObjectLiteralExpression(x) && x.properties.some((pr) => pr.name && ts.isIdentifier(pr.name) && pr.name.text === "where");
      const sqlOrm = hasWhere(a0) || hasWhere(args[1]);
      const oneArgUpdate = last === "update" && args.length < 2;
      if (!sqlOrm && !oneArgUpdate && ts.isPropertyAccessExpression(n.expression) && DB_FILTER.has(last) && a0 && !ts.isArrowFunction(a0) && !ts.isFunctionExpression(a0)) {
        // the whole filter from the request, or a field value that may carry {$ne: ...}
        const t = T(a0);
        if (t && !t.inString) sink("nosql", n, t, n);
      }
      if (ts.isPropertyAccessExpression(n.expression) && last === "aggregate" && a0) sink("nosql", n, T(a0), n);
      if (ts.isPropertyAccessExpression(n.expression) && last in DB_WRITE_DOC) {
        const t = T(args[DB_WRITE_DOC[last]]);
        if (t?.whole && !t.inObject) sink("mass", n, t, n);
      }
      if ((callee === "RegExp" || ts.isNewExpression(n) && callee === "RegExp") && a0) sink("regex", n, T(a0), n);
      if ((HTTP_FN.test(callee) || /^require\(['"](axios|got|node-fetch|needle|superagent)['"]\)(\.(get|post|put|patch|delete|head|request))?$/.test(callee)) && a0) {
        let t = T(a0);
        if (!t && ts.isObjectLiteralExpression(a0))
          for (const p of a0.properties) if (ts.isPropertyAssignment(p) && /^(url|baseURL|host|hostname|uri)$/.test(text(p.name))) t = T(p.initializer) || t;
        if (t && !hostFixed(ts.isObjectLiteralExpression(a0) ? null : a0)) sink("ssrf", n, t, n);
      }
      if ((callee === "eval" || callee === "Function" || /^vm\.run\w*$/.test(callee)) && a0) sink("eval", n, T(a0), n);
      if (/^(setTimeout|setInterval)$/.test(callee) && a0 && !ts.isArrowFunction(a0) && !ts.isFunctionExpression(a0) && !ts.isIdentifier(a0)) sink("eval", n, T(a0), n);
      const receiver = ts.isPropertyAccessExpression(n.expression) && n.expression.expression;
      const regexExec = receiver && n.expression.name.text === "exec" &&
        (ts.isRegularExpressionLiteral(receiver) || (ts.isNewExpression(receiver) && text(receiver.expression) === "RegExp"));
      if (!regexExec && SHELL_FN.test(callee) && a0 && !/^(this\.)?\w*(regex|re|pattern|query|db|model)\w*\.exec$/i.test(callee)) sink("shell", n, T(a0), n);
      if (FS_FN.test(callee) && a0) sink("path", n, T(a0), n);
      // across calls: a value from the request passed into another function keel knows
      const target = resolveCall(u, n);
      if (target)
        args.forEach((a, i) => {
          const t = T(a);
          if (!t) return;
          const rec = { target, arg: i, src: t.src + (t.field && !t.path.length ? "." + t.field : ""), path: [...t.path, callee + "()"], line: line(n), whole: t.whole, safe: t.safe };
          if (t.param !== undefined) sum.calls.push({ ...rec, param: t.param });
          else hits.push({ ...rec, kind: "call" });
        });
    }
    (function visit(n) {
      if (n !== fn && (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n))) return;
      if (ts.isVariableDeclaration(n) && n.initializer) { visit(n.initializer); bind(n.name, n.initializer); return; }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) {
        visit(n.right);
        bind(n.left, n.right);
        return;
      }
      if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && ts.isVariableDeclarationList(n.initializer)) {
        const t = T(n.expression);
        for (const d of n.initializer.declarations) if (ts.isIdentifier(d.name) && t) env.set(d.name.text, step(t, d.name.text));
      }
      if (ts.isPropertyAssignment(n) && /^['"]?\$(regex|where)['"]?$/.test(text(n.name))) sink(text(n.name).includes("where") ? "eval" : "regex", n, T(n.initializer), n.parent);
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) call(n);
      ts.forEachChild(n, visit);
    })(fn.body || fn);
    summaries.set(u.id, sum);
    found.set(u.id, hits);
  }

  // follow request values into the functions they are passed to (a few calls deep)
  const out = new Map();
  const push = (id, hit) => (out.get(id) || out.set(id, []).get(id)).push(hit);
  const queue = [];
  for (const [id, hits] of found)
    for (const h of hits) {
      if (h.kind === "call") queue.push({ from: id, ...h, depth: 1 });
      else push(id, h);
    }
  const seen = new Set();
  while (queue.length) {
    const c = queue.shift();
    // a safe path (trimmed text) must not block an unsafe one (the raw value) into the same function
    const key = c.target + ":" + c.arg + ":" + c.src + ":" + [...new Set(c.safe || [])].sort().join(",") + ":" + !!c.whole;
    if (seen.has(key) || c.depth > 5) continue;
    seen.add(key);
    const sum = summaries.get(c.target);
    if (!sum) continue;
    for (const s of sum.sinks)
      if (s.param === c.arg && !(c.safe || []).includes(s.kind) && !(s.kind === "mass" && !c.whole))
        push(c.target, { ...s, exact: true, src: c.src, path: [...c.path, ...s.path], via: c.from });
    for (const n of sum.calls)
      if (n.param === c.arg) queue.push({ ...n, from: c.target, src: c.src, path: [...c.path, ...n.path], depth: c.depth + 1, safe: [...(c.safe || []), ...(n.safe || [])], whole: c.whole && n.whole });
  }
  // parameters whose name says "this is a webhook or request payload", with no traced caller: likely
  for (const u of units) {
    const sum = summaries.get(u.id);
    if (!sum) continue;
    const names = (u.node.parameters || []).map((p) => text(p.name));
    for (const s of sum.sinks)
      if (/^(body|payload|webhook\w*|event|message|msg|reqBody|requestBody)$/i.test(names[s.param] || "") && !(out.get(u.id) || []).some((h) => h.kind === s.kind))
        push(u.id, { ...s, exact: false });
  }
  return out;
}
