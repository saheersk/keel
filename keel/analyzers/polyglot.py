"""Go and Java declarations, local calls and HTTP boundaries via Tree-sitter."""

import hashlib
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlsplit

from .workspace import walk

SKIP = {".git", ".venv", "node_modules", "target", "vendor", "build", "dist", ".gradle", "fixtures", "testdata"}
VERBS = {"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"}


def parser(lang):
    from tree_sitter import Language, Parser

    if lang == "go":
        import tree_sitter_go as grammar
    else:
        import tree_sitter_java as grammar
    return Parser(Language(grammar.language()))


def descend(root):
    pending = [root]
    while pending:
        n = pending.pop()
        yield n
        pending.extend(reversed(n.named_children))


def text(n):
    return n.text.decode("utf8", "replace") if n else ""


def annotations(n):
    return text(next((x for x in n.named_children if x.type == "modifiers"), None))


def spring(n):
    owner = n.parent.parent
    prefix = re.search(r'@RequestMapping\s*\(\s*(?:(?:path|value)\s*=\s*)?"([^"]+)"', annotations(owner))
    route = re.search(r"@(Get|Put|Delete|Post|Patch|Request)Mapping\b(?:\s*\(([^)]*)\))?", annotations(n))
    if not route:
        return None
    args = route[2] or ""
    method = route[1].upper()
    if method == "REQUEST":
        verb = re.search(r"RequestMethod\.(\w+)", args)
        if not verb:
            return None
        method = verb[1]
    suffix = re.search(r'"([^"]*)"', args)
    path = "/".join(x[1].strip("/") for x in (prefix, suffix) if x)
    return method, "/" + path.strip("/")


def analyze(repo):
    nodes, edges, http, errors, decls = {}, [], [], [], []
    parsers, names = {}, defaultdict(list)
    for directory, dirs, files in walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for file in sorted(files):
            if not file.endswith((".go", ".java")) or file.endswith("_test.go"):
                continue
            src = Path(directory, file)
            rel = src.relative_to(repo).as_posix()
            if "/src/test/" in "/" + rel or src.stat().st_size > 1_000_000:
                continue
            lang = src.suffix[1:]
            if lang not in parsers:
                parsers[lang] = parser(lang)
            tree = parsers[lang].parse(src.read_bytes())
            if tree.root_node.has_error:
                errors.append(dict(file=rel, line=1, message="Incomplete syntax tree"))
            for n in descend(tree.root_node):
                if n.type not in ("method_declaration", "function_declaration"):
                    continue
                name = text(n.child_by_field_name("name"))
                if not name or not n.child_by_field_name("body"):
                    continue
                key = f"{lang}:{rel}#{name}"
                if key in nodes:
                    key += f":{n.start_byte}"
                line = n.start_point[0] + 1
                nodes[key] = dict(
                    id=key,
                    name=name,
                    file=rel,
                    lang=lang,
                    line=line,
                    endLine=n.end_point[0] + 1,
                    code=text(n)[:8000],
                    codeStart=line,
                    kind="function",
                    group=rel.split("/")[0],
                    hash=hashlib.sha256(n.text).hexdigest(),
                )
                names[lang, name].append(key)
                decls.append((key, n))

    def resolve(source, name):
        hits = names[source["lang"], name]
        local = [k for k in hits if nodes[k]["file"] == source["file"]]
        options = local or [k for k in hits if nodes[k]["group"] == source["group"]] or hits
        return options[0] if len(options) == 1 else None

    def endpoint(method, path, target):
        fn = nodes[target]
        name = method + " " + path
        key = "ep:" + name
        if key in nodes:
            key += "@" + target
        fn["kind"] = "handler"
        nodes[key] = {**fn, "kind": "endpoint", "name": name, "method": method, "path": path, "id": key, "server": fn["group"]}
        edges.append(dict(source=key, target=target, kind="handles", line=fn["line"]))

    for key, n in decls:
        unit = nodes[key]
        if unit["lang"] == "java" and (route := spring(n)):
            endpoint(*route, key)
        for call in descend(n.child_by_field_name("body")):
            if call.type not in ("call_expression", "method_invocation"):
                continue
            line = call.start_point[0] + 1
            fn = text(call.child_by_field_name("function") or call.child_by_field_name("name"))
            method = fn.split(".")[-1]
            dest = resolve(unit, method)
            if dest and dest != key:
                edges.append(dict(source=key, target=dest, kind="calls", line=line))
            args = call.child_by_field_name("arguments")
            if not args or not args.named_children:
                continue
            first = args.named_children[0]
            if first.type not in ("string_literal", "interpreted_string_literal", "raw_string_literal"):
                continue
            url = text(first)[1:-1]
            if unit["lang"] == "go" and len(args.named_children) > 1 and (method.upper() in VERBS or method == "HandleFunc"):
                verb = method.upper()
                if method == "HandleFunc":
                    verb, _, url = url.partition(" ")
                handler = resolve(unit, text(args.named_children[-1]).split(".")[-1])
                if handler and verb in VERBS and url.startswith("/"):
                    endpoint(verb, url, handler)
            if url.startswith(("https://", "http://")):
                verb = re.sub(r"For(Object|Entity)$", "", method).upper()
                if verb in VERBS:
                    parsed = urlsplit(url)
                    http.append(dict(source=key, method=verb, path=parsed.path, line=line, server=True, serviceHost=parsed.hostname))
    return dict(nodes=nodes, edges=edges, calls=http, errors=errors)
