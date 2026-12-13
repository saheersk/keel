"""Generate a bounded local HTTP sample for the shop demo. Never contacts a remote host."""
import argparse
import http.client
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Checkout(BaseHTTPRequestHandler):
    def do_POST(self):
        time.sleep(0.02)
        self.send_response_only(204)
        self.end_headers()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    dest = parser.parse_args().out
    with ThreadingHTTPServer(("127.0.0.1", 0), Checkout) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()

        def request(_):
            conn = http.client.HTTPConnection(*server.server_address, timeout=3)
            start = time.monotonic()
            conn.request("POST", "/api/orders/checkout")
            response = conn.getresponse()
            response.read()
            conn.close()
            return json.dumps(dict(method="POST", route="/api/orders/checkout", status=response.status, duration_ms=(time.monotonic()-start)*1000))

        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=4) as pool:
            lines = list(pool.map(request, range(200)))
        elapsed = time.monotonic()-start
        dest.write_text("\n".join(lines)+"\n")
        print(f"{len(lines)} requests in {elapsed:.3f}s. Use --telemetry {dest} --window-seconds {elapsed:.3f}")
        server.shutdown()


if __name__ == "__main__":
    main()
