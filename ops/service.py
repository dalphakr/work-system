"""LaunchAgent entry points for the account-owned Mac mini installation."""
import argparse
import contextlib
import fcntl
import hashlib
import http.client
import ipaddress
import json
import os
import plistlib
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path.home() / "Library/Application Support/Work System/Server"
LABEL = "app.work-system."
STOP = False
# A database that leaves previous.json stays under db-retired for manual recovery, within these bounds.
RETIRED_SECONDS = 3 * 24 * 60 * 60
RETIRED_LIMIT = 6
# Each switch first copies the database it replaces into backups/; free-space cleanup never touches them.
BACKUP_SECONDS = 7 * 24 * 60 * 60
# Parked databases go oldest first to keep this much free. Below it, deploy stops before building or switching.
MIN_FREE = 5 * 1024 ** 3
# How long deploy waits for the serve agent to switch to a queued commit.
DEPLOY_SECONDS = 600
# Server output files keep one older copy once they pass this size.
LOG_LIMIT = 10 * 1024 * 1024


def read(path, default=None):
    return json.loads(path.read_text()) if path.exists() else default


def save(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as staged:
        json.dump(value, staged)
        staged.flush()
        os.fsync(staged.fileno())
    os.replace(staged.name, path)


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextlib.contextmanager
def lock(name, blocking=False):
    with (ROOT / (name + ".lock")).open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        yield


def tunnel_origins(tunnels, port):
    matches = set()
    for entry in tunnels:
        if not isinstance(entry, dict) or entry.get("proto") != "https":
            continue
        upstream = entry.get("config")
        addr = upstream.get("addr") if isinstance(upstream, dict) else None
        public = entry.get("public_url")
        if not isinstance(addr, str) or not isinstance(public, str):
            continue
        if not re.fullmatch(r"https://[^/?#@\\\s]+/?", public):
            continue
        try:
            target = urlsplit(addr if "://" in addr else "http://" + addr)
            if (target.scheme != "http" or target.port != port or target.username is not None
                    or target.password is not None or target.path not in ("", "/") or target.query
                    or target.fragment or not target.hostname):
                continue
            if target.hostname != "localhost" and not ipaddress.ip_address(target.hostname).is_loopback:
                continue
            endpoint = urlsplit(public)
            host = endpoint.hostname
            if not host or not re.fullmatch(r"[a-z0-9.-]+", host):
                continue
            suffix = "" if endpoint.port in (None, 443) else f":{endpoint.port}"
            matches.add("https://" + host + suffix)
        except ValueError:
            continue
    return matches


def detected_public_url(port):
    # A direct loopback connection never follows redirects or consults a proxy.
    agent = http.client.HTTPConnection("127.0.0.1", 4040, timeout=2)
    try:
        agent.request("GET", "/api/tunnels")
        response = agent.getresponse()
        if response.status != 200:
            raise ValueError("Tunnel agent did not return its catalog")
        catalog = json.load(response)
        if not isinstance(catalog, dict) or not isinstance(catalog.get("tunnels"), list):
            raise ValueError("Invalid tunnel catalog")
        matches = tunnel_origins(catalog["tunnels"], port)
        if len(matches) != 1:
            raise ValueError(f"Expected one HTTPS origin for the loopback server on port {port}")
        return matches.pop()
    finally:
        agent.close()


def sync_public_url():
    with lock("install", blocking=True):
        path = ROOT / "config.json"
        config = read(path)
        if not config:
            raise ValueError("Install the service before syncing its public URL")
        url = detected_public_url(config["port"])
        config["publicUrl"] = url
        save(path, config)
        print(f"Saved {url} for the next production server start")


def trim(log):
    if log.exists() and log.stat().st_size > LOG_LIMIT:
        shutil.copyfile(log, log.with_suffix(".1.log"))
        # The server appends (O_APPEND), so it keeps writing at the new end after truncation.
        os.truncate(log, 0)


def last_lines(log, count=40):
    with open(log, "rb") as file:
        file.seek(max(0, log.stat().st_size - 16384))
        return b"\n".join(file.read().splitlines()[-count:]).decode(errors="replace")


def start(release, data, host, port, log, control=None):
    config = read(ROOT / "config.json")
    env = dict(os.environ)
    for inherited in ("DATABASE_URL", "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL",
                      "WORK_SYSTEM_SERVE_CONTROL_FD", "WORK_SYSTEM_SERVE_PROOF_FD"):
        env.pop(inherited, None)
    dedicated = data / "server-codex" / "credentials"
    dedicated.mkdir(mode=0o700, parents=True, exist_ok=True)
    env["CODEX_HOME"] = str(dedicated)
    if config.get("codexBinary"):
        env["WORK_SYSTEM_SERVER_CODEX_PATH"] = config["codexBinary"]
    else:
        env.pop("WORK_SYSTEM_SERVER_CODEX_PATH", None)
    env.pop("WORK_SYSTEM_PUBLIC_URL", None)
    if config.get("publicUrl") and host == "0.0.0.0" and port == config["port"]:
        try:
            if detected_public_url(port) != config["publicUrl"]:
                raise ValueError("Configured origin changed")
            env["WORK_SYSTEM_PUBLIC_URL"] = config["publicUrl"]
        except (OSError, http.client.HTTPException, ValueError):
            print("Public URL unavailable or changed; run sync-public-url before cutover.",
                  file=sys.stderr, flush=True)
    env.update(HOST=host, PORT=str(port), WORK_SYSTEM_DATA_DIR=str(data))
    data.mkdir(mode=0o700, parents=True, exist_ok=True)
    log.parent.mkdir(exist_ok=True)
    trim(log)
    with open(log, "ab") as output:
        output.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} {release.name[:12]} {host}:{port} {data.name}\n".encode())
        output.flush()
        if control is not None:
            return control.spawn(release, data, config, env, output)
        return subprocess.Popen([config["pnpm"], "--filter", "@work-system/server", "start"],
                                cwd=release, env=env, stdout=output, stderr=subprocess.STDOUT)


