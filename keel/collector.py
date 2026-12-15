"""Opt-in loopback OTLP/HTTP JSON listener. Only aggregate route data leaves memory."""

import json
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, HTTPServer

from .runtime import spans, summarize_rows


class Collector:
    def __init__(self, port, seconds=300):
        self.rows = deque(maxlen=10000)
        self.seconds = seconds
        self.lock = threading.Lock()
        self.started = time.monotonic()
        self.last_drop = float("-inf")
        collector = self

        class Handler(BaseHTTPRequestHandler):
            def setup(self):
                super().setup()
                self.connection.settimeout(3)

            def log_message(self, *args):
                pass

            def do_POST(self):
                if self.path != "/v1/traces" or self.headers.get("Origin"):
                    return self.send_error(403)
                if self.headers.get_content_type() != "application/json":
                    return self.send_error(415)
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 0 < size <= 2_000_000:
                        return self.send_error(413)
                    self.connection.settimeout(3)
                    doc = json.loads(self.rfile.read(size))
                    if not isinstance(doc, dict) or not isinstance(doc.get("resourceSpans"), list):
                        raise ValueError
                    collector.add(doc)
                except (ValueError, TypeError, KeyError, AttributeError, TimeoutError, RecursionError, OverflowError):
                    return self.send_error(400)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b"{}")

        from .site import bind_host  # a container receives spans from other containers on KEEL_HOST

        self.server = HTTPServer((bind_host(), port), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def add(self, doc):
        now = time.monotonic()
        batch = list(spans(doc))
        for row in batch:
            if any(not isinstance(x, (str, int, float, type(None))) or isinstance(x, str) and len(x) > 1024 for key, x in row.items() if key != "db_attempts"):
                raise ValueError
        with self.lock:
            for item in batch:
                if len(self.rows) == self.rows.maxlen:
                    self.last_drop = now
                self.rows.append((now, item))

    def snapshot(self, g):
        now = time.monotonic()
        with self.lock:
            while self.rows and self.rows[0][0] < now - self.seconds:
                self.rows.popleft()
            rows = list(self.rows)
            truncated = now - self.last_drop <= self.seconds
        result = summarize_rows(g, (item for _, item in rows))
        result.update(live=True, seconds=None if truncated else min(self.seconds, now - self.started), truncated=truncated)
        return result

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
