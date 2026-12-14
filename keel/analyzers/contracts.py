"""Collect literal contract and messaging references. Dynamic endpoints remain unresolved."""

import ast
import re

from graphql import parse


def gql_type(t):
    return gql_type(t.type) + "!" if t.kind == "non_null_type" else "[" + gql_type(t.type) + "]" if t.kind == "list_type" else t.name.value


def gql_input(arg):
    """Type, and whether a client must now send it: non-null with no default."""
    kind = gql_type(arg.type)
    return kind + (" · has default" if arg.default_value is not None else " · required" if kind.endswith("!") else "")


def graphql(out, text):
    roots = {"Query", "Mutation", "Subscription"}
    for item in parse(text).definitions:
        if item.kind in {"object_type_definition", "object_type_extension"} and item.name.value in roots:
            for field in item.fields:
                src = out.node("GraphQL", item.name.value + "." + field.name.value, field.loc.start_token.line)
                out.field(src, "returns", gql_type(field.type))
                for arg in field.arguments or []:
                    out.field(src, "arg " + arg.name.value, gql_input(arg))
        elif item.kind in {"object_type_definition", "object_type_extension", "interface_type_definition", "input_object_type_definition"}:
            entry = item.kind == "input_object_type_definition"
            src = out.node("GraphQL input" if entry else "GraphQL type", item.name.value, item.loc.start_token.line)
            for field in item.fields or []:
                out.field(src, field.name.value, gql_input(field) if entry else gql_type(field.type))
        if item.kind == "operation_definition":
            for field in item.selection_set.selections:
                if field.kind == "field":
                    line = field.loc.start_token.line
                    out.use("GraphQL", item.operation.value.capitalize() + "." + field.name.value, line)


def blocks(text, keyword):
    """Top-level `keyword Name { ... }` bodies, braces balanced, so nested messages stay inside their parent."""
    for m in re.finditer(r"\b" + keyword + r"\s+(\w+)\s*\{", text):
        depth, i = 1, m.end()
        while depth and i < len(text):
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        yield m, text[m.end(): i - 1]


def proto(out, text):
    text = re.sub(r"//[^\n]*|/\*.*?\*/", lambda m: "\n" * m[0].count("\n"), text, flags=re.S)
    package = re.search(r"\bpackage\s+([\w.]+)", text)
    prefix = package[1] + "." if package else ""
    for m, body in blocks(text, "message"):
        if text.count("{", 0, m.start()) != text.count("}", 0, m.start()):
            continue  # nested: read with its parent
        src = out.node("gRPC message", prefix + m[1], text.count("\n", 0, m.start()) + 1)
        flat, n = body, 1
        while n:  # nested messages and enums are their own types
            flat, n = re.subn(r"\b(?:message|enum)\s+\w+\s*\{[^{}]*\}", " ", flat)
        flat = re.sub(r"\boneof\s+\w+\s*\{", ";", flat)  # oneof members are fields of the message
        for f in re.finditer(r"(?:^|[;{}])\s*((?:repeated|optional|required)\s+)?([\w.]+|map\s*<[^>]+>)\s+(\w+)\s*=\s*(\d+)", flat):
            if f[2] not in {"reserved", "option", "extensions"}:
                out.field(src, f[3], ((f[1] or "").strip() + " " + re.sub(r"\s+", "", f[2])).strip() + " = " + f[4])
        for r in re.finditer(r"\breserved\s+([^;]+);", body):
            out.field(src, "reserved", ", ".join(x.strip() for x in r[1].split(",")))
    for block in re.finditer(r"\bservice\s+(\w+)\s*\{(.*?)(?=\bservice\s+\w+\s*\{|\Z)", text, re.S):
        for rpc in re.finditer(r"\brpc\s+(\w+)\s*\(\s*([.\w ]+)\s*\)\s*returns\s*\(\s*([.\w ]+)", block[2]):
            src = out.node("gRPC", prefix + block[1] + "/" + rpc[1], text.count("\n", 0, block.start(2) + rpc.start()) + 1)
            out.field(src, "Request", rpc[2].strip())
            out.field(src, "Response", rpc[3].strip())


