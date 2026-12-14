"""Exercise promotion and rollback using isolated releases and throwaway data."""
import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.request import urlopen
from unittest.mock import patch

import service


def until(check):
    for _ in range(200):
        if check():
            return
        time.sleep(0.1)
    raise RuntimeError("Timed out waiting for fixture")


def check_public_url(root, port):
    url = "https://workspace.example"
    def entry(public, addr, proto="https"):
        return {"proto": proto, "public_url": public, "config": {"addr": addr}}
    target = f"http://localhost:{port}"
    other = [
        entry(url, target, "http"), entry("http://workspace.example", target),
        entry(url, f"http://localhost:{port + 1}"), entry(url, f"http://192.0.2.1:{port}"),
        entry(url, f"http://localhost.example:{port}"), entry(url, target + "/path"),
        entry(url + "/page", target), entry(url + "?x=y", target),
        entry("https://*.example", target), entry("https://a@workspace.example", target),
    ]
    assert service.tunnel_origins(other, port) == set()
    for addr in (target, f"127.0.0.1:{port}", f"http://[::1]:{port}"):
        assert service.tunnel_origins(other + [entry(url, addr)], port) == {url}
    assert len(service.tunnel_origins([entry(url, target), entry("https://other.example", target)], port)) == 2
    runner = root / "read-env"
    runner.write_text("""#!/usr/bin/env python3
from pathlib import Path
import os
Path(os.environ["WORK_SYSTEM_DATA_DIR"], "observed").write_text(os.environ.get("WORK_SYSTEM_PUBLIC_URL", ""))
""")
    runner.chmod(0o700)
    service.save(root / "config.json", {"pnpm": str(runner), "port": port})
    with patch.object(service, "detected_public_url", return_value=url), patch.dict(
            service.os.environ, {"WORK_SYSTEM_PUBLIC_URL": "https://inherited.example"}):
        service.sync_public_url()
        for host, launch_port, expected in (("0.0.0.0", port, url), ("127.0.0.1", port + 1, "")):
            data = root / host
            assert service.start(root, data, host, launch_port, root / "logs/public-url.log").wait(timeout=5) == 0
            assert (data / "observed").read_text() == expected
    with patch.object(service, "detected_public_url", return_value="https://rotated.example"):
        data = root / "rotated"
        assert service.start(root, data, "0.0.0.0", port, root / "logs/public-url.log").wait(timeout=5) == 0
        assert (data / "observed").read_text() == ""


