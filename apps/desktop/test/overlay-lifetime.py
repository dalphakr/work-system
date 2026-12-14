"""Check a disposable macOS integrated launcher with the repository's PostgreSQL."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import urlopen

repo = Path(__file__).resolve().parents[3]


def wait_until(predicate, seconds=20):
    until = time.monotonic() + seconds
    while not predicate():
        if time.monotonic() >= until:
            raise TimeoutError("Generation cleanup timed out")
        time.sleep(.05)


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def get(url):
    with urlopen(url, timeout=35) as response:
        return json.load(response)


def held_read(origin):
    try:
        get(origin + "/hold")
    except (URLError, ConnectionError):
        return "interrupted"
    return "completed"


def install(stage):
    runtime = stage / "runtime"
    entry = runtime / "server/apps/server/src/start.mjs"
    entry.parent.mkdir(parents=True)
    entry.symlink_to(repo / "apps/server/test/overlay-lifetime.fixture.mjs")
    for file in ("integrated-server.mjs", "integrated-control.mjs", "integrated-backup.mjs", "overlay-generation.mjs", "boot-proof.mjs"):
        shutil.copy(repo / "apps/desktop/native" / file, runtime / file)
    (runtime / "updates").mkdir()
    for file in ("failures.mjs", "failures.json"):
        shutil.copy(repo / "apps/desktop/native/updates" / file, runtime / "updates" / file)
    package = runtime / "server/node_modules/@embedded-postgres/darwin-arm64"
    package.parent.mkdir(parents=True)
    embedded = (repo / "packages/db/node_modules/embedded-postgres").resolve(strict=True)
    package.symlink_to((embedded.parent / "@embedded-postgres/darwin-arm64").resolve(strict=True))
    return runtime / "integrated-server.mjs"


def check(stage, result):
    script = install(stage)
    profile = stage / "profile"
    profile.mkdir(mode=0o700)
    active = profile / "write-overlays/active"
    marker = profile / "db/first/test-marker"
    original = os.urandom(32)
    generations = set()
    for case in ("normal", "parent-eof", "server-failure", "parent-sigkill", "double-loss", "restart", "stock"):
        (profile / "mode").write_text("stock" if case == "stock" else "probe")
        with (stage / (case + ".log")).open("wb") as log:
            launcher = subprocess.Popen(["node", script, profile, "--native-parent"],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log)
        try:
            launcher.stdin.write(os.urandom(32))
            launcher.stdin.flush()
            assert select.select([launcher.stdout], [], [], 45)[0]
            origin = launcher.stdout.readline().decode().strip()
            assert re.fullmatch(r"http://127\.0\.0\.1:\d+", origin), case
            generation = json.loads((active / "owner.json").read_text())["generation"]
            assert generation not in generations
            generations.add(generation)
            server = int((active / "server.pid").read_text())
            out = result[case] = {"generation": generation, "server": server}
            if not marker.exists() and case == "normal":
                marker.write_bytes(original)
            assert marker.read_bytes() == original
            if case == "restart":
                assert not alive(result["double-loss"]["postmaster"])
            if case == "stock":
                assert get(origin + "/healthz")["ok"] and not list((active / generation).iterdir())
                launcher.stdin.close()
                assert launcher.wait(timeout=35) == 0
                assert not active.exists() and not (marker.parent / "postgres/postmaster.pid").exists()
                out.update(health=True, overlayCount=0, primaryStopped=True)
                continue
            assert get(origin + "/preview")["role"] == "ws_sql_writer"
            pidfile, = (active / generation).glob("ws-overlay-*/postgres/postmaster.pid")
            pid, directory, *_ = pidfile.read_text().splitlines()
            pid = int(pid)
            assert directory == str(pidfile.parent) and alive(pid)
            out["postmaster"] = pid
            if case == "double-loss":
                # Neither process can run its normal cleanup. The next launcher must reap the orphan.
                os.kill(server, signal.SIGSTOP)
                launcher.kill()
                launcher.wait(timeout=5)
                os.kill(server, signal.SIGKILL)
                wait_until(lambda: not alive(server))
                assert alive(pid)
                continue
            if case == "parent-sigkill":
                launcher.kill()
                launcher.wait(timeout=5)
                wait_until(lambda: not alive(server) and not alive(pid))
                assert not pidfile.parent.exists()
                out["childHandledEOF"] = True
                continue
            if case == "server-failure":
                os.kill(server, signal.SIGKILL)
                assert launcher.wait(timeout=35) != 0
            elif case == "parent-eof":
                launcher.stdin.close()
                assert launcher.wait(timeout=35) == 0
            else:
                with ThreadPoolExecutor(1) as pool:
                    holding = profile / "holding"
                    holding.unlink(missing_ok=True)
                    future = pool.submit(held_read, origin)
                    wait_until(holding.exists)
                    start = time.monotonic()
                    launcher.terminate()
                    assert launcher.wait(timeout=30) == 0
                    out["pendingPreview"] = future.result()
                    out["drainSeconds"] = round(time.monotonic() - start, 3)
                    assert out["pendingPreview"] == "interrupted" and out["drainSeconds"] < 15
            wait_until(lambda: not alive(pid))
            assert not active.exists()
            out.update(closed=True, exitCode=launcher.returncode)
        finally:
            if launcher.poll() is None:
                launcher.terminate()
                launcher.wait(timeout=35)
            launcher.stdout.close()
            if not launcher.stdin.closed:
                launcher.stdin.close()
    assert marker.read_bytes() == original
    result["passed"] = True


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("evidence_root", type=Path)
    args = parser.parse_args()
    stage = Path(tempfile.mkdtemp(dir=args.evidence_root.resolve(), prefix="overlay-lifetime-"))
    result = {"passed": False, "head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()}
    try:
        check(stage, result)
    finally:
        receipt = stage / "result.json"
        receipt.write_text(json.dumps(result, indent=2) + "\n")
        print(receipt, flush=True)
