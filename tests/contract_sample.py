"""A repository with two commits whose second one breaks contracts, schema and messaging.

    python -m tests.contract_sample DIR    # then: keel analyze DIR --base HEAD~1 --head HEAD --architecture
"""

import subprocess
import sys
from pathlib import Path

BASE_FILES = {
    "openapi.yaml": """openapi: 3.0.3
paths:
  /orders:
    get:
      parameters: [{name: limit, in: query, schema: {type: integer}}]
      responses: {'200': {content: {application/json: {schema: {$ref: '#/components/schemas/Order'}}}}}
    post:
      requestBody: {content: {application/json: {schema: {type: object, required: [sku], properties: {sku: {type: string}}}}}}
  /orders/{id}:
    delete: {}
components:
  schemas:
    Order: {type: object, properties: {id: {type: string}, total: {type: integer}}}
""",
    "schema.graphql": "type Query { orders(status: String): [Order!]! order(id: ID!): Order }\ntype Order { id: ID! total: Int note: String }\ninput NewOrder { sku: String! }\n",
    "client.graphql": "query One { order(id: 1) { id } }\n",
    "orders.proto": "syntax = 'proto3';\npackage shop;\nmessage Order { string id = 1; int32 total = 2; string note = 3; string code = 4; }\nmessage OrderRequest { string id = 1; }\n"
                    "service Orders {\n  rpc GetOrder(OrderRequest) returns (Order);\n  rpc DeleteOrder(OrderRequest) returns (Order);\n}\n",
    "migrations/V1__init.sql": "CREATE TABLE orders (id bigint PRIMARY KEY, legacy text, total int, note text);\nCREATE TABLE audit (id bigint PRIMARY KEY);\n"
                               "CREATE TABLE gone (id bigint PRIMARY KEY);\n",
    "events.py": "from kafka import KafkaConsumer, KafkaProducer\n\n\ndef publish(producer):\n    producer.send('orders', b'1')\n\n\n"
                 "def listen():\n    return KafkaConsumer('orders', group_id='billing')\n\n\ndef invoices(producer):\n    producer.send('invoices', b'1')\n\n\n"
                 "def read_invoices():\n    return KafkaConsumer('invoices', group_id='billing')\n",
    "report.py": "def totals(db):\n    return db.execute('SELECT legacy, total FROM orders')\n\n\ndef audit(db):\n    return db.execute('SELECT id FROM audit')\n",
}

HEAD_FILES = {
    "openapi.yaml": """openapi: 3.0.3
paths:
  /orders:
    get:
      parameters: [{name: limit, in: query, required: true, schema: {type: integer, example: private-sample}}, {name: region, in: header, required: true, schema: {type: string}}]
      responses: {'200': {content: {application/json: {schema: {$ref: '#/components/schemas/Order'}}}}}
    post:
      requestBody: {content: {application/json: {schema: {type: object, required: [sku], properties: {sku: {type: integer}}}}}}
components:
  schemas:
    Order: {type: object, properties: {id: {type: string}}}
""",
    "schema.graphql": "type Query { orders(status: String!, region: String = \"private-default\"): [Order!]! }\ntype Order { id: ID! total: Int! }\ninput NewOrder { sku: String! qty: Int! }\n",
    "orders.proto": "syntax = 'proto3';\npackage shop;\nmessage Order { string id = 1; int64 total = 2; string code = 5; reserved 3; }\nmessage OrderRequest { string id = 1; }\n"
                    "service Orders {\n  rpc GetOrder(OrderRequest) returns (Order);\n}\n",
    "migrations/V2__change.sql": "ALTER TABLE orders DROP COLUMN legacy;\nALTER TABLE orders DROP COLUMN note;\nALTER TABLE orders ADD COLUMN region text NOT NULL;\n"
                                 "ALTER TABLE orders ADD COLUMN created timestamptz NOT NULL DEFAULT now();\nCREATE INDEX orders_total ON orders (total);\n"
                                 "CREATE INDEX CONCURRENTLY orders_region ON orders (region);\nALTER TABLE orders ALTER COLUMN total TYPE bigint;\nDROP TABLE audit;\nDROP TABLE gone;\n"
                                 "CREATE TABLE fresh (id bigint);\nCREATE INDEX fresh_id ON fresh (id);\n",
    "events.py": "from kafka import KafkaConsumer, KafkaProducer\n\n\ndef publish(producer):\n    producer.send('orders.v2', b'1')\n\n\n"
                 "def listen():\n    return KafkaConsumer('orders', group_id='billing')\n\n\ndef invoices(producer):\n    producer.send('invoices', b'1')\n",
}


def git_repo(path, files, message):
    for name, text in files.items():
        (path / name).parent.mkdir(parents=True, exist_ok=True)
        (path / name).write_text(text)
    run = lambda *a: subprocess.run(["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@example.invalid", *a], check=True, capture_output=True)  # noqa: E731
    if not (path / ".git").exists():
        run("init", "-q", "-b", "main")
    run("add", "-A")
    run("commit", "-qm", message)


def build(path):
    path.mkdir(parents=True, exist_ok=True)
    git_repo(path, BASE_FILES, "base")
    (path / "client.graphql").unlink()
    git_repo(path, HEAD_FILES, "head")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