def stop(child):
    if child is not None and hasattr(child, "read_control"):
        child.read_control.stop(child)
        return
    if not child or child.poll() is not None:
        return
    descendants = []
    parents = [child.pid]
    servers = []
    while parents:
        pid = parents.pop()
        result = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True)
        for line in result.stdout.split():
            child_pid = int(line)
            parents.append(child_pid)
            descendants.append(child_pid)
            cmd = subprocess.run(["ps", "-p", line, "-o", "command="], capture_output=True, text=True)
            if "src/start.ts" in cmd.stdout and "node" in cmd.stdout:
                servers.append(child_pid)
    for pid in servers or [child.pid]:
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGTERM)
    try:
        child.wait(timeout=18)
    except subprocess.TimeoutExpired:
        for pid in reversed(descendants):
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGTERM)
        child.terminate()
        child.wait(timeout=10)



def health(port, release, child, log):
    deadline = time.monotonic() + 50
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    while time.monotonic() < deadline and not STOP:
        if child.poll() is not None:
            raise RuntimeError(f"Server exited before readiness. Last output of {log}:\n{last_lines(log)}")
        try:
            with client.open(f"http://127.0.0.1:{port}/healthz", timeout=2) as r:
                if r.status != 200:
                    raise ValueError("Unexpected health status")
            # Browsers get the app notice page instead of the built web client (02 A-59).
            with client.open(f"http://127.0.0.1:{port}/", timeout=2) as r:
                if r.status == 200 and child.poll() is None:
                    return
        except (OSError, ValueError):
            pass
        time.sleep(0.4)
    raise RuntimeError(f"Release did not serve healthz and the app notice. Last output of {log}:\n{last_lines(log)}")


def probe(release, data, log):
    port = free_port()
    child = start(release, data, "127.0.0.1", port, log)
    try:
        health(port, release, child, log)
    finally:
        stop(child)


