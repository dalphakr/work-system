"""DB-15/DQ-12, disposable Docker network, two shipped apps and a physical standby."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
import uuid

image = os.environ["IMAGE"]
prefix = "ws-db15-" + secrets.token_hex(4)
network = prefix
primary, replica, app_a, app_b, model = [prefix + suffix for suffix in ("-p", "-s", "-a", "-b", "-model")]
secret = secrets.token_hex(24)
login = {"email": "owner@example.test", "password": secrets.token_urlsafe(24), "client": "desktop"}
root = Path("packages/db/sql")
ports = {}
sessions = {}


def docker(*args, stdin=None):
    p = subprocess.run(["docker", *args], input=stdin, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError(p.stderr[-1500:].replace(secret, "[redacted]"))
    return p.stdout.strip()


def psql(server, sql):
    return docker("exec", "-i", server, "psql", "-U", "postgres", "-d", "work_system",
                  "-XAtq", "-v", "ON_ERROR_STOP=1", stdin=sql)


def wait(check):
    for _ in range(180):
        try:
            if check():
                return
        except (OSError, RuntimeError, http.client.HTTPException):
            pass
        time.sleep(0.5)
    raise RuntimeError("Timed out waiting for " + check.__name__)


def request(app, path, payload=None):
    c = http.client.HTTPConnection("127.0.0.1", ports[app], timeout=40)
    try:
        c.request("GET" if payload is None else "POST", path, None if payload is None else json.dumps(payload),
                  {"Content-Type": "application/json", "cookie": sessions.get(app, "")})
        res = c.getresponse()
        for key, value in res.getheaders():
            if key.lower() == "set-cookie" and "session_token=" in value:
                sessions[app] = value.split(";", 1)[0]
        return res.status, json.loads(res.read())
    finally:
        c.close()


def api(app, name, payload, expected=200, code=None):
    status, value = request(app, "/api/commands/" + name, payload)
    assert status == expected and (not code or value.get("error", {}).get("code") == code), (name,status,value.get("error"))
    return value


def query(app, statement="select 1", expected=200, code=None):
    raw = uuid.uuid4().hex
    return api(app, "data.query", {"rdb":"workspace", "query_id":str(uuid.UUID(hex=raw[:12]+"7"+raw[13:])),
                                   "sql":statement,"branch":"original"},expected,code)


def start_app(app):
    docker("run", "-d", "--name", app, "--network", network, "-p", "127.0.0.1::3000",
           "-e", f"DATABASE_URL=postgres://product:{secret}@active-db/work_system",
           "-e", "WORK_SYSTEM_SQL_SANDBOX_PASSWORD=" + secret, image)
    ready(app)


def ready(app):
    ports[app] = int(docker("port",app,"3000/tcp").rsplit(":",1)[1])
    wait(lambda: request(app,"/healthz")[0] == 200)


def closed(app):
    query(app,expected=503,code="rdb_unavailable")


def opened(app):
    assert str(query(app)["rows"][0][0]) == "1"


resume = (root/"external-read-resume.sql").read_text()
pause = (root/"external-read-pause.sql").read_text()
try:
    docker("network","create",network)
    docker("run","-d","--network",network,"--network-alias","active-db","--name",primary,
           "-e","POSTGRES_DB=work_system","-e","POSTGRES_PASSWORD="+secret,"postgres:18")
    wait(lambda: docker("exec",primary,"pg_isready","-h","127.0.0.1","-d","work_system") and psql(primary,"select 1") == "1")
    psql(primary,f"create role product login password '{secret}'; alter database work_system owner to product; "
                 "create schema work_system_internal authorization product; begin; set local work_system.release='dba';\n"
                 +(root/"release-guard.sql").read_text()+"\ncommit;")
    start_app(app_a)
    assert psql(primary,"select not rolsuper and not rolcreaterole from pg_roles where rolname='product'") == "t"
    logs = subprocess.run(["docker","logs",app_a],capture_output=True,text=True,check=True)
    setup = re.search(r"WORK_SYSTEM_SETUP_CODE=([A-Z0-9]{8})",logs.stderr+logs.stdout)
    api(app_a,"setup.createOwner",dict(login,workspaceName="DB15",name="Owner",setupCode=setup[1]))
    api(app_a,"auth.signIn",login)
    docker("run","-d","--name",model,"--network",network,"--entrypoint","node",image,"-e",
           "require('http').createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({object:'list',data:[{id:'ci-model',object:'model'}]}))}).listen(18080)")
    wait(lambda: docker("exec",app_a,"node","-e",f"fetch('http://{model}:18080/v1/models').then(r=>process.exit(r.ok?0:1))") == "")
    api(app_a,"aiModel.create",{"provider":"compatible","method":"local_llm","scope":"workspace",
        "baseUrl":f"http://{model}:18080/v1","models":[{"modelId":"ci-model","alias":"CI Model"}]})
    rdb = api(app_a,"rdb.list",{})["rdbs"][0]["id"]
    refresh = lambda: api(app_a,"rdb.refreshStructure",{"rdbId":rdb})["sql_setup_required"]
    assert refresh()
    query(app_a,expected=503,code="sql_setup_required")
    psql(primary,"begin; set local work_system.release='dba';\n"+(root/"user-sql-roles.sql").read_text()
         +f"\nalter role ws_sql_sandbox password '{secret}'; create table public.sample(v int); grant select on public.sample to ws_sql_reader; commit;")
    assert not refresh()
    opened(app_a)
    start_app(app_b)
    api(app_b,"auth.signIn",login)
    opened(app_b)
    print("Owner Refresh and SELECT 1 on two app processes",flush=True)

    # Row reading waits in a real user statement while the DBA starts the pause.
    blocker = subprocess.Popen(["docker","exec","-i",primary,"psql","-XAtq","-U","postgres","-d","work_system"],
                               stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    try:
        blocker.stdin.write("begin; do $$begin perform pg_advisory_xact_lock_shared(128006,15); end$$; lock public.sample in access exclusive mode; select 'held';\n")
        blocker.stdin.flush()
        assert blocker.stdout.readline().strip()=="held"
        with ThreadPoolExecutor(max_workers=3) as pool:
            def blocked_read(app):
                return request(app,"/api/commands/data.query",
                            {"rdb":"workspace","query_id":str(uuid.UUID(hex="0190000077777777a000"+secrets.token_hex(6))),
                             "sql":"select v from public.sample","branch":"original"})
            reads = [pool.submit(blocked_read,a) for a in (app_a,app_b)]
            wait(lambda: psql(primary,"select count(*) from pg_stat_activity where usename='ws_sql_sandbox' and wait_event_type='Lock'")=="2")
            draining = pool.submit(psql,primary,pause)
            wait(lambda: psql(primary,"select exists(select from pg_locks where locktype='advisory' and classid=128006 and objid=14 and granted)")=="t")
            try:
                for read in reads:
                    status, value = read.result(timeout=40)
                    assert status != 200 and "rows" not in value,(status,value)
                closed(app_a)
                closed(app_b)
                assert not draining.done()
            finally:
                blocker.stdin.write("rollback;\n")
                blocker.stdin.flush()
            draining.result(timeout=10)
    finally:
        blocker.communicate(timeout=10)
    closed(app_a)
    closed(app_b)
    psql(primary,"set work_system.release='dba'; revoke usage on schema public from public, ws_sql_reader;")
    docker("restart",app_b)
    ready(app_b)
    closed(app_b)
    assert refresh()
    psql(primary,resume)
    query(app_a,expected=503,code="sql_setup_required")
    query(app_b,expected=503,code="sql_setup_required")
    psql(primary,pause)
    psql(primary,"set work_system.release='dba'; grant usage on schema public to ws_sql_reader, public; alter event trigger ws_require_release disable;")
    closed(app_a)
    closed(app_b)
    try:
        psql(primary,resume)
    except RuntimeError as exc:
        assert "enabled release guard owner" in str(exc)
    else:
        raise AssertionError("Resume accepted a disabled guard")
    psql(primary,"set work_system.release='dba'; alter event trigger ws_require_release enable always;")
    psql(primary,resume)
    assert not refresh()
    opened(app_a)
    opened(app_b)
    print("DBA drain, revoke, app restart, restore on both existing sessions",flush=True)

    # The standby carries the old enrollment and committed Owner sessions.
    docker("exec",primary,"sh","-ec",'''echo "host replication postgres samenet scram-sha-256" >> "$PGDATA/pg_hba.conf"''')
    psql(primary,"select pg_reload_conf()")
    docker("run","-d","--name",replica,"--network",network,"-e","PGPASSWORD="+secret,
           "--user","postgres","--entrypoint","sh","postgres:18","-ec",
           'dir=$(mktemp -d); pg_basebackup --no-password --checkpoint=fast -D "$dir" -h '+primary+' -U postgres -R -X stream; exec postgres -D "$dir"')
    def standby_ready():
        if docker("inspect","-f","{{.State.Running}}",replica) != "true":
            raise AssertionError("Standby process exited")
        return psql(replica,"select pg_is_in_recovery()") == "t"
    try:
        wait(standby_ready)
    except (AssertionError, RuntimeError):
        diagnostic = subprocess.run(["docker","logs","--tail","15",replica], capture_output=True, text=True)
        print((diagnostic.stdout + diagnostic.stderr).replace(secret, "[redacted]"), flush=True)
        raise
    fence = psql(primary,"select pg_current_wal_flush_lsn()")
    wait(lambda: psql(replica,f"select pg_last_wal_replay_lsn() >= '{fence}'::pg_lsn")=="t")
    docker("stop",primary)
    docker("rm","-v",primary)
    assert psql(replica,"select pg_promote(true, 30)")=="t"
    docker("network","disconnect",network,replica)
    docker("network","connect","--alias","active-db",network,replica)
    for a in (app_a,app_b):
        wait(lambda: request(a,"/api/commands/me.get",{})[0]==200)
        closed(a)
    psql(replica,resume)
    assert not refresh()
    opened(app_a)
    opened(app_b)
    print("Fenced primary, promoted physical standby denies both sessions until re-enrollment, then SELECT 1",flush=True)
finally:
    subprocess.run(["docker","rm","-fv",app_a,app_b,replica,primary,model],capture_output=True)
    subprocess.run(["docker","network","rm",network],capture_output=True)
