import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { entities } from "@work-system/db/schema/entities";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import { projectIssues, projects } from "@work-system/db/schema/projects";
import { prepare } from "@work-system/plugin-runtime";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { backfillThreadBodies } from "../src/thread-body-parts.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

test("installed frames use their signed SQL scope for table counts, filtered rows and reference labels", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plugin-table-"));
  const saved = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(() => {
    if (saved === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = saved;
  });
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db, userSql } = host;
  const ws = randomUUID(),
    secret = randomBytes(32).toString("hex");
  const runtime = new QueryRuntime(
    userSql,
    ws,
    "test-generation",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("test-generation");
  t.after(async () => {
    await runtime.drainForMaintenance();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  await db.insert(workspaces).values([{ id: ws, name: "One" }]);
  const a = await signup(host, "Alice", ws, secret),
    b = await signup(host, "Bob", ws, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: ws,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const registry = makeRegistry(userSql.available, runtime);
  const { invoke: cmd } = await listenToCommands(t, db, registry, secret);
  await db.update(members).set({ role: "owner" }).where(eq(members.id, a.id));
  const pluginId = randomUUID(),
    releaseId = randomUUID();
  const screens = ["thread", "file", "preview", "global"].map((type) => ({
    type,
    resource: "screen.html",
    extensions: ["file", "preview"].includes(type) ? ["md"] : [],
  }));
  const bundle = prepare([
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "sql-view",
          version: "1",
          extensions: {
            "work-system": {
              screens,
              fileTypes: [{ kind: "file", name: "Markdown", extension: "md" }],
            },
          },
        }),
      ),
    },
    { path: "screen.html", bytes: Buffer.from("<p>Test</p>") },
  ]);
  await db.insert(plugins).values({
    id: pluginId,
    workspaceId: ws,
    name: "sql-view",
    path: "installed/sql-view",
    sourceType: "package",
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    encryptedEnv: "",
  });
  await db.insert(pluginReleases).values({
    id: releaseId,
    pluginId,
    commitSha: "a".repeat(40),
    treeSha: "b".repeat(40),
    createdBy: a.id,
    files: { "screen.html": Buffer.from("<p>Test</p>").toString("base64") },
    catalog: { metadata: bundle.metadata, tools: [], skills: [] },
  });
  const pg = db.$client;
  const projectId = randomUUID(),
    room = randomUUID(),
    root = randomUUID(),
    pub = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws,
    identifier: "BOX",
    name: "Box",
    visibility: "public",
    repository: "qa/box",
    repositoryId: "11",
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: room,
    workspaceId: ws,
    type: "project",
    projectId,
    name: "Box",
    creatorId: a.id,
  });
  await db
    .insert(channelMembers)
    .values([a, b].map((who) => ({ channelId: room, userId: who.id })));
  for (const [id, body, isPrivate] of [
    [root, "Private customer", true],
    [pub, `Public [customer](thread://${root})`, false],
  ]) {
    await db.insert(threads).values({
      id,
      rootId: id,
      channelId: room,
      authorId: a.id,
      path: [],
      body,
      isPrivate,
    });
  }
  await backfillThreadBodies(db);
  await db.insert(projectIssues).values({
    projectId,
    threadId: pub,
    number: 1,
    title: `Issue [customer](thread://${root})`,
  });
  await pg`create table public.customers(n int primary key,target text references work_system_ref.threads(id),issue text references work_system_ref.issues(id))`;
  await pg`grant select on public.customers to ws_sql_reader`;
  await pg`insert into public.customers values(1,${root},${pub}),(2,${pub},null)`;
  await pg`create view public.thread_cards as select id, body from work_system.threads`;
  await pg`grant select on public.thread_cards to ws_sql_reader`;
  const addr = { rdb: "workspace", schema: "public", table: "customers" };
  const anchor = { columns: [{ name: "n", type: "int4" }], values: ["1"] };
  const tableComments = [];
  for (const visibility of ["public", "private"])
    tableComments.push(
      await cmd(a, "thread.create", {
        data_channel: addr,
        row_anchor: anchor,
        body: `One table comment [customer](thread://${root})`,
        visibility,
      }),
    );

  await cmd(a, "rdb.update", { rdbId: ws, require_review: false });
  const [proposal] = (
    await cmd(a, "entity.save", {
      rdb: ws,
      name: "customer",
      branch: "original",
      local_changes: [],
      definition: {
        display_name: "Customer",
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: "customers",
        key_columns: ["n"],
        label_column: null,
      },
    })
  ).changes;
  // The approval path has its own two-member test. Seed that saved definition
  // on this read-only registry, which deliberately has no write overlay.
  await db.insert(entities).values({
    id: proposal.after.id,
    workspaceId: ws,
    rdbId: ws,
    name: "customer",
    snapshot: proposal.after,
    updatedBy: a.id,
  });
  await db.delete(builtinRdbSettings);
  const customer = {
    rdb: ws,
    entity: "customer",
    entityId: proposal.after.id,
    key: ["1"],
  };
  const open = async (who, entrypoint, extra = {}) =>
    (await cmd(who, "plugin.open", { pluginId, entrypoint, ...extra })).viewId;
  const read = (who, viewId, name, input) =>
    cmd(who, "plugin.hostCommand", { viewId, name, input });
  const table = { rdb: "workspace", schema: "work_system", table: "threads" };
  const parent = await open(a, "thread", { threadId: root });
  const nested = await open(a, "preview", {
    projectId,
    filePath: "child.md",
    fileSource: "local",
    parentViewId: parent,
  });
  const aGlobal = await open(a, "global"),
    bGlobal = await open(b, "global");
  for (const [who, view, bound] of [
    [a, nested, true],
    [a, aGlobal, false],
    [b, bGlobal, false],
  ]) {
    const call = (name, input) => read(who, view, name, input);
    const query = async (sql) =>
      (
        await call("data.query", {
          rdb: "workspace",
          query_id: (await pg`select uuidv7() as id`)[0].id,
          sql,
        })
      ).rows;
    const { schemas } = await call("schema.list", { rdb: "workspace" });
    const { tables } = await call("table.list", {
      rdb: "workspace",
      schema: "work_system",
    });
    assert.equal(
      schemas.find((s) => s.name === "work_system").table_count,
      tables.length,
    );
    for (const t of tables) {
      const [[n]] = await query(`select count(*) from work_system.${t.name}`);
      assert.equal(t.estimated_rows, Number(n), t.name);
    }
    const selected = await call("table.rows", {
      ...table,
      filters: [{ column: "body", operator: "contains", value: "customer" }],
    });
    const matching = await query(
      "select id,body from work_system.threads where body like '%customer%' order by id",
    );
    assert.deepEqual(
      selected.rows.map(({ values: v }) => [v.id, v.body]).sort(),
      matching,
    );
    // The table comment's channel is readable with the RDB (08 DB-05, P-310).
    assert.equal(selected.row_count, bound ? 3 : 0);
    const cards = await call("table.rows", {
      rdb: "workspace",
      schema: "public",
      table: "thread_cards",
      filters: [{ column: "body", operator: "contains", value: "customer" }],
    });
    assert.deepEqual(
      cards.rows.map(({ values: v }) => [v.id, v.body]).sort(),
      matching,
    );
    const page = await call("table.rows", {
      ...addr,
      sort: { column: "n", direction: "asc" },
    });
    const [first, second] = page.rows;
    assert.equal(first.values.target, root);
    assert.deepEqual(
      first.references.target,
      bound
        ? {
            state: "visible",
            kind: "thread",
            id: root,
            label: "Private customer",
          }
        : { state: "restricted" },
    );
    assert.equal(
      first.references.issue.label,
      bound ? "BOX-001 Issue customer" : "BOX-001 Issue Private conversation",
    );
    assert.equal(
      second.references.target.label,
      bound ? "Public customer" : "Public Private conversation",
    );
    const detail = await call("entity.get", customer);
    assert.equal(detail.state, "ready");
    assert.deepEqual(detail.row.references, first.references);
    assert.deepEqual(
      detail.threads.map((t) => t.firstLine),
      [
        bound
          ? "One table comment customer"
          : "One table comment Private conversation",
      ],
    );
    const info = await call("dataChannel.get", addr);
    const listed = await call("table.list", {
      rdb: "workspace",
      schema: "public",
    });
    assert.deepEqual(
      [
        info.threadCount,
        listed.tables.find((t) => t.name === "customers").thread_count,
        first.thread_count,
      ],
      [1, 1, 1],
    );
  }
  await db
    .insert(projectIssues)
    .values({ projectId, threadId: root, number: 2, title: "Private issue" });
  const privateBranch = { ...addr, branch: root, local_changes: [] };
  const nestedRows = await read(a, nested, "table.rows", privateBranch);
  assert.deepEqual(nestedRows.conflicts, []);
  assert.equal(
    nestedRows.rows.find((row) => row.values.n === "1").references.target.state,
    "visible",
  );
  await assert.rejects(read(a, aGlobal, "table.rows", privateBranch), {
    code: "not_found",
  });
  await assert.rejects(read(b, bGlobal, "table.rows", privateBranch), {
    code: "not_found",
  });
  assert.equal((await cmd(a, "dataChannel.get", addr)).threadCount, 2);
  const { next_cursor } = await read(a, nested, "table.rows", {
    ...addr,
    limit: 1,
  });
  assert.ok(next_cursor);
  await assert.rejects(
    read(a, aGlobal, "table.rows", { ...addr, limit: 1, cursor: next_cursor }),
    { code: "invalid_input" },
  );
  await assert.rejects(read(b, nested, "table.rows", addr), {
    code: "forbidden",
  });
  await assert.rejects(read(a, nested, "dataChannel.ensure", addr), {
    code: "forbidden",
  });
  await cmd(a, "plugin.closeView", { viewId: parent });
  await assert.rejects(read(a, nested, "table.rows", addr), {
    code: "forbidden",
  });
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: ws, private: true });
  for (const [name, input] of [
    ["entity.get", customer],
    ["table.rows", addr],
    ["schema.list", { rdb: "workspace" }],
    ["table.list", { rdb: "workspace", schema: "work_system" }],
    ["dataChannel.get", addr],
  ])
    await assert.rejects(read(b, bGlobal, name, input), { code: "not_found" });
  assert.equal((await read(a, aGlobal, "table.rows", addr)).rows.length, 2);
  await pg`revoke select on work_system.projects from ws_sql_reader`;
  assert.equal(await userSql.available(), false);
  const fixed = await read(a, aGlobal, "table.rows", table);
  const directory = await read(a, aGlobal, "table.list", {
    rdb: "workspace",
    schema: "work_system",
  });
  assert.deepEqual(
    fixed.rows.map(({ values }) => values.id).toSorted(),
    // The public table comment is readable with the RDB (08 DB-05, P-310).
    [pub, tableComments[0].id].toSorted(),
  );
  assert.equal(
    directory.tables.find((row) => row.name === "threads").estimated_rows,
    fixed.row_count,
  );
  await cmd(a, "plugin.setEnabled", { pluginId, enabled: false });
  await assert.rejects(read(a, aGlobal, "table.rows", addr), {
    code: "forbidden",
  });
});
