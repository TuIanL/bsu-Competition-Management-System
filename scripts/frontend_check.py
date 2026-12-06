"""Run static checks and real frontend flows against an isolated Flask test server."""
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
subprocess.run([sys.executable, str(ROOT / "scripts/check_miniprogram_static.py"),
                str(ROOT / "miniprogram")], env=ENV, check=True)

# Bind an available local port; never reuse a running development database/server.
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]

# Freeze seed and API time at today's 10:20 so check-in works at any time of day.
SERVER = """
import sqlite3, sys
from datetime import datetime
sys.path.insert(0, sys.argv[1])
from app import create_app
from core import _load_database_module
now = datetime.now().replace(hour=10, minute=20, second=0, microsecond=0)
_load_database_module("init_db").init_db(sys.argv[2])
with sqlite3.connect(sys.argv[2]) as db:
    _load_database_module("seed").seed(db, now=now)
app = create_app({"DATABASE": sys.argv[2], "SECRET_KEY": "frontend-check", "NOW_FUNC": lambda: now})
app.run(host="127.0.0.1", port=int(sys.argv[3]), debug=False)
"""
with tempfile.TemporaryDirectory() as tmp:
    with (Path(tmp) / "server.log").open("w+", encoding="utf-8") as server_log:
        server = subprocess.Popen([sys.executable, "-c", SERVER, str(ROOT / "backend"),
                                   str(Path(tmp) / "check.db"), str(port)], env=ENV,
                                  stdout=server_log, stderr=subprocess.STDOUT)
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("Frontend test server exited before becoming ready")
                try:
                    with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=1) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("Frontend test server did not become ready")
            subprocess.run(["node", str(ROOT / "scripts/simulate_miniprogram.js"),
                            str(ROOT / "miniprogram"), f"http://127.0.0.1:{port}"],
                           env=ENV, check=True, timeout=120)
        except Exception:
            server_log.flush()
            server_log.seek(0)
            print(server_log.read(), file=sys.stderr)
            raise
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