DMG = "Work-System-macOS-arm64.dmg"


def link_installer(release):
    dist = release / "apps/web/dist"
    if not (dist / "index.html").is_file():
        return
    folder = dist / "downloads"
    folder.mkdir(exist_ok=True)
    for name in (DMG, "releases", "desktop-release.json"):
        target = ROOT / "installer" / name
        link = folder / name
        if link.is_symlink() and os.readlink(link) == str(target):
            continue
        if link.is_symlink() or link.exists():
            raise RuntimeError(f"Download path already in use in {release.name}")
        link.symlink_to(target, target_is_directory=name == "releases")


def publish_update(dmg, metadata, developer_id_team=None):
    # The build and the distribution verifier share only the public key.
    verifier = Path(__file__).resolve().parents[1] / "apps/desktop/scripts/verify-release.mjs"
    # The first Developer ID release replaces the published signer with this team.
    transition = ["--developer-id-team", developer_id_team] if developer_id_team else []
    with lock("update", blocking=True):
        folder = ROOT / "installer"
        releases = folder / "releases"
        releases.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=releases) as temp:
            staged = Path(temp) / "release"
            staged.mkdir()
            for name in ("update.json", "desktop-release.json"):
                shutil.copyfile(metadata / name, staged / name)
            shutil.copyfile(dmg, staged / DMG)
            current = read(folder / "desktop-release.json")
            previous_dmg = [folder / DMG] if current else []
            verified = json.loads(subprocess.check_output(
                ["node", verifier, *transition, staged, staged / DMG, *previous_dmg], text=True))
            destination = releases / verified["build"]
            if destination.exists():
                prior = json.loads(subprocess.check_output(
                    ["node", verifier, destination, destination / DMG], text=True))
                if prior != verified:
                    raise RuntimeError("A different artifact already uses this build")
            else:
                staged.rename(destination)
            for checkout in (ROOT / "releases").iterdir():
                if re.fullmatch(r"[0-9a-f]{40,64}", checkout.name):
                    link_installer(checkout)
            def number(version):
                return tuple(map(int, version.split(".")))
            if current and number(current["version"]) > number(verified["version"]):
                raise RuntimeError("A newer installer is already published")
            # Keep immutable URLs valid before exposing either stable pointer.
            for name in ("current", DMG, "desktop-release.json"):
                target = destination.relative_to(folder) if name == "current" else Path("current") / name
                link = Path(temp) / name
                link.symlink_to(target, target_is_directory=name == "current")
                os.replace(link, folder / name)
        print(f"Published {verified['version']} ({verified['build']}) {verified['sha256']}")


def publish_installer(source, expected):
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or source.suffix.lower() != ".dmg":
        raise ValueError("Expected a DMG and its verified SHA-256")
    with lock("update", blocking=True):
        folder = ROOT / "installer"
        folder.mkdir(mode=0o700, exist_ok=True)
        if (folder / "desktop-release.json").is_file():
            raise ValueError("Use publish-update for a signed desktop release")
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as output:
            staged = Path(output.name)
            try:
                digest = hashlib.sha256()
                with source.open("rb") as input_file:
                    for data in iter(lambda: input_file.read(1024 * 1024), b""):
                        digest.update(data)
                        output.write(data)
                if digest.hexdigest() != expected:
                    raise ValueError("DMG checksum mismatch")
                output.flush()
                os.fsync(output.fileno())
                for release in (ROOT / "releases").iterdir():
                    if re.fullmatch(r"[0-9a-f]{40,64}", release.name):
                        link_installer(release)
                os.replace(staged, folder / DMG)
            finally:
                if staged.exists():
                    staged.unlink()
        print(f"/downloads/{DMG}  {(folder / DMG).stat().st_size} bytes  SHA-256 {expected}")


def serving():
    try:
        with lock("serve"):
            return False
    except BlockingIOError:
        return True


