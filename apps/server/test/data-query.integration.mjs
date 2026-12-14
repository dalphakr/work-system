import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import dc from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { execute, makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { mcpResponse } from "../src/mcp.ts";
import { auth } from "../src/modules/account/auth.ts";
import { scopedCommand } from "../src/modules/plugins/reads.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import {
  attachManagedReadControl,
  attachVerifiedReadControl,
} from "../src/modules/structured-data/serve-control.ts";

test("DQ-12 dispatches a bounded, cancellable read for the authenticated member", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "member-query-"));
  let host, second, runtime, otherRuntime;
  t.after(async () => {
    await Promise.all([
      runtime?.drainForMaintenance(),
      otherRuntime?.drainForMaintenance(),
    ]);
    try {
      await Promise.all([host?.close(), second?.close()]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const sha = "a".repeat(40);
  const testData = join(dir, "Server", "db", "first");
  const release = join(dir, "Server", "releases", sha, "apps", "server", "src");
  await mkdir(release, { recursive: true });
  await writeFile(join(dir, "Server", "service.py"), "");
  const code = join(release, "start.ts");
  await writeFile(code, "");
  host = await openDatabase(testData, undefined, { release: sha });
  second = await openDatabase(join(dir, "second"), undefined, {
    release: "b".repeat(40),
  });
  const { db, userSql } = host;
  const admin = db.$client;
  const secret = randomBytes(32).toString("hex");
  async function login(name, db, workspace) {
    const ws =
      workspace ??
      (await db.insert(workspaces).values({ name }).returning())[0];
    const state = {
      origin: "http://127.0.0.1",
      address: "127.0.0.1",
      secret,
      headers: new Headers(),
      responseHeaders: new Headers(),
      setupCode: "",
    };
    const account = await db.transaction((tx) =>
      auth(tx, state).api.signUpEmail({
        body: {
          name,
          email: `${name}@example.test`,
          password: randomBytes(16).toString("hex"),
        },
        headers: state.headers,
        returnHeaders: true,
      }),
    );
    const cookie = account.headers
      .getSetCookie()
      .find((value) => value.includes("session_token="));
    state.headers.set("cookie", cookie.split(";")[0]);
    const id = account.response.user.id;
    await db
      .insert(members)
      .values({ id, workspaceId: ws.id, role: workspace ? "member" : "owner" });
    if (!workspace)
      await db.insert(models).values({
        workspaceId: ws.id,
        creatorId: id,
        modelId: "fixture",
        alias: "Local",
        baseUrl: "http://localhost",
        secret: "",
        keyLast4: "",
      });
    return { state, id: ws.id, db, memberId: id };
  }
  const a = await login("Alice", db);
  const b = await login("Bob", second.db);
  const parentA = new AbortController();
  const parentB = new AbortController();
  runtime = new QueryRuntime(userSql, a.id, "generation-a", parentA.signal);
  otherRuntime = new QueryRuntime(
    second.userSql,
    b.id,
    "generation-b",
    parentB.signal,
  );
  const registry = makeRegistry(userSql.available, runtime);
  const otherRegistry = makeRegistry(second.userSql.available, otherRuntime);
  otherRuntime.activateVerifiedGeneration("generation-b");
  const uuid = async () => (await admin`select uuidv7() as id`)[0].id;
  const run = async (
    who,
    sql,
    extra = {},
    reg = who === b ? otherRegistry : registry,
  ) =>
    execute(
      who.db,
      reg,
      "data.query",
      { query_id: await uuid(), sql, rdb: who.id, ...extra },
      who.state,
    );
  const cancel = (who, query_id) =>
    execute(
      who.db,
      who === b ? otherRegistry : registry,
      "data.cancel",
      { query_id },
      who.state,
    );
  const lower = "select lower('A') as answer";
  await t.test(
    "setup, disabled installation and short competition are distinct",
    async () => {
      const stock = makeRegistry(userSql.available);
      await admin`revoke select on work_system.members from ws_sql_reader`;
      try {
        await assert.rejects(run(a, lower, {}, stock), {
          code: "sql_setup_required",
        });
      } finally {
        await admin`grant select on work_system.members to ws_sql_reader`;
      }
      await assert.rejects(run(a, lower, {}, makeRegistry(userSql.available)), {
        code: "rdb_unavailable",
      });
      await assert.rejects(run(a, lower), { code: "rdb_unavailable" });
      await assert.rejects(run(b, lower, { rdb: a.id }), { code: "not_found" });
      runtime.activateVerifiedGeneration("generation-a");
    },
  );
  await t.test("the iframe command bridge requires its own scope", async () => {
    await assert.rejects(
      db.transaction((tx) =>
        scopedCommand(
          registry,
          context(tx, {
            workspaceId: a.id,
            memberId: a.memberId,
            role: "owner",
          }),
          { file: false },
          "data.query",
          {},
          [],
        ),
      ),
      { code: "forbidden" },
    );
  });
  await t.test(
    "both lower forms, exact columns and actual directory rows",
    async () => {
      for (const sql of [lower, "select lower('A'::text) as answer"]) {
        const result = await run(a, sql);
        assert.deepEqual(result.rows, [["a"]]);
        assert.deepEqual(result.columns, [{ name: "answer", type: "text" }]);
        assert.equal(result.truncated, false);
        t.diagnostic(JSON.stringify({ sql, ...result }));
      }
      await assert.rejects(
        run(a, "select 1;\nselect 1/0"),
        (e) =>
          e.code === "sql_error" &&
          e.httpDetails.statement_index === 2 &&
          e.httpDetails.line === 2 &&
          e.httpDetails.sqlstate === "22012" &&
          e.message === "division by zero",
      );
      for (const [who, name] of [
        [a, "Alice"],
        [b, "Bob"],
      ])
        assert.deepEqual(
          (await run(who, "select name from work_system.members")).rows,
          [[name]],
        );
      assert.deepEqual(
        (await run(a, "select 'a;b' as a; select 2 as x, NULL::text as x"))
          .rows,
        [["2", null]],
      );
      await assert.rejects(run(a, "select 1", { branch: "issue" }), {
        code: "invalid_input",
      });
    },
  );
  await t.test(
    "the delegated MCP tool preserves viewer rows and policy locations",
    async () => {
      const delegate = await execute(
        second.db,
        otherRegistry,
        "auth.delegate",
        { agentId: "query-agent" },
        b.state,
      );
      const headers = new Headers({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${delegate.token}`,
      });
      async function tool(sql) {
        const req = new Request("http://localhost/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "data_query",
              arguments: { rdb: "workspace", sql, query_id: await uuid() },
            },
          }),
        });
        const res = await mcpResponse(
          req,
          { ...b.state, headers },
          second.db,
          otherRegistry,
        );
        assert.equal(res.status, 200);
        const reply = await res.json();
        return JSON.parse(reply.result.content[0].text);
      }
      assert.deepEqual(
        (await tool("select name from work_system.members")).rows,
        [["Bob"]],
      );
      const { error } = await tool("select 1;\nCOMMIT");
      assert.equal(error.code, "invalid_input");
      assert.equal(error.line, 2);
      assert.equal(error.statement_index, 2);
    },
  );
  const colleague = await login("Eve", db, { id: a.id });
  await t.test(
    "three signed product views follow project membership in the actual dispatcher",
    async () => {
      const sql =
        "select p.identifier as project,m.name as member from work_system.projects p join work_system.project_members pm on pm.project_id=p.id join work_system.members m on m.id=pm.member_id order by p.identifier";
      for (const [identifier, visibility] of [
        ["PRV", "private"],
        ["PUB", "public"],
      ]) {
        const id = randomUUID();
        await db.insert(projects).values({
          id,
          workspaceId: a.id,
          name: identifier,
          identifier,
          visibility,
          repository: `org/${identifier}`,
          repositoryId: id,
          defaultBranch: "main",
        });
        await db
          .insert(projectMembers)
          .values({ projectId: id, userId: a.memberId, role: "owner" });
      }
      assert.deepEqual((await run(a, sql)).rows, [
        ["PRV", "Alice"],
        ["PUB", "Alice"],
      ]);
      assert.deepEqual((await run(colleague, sql)).rows, [["PUB", "Alice"]]);
      assert.deepEqual((await run(b, sql)).rows, []);
    },
  );
  await t.test(
    "a private RDB revocation is effective on the same member login",
    async () => {
      const visible = () =>
        run(colleague, "select name from work_system.members order by name");
      assert.deepEqual((await visible()).rows, [["Alice"], ["Eve"]]);
      await admin`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${a.id}, true)`;
      await assert.rejects(visible(), { code: "not_found" });
      assert.deepEqual((await run(a, lower)).rows, [["a"]]);
      await admin`update work_system_internal.builtin_rdb_settings set private=false where workspace_id=${a.id}`;
    },
  );
  await admin`create table public.query_amount(value integer)`;
  await admin`insert into public.query_amount values (1),(2)`;
  await admin`grant select on public.query_amount to ws_sql_reader`;
  const input = "select value from public.query_amount order by value";
  await t.test(
    "default and explicit row limits keep types for an empty result",
    async () => {
      await admin`create table public.query_page(n integer)`;
      await admin`grant select on public.query_page to ws_sql_reader`;
      const sql = "select n from public.query_page order by n";
      const empty = await run(a, sql);
      assert.deepEqual(empty.rows, []);
      assert.deepEqual(empty.columns, [{ name: "n", type: "integer" }]);
      await admin`insert into public.query_page select generate_series(1,1001)`;
      assert.equal((await run(a, sql)).rows.length, 100);
      const page = await run(a, sql, { limit: 1000 });
      assert.equal(page.rows.length, 1000);
      assert.deepEqual(page.rows.at(-1), ["1000"]);
      assert.equal(page.truncated, true);
      await assert.rejects(run(a, sql, { limit: 1001 }), {
        code: "invalid_input",
      });
      await assert.rejects(
        run(a, "select 1;\nselect ("),
        (e) =>
          e.code === "sql_error" &&
          e.httpDetails.statement_index === 2 &&
          e.httpDetails.line === 2 &&
          e.httpDetails.sqlstate === "42601",
      );
    },
  );
  function readState() {
    return admin`select pid,backend_xid::text as xid,query,wait_event_type as wait from pg_stat_activity where application_name='work-system-user-sql' and state='active'`;
  }
  async function until(check) {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      if (await check()) return;
      await delay(15);
    }
    assert.fail("Expected PostgreSQL backend state");
  }
  await t.test(
    "reject the later statement before the first read reaches a locked table",
    async () => {
      const issued = [];
      const trace = dc.tracingChannel("postgres:query").start;
      const record = ({ query }) => {
        if (query === input || query === "COMMIT") issued.push(query);
      };
      trace.subscribe(record);
      t.after(() => trace.unsubscribe(record));
      await admin.begin(async (tx) => {
        await tx`lock table public.query_amount in access exclusive mode`;
        await assert.rejects(
          run(a, `${input};\nCOMMIT`),
          (e) =>
            e.code === "invalid_input" &&
            e.httpDetails.statement_index === 2 &&
            e.httpDetails.line === 2,
        );
      });
      assert.deepEqual(issued, []);
      t.diagnostic(
        JSON.stringify({ rejected_batch_user_statements: issued.length }),
      );
      await assert.rejects(run(a, "update public.query_amount set value=1"), {
        code: "read_only",
      });
      const result = await run(a, input, { limit: 1 });
      assert.deepEqual(result.rows, [["1"]]);
      assert.deepEqual(issued, [input]);
      assert.equal(result.truncated, true);
    },
  );
  await t.test(
    "DA-02 retains Unicode scalars and reports truncation",
    async () => {
      const value = "🟢".repeat(1001);
      const result = await run(a, `select '${value}' as label`);
      assert.equal(result.rows[0][0], "🟢".repeat(1000));
      assert.equal(result.truncated, true);
    },
  );
  await t.test(
    "an earlier independent DDL closes admission to the query until commit",
    async () => {
      await admin.begin(async (tx) => {
        await tx`alter table public.query_amount add column label text`;
        await assert.rejects(run(a, input), { code: "conflict" });
      });
      assert.deepEqual(
        (await run(a, "select label from public.query_amount")).rows,
        [[null], [null]],
      );
    },
  );
  await t.test(
    "a later DDL waits for the reader and owner cancellation releases the lease",
    async () => {
      {
        const id = await uuid();
        const blocker = await admin.reserve();
        let ddl;
        try {
          await blocker`begin`;
          await blocker`lock table public.query_amount in access exclusive mode`;
          // Exercise the session-activity write on this query, then authenticate
          // its cancellation on a second product connection.
          await admin`update work_system_internal.ws_session set last_used_at=now()-interval '5 minutes'`;
          const pending = run(a, input, { query_id: id });
          const rejected = assert.rejects(pending, { code: "query_cancelled" });
          // Observe the user statement (not a catalog probe) on the leased connection.
          await until(async () =>
            (await readState()).some(
              (r) => r.query === input && r.wait === "Lock",
            ),
          );
          await cancel(colleague, id);
          ddl =
            admin`create or replace view public.query_lock_probe as select 1 as n`.execute();
          await until(
            async () =>
              (
                await admin`select count(*)::int as n from pg_locks where locktype='advisory' and classid=128006 and objid=12 and not granted`
              )[0].n === 1,
          );
          await cancel(a, id);
          await rejected;
          await ddl;
        } finally {
          await blocker`rollback`;
          blocker.release();
          await ddl;
        }
        assert.deepEqual((await run(a, lower)).rows, [["a"]]);
        await cancel(a, id);
      }
      const id = await uuid();
      await cancel(a, id);
      await assert.rejects(run(a, lower, { query_id: id }), {
        code: "query_cancelled",
      });
      assert.deepEqual((await run(colleague, lower, { query_id: id })).rows, [
        ["a"],
      ]);
    },
  );
  await t.test(
    "each SELECT gets its own 30 seconds in the same transaction",
    async () => {
      const first = await admin.reserve();
      const second = await admin.reserve();
      const next = "select n from public.query_page where n=1";
      const releasePool = Promise.withResolvers();
      const held = [Promise.withResolvers(), Promise.withResolvers()];
      const holders = held.map((lease) =>
        userSql.run("read", async () => {
          lease.resolve();
          await releasePool.promise;
        }),
      );
      let poolWait = 0;
      const trace = dc.channel("postgres:pool");
      const observe = (event) => {
        if (event.event === "lease" && event.kind === "reserve")
          poolWait = Math.max(poolWait, event.waited);
      };
      trace.subscribe(observe);
      let result;
      async function blocked(statement) {
        let backend;
        await until(async () => {
          backend = (await readState()).find(
            (row) => row.query === statement && row.wait === "Lock",
          );
          return Boolean(backend);
        });
        return backend;
      }
      try {
        await first`begin`;
        await first`lock table public.query_amount in access exclusive mode`;
        await second`begin`;
        await second`lock table public.query_page in access exclusive mode`;
        await Promise.all(held.map((lease) => lease.promise));
        result = run(
          a,
          `${input};
${next}`,
        );
        result.catch(() => {});
        await delay(16000);
        releasePool.resolve();
        const before = await blocked(input);
        await delay(15500);
        await first`commit`;
        const after = await blocked(next);
        assert.ok(before.xid);
        assert.deepEqual([before.pid, before.xid], [after.pid, after.xid]);
        await delay(15500);
        await second`commit`;
        const { rows, elapsed_ms } = await result;
        assert.deepEqual(rows, [["1"]]);
        assert.ok(elapsed_ms > 30000);
        assert.ok(poolWait > 15000);
        t.diagnostic(
          JSON.stringify({
            pool_wait_ms: Math.round(poolWait),
            two_statements_ms: elapsed_ms,
            rows,
          }),
        );
      } finally {
        trace.unsubscribe(observe);
        releasePool.resolve();
        await Promise.all(holders);
        await first`rollback`;
        first.release();
        await second`rollback`;
        second.release();
        await result?.catch(() => {});
      }
    },
  );
  await t.test(
    "cancel at the second SELECT returns no partial result and never sends the third",
    async () => {
      const tail = "select 31 as final_marker";
      const seen = [];
      const record = ({ query }) => {
        if ([lower, input, tail].includes(query)) seen.push(query);
      };
      const trace = dc.tracingChannel("postgres:query").start;
      const id = await uuid();
      trace.subscribe(record);
      try {
        await admin.begin(async (tx) => {
          await tx`lock table public.query_amount in access exclusive mode`;
          const pending = assert.rejects(
            run(
              a,
              `${lower};
${input};
${tail}`,
              { query_id: id },
            ),
            { code: "query_cancelled" },
          );
          await until(async () =>
            (await readState()).some(
              (row) => row.query === input && row.wait === "Lock",
            ),
          );
          await cancel(a, id);
          await pending;
          assert.deepEqual(seen, [lower, input]);
          assert.ok(
            (await tx`select pg_try_advisory_xact_lock(128006,12) as ok`)[0].ok,
          );
        });
      } finally {
        trace.unsubscribe(record);
      }
      assert.deepEqual((await run(a, lower)).rows, [["a"]]);
    },
  );
  await t.test(
    "the real 30-second deadline returns query_timeout and releases the transaction",
    async () => {
      const start = performance.now();
      await admin.begin(async (tx) => {
        await tx`lock table public.query_amount in access exclusive mode`;
        await assert.rejects(run(a, input), { code: "query_timeout" });
        assert.ok(performance.now() - start < 35000);
        t.diagnostic(
          JSON.stringify({ timeout_ms: Math.round(performance.now() - start) }),
        );
        assert.equal(
          (await tx`select pg_try_advisory_xact_lock(128006,12) as ok`)[0].ok,
          true,
        );
      });
      assert.deepEqual((await run(a, lower)).rows, [["a"]]);
    },
  );
  await t.test(
    "one verified launch opens once and every retirement is permanent",
    async () => {
      assert.throws(() => runtime.activateVerifiedGeneration("generation-a"));
      const blocker = await admin.reserve();
      try {
        await blocker`begin`;
        await blocker`lock table public.query_amount in access exclusive mode`;
        const rejected = assert.rejects(run(a, input), {
          code: "query_cancelled",
        });
        await until(async () =>
          (await readState()).some(
            (r) => r.query === input && r.wait === "Lock",
          ),
        );
        const first = runtime.drainForMaintenance();
        const second = runtime.drainForMaintenance();
        await first;
        assert.throws(() => runtime.activateVerifiedGeneration("generation-a"));
        await assert.rejects(run(a, lower), { code: "rdb_unavailable" });
        await Promise.all([second, rejected]);
        assert.ok(
          (await blocker`select pg_try_advisory_xact_lock(128006,12) as ok`)[0]
            .ok,
        );
      } finally {
        await blocker`rollback`;
        blocker.release();
      }
      parentB.abort();
      await assert.rejects(run(b, lower), { code: "rdb_unavailable" });
      assert.throws(() =>
        otherRuntime.activateVerifiedGeneration("generation-b"),
      );
      const orphan = new QueryRuntime(userSql, a.id, "next", parentB.signal);
      assert.throws(() => orphan.activateVerifiedGeneration("next"));
      const replacement = new QueryRuntime(
        userSql,
        a.id,
        "next",
        new AbortController().signal,
      );
      assert.throws(() =>
        replacement.activateVerifiedGeneration("generation-a"),
      );
      replacement.activateVerifiedGeneration("next");
      assert.deepEqual(
        (await run(a, lower, {}, makeRegistry(userSql.available, replacement)))
          .rows,
        [["a"]],
      );
      await replacement.drainForMaintenance();
    },
  );
  await t.test(
    "first integrated ready waits for ordinary DDL and stops waiting on EOF",
    async () => {
      await admin`create table public.first_owner_ddl (id int)`;
      const tmp = await mkdtemp("/tmp/ws-owner-");
      const path = join(tmp, "control");
      const server = createServer().listen(path);
      try {
        await once(server, "listening");
        for (const disconnect of [false, true]) {
          const accepted = once(server, "connection");
          const peer = createConnection(path);
          const [child] = await accepted;
          const lines = createInterface({ input: peer })[
            Symbol.asyncIterator
          ]();
          const busy = Promise.withResolvers();
          let attaching, control;
          try {
            await admin.begin(async (tx) => {
              await tx`alter table public.first_owner_ddl add column pending int`;
              attaching = attachVerifiedReadControl(
                child,
                host,
                testData,
                sha,
                undefined,
                "a".repeat(32),
                { onDdlBusy: busy.resolve },
              );
              await Promise.race([
                busy.promise,
                attaching.then(() => assert.fail("closed while DDL was held")),
              ]);
              assert.equal(peer.destroyed, false);
              if (disconnect) {
                peer.end();
                assert.equal(await attaching, undefined);
              }
              await tx`alter table public.first_owner_ddl drop column pending`;
            });
            if (disconnect) continue;
            control = await attaching;
            assert.ok(control);
            const ready = JSON.parse((await lines.next()).value);
            assert.equal(ready.workspaceId, a.id);
            const entry = makeRegistry(userSql.available, control.runtime);
            await assert.rejects(run(a, lower, {}, entry), {
              code: "rdb_unavailable",
            });
            peer.write(
              JSON.stringify({
                ...ready,
                type: "activate",
                generation: "a".repeat(32),
              }) + "\n",
            );
            await until(async () => {
              try {
                return (await run(a, lower, {}, entry)).rows[0][0] === "a";
              } catch (error) {
                if (error.code === "rdb_unavailable") return false;
                throw error;
              }
            });
          } finally {
            peer.destroy();
            child.destroy();
            await control?.stop();
          }
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
        await rm(tmp, { recursive: true, force: true });
      }
    },
  );
  await t.test(
    "the supervisor exchange binds ready to this database and retires on drain, duplicate or EOF",
    async (t) => {
      const tmp = await mkdtemp("/tmp/ws-read-");
      const path = join(tmp, "control");
      const server = createServer();
      server.listen(path);
      await once(server, "listening");
      try {
        for (const mode of ["drain", "duplicate", "mismatch", "eof"]) {
          const accepted = once(server, "connection");
          const peer = createConnection(path);
          const lines = createInterface({ input: peer })[
            Symbol.asyncIterator
          ]();
          const [child] = await accepted;
          const control = await attachManagedReadControl(
            child,
            host,
            testData,
            code,
          );
          assert.ok(control);
          try {
            const entry = makeRegistry(userSql.available, control.runtime);
            const ready = JSON.parse((await lines.next()).value);
            assert.equal(ready.type, "ready");
            assert.equal(ready.workspaceId, a.id);
            await assert.rejects(run(a, lower, {}, entry), {
              code: "rdb_unavailable",
            });
            const grant = {
              ...ready,
              type: "activate",
              generation: randomBytes(16).toString("hex"),
            };
            if (mode === "mismatch") grant.postmasterPid++;
            peer.write(JSON.stringify(grant) + "\n");
            if (mode !== "mismatch") {
              await until(async () => {
                try {
                  return (await run(a, lower, {}, entry)).rows[0][0] === "a";
                } catch (e) {
                  if (e.code === "rdb_unavailable") return false;
                  throw e;
                }
              });
              if (mode === "drain") {
                peer.write('{"type":"drain"}\n');
                assert.deepEqual(JSON.parse((await lines.next()).value), {
                  type: "drained",
                });
              } else if (mode === "duplicate") {
                peer.write(JSON.stringify(grant) + "\n");
              } else peer.end();
            }
            if (mode !== "drain") await lines.next();
            await assert.rejects(run(a, lower, {}, entry), {
              code: "rdb_unavailable",
            });
          } finally {
            await control.stop();
            peer.destroy();
            child.destroy();
          }
        }
        // A slow start records pg_postmaster_start_time() seconds after the
        // postmaster.pid start time. A pid file from after this start is stale.
        const pidFile = join(testData, "postgres", "postmaster.pid");
        const original = await readFile(pidFile, "utf8");
        const [{ started }] = await admin
          `select floor(extract(epoch from pg_postmaster_start_time()))::bigint as started`;
        try {
          for (const [offset, accepted] of [
            [-3, true],
            [1, false],
          ]) {
            const lines = original.split("\n");
            lines[2] = String(Number(started) + offset);
            await writeFile(pidFile, lines.join("\n"));
            const connected = once(server, "connection");
            const peer = createConnection(path);
            const [child] = await connected;
            const control = await attachManagedReadControl(
              child,
              host,
              testData,
              code,
            );
            try {
              assert.equal(Boolean(control), accepted, `offset ${offset}`);
              if (accepted) {
                const ready = JSON.parse(
                  (
                    await createInterface({ input: peer })
                      [Symbol.asyncIterator]()
                      .next()
                  ).value,
                );
                assert.equal(ready.postmasterStartedAt, Number(started) - 3);
              }
            } finally {
              await control?.stop();
              peer.destroy();
              child.destroy();
            }
          }
        } finally {
          await writeFile(pidFile, original);
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
        await rm(tmp, { recursive: true, force: true });
      }
      t.diagnostic(
        "ready/grant on authenticated-test socket, stale identity, duplicate, drain ACK and EOF verified",
      );
    },
  );
});