def constants(tree):
    """String constants assigned once at module or class level: EXCHANGE = "orders" read as self.EXCHANGE."""
    seen = {}
    for scope in [tree, *(c for c in ast.walk(tree) if isinstance(c, ast.ClassDef))]:
        for st in scope.body:
            if isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name):
                v = st.value.value if isinstance(st.value, ast.Constant) and isinstance(st.value.value, str) else None
                seen[st.targets[0].id] = v if st.targets[0].id not in seen or seen[st.targets[0].id] == v else None
    return {k: v for k, v in seen.items() if v is not None}


def python_events(out, text):
    consumed, groups = [], set()
    tree = ast.parse(text)
    named = constants(tree)
    for call in ast.walk(tree):
        if isinstance(call, ast.Dict):
            for k, v in zip(call.keys, call.values, strict=True):
                if isinstance(k, ast.Constant) and k.value == "group.id" and isinstance(v, ast.Constant) and isinstance(v.value, str):
                    groups.add(v.value)
        if not isinstance(call, ast.Call):
            continue
        for k in call.keywords:
            if k.arg == "group_id" and isinstance(k.value, ast.Constant) and isinstance(k.value.value, str):
                groups.add(k.value.value)
        func = ast.unparse(call.func).split(".")[-1]
        if func in {"KafkaConsumer", "AIOKafkaConsumer"}:
            for arg in call.args:
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    consumed.append(out.event("Kafka", arg.value, call.lineno, True))
        if not isinstance(call.func, ast.Attribute):
            continue
        op = call.func.attr
        args = {k.arg: k.value for k in call.keywords}

        def value(key, pos=None, args=args, call=call):
            item = args.get(key)
            if item is None and pos is not None and len(call.args) > pos:
                item = call.args[pos]
            if isinstance(item, (ast.Name, ast.Attribute)) and (item.id if isinstance(item, ast.Name) else item.attr) in named:
                return named[item.id if isinstance(item, ast.Name) else item.attr]
            return item.value if isinstance(item, ast.Constant) and isinstance(item.value, str) else None

        if op in {"send", "produce", "subscribe", "send_and_wait"} and "kafka" in text.lower():
            channel = value("topic", 0)
            if op == "subscribe":
                arg = args.get("topics") or (call.args[0] if call.args else None)
                if isinstance(arg, (ast.List, ast.Tuple)):
                    for el in arg.elts:
                        if isinstance(el, ast.Constant) and isinstance(el.value, str):
                            consumed.append(out.event("Kafka", el.value, call.lineno, True))
            if channel:
                edge = out.event("Kafka", channel, call.lineno, op == "subscribe")
                if op == "subscribe":
                    consumed.append(edge)
        if op == "basic_publish":
            exchange = value("exchange", 0)
            if exchange is not None:
                out.event("Rabbit exchange" if exchange else "Rabbit queue", exchange or value("routing_key", 1), call.lineno, False)
        if op == "basic_consume":
            out.event("Rabbit queue", value("queue", 0), call.lineno, True)
        if op == "queue_declare" and value("queue", 0) and isinstance(args.get("arguments"), ast.Dict):
            spec = {k.value: v.value for k, v in zip(args["arguments"].keys, args["arguments"].values, strict=True)
                    if isinstance(k, ast.Constant) and isinstance(v, ast.Constant) and isinstance(v.value, str)}
            if spec.get("x-dead-letter-exchange") is not None:
                out.link(out.channel("Rabbit queue", value("queue", 0)), out.channel("Rabbit exchange", spec["x-dead-letter-exchange"] or "(default)"),
                         "Dead-letters to", spec.get("x-dead-letter-routing-key", ""), call.lineno)
        if op == "queue_bind" and value("queue", 0) and value("exchange", 1):
            out.link(
                out.channel("Rabbit exchange", value("exchange", 1)), out.channel("Rabbit queue", value("queue", 0)), "Binds queue", value("routing_key", 2) or "", call.lineno
            )
    out.groups(consumed, groups)