def check_deploy():
    """deploy builds only the named commit, refuses stale rules, and waits for serve to switch."""
    with tempfile.TemporaryDirectory(prefix="work system deploy ") as folder:
        root = Path(folder)
        service.ROOT = root
        source = root / "source"
        subprocess.run(["git", "init", "-q", "-b", "main", source], check=True)

        def commit(runner):
            (source / "ops").mkdir(exist_ok=True)
            (source / "ops/service.py").write_bytes(runner)
            (source / "scripts").mkdir(exist_ok=True)
            (source / "scripts/run-exclusive.py").write_text(
                "import subprocess, sys\nsys.exit(subprocess.call(sys.argv[1:]))\n")
            (source / "commit").write_text(str(time.time_ns()))
            for package, script in (("server", "start"), ("web", "build")):
                manifest = source / "apps" / package / "package.json"
                manifest.parent.mkdir(parents=True, exist_ok=True)
                manifest.write_text(json.dumps({"scripts": {script: "true"}}))
            subprocess.run(["git", "-C", source, "add", "-A"], check=True)
            subprocess.run(["git", "-C", source, "-c", "user.name=ops", "-c", "user.email=ops@example.invalid",
                            "commit", "-qm", "release"], check=True)
            return subprocess.check_output(["git", "-C", source, "rev-parse", "HEAD"], text=True).strip()

        def refused(sha, expected, error=RuntimeError):
            try:
                service.deploy(sha)
            except error as err:
                assert expected in str(err), err
            else:
                raise AssertionError(f"deploy {sha} was not refused")

        installs = root / "installs"
        pnpm = root / "pnpm"
        broken = root / "broken"
        pnpm.write_text(f"#!/bin/sh\necho \"$*\" >> '{installs}'\n[ -e '{broken}' ] && exit 1\nexit 0\n")
        pnpm.chmod(0o700)
        service.save(root / "config.json", {"remote": str(source), "pnpm": str(pnpm), "port": 1})
        running = Path(service.__file__).read_bytes()

        first = commit(running)
        refused(first, "serve agent is not running")
        with service.lock("serve"):
            refused(first[:12], "full 40-character SHA", ValueError)
            refused("f" * 40, "is not on any branch")
            stale = commit(running + b"\n# Rules the installed copy does not have\n")
            refused(stale, "Installed service.py")
            assert not (root / "releases" / stale).exists() and not installs.exists()

            # An accepted release branch that main never saw, failing once and then fixed.
            subprocess.run(["git", "-C", source, "switch", "-q", "-c", "release/accepted"], check=True)
            accepted = commit(running)
            subprocess.run(["git", "-C", source, "switch", "-q", "main"], check=True)
            broken.touch()
            refused(accepted, "", subprocess.CalledProcessError)
            assert not (root / "pending.json").exists() and not (root / "failed.json").exists()
            broken.unlink()
            switches = []

            def serve_once(outcome):
                until(lambda: (root / "pending.json").exists())
                pending = service.read(root / "pending.json")
                switches.append(pending)
                if outcome == "switch":
                    service.save(root / "active.json", {"sha": pending, "database": "fixture"})
                else:
                    service.save(root / "failed.json", pending)
                (root / "pending.json").unlink()

            with patch.object(service, "probe"):
                for outcome in ("switch", "fail"):
                    sha = accepted if outcome == "switch" else commit(running)
                    worker = threading.Thread(target=serve_once, args=(outcome,))
                    worker.start()
                    if outcome == "switch":
                        service.deploy(sha)
                    else:
                        refused(sha, "keeps serving")
                    worker.join()
                calls = installs.read_text().count("install")
                service.deploy(accepted)
            assert switches == [accepted, sha] and calls == 3 and installs.read_text().count("install") == 3
            assert service.read(root / "active.json")["sha"] == accepted
            stamp = service.read(root / "releases" / accepted / "apps/server/dist/release.json")
            assert stamp == {"version": "0.1.3", "build": accepted[:12]}

        # Free space goes to parked databases only; deploy stops when that is not enough.
        (root / "db-retired/old").mkdir(parents=True)
        (root / "backups/recent").mkdir(parents=True)
        low = service.shutil.disk_usage(root)._replace(free=0)
        with patch.object(service.shutil, "disk_usage", return_value=low), service.lock("serve"):
            refused(commit(running), "Nothing was switched")
        assert not (root / "db-retired/old").exists() and (root / "backups/recent").is_dir()