def require_room():
    if not make_room():
        free = shutil.disk_usage(ROOT).free / 1024 ** 3
        raise RuntimeError(f"Only {free:.1f} GiB is free on the server disk and a deploy needs "
                           f"{MIN_FREE // 1024 ** 3} GiB. Nothing was switched. Backups under "
                           f"{ROOT / 'backups'} are kept for 7 days and are not removed to make room; "
                           "free space on the disk and deploy again.")


def deploy(sha, companion=None):
    """Build and probe one accepted commit, queue it for serve, and wait until serve has switched."""
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("Give the full 40-character SHA of the accepted commit")
    with lock("update"):
        state = read(ROOT / "active.json", {})
        if state.get("sha") == sha:
            print(f"{sha[:12]} is already serving")
            return
        if not serving():
            raise RuntimeError("The serve agent is not running. Run install or start it before deploying.")
        require_room()
        config = read(ROOT / "config.json")
        mirror = ROOT / "main.git"
        if not mirror.exists():
            with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
                staged = Path(tmp) / "git"
                run("git", "clone", "--bare", "--single-branch", "--branch", "main",
                    config["remote"], staged)
                staged.rename(mirror)
        # An accepted release can sit on a release branch, so every branch is fetched.
        run("git", "-C", mirror, "fetch", "--no-tags", "origin", "+refs/heads/*:refs/heads/*")
        found = subprocess.run(["git", "-C", mirror, "cat-file", "-e", sha + "^{commit}"],
                               stderr=subprocess.DEVNULL).returncode == 0
        if not found:
            raise RuntimeError(f"{sha[:12]} is not on any branch of {config['remote']}")
        # Candidates are judged by this installed copy, so a commit that ships a different
        # ops/service.py would be judged by stale rules.
        for script in [Path(__file__), *([companion] if companion else [])]:
            shipped = subprocess.check_output(["git", "-C", mirror, "show", f"{sha}:ops/{script.name}"])
            running = script.read_bytes()
            if shipped != running:
                repair = ("Update the enrolled entry points from that commit, then deploy again." if companion else
                          "Run python3 ops/service.py install from a checkout of that commit, then deploy again.")
                raise RuntimeError(f"Installed {script.name} {hashlib.sha256(running).hexdigest()[:12]} differs from "
                                   f"ops/{script.name} at {sha[:12]}. {repair}")
        releases = ROOT / "releases"
        releases.mkdir(exist_ok=True)
        keep = {sha, state.get("sha"), read(ROOT / "previous.json", {}).get("sha"),
                read(ROOT / "pending.json")}
        for folder in releases.iterdir():
            if re.fullmatch(r"[0-9a-f]{40,64}", folder.name) and folder.name not in keep:
                shutil.rmtree(folder)
        release = releases / sha
        ready = release / ".work-system-built"
        if not ready.exists():
            if release.exists():
                shutil.rmtree(release)
            run("git", "clone", "--local", "--no-checkout", mirror, release)
            run("git", "-C", release, "checkout", "--detach", sha)
            for package, script in (("server", "start"), ("web", "build")):
                manifest = read(release / "apps" / package / "package.json", {})
                if script not in manifest.get("scripts", {}):
                    raise RuntimeError(f"{sha[:12]} has no @work-system/{package} {script} script")
            run(config["pnpm"], "--filter", "@work-system/web...", "--filter",
                "@work-system/server...", "install", "--frozen-lockfile", cwd=release)
            version_script = release / "ops/release-version.mjs"
            if version_script.is_file():
                version = subprocess.check_output(
                    ["node", version_script, sha], cwd=release, text=True).strip()
                if not re.fullmatch(r"0\.1\.[0-9]+", version):
                    raise RuntimeError("Invalid release version")
            else:
                # Older checkouts predate the public history.
                count = subprocess.check_output(["git", "-C", release, "rev-list", "--first-parent",
                                                 "--count", sha], text=True).strip()
                version = f"0.1.{int(count)}"
            build = sha[:12]
            stamp = release / "apps/server/dist/release.json"
            stamp.parent.mkdir(parents=True, exist_ok=True)
            save(stamp, {"version": version, "build": build})
            build_env = dict(os.environ, VITE_WORK_SYSTEM_RELEASE_VERSION=version,
                             VITE_WORK_SYSTEM_RELEASE_BUILD=build)
            run("/usr/bin/python3", release / "scripts/run-exclusive.py", config["pnpm"],
                "--filter", "@work-system/web", "build", cwd=release, env=build_env)
            ready.touch()
        if (ROOT / "installer" / DMG).is_file():
            link_installer(release)
        with tempfile.TemporaryDirectory(dir=ROOT) as probe_data:
            probe(release, Path(probe_data), ROOT / "logs/deploy-probe.log")
        require_room()
        (ROOT / "failed.json").unlink(missing_ok=True)
        with lock("queue", blocking=True):
            save(ROOT / "pending.json", sha)
        print(f"Queued {sha[:12]}. Waiting for the serve agent to switch.", flush=True)
        deadline = time.monotonic() + DEPLOY_SECONDS
        while time.monotonic() < deadline:
            switched = read(ROOT / "active.json", {})
            if switched.get("sha") == sha:
                print(f"Serving {sha[:12]} with database {switched['database']}. "
                      f"{state.get('sha', 'nothing')[:12]} and its database are in previous.json.")
                return
            if read(ROOT / "failed.json") == sha:
                raise RuntimeError(f"Switching to {sha[:12]} failed; see serve.log and logs/candidate.log. "
                                   f"{state.get('sha', 'nothing')[:12]} keeps serving.")
            time.sleep(1)
        raise RuntimeError(f"The serve agent did not switch to {sha[:12]} within {DEPLOY_SECONDS} seconds. "
                           "pending.json still names it; check serve.log.")


