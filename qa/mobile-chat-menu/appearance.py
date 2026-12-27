"""Switch the disposable Simulator's own appearance while the app is running."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import plistlib
import secrets
import subprocess
import sys
import os
import signal
import time
import re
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


out=Path(os.environ['RUNNER_TEMP'])/'chat-menu-screens'
study=os.environ['MENU_GROUP']
record=device if os.environ['STUDY_DEVICE']=='iPhone-16-Pro' else ''
active=None

def stop_movie():
    global active
    if active:
        if active.poll() is None:
            active.send_signal(signal.SIGINT)
            try:active.wait(timeout=14)
            except subprocess.TimeoutExpired:active.terminate();active.wait(timeout=6)
        active=None

class Theme(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        global active
        item=self.path.split('/')[-1]
        if self.path==gate+'/'+item and re.fullmatch(r'(?:film-m[179](?:-keep|-blur)?|stop)',item):
            if record:
                stop_movie()
                if item!='stop':
                    name=study+'-'+item
                    print("MENU_VIDEO",name,time.time(),flush=True)
                    active=subprocess.Popen(['xcrun','simctl','io',device,'recordVideo',str(out/(name+'.mov'))])
                    time.sleep(1.0)
            self.send_response(200)
            self.send_header("Content-Length","2")
            self.end_headers()
            self.wfile.write(b"OK")
            return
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
        target.setdefault("EnvironmentVariables", {}).update(MENU_SIMULATOR=url,MENU_GROUP=study,MENU_RECORD="1" if record else "0",MENU_CASES=os.getenv("MENU_CASES",""))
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
        stop_movie()
        plan.unlink(missing_ok=True)
    raise SystemExit(status.returncode)
