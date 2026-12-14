"""Integration only on a disposable GitHub-hosted Mac. Never run on an installed host."""
from concurrent.futures import ThreadPoolExecutor
import fcntl
import http.client
import json
import os
from pathlib import Path
import pwd
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid

BASE = Path("/Library/Application Support/Work System Managed")
ROOT = BASE / "Server"
runner = int(os.environ.get("SUDO_UID", "0"))
assert (sys.platform == "darwin" and os.getuid() == 0 and runner > 0 and
        os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and not BASE.exists())
repo, product, sha, node_binary, pnpm_binary = sys.argv[1:]
assert len(sha) == 40 and subprocess.check_output(["git", "-C", product, "rev-parse", "HEAD"], text=True).strip() == sha
def make_account(name):
    try:
        pwd.getpwnam(name)
    except KeyError:
        pass
    else:
        raise RuntimeError("Refusing to use an existing account")
    uid = next(n for n in range(420, 490) if n not in {u.pw_uid for u in pwd.getpwall()})
    home = Path(tempfile.mkdtemp(prefix="managed-qa-home-", dir="/private/tmp"))
    os.chown(home, uid, 20)
    for key, value in (("UniqueID", str(uid)), ("PrimaryGroupID", "20"), ("UserShell", "/usr/bin/false"),
                       ("NFSHomeDirectory", str(home)), ("RealName", name), ("AuthenticationAuthority", ";DisabledUser;")):
        subprocess.run(["dscl", ".", "-create", "/Users/" + name, key, value], check=True)
    return uid, home


uid, home = make_account("_worksystem")
observer, _ = make_account("_wsobserver")
assert uid != observer and observer != runner
source = Path(repo) / "ops"
launcher = ["/usr/bin/python3", "-I", BASE / "managed-serve.py"]
with socket.socket() as s:
    s.bind(("127.0.0.1",0))
    port = s.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
toolbin = Path(tempfile.mkdtemp(prefix="managed-tools-", dir="/private/tmp"))
toolbin.chmod(0o755)
node = toolbin / "node"
shutil.copy2(node_binary, node)
# serve uses node directly. Keep the real pnpm distribution readable for deploy.
pkg = next((p for parent in Path(pnpm_binary).resolve().parents for p in
            (parent, parent / "pnpm", parent / "node_modules/pnpm") if (p / "pnpm").is_file() and (p / "package.json").is_file()), None)
if pkg is None:
    raise RuntimeError("pnpm package root missing")
shutil.copytree(pkg,toolbin/"pnpm-dist",symlinks=True)
pnpm = toolbin / "pnpm"
pnpm.symlink_to(toolbin/"pnpm-dist/pnpm")
def enroll(node_path, pnpm_path, remote="https://example.invalid/fixture.git"):
    return subprocess.run(["/usr/bin/python3", "-I", source / "managed-serve.py", "enroll",
                           "--node", node_path, "--pnpm", pnpm_path,
                           "--remote", remote, "--port", str(port)],
                          capture_output=True, text=True)


for remote in ("https://name:fixture@example.invalid/repo", "https://example.invalid/repo?token=fixture"):
    result = enroll(node, pnpm, remote)
    assert result.returncode and "without embedded credentials" in result.stderr and not BASE.exists()
    assert "fixture" not in result.stderr

node_entry = toolbin / "node-entry"
node_entry.symlink_to(node.name)
pnpm_entry = toolbin / "pnpm-entry"
pnpm_entry.symlink_to(pnpm.name)
for option, entry in (("node", node_entry), ("pnpm", pnpm)):
    os.lchown(entry, observer, 20)
    result = enroll(node_entry, pnpm_entry)
    assert result.returncode and f"Untrusted toolchain path: {entry}" in result.stderr and not BASE.exists(), result.stderr
    os.lchown(entry, 0, 0)
    print(f"PASS: {option} link owned by ordinary UID rejected before enrollment", flush=True)

os.lchown(node_entry, uid, 20)
result = enroll(node_entry, pnpm_entry)
assert result.returncode == 0, result.stderr
config = json.loads((ROOT / "config.json").read_text())
assert (ROOT / "config.json").stat().st_mode & 0o777 == 0o600
assert config["node"] == str(node.resolve()) and config["pnpm"] == str(pnpm.resolve())
node_entry.unlink()
pnpm_entry.unlink()
for option in ("node", "pnpm"):
    subprocess.run([config[option], "--version"], user=uid, group=20, extra_groups=[],
                   env={"PATH": f"{toolbin}:/usr/bin:/bin", "HOME": str(home)}, check=True)
