"""Switch the disposable Simulator's own appearance while the app is running."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import plistlib
import secrets
import subprocess
import sys
import threading

device, derived, result = sys.argv[1:]
products = Path(derived)/"Build"/"Products"
path = next(products.glob("WorkSystem_*.xctestrun"))
suite = plistlib.loads(path.read_bytes())
targets = [
    item for config in suite.get("TestConfigurations", [])
    for item in config["TestTargets"]
] or [
    value for value in suite.values()
    if isinstance(value, dict) and "TestBundlePath" in value
]
assert targets
gate = "/" + secrets.token_urlsafe()


class Theme(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path not in [gate + "/dark", gate + "/light"]:
            self.send_error(404)
            return
        mode = self.path.split("/")[-1]
        print("SETTINGS_APPEARANCE", mode, flush=True)
        command = ["xcrun", "simctl", "ui", device, "appearance"]
        active = subprocess.run(command + [mode], timeout=30)
        subprocess.run(command, timeout=10)
        self.send_response(200 if active.returncode == 0 else 500)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"OK")


with HTTPServer(("127.0.0.1", 0), Theme) as server:
    url = "http://127.0.0.1:%s%s" % (server.server_port, gate)
    for target in targets:
        target.setdefault("EnvironmentVariables", {})["MOBILE_THEME"] = url
    plan = path.with_name("TabInspection.xctestrun")
    plan.write_bytes(plistlib.dumps(suite))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        status = subprocess.run([
            "xcodebuild", "test-without-building", "-xctestrun", str(plan),
            "-destination", "platform=iOS Simulator,id=" + device,
            "-parallel-testing-enabled", "NO", "-resultBundlePath", result,
        ])
    finally:
        server.shutdown()
        plan.unlink(missing_ok=True)
    raise SystemExit(status.returncode)
