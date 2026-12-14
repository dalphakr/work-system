"""Own a local embedded server and its data-directory lock for one container boot."""
import fcntl
import json
import os
import re
from pathlib import Path
import secrets
import selectors
import signal
import socket
import subprocess
import sys
from uuid import UUID

APP = Path("/app/apps/server")
NODE = ["/usr/local/bin/node", "--import", "tsx", "src/start.ts"]
DIST = APP / "dist"
DATA = Path("/data")


def release():
    catalog = DIST / "included-plugins/index.json"
    stamp = DIST / "release.json"
    if not catalog.exists() and not stamp.exists():
        return None  # A development image has no release identity.
    for path in (catalog, stamp, APP / "src/start.ts", Path(__file__)):
        for entry in (path, *path.parents):
            meta = entry.lstat()
            if entry.resolve() != entry or meta.st_uid or meta.st_mode & 0o022:
                raise RuntimeError("Invalid image release ownership")
    sha = json.loads(catalog.read_text())["commit"]
    if (not isinstance(sha, str) or len(sha) != 40
            or any(c not in "0123456789abcdef" for c in sha)
            or json.loads(stamp.read_text())["build"] != sha[:12]):
        raise RuntimeError("Mismatched image release")
    return sha


def verify_ready(msg, child, sha):
    cluster = DATA / "postgres"
    pid, directory, started, *_ = (cluster / "postmaster.pid").read_text().splitlines()
    expected = {"type", "pid", "sha", "dataDir", "workspaceId", "postmasterPid", "postmasterStartedAt"}
    if set(msg) != expected or str(UUID(msg["workspaceId"])) != msg["workspaceId"]:
        raise RuntimeError("Invalid workspace launch identity")
    meta = cluster.stat()
    if meta.st_uid != os.getuid() or meta.st_mode & 0o077:
        raise RuntimeError("Invalid embedded cluster ownership")
    pg = Path("/proc") / pid
    if (msg.get("type") != "ready" or msg["pid"] != child.pid or msg["sha"] != sha
            or msg["dataDir"] != str(DATA) or msg["postmasterPid"] != int(pid)
            or msg["postmasterStartedAt"] != int(started) or Path(directory) != cluster
            or cluster.resolve() != cluster or pg.stat().st_uid != os.getuid()
            or (pg / "exe").resolve().name != "postgres"
            or f"PPid:\t{child.pid}" not in (pg / "status").read_text().splitlines()):
        raise RuntimeError("Unexpected embedded server identity")


def backing_mount(directory):
    mountpoint = Path("/")
    filesystem = None
    cluster = directory / "postgres"
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        mount, details = line.split(" - ", 1)
        raw = mount.split()[4]
        path = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), raw))
        if path.is_relative_to(cluster):
            raise RuntimeError("The embedded cluster must belong to the locked volume")
        if directory.is_relative_to(path) and path.is_relative_to(mountpoint):
            mountpoint = path
            filesystem = details.split()[0]
    return mountpoint, filesystem


def postgres_running(cluster):
    """Report whether a PostgreSQL visible in this PID namespace serves the cluster."""
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if (proc / "exe").resolve().name == "postgres" and (proc / "cwd").resolve() == cluster:
                return True
        except OSError:
            continue  # Exited meanwhile, or not inspectable and not ours.
    return False


def serve():
    if os.environ.get("DATABASE_URL"):
        os.execv(NODE[0], NODE)
    directory = Path(os.environ["WORK_SYSTEM_DATA_DIR"]).resolve()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Independently managed storage keeps its existing no-admission startup path.
    mountpoint, filesystem = backing_mount(directory)
    if filesystem not in {"ext4", "xfs", "btrfs"}:
        os.execv(NODE[0], NODE)
    lock = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    # Lock the directory inode, not a replaceable file. Keep it in both processes.
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    cluster = directory / "postgres"
    if cluster.resolve() != cluster:
        raise RuntimeError("The embedded cluster must not be a symbolic link")
    # The volume lock excludes every other launcher on this host. A container that
    # held it before has exited with all its processes, so only a PostgreSQL in
    # this container can still own the cluster. The server removes a
    # postmaster.pid whose PostgreSQL no longer runs (power loss, docker kill).
    if (cluster / "postmaster.pid").exists() and postgres_running(cluster):
        raise RuntimeError("Cannot confirm the previous embedded cluster has stopped")
    sha = release() if directory == mountpoint == DATA else None
    if not sha:
        os.set_inheritable(lock, True)
        os.execv(NODE[0], NODE)
    generation = secrets.token_hex(16)
    parent, endpoint = socket.socketpair()
    child = subprocess.Popen(NODE, pass_fds=(lock, endpoint.fileno()), env={
        **os.environ, "WORK_SYSTEM_CONTAINER_LEASE": f"{lock}:{endpoint.fileno()}:{generation}"})
    endpoint.close()
    stopping = False

    def stop(*unused):
        nonlocal stopping
        if stopping:
            return
        stopping = True
        child.terminate()  # The server drains its runtime before stopping PostgreSQL.

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    pending = b""
    activated = False
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(parent, selectors.EVENT_READ)
            while child.poll() is None:
                if not selector.select(0.5):
                    continue
                chunk = parent.recv(4096)
                if not chunk:
                    if not stopping:
                        stop()
                    break
                if stopping:
                    continue
                pending += chunk
                if len(pending) > 4095:
                    raise RuntimeError("Invalid control frame")
                if b"\n" not in pending:
                    continue
                line, rest = pending.split(b"\n", 1)
                if activated or rest:
                    raise RuntimeError("Unexpected control frame")
                msg = json.loads(line)
                verify_ready(msg, child, sha)
                parent.sendall(json.dumps(dict(msg, type="activate", generation=generation)).encode() + b"\n")
                activated = True
                pending = b""
    finally:
        if sys.exc_info()[0] is not None:
            stop()
        child.wait()
        parent.close()
        try:
            if (cluster / "postmaster.pid").exists():
                raise RuntimeError("Embedded PostgreSQL did not shut down cleanly")
        finally:
            os.close(lock)
    return child.returncode


if __name__ == "__main__":
    sys.exit(serve())