def launch(state, control=None):
    release = ROOT / "releases" / state["sha"]
    port = read(ROOT / "config.json")["port"]
    log = ROOT / "logs/server.log"
    child = start(release, ROOT / "db" / state["database"], "0.0.0.0", port, log, control)
    try:
        health(port, release, child, log)
    except BaseException:
        stop(child)
        raise
    return child


def rollback():
    """Serve the previous release with the database copied before it was replaced."""
    try:
        with lock("serve"), lock("update"):
            active, previous = read(ROOT / "active.json"), read(ROOT / "previous.json")
            if not active or not previous:
                raise RuntimeError("There is no previous release to return to")
            (ROOT / "pending.json").unlink(missing_ok=True)
            save(ROOT / "previous.json", active)
            save(ROOT / "active.json", previous)
    except BlockingIOError:
        raise RuntimeError("Stop the serve agent and any running deploy before rolling back") from None
    print(f"Next start serves {previous['sha'][:12]} with database {previous['database']}. "
          f"{active['sha'][:12]} and its database stay in previous.json.")


def serve(control=None):
    global STOP

    def ending(*_):
        global STOP
        STOP = True

    signal.signal(signal.SIGTERM, ending)
    signal.signal(signal.SIGINT, ending)
    with lock("serve"):
        active = read(ROOT / "active.json")
        child = None
        try:
            while not STOP:
                if control and control.maintenance_waiting():
                    break
                pending = read(ROOT / "pending.json")
                if pending and (not active or pending != active["sha"]):
                    if control:
                        control.begin_switch(pending)
                    stop(child)
                    child = None
                    databases = ROOT / "db"
                    databases.mkdir(exist_ok=True)
                    data = Path(tempfile.mkdtemp(prefix="", dir=databases))
                    try:
                        if active:
                            source = databases / active["database"]
                            if not source.is_dir():
                                raise RuntimeError("Active database directory is missing")
                            if control:
                                control.require_stopped(source)
                            # The database as it stood when the server stopped, kept for BACKUP_SECONDS.
                            name = f"{time.strftime('%Y%m%dT%H%M%S')}-{active['sha'][:12]}-{source.name}"
                            backup = ROOT / "backups" / name
                            backup.parent.mkdir(exist_ok=True)
                            run("/bin/cp", "-cRp", source, backup)
                            os.utime(backup)
                            run("/bin/cp", "-cRp", str(source) + "/.", data)
                        probe(ROOT / "releases" / pending, data, ROOT / "logs/candidate.log")
                        if control:
                            control.require_stopped(data)
                        candidate = {"sha": pending, "database": data.name}
                        if STOP:
                            break
                        child = launch(candidate, control)
                        dropped = read(ROOT / "previous.json", {})
                        if active:
                            save(ROOT / "previous.json", active)
                        save(ROOT / "active.json", candidate)
                        active = candidate
                        retire(databases, dropped)
                        if control:
                            control.finish_switch(pending)
                    except Exception as err:
                        print(f"Candidate {pending} failed: {err}", file=sys.stderr, flush=True)
                        stop(child)
                        child = None
                        if STOP:
                            break
                        save(ROOT / "failed.json", pending)
                    # Another fetch may have published a newer SHA while we promoted.
                    with lock("queue", blocking=True):
                        if read(ROOT / "pending.json") == pending:
                            (ROOT / "pending.json").unlink()
                if active and (child is None or child.poll() is not None) and not STOP:
                    try:
                        child = launch(active, control)
                    except RuntimeError:
                        if not STOP:
                            raise
                if control and child and not STOP:
                    control.check_active(child, active)
                trim(ROOT / "logs/server.log")
                time.sleep(1)
        finally:
            stop(child)


