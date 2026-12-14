"""Collect literal contract and messaging references. Dynamic endpoints remain unresolved."""

import ast
import re

from graphql import parse


def graphql(out, text):
    for item in parse(text).definitions:
        if item.kind in {"object_type_definition", "object_type_extension"} and item.name.value in {"Query", "Mutation", "Subscription"}:
            for field in item.fields:
                out.node("GraphQL", item.name.value + "." + field.name.value, field.loc.start_token.line)
        if item.kind == "operation_definition":
            for field in item.selection_set.selections:
                if field.kind == "field":
                    line = field.loc.start_token.line
                    out.use("GraphQL", item.operation.value.capitalize() + "." + field.name.value, line)


def proto(out, text):
    text = re.sub(r"//[^\n]*|/\*.*?\*/", lambda m: "\n" * m[0].count("\n"), text, flags=re.S)
    package = re.search(r"\bpackage\s+([\w.]+)", text)
    prefix = package[1] + "." if package else ""
    for block in re.finditer(r"\bservice\s+(\w+)\s*\{(.*?)(?=\bservice\s+\w+\s*\{|\Z)", text, re.S):
        for rpc in re.finditer(r"\brpc\s+(\w+)\s*\(\s*([.\w ]+)\s*\)\s*returns\s*\(\s*([.\w ]+)", block[2]):
            src = out.node("gRPC", prefix + block[1] + "/" + rpc[1], text.count("\n", 0, block.start(2) + rpc.start()) + 1)
            out.field(src, "Request", rpc[2].strip())
            out.field(src, "Response", rpc[3].strip())


def python_events(out, text):
    for call in ast.walk(ast.parse(text)):
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute):
            continue
        op = call.func.attr
        args = {k.arg: k.value for k in call.keywords}

        def value(key, pos=None, args=args, call=call):
            item = args.get(key)
            if item is None and pos is not None and len(call.args) > pos:
                item = call.args[pos]
            return item.value if isinstance(item, ast.Constant) and isinstance(item.value, str) else None

        if op in {"send", "produce", "subscribe", "send_and_wait"} and "kafka" in text.lower():
            channel = value("topic", 0)
            if op == "subscribe":
                arg = args.get("topics") or (call.args[0] if call.args else None)
                if isinstance(arg, (ast.List, ast.Tuple)):
                    for el in arg.elts:
                        if isinstance(el, ast.Constant) and isinstance(el.value, str):
                            out.event("Kafka", el.value, call.lineno, True)
            if channel:
                out.event("Kafka", channel, call.lineno, op == "subscribe")
        if op == "basic_publish":
            exchange = value("exchange", 0)
            if exchange is not None:
                out.event("Rabbit exchange" if exchange else "Rabbit queue", exchange or value("routing_key", 1), call.lineno, False)
        if op == "basic_consume":
            out.event("Rabbit queue", value("queue", 0), call.lineno, True)
        if op == "queue_bind" and value("queue", 0) and value("exchange", 1):
            out.link(
                out.channel("Rabbit exchange", value("exchange", 1)), out.channel("Rabbit queue", value("queue", 0)), "Binds queue", value("routing_key", 2) or "", call.lineno
            )


def javascript(out, text):
    text = re.sub(r"(?m)^\s*//[^\n]*|/\*.*?\*/", lambda m: "\n" * m[0].count("\n"), text)
    patterns = [
        ("Kafka", r"\.(send|subscribe)\s*\(\s*\{[^{}]{0,300}?\btopic\s*:\s*['\"]([\w.-]+)['\"]"),
        ("Rabbit queue", r"\.(sendToQueue|consume)\s*\(\s*['\"]([\w.-]+)['\"]"),
        ("Rabbit exchange", r"\.(publish)\s*\(\s*['\"]([\w.-]+)['\"]\s*,\s*['\"]"),
    ]
    for kind, pattern in patterns:
        for m in re.finditer(pattern, text):
            out.event(kind, m[2], text.count("\n", 0, m.start()) + 1, m[1] in {"consume", "subscribe"})
    for m in re.finditer(r"\b(\w+)\s*:\s*(?:\w+\.)?\w*[Pp]rocedure\b[^;]{0,500}?\.(query|mutation|subscription)\s*\(", text):
        out.node("tRPC", m[1] + "." + m[2], text.count("\n", 0, m.start()) + 1)
    for m in re.finditer(r"\b(?:trpc|api)\.(?:\w+\.)*(\w+)\.(query|mutate|subscribe|useQuery|useMutation)\s*\(", text):
        op = {"useQuery": "query", "useMutation": "mutation", "mutate": "mutation", "subscribe": "subscription"}.get(m[2], m[2])
        out.use("tRPC", m[1] + "." + op, text.count("\n", 0, m.start()) + 1)
