"""Exercise the shipped image through its published command port on a disposable Linux runner."""
from datetime import datetime, timezone
import http.client
import json
import sys
import os
import re
import secrets
import subprocess
import time
import uuid

image = os.environ["IMAGE"]
commit = os.environ["CANDIDATE_SHA"]
server = "standalone-sql-" + uuid.uuid4().hex[:12]
volume = server + "-data"
network = server + "-net"
stub = server + "-model"
pg = server + "-pg"
mode = os.environ["PG_MODE"]
assert mode in ("embedded", "external", "unsupported", "upgrade")
cookie = ""
password = secrets.token_urlsafe(32)


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def request(method, path, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {"content-type": "application/json", "cookie": cookie,
               "origin": f"http://127.0.0.1:{port}"}
    try:
        conn.request(method, path, None if payload is None else json.dumps(payload), headers)
        response = conn.getresponse()
        return response.status, response.getheaders(), response.read()
    finally:
        conn.close()


def command(name, payload):
    global cookie
    status, headers, body = request("POST", "/api/commands/" + name, payload)
    value = json.loads(body)
    if status != 200:
        raise RuntimeError(f"{name}: HTTP {status}, {value.get('error', {}).get('code')}")
    for key, val in headers:
        if key.lower() == "set-cookie" and "session_token=" in val:
            cookie = val.split(";", 1)[0]
    return value


def start(target_image=image, revision=commit):
    global port
    database = []
    if mode == "external":
        database = ["-e", f"DATABASE_URL=postgres://work_system:{pg_password}@{pg}:5432/work_system"]
    storage = ["--tmpfs", "/data:uid=1000,gid=1000,mode=0700"] if mode == "unsupported" else ["-v", volume + ":/data"]
    cid = docker("run", "-d", "--name", server, "--network", network,
                 "-p", "127.0.0.1::3000", *storage, *database, target_image)
    port = int(docker("port", server, "3000/tcp").rsplit(":", 1)[1])
    for attempt in range(90):
        if attempt % 5 == 0 and docker("inspect", "-f", "{{.State.Running}}", server) != "true":
            raise RuntimeError("Server exited before readiness")
        try:
            status, _, body = request("GET", "/healthz")
            if status == 200 and json.loads(body)["ok"]:
                break
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(1)
    else:
        logs = subprocess.run(["docker","logs",server],capture_output=True,text=True)
        print(re.sub(r"WORK_SYSTEM_SETUP_CODE=\w+", "[setup]", logs.stderr[-2000:]))
        raise RuntimeError("Standalone server did not become healthy")
    assert command("server.getInfo", {})["build"] == revision[:12]
    return cid



try:
    docker("volume", "create", volume)
    docker("network", "create", network)
    docker("run", "-d", "--name", stub, "--network", network, "--entrypoint", "node",
           image, "-e", "require('http').createServer((r,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({object:'list',data:[{id:'ci-model',object:'model'}]}))}).listen(18080)")
    if mode == "external":
        pg_password = secrets.token_hex(24)
        docker("run", "-d", "--name", pg, "--network", network,
               "-e", "POSTGRES_USER=work_system", "-e", "POSTGRES_DB=work_system",
               "-e", "POSTGRES_PASSWORD=" + pg_password, "postgres:18")
        for _ in range(60):
            ready = subprocess.run(
                ["docker", "exec", pg, "pg_isready", "-h", "127.0.0.1", "-U", "work_system", "-d", "work_system"],
                capture_output=True,
            )
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("External PostgreSQL did not become ready")
    if mode == "upgrade":
        start(os.environ["PREVIOUS_IMAGE"], os.environ["PREVIOUS_SHA"])
    else:
        start()
    assert docker("exec",server,"id","-u") != "0"
    hold = None
    if mode == "embedded":
        # A real independent ordinary DDL transaction overlaps Owner creation.
        # All credentials stay inside this disposable server.
        ddl = """
          import pg from 'postgres';
          import {readFileSync} from 'node:fs';
          const port=Number(readFileSync('/data/postgres/postmaster.pid','utf8').split('\\n')[3]);
          const db=pg({host:'127.0.0.1',port,database:'postgres',user:'work_system',
            password:readFileSync('/data/postgres.secret','utf8').trim(),
            connection:{'work_system.release':process.argv[1]},onnotice(){}});
          try {
            await db.begin(async tx=>{
              await tx`create table public.ci_ddl_wait(id integer)`;
              console.log('HELD');
              for await (const chunk of process.stdin) break;
            });
          } finally {await db.end();}
        """
        hold = subprocess.Popen(["docker","exec","-i","-w","/app/packages/db",server,
                                 "node","--input-type=module","-e",ddl,commit],
                                stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        assert hold.stdout.readline().strip() == "HELD"
    logs = subprocess.run(["docker", "logs", server], capture_output=True, text=True, check=True)
    code = re.search(r"WORK_SYSTEM_SETUP_CODE=([A-Z0-9]{8})", logs.stdout + logs.stderr)
    assert code, "Missing first-run setup code"
    login = {"email": "owner@example.test", "password": password, "client": "desktop"}
    command("setup.createOwner", dict(login, workspaceName="Standalone CI", name="Owner", setupCode=code[1]))
    cookie = ""
    command("auth.signIn", login)
    assert cookie
    member = command("me.get", {})["member"]["id"]
    command("aiModel.create", {"provider": "compatible", "method": "local_llm", "scope": "workspace",
                              "baseUrl": f"http://{stub}:18080/v1", "models": [{"modelId": "ci-model", "alias": "CI Model"}]})
    def new_id():
        raw = uuid.uuid4().hex
        return str(uuid.UUID(hex=raw[:12] + "7" + raw[13:]))

    def query(sql):
        return {"query_id": new_id(), "rdb": "workspace", "sql": sql, "branch": "original"}

    if mode == "upgrade":
        status, _, body = request("POST", "/api/commands/data.query", query("select 1"))
        before_query = status
        if status == 200:
            assert str(json.loads(body)["rows"][0][0]) == "1"
        else:
            assert (status, json.loads(body)["error"]["code"]) == (503, "rdb_unavailable")
        docker("stop", "-t", "30", server)
        assert docker("inspect", "-f", "{{.State.ExitCode}}", server) == "0"
        docker("rm", server)
        start()
        assert command("me.get", {})["member"]["id"] == member
        assert str(command("data.query",query("select 1"))["rows"][0][0]) == "1"
    elif mode != "embedded":
        status, _, body = request("POST", "/api/commands/data.query", query("select 1"))
        expected = "sql_setup_required" if mode == "external" else "rdb_unavailable"
        assert (status, json.loads(body)["error"]["code"]) == (503, expected)
    else:
        pending, _, body = request("POST","/api/commands/data.query", query("select 1"))
        assert (pending,json.loads(body)["error"]["code"]) == (503,"rdb_unavailable")
        hold.communicate("\n",timeout=10)
        assert hold.returncode == 0
        for _ in range(50):
            status, _, body = request("POST","/api/commands/data.query",query("select 1 as ready"))
            if status == 200:
                assert str(json.loads(body)["rows"][0][0]) == "1"
                break
            assert (status,json.loads(body)["error"]["code"]) == (503,"rdb_unavailable")
            time.sleep(0.2)
        else:
            raise RuntimeError("Same boot did not resume after ordinary DDL")
        for mount in ("/data", "/other-data"):
            duplicate = subprocess.run(
                ["docker", "run", "--rm", "-v", volume + ":" + mount,
                 "-e", "WORK_SYSTEM_DATA_DIR=" + mount, image],
                capture_output=True, timeout=12,
            )
            assert duplicate.returncode != 0 and b"BlockingIOError" in duplicate.stderr
        docker("stop", "-t", "30", server)
        assert docker("inspect", "-f", "{{.State.ExitCode}}", server) == "0"
        docker("rm", server)
        # Fixture preparation uses the same offline directory lock as a backup.
        seed = """
          import {openDatabase} from '@work-system/db/connection';
          const db=await openDatabase('/data',undefined,{release:process.argv[1]});
          try {
            await db.db.$client.begin(async tx=>{
              await tx`set local role ws_sql_writer`;
              await tx`create table public.ci_rows(id integer primary key, name text not null)`;
            });
          } finally { await db.close(); }
        """
        docker("run", "--rm", "-v", volume + ":/data", "--entrypoint", "flock", image,
               "-n", "/data", "node", "--import", "tsx", "--input-type=module", "-e", seed, commit)
        start()
        assert command("me.get", {})["member"]["id"] == member
        assert str(command("data.query", query("select 1 as ready"))["rows"][0][0]) == "1"
        rdb = command("rdb.list", {})["rdbs"][0]["id"]
        command("rdb.update", {"rdbId":rdb,"require_review":False})
        row, = command("row.insert", {"rdb":rdb,"schema":"public","table":"ci_rows",
            "branch":"original","local_changes":[],"values":{"id":"1","name":"Owner"}})["changes"]
        assert command("data.query", query("select id from public.ci_rows"))["rows"] == []
        change = {key: row[key] for key in ("op","rdbId","schemaName","tableName","relationOid","structureReadAt","after")}
        change.update(id=new_id(),version=1,seq=1,targetKind="table",targetId=new_id(),
                      recordedBy=member,recordedAgent=None,recordedAt=datetime.now(timezone.utc).isoformat().replace("+00:00","Z"),
                      primaryKey={"id":row["after"]["id"]})
        if "rowKey" in row:
            change["rowKey"] = row["rowKey"]
        args = {"requestId":new_id(),"rdb":rdb,"dataChanges":[change]}
        command("rdb.update", {"rdbId": rdb, "require_review": True})
        status, _, body = request("POST", "/api/commands/data.apply", args)
        assert (status, json.loads(body)["error"]["code"]) == (409, "review_required")
        assert command("data.query", query("select id from public.ci_rows"))["rows"] == []
        command("rdb.update", {"rdbId": rdb, "require_review": False})
        applied = command("data.apply",args)
        assert applied["state"] == "applied"
        docker("stop", "-t", "30", server)
        assert docker("inspect", "-f", "{{.State.ExitCode}}", server) == "0"
        docker("rm", server)
        start()
        assert command("data.apply",args) == applied
        assert command("data.query", query("select name from public.ci_rows"))["rows"] == [["Owner"]]
        # A killed container (OOM, power loss, docker kill) leaves postmaster.pid.
        # The next container on the volume clears it and resumes with the same data.
        docker("kill", server)
        docker("rm", server)
        killed = docker("run", "--rm", "-v", volume + ":/data", "--entrypoint", "sh", image,
                        "-c", "test -e /data/postgres/postmaster.pid && echo left")
        assert killed == "left"
        start()
        assert "is no longer running" in subprocess.run(
            ["docker", "logs", server], capture_output=True, text=True).stderr
        assert command("me.get", {})["member"]["id"] == member
        assert command("data.query", query("select name from public.ci_rows"))["rows"] == [["Owner"]]
        # A restored snapshot keeps the roles while the secret files are new.
        docker("stop", "-t", "30", server)
        docker("rm", server)
        docker("run", "--rm", "-v", volume + ":/data", "--entrypoint", "flock", image, "-n", "/data",
               "sh", "-c", "for f in sql-sandbox anchor-cleanup; do "
               "od -An -tx1 -N32 /dev/urandom | tr -d ' \\n' > /data/$f.secret; done")
        start()
        assert command("data.query", query("select name from public.ci_rows"))["rows"] == [["Owner"]]
    receipt = {"sha":commit, "mode":mode, "ownerLogin":200}
    if mode == "embedded":
        receipt.update(ddlWait=503, sameBootSelect=200, secondLaunch="refused",
                       sessionRestored=True, reviewRequired=409, previewOriginalRows=0,
                       appliedRows=1, replayedSameHistory=True, killedRestart=200,
                       newSecretsRestart=200)
    elif mode == "upgrade":
        receipt.update(previous=os.environ["PREVIOUS_SHA"], beforeQuery=before_query, afterQuery=200, sameSession=True)
    else:
        receipt.update(originalQuery=503, code=expected)
    print(json.dumps(receipt))
finally:
    if sys.exc_info()[0]:
        log = subprocess.run(["docker", "logs", server], capture_output=True, text=True)
        print(re.sub(r"WORK_SYSTEM_SETUP_CODE=\w+", "[setup]", (log.stdout + log.stderr)[-3200:]))
    for name in (server, stub, pg):
        subprocess.run(["docker", "rm", "-fv", name], capture_output=True)
    subprocess.run(["docker", "network", "rm", network], capture_output=True)
    subprocess.run(["docker", "volume", "rm", volume], capture_output=True)
