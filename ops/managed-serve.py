"""Opt-in, fresh macOS service installation. Run with the system Python in isolated mode."""
import argparse
from collections import deque
import contextlib
import fcntl
import grp
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from urllib.parse import urlsplit

BASE = Path("/Library/Application Support/Work System Managed")
ROOT = BASE / "Server"
ACCOUNT = "_worksystem"
SOURCE = Path(__file__).resolve().parent
MAX_LINE = 4096


def account():
    user = pwd.getpwnam(ACCOUNT)
    groups = os.getgrouplist(user.pw_name, user.pw_gid)
    authority = subprocess.run(["/usr/bin/dscl", ".", "-read", "/Users/" + ACCOUNT, "AuthenticationAuthority"],
                               capture_output=True, text=True, check=True).stdout.split()
    if (authority != ["AuthenticationAuthority:", ";DisabledUser;"] or user.pw_uid == 0 or user.pw_shell not in ("/usr/bin/false", "/sbin/nologin")
            or any(grp.getgrgid(g).gr_name in ("admin", "wheel") for g in groups)):
        raise RuntimeError("A dedicated non-login, non-administrator service account is required.")
    return user


def trusted_executable(path, uid):
    path = Path(path)
    if not path.is_absolute():
        raise ValueError("Expected an absolute executable path")
    pending = deque(path.parts[1:])
    item = Path("/")
    links = 0
    while pending:
        part = pending.popleft()
        if part == "..":
            item = item.parent
            continue
        item = item / part
        info = item.lstat()
        link = stat.S_ISLNK(info.st_mode)
        sticky = stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_mode & stat.S_ISVTX
        # A link's mode does not protect its contents. Check its owner and the
        # containing directory before following even the last link in the path.
        if info.st_uid not in (0, uid) or (not link and info.st_mode & 0o022 and not sticky):
            raise ValueError(f"Untrusted toolchain path: {item}")
        if subprocess.check_output(["/bin/ls", "-lde", item], text=True).rstrip().count("\n"):
            raise ValueError(f"Unexpected toolchain ACL: {item}")
        if link:
            links += 1
            if links > 40:
                raise ValueError("Too many toolchain symbolic links")
            target = Path(os.readlink(item))
            item = Path("/") if target.is_absolute() else item.parent
            pending.extendleft(reversed(target.parts[1:] if target.is_absolute() else target.parts))
        elif pending and not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"Expected a toolchain directory: {item}")
    if not item.is_file() or not os.access(item, os.X_OK):
        raise ValueError("Expected an absolute executable path")
    return str(item)


def deployment_remote(value):
    # Git credentials belong in the service account's credential helper or SSH
    # configuration, never in the persistent clone address or its diagnostics.
    invalid = ValueError("Use a Git remote without embedded credentials or query parameters.")
    if (not value or value.startswith("-") or any(ord(c) < 32 for c in value)
            or any(c in value for c in "?#") or value != value.strip()):
        raise invalid
    if value.startswith("/") or ("://" not in value and re.fullmatch(r"(?:[\w.-]+@)?[\w.-]+:[^@]+", value)):
        return value
    url = urlsplit(value)
    if (url.scheme not in ("https", "ssh", "http", "git", "file") or not url.path
            or not url.hostname and url.scheme != "file"
            or url.password is not None or (url.username is not None and url.scheme != "ssh")):
        raise invalid
    return value