def main():
    check_deploy()
    with tempfile.TemporaryDirectory(prefix="work system ops ") as folder:
        root = Path(folder)
        service.ROOT = root
        port = service.free_port()
        check_public_url(root, port)
        runner = root / "fixture"
        runner.write_text("""#!/usr/bin/env python3
import http.server, os
from pathlib import Path
data = Path(os.environ['WORK_SYSTEM_DATA_DIR']) / 'value'
codex = Path(os.environ['CODEX_HOME'])
assert codex == data.parent / 'server-codex/credentials'
assert os.environ['WORK_SYSTEM_SERVER_CODEX_PATH'] == '/fixture/codex'
assert codex.is_dir() and codex.stat().st_mode & 0o077 == 0
assert 'OPENAI_API_KEY' not in os.environ and 'CODEX_API_KEY' not in os.environ
release = Path('apps/web/dist/index.html').read_text()
if release == 'broken' and data.exists():
    data.write_text('failed migration')
    print('fixture: Destructive schema changes require an explicit migration.', flush=True)
    raise SystemExit(1)
print('fixture serving ' + release, flush=True)
if not data.exists():
    data.write_text('preserved record')
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write((release if self.path == '/' else data.read_text()).encode())
http.server.HTTPServer((os.environ['HOST'], int(os.environ['PORT'])), Handler).serve_forever()
""")
        runner.chmod(0o700)
        service.save(root / "config.json", {"port": port, "pnpm": str(runner), "codexBinary": "/fixture/codex"})
        for sha, title in (("a"*40, "old"), ("b"*40, "new"), ("c"*40, "broken"), ("d"*40, "later")):
            dist = root / "releases" / sha / "apps/web/dist"
            dist.mkdir(parents=True)
            (dist / "index.html").write_text(title)
        installer = root / "fixture installer.dmg"
        installer.write_bytes(b"fixture only")
        digest = hashlib.sha256(installer.read_bytes()).hexdigest()
        service.publish_installer(installer, digest)
        installer.write_bytes(b"wrong file")
        try:
            service.publish_installer(installer, digest)
        except ValueError:
            pass
        else:
            raise AssertionError("Wrong checksum was accepted")
        for release in (root / "releases").iterdir():
            assert (release / "apps/web/dist/downloads" / service.DMG).read_bytes() == b"fixture only"
        completed = []
        serve_log = root / "serve.log"
        def server():
            with open(serve_log, "ab") as output:
                return subprocess.Popen([sys.executable, "-c",
                    "import sys, service; from pathlib import Path; service.ROOT=Path(sys.argv[1]); service.serve()",
                    folder], cwd=Path(__file__).parent, stderr=output)
        def request(path):
            try:
                with urlopen(f"http://127.0.0.1:{port}/{path}", timeout=1) as response:
                    return response.read().decode()
            except OSError:
                return ""
        process = server()
        try:
            for letter in ("a", "b"):
                service.save(root / "pending.json", letter * 40)
                until(lambda: service.read(root / "active.json", {}).get("sha") == letter*40)
                completed.append(service.read(root / "active.json"))
            assert completed[0]["database"] != completed[1]["database"]
            service.save(root / "pending.json", "c"*40)
            until(lambda: service.read(root / "failed.json") == "c"*40)
            # The candidate's own output reaches serve.log with the failure, and the server keeps a log.
            assert "fixture: Destructive schema changes" in serve_log.read_text()
            assert "fixture: Destructive schema changes" in (root / "logs/candidate.log").read_text()
            until(lambda: request("") == "new")
            assert "fixture serving new" in (root / "logs/server.log").read_text()
            assert request("healthz") == "preserved record"
            process.terminate()
            assert process.wait(timeout=30) == 0
            process = server()
            until(lambda: request("") == "new")
            assert request("healthz") == "preserved record"
            try:
                service.rollback()
            except RuntimeError:
                pass
            else:
                raise AssertionError("Rolled back while the server was running")
            process.terminate()
            assert process.wait(timeout=30) == 0
            service.rollback()
            assert service.read(root / "active.json") == completed[0]
            assert service.read(root / "previous.json") == completed[1]
            assert not (root / "pending.json").exists()
            process = server()
            until(lambda: request("") == "old")
            assert request("healthz") == "preserved record"
            # The database leaving previous.json is parked, not deleted; expired parked ones go.
            expired = root / "db-retired/expired"
            expired.mkdir(parents=True)
            os.utime(expired, (0, 0))
            # Six recent parked databases already exist, so the oldest of them goes over the limit.
            for age in range(service.RETIRED_LIMIT):
                recent = root / f"db-retired/recent-{age}"
                recent.mkdir()
                os.utime(recent, (time.time() - 60 - age, time.time() - 60 - age))
            # Backups leave only by age, however many there are.
            backups = root / "backups"
            assert sorted(path.name.split("-", 1)[1] for path in backups.iterdir()) == [
                f"{'a'*12}-{completed[0]['database']}", f"{'b'*12}-{completed[1]['database']}"]
            expired_backup = backups / "expired"
            expired_backup.mkdir()
            os.utime(expired_backup, (0, 0))
            for age in range(service.RETIRED_LIMIT + 2):
                (backups / f"recent-{age}").mkdir()
            service.save(root / "pending.json", "d"*40)
            until(lambda: service.read(root / "active.json", {}).get("sha") == "d"*40)
            active = service.read(root / "active.json")
            assert service.read(root / "previous.json") == completed[0]
            assert {path.name for path in (root / "db").iterdir()} == {active["database"], completed[0]["database"]}
            parked = {path.name for path in (root / "db-retired").iterdir()}
            newest = [name for name in parked if name.endswith(f"{'b'*12}-{completed[1]['database']}")]
            assert len(newest) == 1
            assert parked == {*newest, *(f"recent-{age}" for age in range(service.RETIRED_LIMIT - 1))}
            assert (root / "db-retired" / newest[0] / "value").read_text() == "preserved record"
            kept = {path.name for path in backups.iterdir()}
            assert "expired" not in kept and {f"recent-{age}" for age in range(service.RETIRED_LIMIT + 2)} <= kept
            # The switch to d copied a's database once more, as it stood when the server stopped.
            of_a = [name for name in kept if name.endswith(f"{'a'*12}-{completed[0]['database']}")]
            assert len(of_a) == 2
            assert all((backups / name / "value").read_text() == "preserved record" for name in of_a)
        finally:
            process.terminate()
            process.wait(timeout=30)
        log = root / "logs/trim.log"
        log.write_bytes(b"x" * (service.LOG_LIMIT + 1))
        service.trim(log)
        assert log.stat().st_size == 0 and (root / "logs/trim.1.log").stat().st_size == service.LOG_LIMIT + 1
        print("Server output logs, deploy of a named commit, stale rules refusal, low disk stop, failed migration, "
              "database preservation, restart, rollback, retired database retention and backups passed.")


if __name__ == "__main__":
    main()