print("PASS: root/service aliases resolved; both stored tools run after input aliases removed", flush=True)
data = ROOT/"db"/"first"
release = ROOT/"releases"/sha
def service_run(args, **kwargs):
    return subprocess.run(args, user=uid, group=20, extra_groups=[], check=True,
                          env=dict(HOME=str(home), PATH=f"{toolbin}:/usr/bin:/bin", TMPDIR="/private/tmp",
                                   WORK_SYSTEM_DATA_DIR=str(data), FIXTURE_ORIGIN=origin, FIXTURE_SHA=sha), **kwargs)
service_run(["mkdir","-p","-m","700",data,release])
os.chmod(ROOT/"db",0o700)
# rsync copies relative pnpm links without sharing mutable source with the service.
subprocess.run(["rsync","-a","--exclude=.git",product+"/",str(release)+"/"],check=True)
subprocess.run(["chown","-Rh",f"{uid}:20",release],check=True)
subprocess.run(["chmod","-R","go-w",release],check=True)
with (source/"tests/managed-seed.mjs").open() as seed:
    service_run([node,"--import","tsx","--input-type=module","-"], cwd=release/"apps/server",stdin=seed)
active={"sha":sha,"database":"first"}
(ROOT/"active.json").write_text(json.dumps(active))
def wait(check, seconds=90):
    deadline=time.monotonic()+seconds
    while time.monotonic()<deadline:
        value=check()
        if value:
            return value
        time.sleep(.2)
    log = ROOT/"logs/server.log"
    if log.is_file():
        tail = log.read_text(errors="replace").splitlines()[-14:]
        print("\n".join(line for line in tail if "WORK_SYSTEM_SETUP_CODE" not in line), file=sys.stderr)
    raise RuntimeError("Timed out waiting for "+check.__name__)
cookie=""
def request(name,payload,timeout=3):
    global cookie
    c=http.client.HTTPConnection("127.0.0.1",port,timeout=timeout)
    try:
        c.request("POST","/api/commands/"+name,json.dumps(payload),{"Content-Type":"application/json","Cookie":cookie})
        r=c.getresponse()
        for k,v in r.getheaders():
            if k.lower()=="set-cookie" and "session_token=" in v:
                cookie=v.split(";",1)[0]
        return r.status,json.loads(r.read())
    finally:
        c.close()
def login():
    try:
        return request("auth.signIn",{"email":"qa@example.test","password":"disposable-qa-password","client":"desktop"})[0]==200
    except (OSError,http.client.HTTPException):
        return False
def query(sql="select lower('A') as answer",timeout=3):
    key=uuid.uuid4().hex
    id7=key[:12]+"7"+key[13:]
    return request("data.query",{"query_id":str(uuid.UUID(hex=id7)),"rdb":"workspace","sql":sql},timeout)
def row_insert():
    return request("row.insert", {"rdb":"workspace", "schema":"public", "table":"qa_people",
        "branch":(home/"preview-branch").read_text(), "local_changes":[], "values":{"name":"New"}}, 40)


def source_state():
    with (source/"tests/managed-source-state.mjs").open() as script:
        result = service_run([node,"--input-type=module","-"], cwd=release/"apps/server", stdin=script, capture_output=True, text=True)
    return json.loads(result.stdout)


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def admitted():
    try:
        status,body=query()
        return status==200 and body["rows"]==[["a"]]
    except (OSError,http.client.HTTPException):
        return False
def cannot_open(path):
    check=subprocess.run(["/usr/bin/python3","-c",
        "import sys\ntry: open(sys.argv[1],'rb')\nexcept PermissionError: sys.exit(0)\nsys.exit(1)",path],
        user=observer,group=20,extra_groups=[])
    assert check.returncode==0
def start():
    return subprocess.Popen([*launcher,"serve"])
# Hold the same promotion queue lock that protects active admission, across first login.
with (ROOT/"queue.lock").open("a") as gate:
    os.chown(gate.name,uid,20)
    fcntl.flock(gate,fcntl.LOCK_EX)
    parent=start()
    try:
        wait(login)
        status, failure = query()
        assert status==503 and failure["error"]["code"]=="rdb_unavailable"
    finally:
        fcntl.flock(gate,fcntl.LOCK_UN)