def javascript(out, text):
    text = re.sub(r"(?m)^\s*//[^\n]*|/\*.*?\*/", lambda m: "\n" * m[0].count("\n"), text)
    patterns = [
        ("Kafka", r"\.(send|subscribe)\s*\(\s*\{[^{}]{0,300}?\btopic\s*:\s*['\"]([\w.-]+)['\"]"),
        ("Rabbit queue", r"\.(sendToQueue|consume)\s*\(\s*['\"]([\w.-]+)['\"]"),
        ("Rabbit exchange", r"\.(publish)\s*\(\s*['\"]([\w.-]+)['\"]\s*,\s*['\"]"),
    ]
    consumed = []
    for kind, pattern in patterns:
        for m in re.finditer(pattern, text):
            edge = out.event(kind, m[2], text.count("\n", 0, m.start()) + 1, m[1] in {"consume", "subscribe"})
            if kind == "Kafka" and m[1] == "subscribe":
                consumed.append(edge)
    for m in re.finditer(r"\.subscribe\s*\(\s*\{[^{}]{0,300}?\btopics\s*:\s*\[([^\]]{0,600})\]", text):
        for topic in re.findall(r"['\"]([\w.-]+)['\"]", m[1]):
            consumed.append(out.event("Kafka", topic, text.count("\n", 0, m.start()) + 1, True))
    out.groups(consumed, set(re.findall(r"\bgroupId\s*:\s*['\"]([\w.-]+)['\"]", text)))
    for m in re.finditer(r"\.assertQueue\s*\(\s*['\"]([\w.-]+)['\"]\s*,\s*\{([^;]{0,400}?)(?:deadLetterExchange|['\"]x-dead-letter-exchange['\"])\s*:\s*['\"]([\w.-]*)['\"]", text):
        out.link(out.channel("Rabbit queue", m[1]), out.channel("Rabbit exchange", m[3] or "(default)"), "Dead-letters to", "", text.count("\n", 0, m.start()) + 1)
    for m in re.finditer(r"\b(\w+)\s*:\s*(?:\w+\.)?\w*[Pp]rocedure\b[^;]{0,500}?\.(query|mutation|subscription)\s*\(", text):
        out.node("tRPC", m[1] + "." + m[2], text.count("\n", 0, m.start()) + 1)
    for m in re.finditer(r"\b(?:trpc|api)\.(?:\w+\.)*(\w+)\.(query|mutate|subscribe|useQuery|useMutation)\s*\(", text):
        op = {"useQuery": "query", "useMutation": "mutation", "mutate": "mutation", "subscribe": "subscription"}.get(m[2], m[2])
        out.use("tRPC", m[1] + "." + op, text.count("\n", 0, m.start()) + 1)


def go_messages(out, code):
    """Follow literal RabbitMQ subscriptions and bindings in Go AMQP clients."""
    from .polyglot import descend, parser, text

    root = parser("go").parse(code.encode()).root_node
    if not any(n.type == "import_spec" and re.search(r'github.com/(?:streadway/amqp|rabbitmq/amqp091-go)["`]', text(n)) for n in descend(root)):
        return
    queues = {}
    for call in descend(root):
        if call.type != "call_expression":
            continue
        fn = call.child_by_field_name("function")
        if not fn or fn.type != "selector_expression":
            continue
        op = text(fn.child_by_field_name("field"))
        channel = text(fn.child_by_field_name("operand"))
        args = call.child_by_field_name("arguments")
        if not args:
            continue
        values = [text(n) for n in args.named_children if n.type != "comment"]
        literals = [v[1:-1] if re.fullmatch(r'(["`])[\w.-]{1,249}\1', v) else None for v in values]
        if not values:
            continue
        line = call.start_point.row + 1
        statement = call.parent.parent if call.parent.type == "expression_list" else call.parent
        scope = statement.parent if statement else None
        key = (scope, channel)
        if op == "QueueDeclare" and statement and statement.type in {"short_var_declaration", "assignment_statement"}:
            left = statement.child_by_field_name("left")
            if left and left.named_children:
                queues[key, text(left.named_children[0]) + ".Name"] = literals[0]
        queue = literals[0] or queues.get((key, values[0]))
        if op == "QueueBind" and queue and len(values) >= 5 and literals[2]:
            out.link(out.channel("Rabbit exchange", literals[2]), out.channel("Rabbit queue", queue), "Binds queue", literals[1] or "", line)
        elif op == "Consume" and queue and len(values) >= 7:
            out.event("Rabbit queue", queue, line, True)