def retire(databases, dropped):
    """Keep only the active and previous databases, parking the one that just left previous.json.

    Backups are removed only after BACKUP_SECONDS, never to make room."""
    retained = {read(ROOT / name, {}).get("database") for name in ("active.json", "previous.json")}
    retired = ROOT / "db-retired"
    retired.mkdir(exist_ok=True)
    for folder in databases.iterdir():
        if folder.name in retained or not folder.is_dir():
            continue
        if folder.name == dropped.get("database"):
            # Back-to-back merges can rotate the pre-install database out within minutes.
            parked = retired / f"{time.strftime('%Y%m%dT%H%M%S')}-{dropped['sha'][:12]}-{folder.name}"
            folder.rename(parked)
            os.utime(parked)
        else:
            shutil.rmtree(folder, ignore_errors=True)
    parked = sorted((folder for folder in retired.iterdir() if folder.is_dir()),
                    key=lambda folder: folder.stat().st_mtime, reverse=True)
    for index, folder in enumerate(parked):
        if index >= RETIRED_LIMIT or time.time() - folder.stat().st_mtime > RETIRED_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
    backups = ROOT / "backups"
    backups.mkdir(exist_ok=True)
    for folder in backups.iterdir():
        if time.time() - folder.stat().st_mtime > BACKUP_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
    make_room()


def make_room():
    """Drop the oldest parked databases until MIN_FREE is free, and report whether it is. Backups stay."""
    retired = ROOT / "db-retired"
    parked = sorted((folder for folder in retired.iterdir() if folder.is_dir()),
                    key=lambda folder: folder.stat().st_mtime) if retired.is_dir() else []
    while parked and shutil.disk_usage(ROOT).free < MIN_FREE:
        shutil.rmtree(parked.pop(0), ignore_errors=True)
    return shutil.disk_usage(ROOT).free >= MIN_FREE


