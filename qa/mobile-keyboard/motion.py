"""Capture the system keyboard and real composer, after login only."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import atexit
import os
import secrets
import signal
import subprocess
import threading

motion_device = os.environ["MOBILE_SIMULATOR_ID"]
root = Path(os.environ["MOBILE_ARTIFACTS"]) / "motion"
root.mkdir(parents=True, exist_ok=True)
gate = "/" + secrets.token_urlsafe()
recording = None

def stop():
    global recording
    if recording is not None:
        if recording.poll() is None:
            recording.send_signal(signal.SIGINT)
        try:
            code = recording.wait(timeout=12)
        except subprocess.TimeoutExpired:
            recording.terminate()
            code = recording.wait(timeout=6)
        recording = None
        print("Recording stopped", code, flush=True)

class Recorder(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        global recording
        if self.path == gate + "/stop":
            stop()
        elif self.path in (gate + "/open", gate + "/return") and recording is None:
            destination = root / (self.path.split("/")[-1] + ".mov")
            if destination.exists():
                self.send_error(409)
                return
            recording = subprocess.Popen(
                ["xcrun", "simctl", "io", motion_device, "recordVideo", str(destination)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                bufsize=1, text=True,
            )
            ready = threading.Event()
            def observe(proc):
                for line in proc.stdout:
                    print(line, end="", flush=True)
                    if "recording started" in line.lower():
                        ready.set()
            threading.Thread(target=observe, args=(recording,), daemon=True).start()
            if not ready.wait(timeout=30) or recording.poll() is not None:
                self.send_error(500)
                return
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b"ok")

listener = HTTPServer(("127.0.0.1", 0), Recorder)
threading.Thread(target=listener.serve_forever, daemon=True).start()
atexit.register(stop)
atexit.register(listener.server_close)
atexit.register(listener.shutdown)
motion_url = f"http://127.0.0.1:{listener.server_port}{gate}"
