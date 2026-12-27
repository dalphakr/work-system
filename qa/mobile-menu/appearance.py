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
        allowed = ("dark", "light", "large", "extra-extra-extra-large", "accessibility-large", "accessibility-extra-extra-extra-large")
        if self.path not in {gate + "/" + v for v in allowed}:
            self.send_error(404)
            return
        mode = self.path.split("/")[-1]
        print("SETTINGS_APPEARANCE", mode, flush=True)
        setting = "appearance" if mode in ("light","dark") else "content_size"
        command = ["xcrun", "simctl", "ui", device, setting]
        # The app's window writes its live traits after every launch. A
        # second simctl sampling call here can block a cold Simulator.
        try:
            status=subprocess.run(command+[mode], timeout=105).returncode
        except subprocess.TimeoutExpired:
            status=1
        self.send_response(200 if status==0 else 500)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"OK")


with HTTPServer(("127.0.0.1", 0), Theme) as server:
    url = "http://127.0.0.1:%s%s" % (server.server_port, gate)
    for target in targets:
        target.setdefault("EnvironmentVariables", {})["MENU_SIMULATOR"] = url
    plan = path.with_name("MenuSizes.xctestrun")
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