def enroll(user, args):
    # mkdir is exclusive. Never adopt a populated installation, backup, or credential.
    if not all((args.node, args.pnpm, args.remote, args.port)):
        raise ValueError("enroll requires --node, --pnpm, --remote and --port")
    if not 1 <= args.port <= 65535:
        raise ValueError("Invalid serving port")
    config = {"remote": deployment_remote(args.remote), "port": args.port}
    for key in ("node", "pnpm"):
        entry = getattr(args, key)
        checked = trusted_executable(entry, user.pw_uid)
        # Persist only canonical paths, never the system account record.
        resolved = str(Path(entry).resolve(strict=True))
        if resolved != checked:
            raise ValueError("Toolchain path changed during enrollment.")
        config[key] = resolved
    BASE.mkdir(mode=0o755)
    os.chown(BASE, 0, 0)
    os.chmod(BASE, 0o755)
    for path in ("managed-serve.py", "service.py"):
        shutil.copyfile(SOURCE / path, BASE / path)
        os.chmod(BASE / path, 0o444)
    ROOT.mkdir(mode=0o700)
    # installedRelease() recognizes this placement alongside db/ and releases/.
    (ROOT / "maintenance").mkdir(mode=0o700)
    os.chown(ROOT / "maintenance", user.pw_uid, user.pw_gid)
    (ROOT / "service.py").symlink_to(BASE / "service.py")
    with (ROOT / "config.json").open("x", encoding="utf8") as output:
        os.fchmod(output.fileno(), 0o600)
        json.dump(config, output)
        os.fchown(output.fileno(), user.pw_uid, user.pw_gid)
    (BASE / "enrollment.json").write_text(json.dumps({"version": 1, "uid": user.pw_uid}))
    os.chmod(BASE / "enrollment.json", 0o444)
    subprocess.run(["/bin/chmod", "-RN", BASE], check=True)
    os.chown(ROOT, user.pw_uid, user.pw_gid)


def drop_privileges(user):
    os.setgroups([])
    os.setgid(user.pw_gid)
    os.setuid(user.pw_uid)
    os.environ.clear()
    os.environ.update(HOME=user.pw_dir, PATH="/usr/bin:/bin:/usr/sbin:/sbin", LANG="en_US.UTF-8")


def parent_proof(user):
    fd, path = tempfile.mkstemp(dir=BASE)
    try:
        os.write(fd, f"work-system-managed-serve-v1 {os.getpid()} {user.pw_uid}\n".encode("ascii"))
        os.fchmod(fd, 0o400)
        return os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    finally:
        os.close(fd)
        os.unlink(path)


def overlay_root():
    path = ROOT / "write-overlays"
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if path.resolve() != path or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise RuntimeError("Invalid managed overlay root")
    return path


def overlays_offline():
    if any(overlay_root().iterdir()):
        raise RuntimeError("Unconfirmed overlay shutdown; inspect the prior generation offline")


def offline(data):
    if os.path.lexists(data / "postgres/postmaster.pid"):
        raise RuntimeError("PostgreSQL shutdown has not been established; retain the database and inspect it.")


class ChildControl:
    def __init__(self, controller, channel, release, data, generation):
        self.owner = controller
        self.channel = channel
        self.release = release
        self.data = data
        self.generation = generation
        self.buffer = b""
        self.active = False
        self.closed = False
        self.denied = False

    def receive(self, wait):
        if b"\n" not in self.buffer:
            if not select.select([self.channel], [], [], wait)[0]:
                return None
            part = self.channel.recv(MAX_LINE + 1 - len(self.buffer))
            if not part:
                raise RuntimeError("Child control socket closed")
            self.buffer += part
        if b"\n" not in self.buffer:
            if len(self.buffer) >= MAX_LINE:
                raise ValueError("Child control frame too long")
            return None
        line, self.buffer = self.buffer.split(b"\n", 1)
        if len(line) + 1 > MAX_LINE:
            raise ValueError("Child control frame too long")
        return json.loads(line)

    def send(self, frame):
        self.channel.sendall(json.dumps(frame, separators=(",", ":")).encode() + b"\n")

    def activate(self, child):
        msg = self.receive(0)
        if msg is None:
            return
        fields = {"type", "sha", "dataDir", "pid", "workspaceId", "postmasterPid", "postmasterStartedAt"}
        if self.active or not isinstance(msg, dict) or set(msg) != fields:
            raise ValueError("Unexpected child control message")
        pidfile = (self.data / "postgres/postmaster.pid").read_text().splitlines()
        if (msg["type"] != "ready" or msg["pid"] != child.pid or msg["sha"] != self.release.name
                or msg["dataDir"] != str(self.data) or str(uuid.UUID(msg["workspaceId"])) != msg["workspaceId"]
                or msg["postmasterPid"] != int(pidfile[0]) or msg["postmasterStartedAt"] != int(pidfile[2])
                or Path(pidfile[1]).resolve() != self.data / "postgres"):
            raise ValueError("Ready message does not identify the active installation")
        os.kill(msg["postmasterPid"], 0)
        self.active = True
        self.send({**msg, "type": "activate", "generation": self.generation})

    def stop(self, child):
        if self.closed:
            return
        drained = False
        try:
            if self.active and child.poll() is None:
                self.send({"type": "drain"})
                deadline = time.monotonic() + 35
                while time.monotonic() < deadline:
                    msg = self.receive(max(0, deadline - time.monotonic()))
                    if msg == {"type": "drained"}:
                        drained = True
                        break
                    if msg is not None and (not isinstance(msg, dict) or msg.get("type") != "ready"):
                        break
        except (OSError, RuntimeError, ValueError):
            pass
        finally:
            self.channel.close()
            self.closed = True
            if child.poll() is None:
                child.send_signal(signal.SIGTERM)
            child.wait(timeout=45)
        offline(self.data)
        if (self.active and not drained) or child.returncode != 0:
            raise RuntimeError("Unconfirmed child drain or exit; offline recovery is required")
        # The child removes its temporary cluster only after PostgreSQL stops.
        # rmdir must fail on any residual data, preserving the denial marker.
        (overlay_root() / self.generation).rmdir()
        self.owner.live.unlink()


