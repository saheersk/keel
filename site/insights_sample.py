"""Build an isolated three-revision demo from the public shop. Run via site/build.sh."""
import json
import shutil
import subprocess
import sys
import tempfile
from copy import deepcopy
from pathlib import Path

from keel import site
from tests.contract_sample import git_repo


def checkout(root):
    shutil.copytree("examples/shop", root)
    config = json.loads((root / "keel.json").read_text())
    config["watch"][0].update(critical=True, lossFraction=0.25, valueUSD=60, targetSuccessPct=99)
    config["capacity"] = {"monthlyUSD": {"scale": 80}}
    events = "def produce(ch):\n    ch.basic_publish(exchange='orders', routing_key='ordered', body='')\n"
    git_repo(root, {
        "keel.json": json.dumps(config),
        "schema.sql": "CREATE TABLE orders(id int, legacy text); CREATE TABLE payments(id int, amount int);",
        "events.py": events,
    }, "Original checkout")
    path = "api/app/routers/orders.py"
    git_repo(root, {
        path: (root / path).read_text().replace('action="checkout"', 'action="checkout_started"'),
    }, "Record the start of checkout")
    git_repo(root, {
        "V2.sql": """ALTER TABLE orders DROP COLUMN legacy;
BEGIN; SELECT * FROM orders FOR UPDATE; UPDATE payments SET amount=1; COMMIT;
BEGIN; SELECT * FROM payments FOR UPDATE; UPDATE orders SET id=2; ROLLBACK;""",
        "events.py": events + """
def listen(ch):
    ch.queue_bind(queue='billing', exchange='orders', routing_key='ordered')
    ch.basic_consume(queue='billing')
""",
    }, "Revise payment processing")


def telemetry(folder):
    template = json.loads(Path("site/checkout-trace.json").read_text())["resourceSpans"][0]["scopeSpans"][0]["spans"]
    rows = []
    for i in range(100):
        spans = deepcopy(template)
        for j, span in enumerate(spans):
            span["traceId"] = f"{i+1:032x}"
            span["endTimeUnixNano"] = str((150 if j == 0 else j * 12) * 1_000_000)
        if i < 4:
            status = next(a for a in spans[0]["attributes"] if a["key"] == "http.response.status_code")
            status["value"]["stringValue"] = "503"
            spans[2].update(status={"code": 2}, endTimeUnixNano="250000000")
            spans[0]["endTimeUnixNano"] = "330000000"
        rows.extend(spans)
    (folder / "traces.json").write_text(json.dumps({"resourceSpans": [{"scopeSpans": [{"spans": rows}]}]}))
    points = [dict(id="ep:POST /api/orders/checkout", profile="prod", rps=r, p95=p, failureRate=f)
              for r, p, f in [(5, 100, 0), (12, 160, 0.01), (15, 330, 0.10)]]
    (folder / "points.json").write_text(json.dumps(points))


def chart(folder):
    templates = folder / "chart/templates"
    templates.mkdir(parents=True)
    (folder / "chart/Chart.yaml").write_text("apiVersion: v2\nname: shop\nversion: 1.0.0\n")
    (folder / "chart/values.yaml").write_text("replicas: 2\n")
    (folder / "staging.yaml").write_text("replicas: 1\n")
    manifest = """apiVersion: apps/v1
kind: Deployment
metadata: {name: checkout}
spec:
  replicas: {{ .Values.replicas }}
  selector: {matchLabels: {app: checkout}}
  template:
    metadata: {labels: {app: checkout}}
    spec:
      containers: [{name: api, image: shop}]
---
apiVersion: v1
kind: Service
metadata: {name: api}
spec:
  selector: {app: checkout}
  ports: [{port: 80}]
"""
    (templates / "api.yaml").write_text(manifest)
    (folder / "snapshot.yaml").write_text(manifest.replace("{{ .Values.replicas }}", "3"))


def build():
    out = Path("site/insights")
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        checkout(folder / "shop")
        telemetry(folder)
        chart(folder)
        subprocess.run([sys.executable, "-m", "keel", "analyze", folder / "shop", "--architecture", "--base", "HEAD~2", "--head", "HEAD",
                        "--history", "HEAD~2", "--telemetry", folder / "traces.json", "--window-seconds", "10",
                        "--calibration", folder / "points.json", "--helm-chart", folder / "chart",
                        "--overlay", f"staging={folder}/staging.yaml", "--deployed", f"defaults={folder}/snapshot.yaml",
                        "--portable", "--out", out, "--quiet"], check=True)
    graph = json.loads((out / "graph.json").read_text())
    graph["meta"].update(example=True, staticDemo=True)
    site.write(graph, out)


if __name__ == "__main__":
    build()