def loaded(domain, label):
    return subprocess.run(["launchctl", "print", domain + "/" + label],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def bootstrap(domain, plist):
    # bootout returns while launchd is still tearing down the previous job.
    deadline = time.monotonic() + 40
    while True:
        result = subprocess.run(["launchctl", "bootstrap", domain, plist], capture_output=True)
        if result.returncode == 0:
            return
        if result.returncode != 5 or time.monotonic() >= deadline:
            raise RuntimeError("launchctl bootstrap failed: " + result.stderr.decode().strip())
        time.sleep(0.3)


def install(remote):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with lock("install"):
        conf = ROOT / "config.json"
        pnpm = shutil.which("pnpm")
        node = shutil.which("node")
        if not pnpm or not node:
            raise RuntimeError("Install Node 22.18+ and the repository pnpm version first")
        config = read(conf, {"remote": remote, "port": free_port()})
        if config["remote"] != remote:
            raise RuntimeError("This installation already tracks a different repository")
        config["pnpm"] = pnpm
        binary = shutil.which("codex")
        if binary:
            run(binary, "--version", stdout=subprocess.DEVNULL)
            config["codexBinary"] = os.path.abspath(binary)
        save(conf, config)
        entry = ROOT / "service.py"
        changed = not entry.is_file() or entry.read_bytes() != Path(__file__).read_bytes()
        staged = ROOT / "service.py.new"
        shutil.copyfile(__file__, staged)
        os.replace(staged, entry)
        if changed:
            # Verdicts left by the replaced rules no longer apply.
            for verdict in ("failed.json", "outdated.json"):
                (ROOT / verdict).unlink(missing_ok=True)
        agents = Path.home() / "Library/LaunchAgents"
        agents.mkdir(parents=True, exist_ok=True)
        domain = f"gui/{os.getuid()}"
        # Production moves only when deploy names an accepted commit, so the updater that
        # followed main in earlier installs is stopped and its definition removed for good.
        updater = LABEL + "update"
        if loaded(domain, updater):
            run("launchctl", "bootout", domain + "/" + updater)
        (agents / (updater + ".plist")).unlink(missing_ok=True)
        label = LABEL + "serve"
        log = str(ROOT / "serve.log")
        plist = agents / (label + ".plist")
        job = {"Label": label, "ProgramArguments": ["/usr/bin/python3", str(entry), "serve"],
               "EnvironmentVariables": {"PATH": os.pathsep.join([str(Path(node).parent),
                   str(Path(pnpm).parent), "/opt/homebrew/bin", "/usr/local/bin",
                   "/usr/bin", "/bin", "/usr/sbin", "/sbin"])},
               "RunAtLoad": True, "KeepAlive": True, "ExitTimeOut": 50, "Umask": 0o077,
               "StandardOutPath": log, "StandardErrorPath": log}
        definition = plistlib.dumps(job)
        running = loaded(domain, label)
        if not (running and not changed and plist.is_file() and plist.read_bytes() == definition):
            if running:
                run("launchctl", "bootout", domain + "/" + label)
            plist.write_bytes(definition)
            bootstrap(domain, plist)
        print(f"Installed for {domain}, port {config['port']}. "
              f"Switch production with python3 '{entry}' deploy <accepted commit SHA>.")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["install", "serve", "deploy", "rollback", "publish-desktop", "publish-update", "sync-public-url"])
    parser.add_argument("sha", nargs="?")
    parser.add_argument("--remote")
    parser.add_argument("--dmg", type=Path)
    parser.add_argument("--sha256")
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--developer-id-team")
    args = parser.parse_args()
    if args.command == "publish-desktop" and not (args.dmg and args.sha256):
        parser.error("publish-desktop requires --dmg and --sha256")
    if args.command == "deploy" and not args.sha:
        parser.error("deploy requires the accepted commit SHA")
    if args.command == "install":
        install(args.remote or subprocess.check_output(["git", "remote", "get-url", "origin"], text=True).strip())
    elif args.command == "sync-public-url":
        sync_public_url()
    elif args.command == "publish-update":
        if not args.dmg or not args.metadata:
            parser.error("publish-update requires --dmg and --metadata")
        publish_update(args.dmg, args.metadata, args.developer_id_team)
    elif args.command == "publish-desktop":
        publish_installer(args.dmg, args.sha256)
    elif args.command == "deploy":
        deploy(args.sha)
    elif args.command == "rollback":
        rollback()
    else:
        serve()