class Controller:
    def __init__(self, proof, service):
        self.proof = proof
        self.service = service
        self.live = ROOT / "query-child.json"
        self.switch = ROOT / "query-switch.json"

    def maintenance_waiting(self):
        return any((ROOT / "maintenance").iterdir())

    def require_stopped(self, data):
        if self.live.exists():
            raise RuntimeError("An earlier server has not confirmed shutdown")
        offline(data)
        overlays_offline()

    def begin_switch(self, sha):
        with self.switch.open("x") as f:
            json.dump(sha, f)

    def finish_switch(self, sha):
        if self.service.read(self.switch) != sha:
            raise RuntimeError("Unresolved management operation")
        self.switch.unlink()

    def spawn(self, release, data, config, env, output):
        if (self.live.exists() or release.parent != ROOT / "releases" or data.parent != ROOT / "db"
                or not re.fullmatch("[a-f0-9]{40}", release.name)
                or release.resolve() != release or data.resolve() != data
                or stat.S_IMODE(data.stat().st_mode) != 0o700):
            raise RuntimeError("Unconfirmed prior child or invalid managed placement")
        offline(data)
        overlays_offline()
        a, b = socket.socketpair()
        try:
            # Leave a durable denial on interruption, including before exec.
            generation = secrets.token_hex(16)
            with self.live.open("x") as f:
                json.dump({"sha": release.name, "database": data.name, "generation": generation}, f)
            (overlay_root() / generation).mkdir(mode=0o700)
            env.update(WORK_SYSTEM_MANAGED_OVERLAY_GENERATION=generation, WORK_SYSTEM_SERVE_CONTROL_FD=str(b.fileno()), WORK_SYSTEM_SERVE_PROOF_FD=str(self.proof))
            child = subprocess.Popen([config["node"], "--import", "tsx", "src/start.ts"], env=env,
                                     cwd=release / "apps/server", stdout=output, stderr=subprocess.STDOUT,
                                     pass_fds=(b.fileno(), self.proof))
            child.read_control = ChildControl(self, a, release, data, generation)
            return child
        except BaseException:
            a.close()
            raise
        finally:
            b.close()

    def check_active(self, child, active):
        with self.service.lock("queue", blocking=True):
            if (child.poll() is not None or self.maintenance_waiting() or self.switch.exists() or (ROOT / "failed.json").exists()
                    or (ROOT / "pending.json").exists() or self.service.read(ROOT / "active.json") != active):
                return
            control = child.read_control
            if active != {"sha": control.release.name, "database": control.data.name}:
                raise RuntimeError("Active release/database changed")
            if not control.denied:
                try:
                    control.activate(child)
                except (OSError, RuntimeError, ValueError, TypeError, IndexError, AttributeError):
                    # Empty/new workspaces and unsupported releases keep HTTP available.
                    # Closing the socket permanently drains any previously issued grant.
                    control.denied = True
                    control.channel.close()
                    print("Managed reads closed for this generation.", file=sys.stderr, flush=True)


