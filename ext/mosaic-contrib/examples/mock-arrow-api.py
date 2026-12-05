"""Mock of the Trino Arrow API contract, backed by DuckDB instead of Trino.

Accepts POST {query, user, password, catalog, schema, format} and returns the
query result as an Arrow IPC stream. Relative file paths in queries resolve
against the repository's data/ directory. Set DELAY (seconds) to simulate a
slow backend, which makes parallel loading visible.

    uv run --no-project --with duckdb --with pyarrow examples/mock-arrow-api.py
"""

import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import duckdb
import pyarrow as pa

DATA_DIR = Path(__file__).resolve().parents[3] / "data"
PORT = int(os.environ.get("PORT", "8888"))
DELAY = float(os.environ.get("DELAY", "0"))


class Handler(BaseHTTPRequestHandler):
    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_POST(self):
        try:
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            query = request["query"]
            self.log_message("query by %s: %s", request.get("user"), query)
            time.sleep(DELAY)
            con = duckdb.connect()
            con.execute(f"SET file_search_path = '{DATA_DIR}'")
            table = con.execute(query).to_arrow_table()
            sink = pa.BufferOutputStream()
            with pa.ipc.new_stream(sink, table.schema) as writer:
                writer.write_table(table)
            body = sink.getvalue().to_pybytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.apache.arrow.stream")
        except Exception as e:
            body = json.dumps({"error": str(e)}).encode()
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.cors()
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    print(f"Mock Arrow API on http://localhost:{PORT}/trino (data: {DATA_DIR})")
    ThreadingHTTPServer(("", PORT), Handler).serve_forever()