try:
    wait(admitted)
    def server_pid():
        return int(subprocess.check_output(["/usr/sbin/lsof","-nP","-t",f"-iTCP:{port}","-sTCP:LISTEN"],text=True).strip())
    original = server_pid()
    for sql in ("select lower('A') as answer", "select lower('A'::text) as answer"):
        status, result = query(sql)
        assert status == 200 and result["rows"] == [["a"]]
        assert result["columns"] == [{"name":"answer","type":"text"}]
        assert server_pid() == original
        print(f"PASS: generation server PID {original}, {sql}: text a", flush=True)
    before = source_state()
    assert before == {"rows":[{"id":"1","name":"Existing"}], "sequence":{"last_value":"1","is_called":True}}, before
    status, result = row_insert()
    assert status == 200 and len(result["changes"]) == 1, (status, result)
    assert result["changes"][0]["after"] == {"id":{"type":"int8","text":"2"}, "name":{"type":"text","text":"New"}}
    assert source_state() == before
    generation = json.loads((ROOT/"query-child.json").read_text())["generation"]
    temporary = ROOT/"write-overlays"/generation
    [pid_file] = temporary.glob("ws-overlay-*/postgres/postmaster.pid")
    overlay_pid = int(pid_file.read_text().splitlines()[0])
    assert overlay_pid != int((data/"postgres/postmaster.pid").read_text().splitlines()[0]) and pid_alive(overlay_pid)
    print("PASS: logged-in stock row.insert -> id 2/New; source remains 1/Existing, identity 1/called; overlay PID", overlay_pid, flush=True)
    cannot_open(data/"postgres.secret")
    print("PASS: enrolled service UID reads, ordinary UID denied; pre-activation 503 then actual data.query = a",flush=True)
    # Use only a restricted writer fixture for the conflicting table lock.
    env = dict(HOME=str(home), PATH=f"{toolbin}:/usr/bin:/bin", WORK_SYSTEM_DATA_DIR=str(data), TMPDIR="/private/tmp")
    with (source/"tests/managed-hold.mjs").open() as script:
        holder = subprocess.Popen([node,"--input-type=module","-"],cwd=release/"apps/server",stdin=script,
                                  env=env,user=uid,group=20,extra_groups=[])
    def held():
        if holder.poll() is not None:
            raise RuntimeError("The restricted writer exited before holding its lock")
        return (home/"held").exists()
    wait(held)
    executor = ThreadPoolExecutor(max_workers=1)
    in_flight = executor.submit(query,"select value from public.managed_hold",25)
    wait(lambda:(home/"waiting").exists())
    # Hold the offline executor so both real backups are registered at once.
    with (ROOT/"offline-job.lock").open("a") as lock:
        os.chown(lock.name,uid,20)
        fcntl.flock(lock,fcntl.LOCK_EX)
        first = subprocess.Popen([*launcher,"backup"])
        wait(lambda:len(list((ROOT/"maintenance").iterdir()))==1)
        second = subprocess.Popen([*launcher,"backup"])
        wait(lambda:len(list((ROOT/"maintenance").iterdir()))==2)
        second.send_signal(signal.SIGSTOP)
        cancelled = in_flight.result(timeout=20)
        assert cancelled[1]["error"]["code"] == "query_cancelled", cancelled
        print("PASS: active HTTP data.query returned query_cancelled", flush=True)
        executor.shutdown()
        assert holder.wait(timeout=8)==0
        wait(lambda:not (data/"postgres/postmaster.pid").exists())
        try:
            status, body = row_insert()
            assert status == 503 and body["error"]["code"] == "rdb_unavailable", (status, body)
        except (ConnectionRefusedError, ConnectionResetError, http.client.RemoteDisconnected):
            pass  # No HTTP listener is also closed. A timeout is not evidence.
        wait(lambda: not pid_alive(overlay_pid) and not temporary.exists())
        assert not (ROOT/"backups").exists() or not list((ROOT/"backups").iterdir())
        print("PASS: maintenance refused new insert; overlay postmaster gone and directory removed before either backup", flush=True)
        fcntl.flock(lock,fcntl.LOCK_UN)
    try:
        assert first.wait(timeout=60)==0
        assert len(list((ROOT/"maintenance").iterdir()))==1
        # Hold B past two supervisor polls. No fresh PG, lease or HTTP admission.
        time.sleep(2.2)
        assert not (data/"postgres/postmaster.pid").exists() and not admitted()
        print("PASS: A complete with B still registered, no active PG or admission", flush=True)
    finally:
        second.send_signal(signal.SIGCONT)
    assert second.wait(timeout=60)==0
    assert not list((ROOT/"maintenance").iterdir())
    copies=list((ROOT/"backups").iterdir())
    assert len(copies)==2
    for item in copies:
        cannot_open(item/"postgres.secret")
    wait(admitted)
    print("PASS: inflight SQL cancelled and PG stopped before maintenance; B alone kept reads closed; two private backups, new generation",flush=True)
    child = server_pid()
    assert child != original
    assert int(subprocess.check_output(["ps","-p",str(child),"-o","ppid="],text=True)) == parent.pid
    os.kill(parent.pid,signal.SIGKILL)
    parent.wait(timeout=10)
    wait(lambda: query()[1].get("error",{}).get("code")=="rdb_unavailable")
    refused=subprocess.run([*launcher,"serve"],timeout=12)
    assert refused.returncode!=0 and (ROOT/"query-child.json").exists()
    os.kill(child,signal.SIGTERM)
    wait(lambda:not (data/"postgres/postmaster.pid").exists())
    print("PASS: EOF permanently closes surviving server, stale generation refuses restart",flush=True)
finally:
    if parent.poll() is None:
        parent.terminate()
        parent.wait(timeout=60)