@contextlib.contextmanager
def operation_mode(offline_job):
    # deploy owns update.lock while waiting for serve. Never make it wait for
    # an offline job which itself needs update.lock. Offline jobs may register together.
    with (ROOT / "managed-mode.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_SH if offline_job else fcntl.LOCK_EX)
        yield


def manage(service, command):
    # Register before waiting for another job. A failed/interrupted job stays on disk.
    ticket = ROOT / "maintenance" / uuid.uuid4().hex
    with service.lock("queue", blocking=True):
        service.save(ticket, {"operation": command})
    with service.lock("offline-job", blocking=True):
        if command == "rollback":
            # rollback itself acquires serve/update. The ticket excludes a new generation.
            with service.lock("serve", blocking=True):
                confirm_offline(service)
            service.rollback()
        else:
            with service.lock("serve", blocking=True), service.lock("update"):
                active = confirm_offline(service)
                source = ROOT / "db" / active["database"]
                backup = ROOT / "backups" / f"{time.strftime('%Y%m%dT%H%M%S')}-{active['sha'][:12]}-{ticket.name}"
                backup.parent.mkdir(exist_ok=True)
                service.run("/bin/cp", "-cRp", source, backup)
                service.save(backup / ".work-system-backup.json", active)
                os.utime(backup)
    with service.lock("queue", blocking=True):
        ticket.unlink()


def confirm_offline(service):
    if (ROOT / "query-child.json").exists() or (ROOT / "query-switch.json").exists():
        raise RuntimeError("Inspect the incomplete shutdown or switch before maintenance")
    active = service.read(ROOT / "active.json")
    if not active:
        raise RuntimeError("No active database")
    offline(ROOT / "db" / active["database"])
    overlays_offline()
    return active


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["enroll", "serve", "deploy", "backup", "rollback"])
    parser.add_argument("sha", nargs="?")
    for arg in ("node", "pnpm", "remote"):
        parser.add_argument("--" + arg)
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    if sys.platform != "darwin" or os.geteuid() != 0 or not sys.flags.isolated:
        raise RuntimeError("Use the trusted system Python with -I on the new dedicated macOS installation")
    os.umask(0o077)
    user = account()
    if args.command == "enroll":
        enroll(user, args)
        return
    if SOURCE != BASE or BASE.resolve() != BASE or BASE.stat().st_uid != 0 or BASE.stat().st_mode & 0o022:
        raise RuntimeError("Start the root-owned enrolled copy")
    if json.loads((BASE / "enrollment.json").read_text()) != {"version": 1, "uid": user.pw_uid}:
        raise RuntimeError("Service account does not match enrollment")
    proof = parent_proof(user) if args.command == "serve" else None
    drop_privileges(user)
    sys.path.insert(0, str(BASE))
    import service
    service.ROOT = ROOT
    config = service.read(ROOT / "config.json")
    os.environ["PATH"] = os.pathsep.join([str(Path(config[k]).parent) for k in ("node", "pnpm")] + [os.environ["PATH"]])
    if args.command == "serve":
        try:
            control = Controller(proof, service)
            if control.live.exists() or control.switch.exists():
                raise RuntimeError("Incomplete shutdown or switch: inspect and recover offline first")
            while not service.STOP:
                service.serve(control)
                while control.maintenance_waiting() and not service.STOP:
                    time.sleep(0.2)
        finally:
            os.close(proof)
    elif args.command == "deploy":
        with operation_mode(offline_job=False):
            service.deploy(args.sha or "", Path(__file__))
    else:
        with operation_mode(offline_job=True):
            manage(service, args.command)


if __name__ == "__main__":
    main()
