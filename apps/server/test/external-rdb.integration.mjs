import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { models } from "@work-system/db/schema/account";
import { makeRegistry } from "../src/commands.ts";
import {
  checkExternalDatabases,
  startExternalRdbHealth,
} from "../src/modules/structured-data/external-rdb-health.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";
import { publishedWarehouse } from "./external-document.fixture.mjs";
import { exerciseExternalSuccession } from "./external-owner.fixture.mjs";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";
import { exercisePrivateRoster } from "./external-rdb-members.fixture.mjs";
import { openStoppableExternalRdbFixture } from "./external-rdb-outage.fixture.mjs";
import { exerciseExternalSettings } from "./external-rdb-settings.fixture.mjs";

test("DX-01 to DX-09: members register scoped external databases, inspect live schemas and reconnect", async (t) => {
  const { host, dir, warehouse, writer, reader, enableTls, close } =
    await openExternalRdbFixture();
  const pg = host.db.$client;
  const password = writer.password;
  const prior = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    try {
      await close();
    } finally {
      if (prior === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
      else process.env.WORK_SYSTEM_DATA_DIR = prior;
    }
  });
  const [ws, other] =
    await pg`insert into work_system_internal.ws_workspace(name,singleton) values ('DX',true),('Other',false) returning id`;
  const secret = randomBytes(32).toString("hex");
  const a = await signup(host, "ExternalOwner", ws.id, secret),
    b = await signup(host, "ExternalMember", ws.id, secret),
    c = await signup(host, "Elsewhere", other.id, secret);
  await pg`update work_system_internal.ws_member set role='owner' where id=${a.id}`;
  await pg`update work_system_internal.ws_member set role='member' where id=${b.id}`;
  await host.db.insert(models).values({
    workspaceId: ws.id,
    creatorId: a.id,
    modelId: "qa",
    alias: "QA",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const { invoke, origin } = await listenToCommands(
    t,
    host.db,
    makeRegistry(),
    secret,
  );
  async function probe(who, connection) {
    return invoke(who, "rdb.testConnection", { connection });
  }
  // Optional disposable PostgreSQL service containers at both sides of SD-07.
  for (const major of [12, 13]) {
    const port = process.env[`WS_QA_PG${major}_PORT`];
    if (!port) continue;
    const connection = {
      ...writer,
      port: Number(port),
      database: "postgres",
      user: "postgres",
      password: "isolated-qa",
    };
    const input = {
      name: "boundary_" + major,
      display_name: "Version boundary",
      connection,
      visibility: "private",
    };
    if (major === 12) {
      const error = {
        code: "invalid_input",
        message: "PostgreSQL 13 or later is required.",
      };
      await assert.rejects(probe(b, connection), error);
      await assert.rejects(invoke(b, "rdb.connect", input), error);
    } else {
      assert.match((await probe(b, connection)).server_version, /^13\./);
      const { rdbId } = await invoke(b, "rdb.connect", input);
      await invoke(b, "rdb.disconnect", { rdbId });
      if (process.env.WS_QA_PG12_PORT) {
        await assert.rejects(
          invoke(b, "rdb.reconnect", {
            rdbId,
            connection: {
              ...connection,
              port: Number(process.env.WS_QA_PG12_PORT),
            },
          }),
          { message: "PostgreSQL 13 or later is required." },
        );
      }
      await invoke(b, "rdb.reconnect", { rdbId });
    }
  }
  // A server without TLS cannot satisfy the default require mode.
  const { sslMode: _ssl, ...defaultConnection } = writer;
  await assert.rejects(probe(b, defaultConnection), {
    code: "rdb_unavailable",
  });
  await enableTls();
  assert.equal(
    (await probe(b, { ...defaultConnection, host: "localhost" })).can_write,
    true,
  );
  await assert.rejects(
    probe(b, { ...defaultConnection, sslMode: "verify-full" }),
    { code: "rdb_unavailable" },
  );
  const writable = await probe(a, writer);
  assert.ok(Number.parseInt(writable.server_version, 10) >= 13);
  assert.equal(writable.can_write, true);
  assert.deepEqual(writable.schemas, ["public", "sales"]);
  assert.equal((await probe(b, reader)).can_write, false);
  const input = {
    name: "warehouse",
    display_name: "Warehouse",
    visibility: "public",
    connection: reader,
    included_schemas: ["sales"],
  };
  const { rdbId } = await invoke(b, "rdb.connect", input);
  assert.ok(
    (await invoke(b, "rdb.list", {})).rdbs.every((db) => db.kind === "builtin"),
  );
  assert.equal(
    (await invoke(a, "rdb.listMembers", { rdbId })).members[0].id,
    b.id,
  );
  assert.equal((await invoke(a, "rdb.get", { rdbId })).my_role, null);
  const summary = await invoke(b, "rdb.get", { rdbId });
  assert.equal(summary.my_role, "owner");
  assert.equal(summary.can_write, false);
  assert.deepEqual(
    (await invoke(a, "schema.list", { rdb: "warehouse" })).schemas,
    [{ name: "sales", table_count: 1 }],
  );
  // Enum types of the shown schemas reach the Column type list (P-309).
  await warehouse`create type sales.order_state as enum ('open','closed')`;
  await warehouse`create type public.hidden_state as enum ('hidden')`;
  assert.deepEqual(
    (await invoke(b, "schema.list", { rdb: "warehouse" })).enum_types,
    [{ schema: "sales", name: "order_state", labels: ["open", "closed"] }],
  );
  await warehouse`drop type sales.order_state, public.hidden_state`;
  assert.deepEqual(
    (await invoke(b, "table.list", { rdb: rdbId, schema: "sales" })).tables.map(
      (t) => t.name,
    ),
    ["orders"],
  );
  const doc = await publishedWarehouse({
    warehouse,
    db: host.db,
    pg,
    workspaceId: ws.id,
    a,
    b,
    invoke,
  });
  await t.test(
    "DP-05, DP-10: external settings revoke public reads, events and cached results",
    async (t) => {
      await exerciseExternalSettings(t, {
        host,
        secret,
        invoke,
        workspaceId: ws.id,
        rdbId,
        reader,
        doc,
        owner: b,
        visitor: a,
        foreign: c,
      });
    },
  );
  const target = { rdb: rdbId, schema: "sales", table: "orders" };
  const describe = await invoke(a, "table.describe", target);
  assert.deepEqual(
    describe.columns.map((c) => [c.name, c.type, c.nullable, c.primary_key]),
    [
      ["id", "integer", false, true],
      ["label", "text", true, false],
    ],
  );
  assert.equal(describe.indexes[0].primary, true);
  const first = await invoke(a, "table.rows", {
    ...target,
    limit: 2,
    branch: "original",
    local_changes: [],
  });
  assert.deepEqual(
    first.rows.map((r) => r.values),
    [
      { id: "1", label: "first" },
      { id: "2", label: null },
    ],
  );
  assert.equal(first.row_count, 3);
  assert.equal(first.count_kind, "exact");
  const last = await invoke(a, "table.rows", {
    ...target,
    limit: 2,
    cursor: first.next_cursor,
  });
  assert.deepEqual(
    last.rows.map((r) => r.values),
    [{ id: "3", label: "last" }],
  );
  assert.equal(last.next_cursor, null);
  const filtered = await invoke(b, "table.rows", {
    ...target,
    filters: [{ column: "id", operator: ">", value: "1" }],
    sort: { column: "id", direction: "desc" },
  });
  assert.deepEqual(
    filtered.rows.map((r) => r.values.id),
    ["3", "2"],
  );
  async function hidden(who, opts) {
    for (const command of ["table.describe", "table.rows"])
      await assert.rejects(invoke(who, command, opts), { code: "not_found" });
  }
  await hidden(c, target);
  await invoke(b, "rdb.update", { rdbId, included_schemas: [] });
  await hidden(a, target);
  await assert.rejects(doc.read(a), { code: "not_found" });
  await invoke(b, "rdb.update", { rdbId, included_schemas: ["sales"] });
  // Physical statistics count rows outside the connected role's RLS policy.
  await warehouse`create unlogged table sales.scoped(n integer primary key)`;
  await warehouse`insert into sales.scoped select generate_series(1,1000002)`;
  await warehouse`grant select on sales.scoped to qa_reader`;
  await warehouse`alter table sales.scoped enable row level security`;
  await warehouse`create policy readable on sales.scoped for select to qa_reader using (n<=1000001)`;
  await warehouse`analyze sales.scoped`;
  const scoped = await invoke(a, "table.rows", {
    ...target,
    table: "scoped",
    limit: 1,
  });
  assert.deepEqual(
    [scoped.count_kind, scoped.row_count],
    ["lower_bound", 1000000],
  );
  await warehouse`drop table sales.scoped`;
  await assert.rejects(
    invoke(b, "table.list", { rdb: rdbId, schema: "public" }),
    { code: "not_found" },
  );
  await assert.rejects(invoke(c, "rdb.get", { rdbId }), { code: "not_found" });
  await assert.rejects(invoke(a, "rdb.connect", input), { code: "name_taken" });
  await assert.rejects(
    invoke(b, "rdb.connect", { ...input, name: "workspace" }),
    { code: "name_taken" },
  );
  const secretRow = (
    await pg`select connection from work_system_internal.external_rdb where id=${rdbId}`
  )[0];
  assert.match(secretRow.connection, /^v2\./);
  for (const result of [
    secretRow,
    summary,
    await invoke(a, "rdb.list", { includeExternal: true }),
    await pg`select payload from work_system_internal.ws_event where type like 'rdb.%'`,
  ]) {
    const text = JSON.stringify(result);
    assert.ok(!text.includes(password));
    assert.ok(!text.includes("qa_reader"));
  }
  const denials = {
    code: "invalid_input",
    message: "The server can't connect to this address.",
  };
  const denied = { ...writer, host: "169.254.169.254" };
  await assert.rejects(probe(a, denied), denials);
  await assert.rejects(
    invoke(b, "rdb.connect", { ...input, name: "blocked", connection: denied }),
    denials,
  );
  await assert.rejects(invoke(a, "rdb.update", { rdbId, connection: writer }), {
    code: "forbidden",
  });
  await assert.rejects(
    invoke(b, "rdb.update", { rdbId, connection: denied }),
    denials,
  );
  const { password: _omit, ...same } = reader;
  await invoke(b, "rdb.update", { rdbId, connection: same });
  assert.equal((await invoke(b, "rdb.get", { rdbId })).can_write, false);
  for (const change of [
    { host: "localhost" },
    { port: same.port === 65535 ? 65534 : same.port + 1 },
    { user: writer.user },
    { database: "postgres" },
    { sslMode: "require" },
  ]) {
    await assert.rejects(
      invoke(b, "rdb.update", { rdbId, connection: { ...same, ...change } }),
      {
        code: "invalid_input",
        message: "Enter a password for the new connection.",
      },
    );
  }
  await invoke(b, "rdb.update", { rdbId, connection: writer });
  assert.equal((await invoke(b, "rdb.get", { rdbId })).can_write, true);
  await invoke(a, "rdb.disconnect", { rdbId });
  await hidden(a, target);
  await hidden(b, target);
  await assert.rejects(doc.read(b), {
    message: "This database is disconnected.",
  });
  assert.equal(
    (await invoke(b, "rdb.list", { includeExternal: true })).rdbs.some(
      (d) => d.id === rdbId,
    ),
    false,
  );
  assert.equal(
    (
      await invoke(b, "rdb.list", { archived: true, includeExternal: true })
    ).rdbs.find((d) => d.id === rdbId).status,
    "archived",
  );
  await assert.rejects(
    invoke(b, "rdb.reconnect", { rdbId, connection: denied }),
    denials,
  );
  await assert.rejects(
    invoke(a, "rdb.reconnect", { rdbId, connection: reader }),
    { code: "forbidden" },
  );
  await invoke(a, "rdb.reconnect", { rdbId });
  assert.equal((await invoke(a, "rdb.get", { rdbId })).can_write, true);
  await invoke(b, "rdb.disconnect", { rdbId });
  await invoke(b, "rdb.reconnect", { rdbId, connection: reader });
  assert.equal((await invoke(a, "rdb.get", { rdbId })).can_write, false);
  assert.deepEqual(await invoke(a, "schema.list", { rdb: rdbId }), {
    schemas: [{ name: "sales", table_count: 1 }],
    enum_types: [],
  });
  const privateId = (
    await invoke(b, "rdb.connect", {
      ...input,
      name: "warehouse_b",
      visibility: "private",
    })
  ).rdbId;
  await assert.rejects(invoke(a, "rdb.disconnect", { rdbId: privateId }), {
    code: "not_found",
  });
  await assert.rejects(invoke(a, "schema.list", { rdb: privateId }), {
    code: "not_found",
  });
  await hidden(a, { ...target, rdb: privateId });
  const privateDoc = await doc.publish(
    "select * from sales.orders",
    "warehouse_b",
  );
  await assert.rejects(privateDoc(a), { code: "not_found" });
  assert.equal((await privateDoc(b)).rows.length, 3);
  assert.equal((await doc.read(a)).rows.length, 3);
  await invoke(b, "rdb.disconnect", { rdbId: privateId });
  assert.equal(
    (
      await invoke(a, "rdb.list", { archived: true, includeExternal: true })
    ).rdbs.some((d) => d.id === privateId),
    false,
  );
  await assert.rejects(invoke(a, "rdb.reconnect", { rdbId: privateId }), {
    code: "not_found",
  });
  await invoke(b, "rdb.reconnect", { rdbId: privateId });
  await assert.rejects(invoke(b, "rdb.disconnect", { rdbId: ws.id }), {
    code: "forbidden",
  });
  await assert.rejects(probe(b, { ...reader, password: "wrong-" + password }), {
    message: "PostgreSQL authentication failed.",
  });
  // Stop all new sessions to the actual warehouse while the product DB stays online.
  // Backdate only the scheduler's due time to exercise successive minute ticks.
  const tick = async () => {
    await pg`update work_system_internal.external_rdb set checked_at=null where id=${rdbId}`;
    await Promise.all([
      checkExternalDatabases(host.db),
      checkExternalDatabases(host.db),
    ]);
  };
  const getStatus = async () =>
    (await invoke(b, "rdb.list", { includeExternal: true })).rdbs.find(
      (row) => row.id === rdbId,
    )?.status;
  const transitions = () =>
    pg`select payload->>'status' as status, audience from work_system_internal.ws_event where sequence>${baseline} and payload->>'rdbId'=${rdbId} and type='rdb.updated' order by sequence`;
  const [{ sequence: baseline }] =
    await pg`select sequence from work_system_internal.ws_workspace where id=${ws.id}`;
  await pg`alter database warehouse allow_connections false`;
  try {
    await tick();
    assert.equal(await getStatus(), "unavailable");
    await assert.rejects(invoke(a, "schema.list", { rdb: rdbId }), {
      code: "rdb_unavailable",
    });
    await tick();
    assert.deepEqual(
      (await transitions()).map((e) => e.status),
      ["unavailable"],
    );
  } finally {
    await pg`alter database warehouse allow_connections true`;
  }
  await tick();
  assert.equal(await getStatus(), "available");
  assert.equal(
    (await invoke(a, "table.list", { rdb: rdbId, schema: "sales" })).tables[0]
      .name,
    "orders",
  );
  assert.deepEqual(
    (await transitions()).map((e) => e.status),
    ["unavailable", "available"],
  );
  for (const event of await transitions())
    assert.deepEqual(event.audience, { type: "rdb", id: rdbId });
  await invoke(a, "rdb.disconnect", { rdbId });
  await tick();
  assert.equal(await getStatus(), undefined);
  await assert.rejects(invoke(a, "schema.list", { rdb: rdbId }), {
    code: "not_found",
  });
  await invoke(a, "rdb.reconnect", { rdbId });
  assert.equal(await getStatus(), "available");
  assert.deepEqual(
    (await transitions()).map((e) => e.status),
    ["unavailable", "available", "archived", "available"],
  );
  // Exercise the actual one-minute timer once in isolated Linux acceptance.
  if (process.env.WS_QA_PG13_PORT) {
    await t.test(
      "DX-06 real warehouse shutdown and same-port recovery",
      async (t) => {
        const external = await openStoppableExternalRdbFixture();
        let stopJob;
        try {
          const { rdbId: remote } = await invoke(b, "rdb.connect", {
            ...input,
            name: "stoppable_db",
            connection: external.reader,
          });
          await external.stop();
          await assert.rejects(invoke(a, "schema.list", { rdb: remote }), {
            code: "rdb_unavailable",
          });
          stopJob = startExternalRdbHealth(host.db);
          const waitForStatus = async (status) => {
            const began = Date.now();
            while (Date.now() - began < 65_000) {
              if (
                (await invoke(a, "rdb.get", { rdbId: remote })).status ===
                status
              ) {
                t.diagnostic(`${status} after ${Date.now() - began} ms`);
                return;
              }
              await new Promise((done) => setTimeout(done, 500));
            }
            assert.fail(`Missing external RDB status ${status}`);
          };
          await waitForStatus("unavailable");
          await external.start();
          await waitForStatus("available");
          assert.equal(
            (await invoke(a, "table.list", { rdb: remote, schema: "sales" }))
              .tables[0].name,
            "orders",
          );
        } finally {
          await stopJob?.();
          await external.close();
        }
      },
    );
  }
  await t.test(
    "11.9 private external RDB readers and revocation",
    async (t) => {
      const third = await signup(host, "ExternalThird", ws.id, secret);
      await exercisePrivateRoster(t, {
        host,
        secret,
        invoke,
        connection: reader,
        a: b,
        b: a,
        c: third,
        foreign: c,
      });
    },
  );
  await t.test(
    "DX-10 external owner succession on account deactivation and first public join",
    async () => {
      const member = await signup(host, "SuccessionMember", ws.id, secret);
      const admin = await signup(host, "SuccessionAdmin", ws.id, secret);
      const later = await signup(host, "LaterParticipant", ws.id, secret);
      await exerciseExternalSuccession({
        invoke,
        origin,
        connection: reader,
        owner: b,
        operator: a,
        member,
        admin,
        later,
      });
    },
  );
});
