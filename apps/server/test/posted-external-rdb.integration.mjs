import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { models, workspaces } from "@work-system/db/schema/account";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";

const nextId = async (db) => (await db.$client`select uuidv7() as id`)[0].id;

import { makeRegistry } from "../src/commands.ts";
import { withExternalSchemaRead } from "../src/modules/structured-data/external-rdb.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";

test("EV-04 external post rechecks the declaration and readable database before delivering rows", async (t) => {
  const { host, dir, writer, close } = await openExternalRdbFixture();
  const prior = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    if (prior === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = prior;
    await close();
  });
  const db = host.db,
    secret = randomBytes(32).toString("hex");
  const [ws] = await db
    .insert(workspaces)
    .values({ name: "Posts" })
    .returning();
  const a = await signup(host, "Publisher", ws.id, secret),
    b = await signup(host, "Viewer", ws.id, secret);
  await db.insert(models).values({
    workspaceId: ws.id,
    creatorId: a.id,
    modelId: "qa",
    alias: "QA",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const projectId = randomUUID(),
    channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws.id,
    name: "Posts",
    identifier: "POST",
    repository: "qa/posts",
    repositoryId: "fixture",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: channelId,
    workspaceId: ws.id,
    projectId,
    type: "project",
    name: "posts",
    creatorId: a.id,
  });
  for (const who of [a, b]) {
    await db.insert(projectMembers).values({
      projectId,
      userId: who.id,
      role: who === a ? "owner" : "member",
    });
    await db
      .insert(repositoryGrants)
      .values({ projectId, memberId: who.id, login: who.id, state: "granted" });
    await db.insert(channelMembers).values({ channelId, userId: who.id });
  }
  const registry = makeRegistry();
  const { invoke } = await listenToCommands(t, db, registry, secret);
  const statement = "select count(*) from sales.orders";
  const { rdbId } = await invoke(a, "rdb.connect", {
    name: "warehouse",
    display_name: "Warehouse",
    visibility: "public",
    connection: writer,
    included_schemas: ["sales"],
  });
  const threadId = await nextId(db);
  const body = "```sql total connection=warehouse\n" + statement + "\n```";
  await invoke(a, "thread.create", {
    id: threadId,
    channelId,
    visibility: "public",
    body,
  });
  const run = async (who, extra) =>
    invoke(who, "docQuery.run", {
      query_id: await nextId(db),
      source: { kind: "thread", threadId },
      block: "total",
      sql: statement,
      rdb: "warehouse",
      ...extra,
    });
  let calls = 0,
    hold;
  // Exercise the document side independently with exactly one fixed query.
  // The shared original reader owns general SQL policy and its integration.
  const supplied = registry.readExternalDocument;
  registry.readExternalDocument = async (ctx, input) => {
    calls++;
    assert.equal(input.rdb, rdbId);
    assert.equal(input.sql, statement);
    assert.equal(input.limit, 10000);
    const result = supplied
      ? await supplied(ctx, input)
      : await withExternalSchemaRead(
          ctx,
          { rdb: input.rdb, schema: "sales" },
          async ({ tx }) => {
            const [row] =
              await tx`select count(*)::text as count from sales.orders`;
            return {
              columns: [{ name: "count", type: "bigint" }],
              rows: [[row.count]],
              truncated: false,
            };
          },
        );
    await hold?.();
    return result;
  };
  const initial = (await run(b)).rows;
  assert.equal(initial.length, 1);
  assert.match(initial[0][0], /^\d+$/);
  await assert.rejects(run(b, { sql: "select 2" }), { code: "conflict" });
  assert.equal(calls, 1);
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  hold = () => {
    entered.resolve();
    return resume.promise;
  };
  const pending = run(b);
  await entered.promise;
  await invoke(a, "rdb.disconnect", { rdbId });
  resume.resolve();
  await assert.rejects(pending, {
    code: "rdb_disconnected",
    message: "This database is disconnected.",
  });
  await assert.rejects(run(b), { code: "rdb_disconnected" });
  assert.equal(calls, 2);
  await invoke(a, "rdb.reconnect", { rdbId });
  hold = undefined;
  assert.deepEqual((await run(b)).rows, initial);
  const hidden = "private_warehouse";
  await invoke(a, "rdb.connect", {
    name: hidden,
    display_name: "Private",
    visibility: "private",
    connection: writer,
  });
  await invoke(a, "thread.update", {
    threadId,
    body: body.replace("connection=warehouse", "connection=" + hidden),
  });
  await assert.rejects(run(b, { rdb: hidden }), { code: "not_found" });
  assert.equal(calls, 3);

  // 08 EV-04/EV-05: a thread outside a project reads Original, and its shared
  // queries fail with the project-channel message.
  const lounge = await invoke(a, "channel.create", { name: "lounge" });
  await invoke(b, "channel.join", { channelId: lounge.id });
  const loungeThread = await nextId(db);
  await invoke(a, "thread.create", {
    id: loungeThread,
    channelId: lounge.id,
    visibility: "public",
    body: [
      body,
      "",
      "```sql shared connection=warehouse",
      'select * from {{ "/queries/active" }} as active',
      "```",
    ].join("\n"),
  });
  const inLounge = async (block, sql) =>
    invoke(b, "docQuery.run", {
      query_id: await nextId(db),
      source: { kind: "thread", threadId: loungeThread },
      block,
      sql,
      rdb: "warehouse",
    });
  const lounged = await inLounge("total", statement);
  assert.equal(lounged.branch, "original");
  assert.deepEqual(lounged.rows, initial);
  await assert.rejects(inLounge("shared", "select 1"), {
    code: "invalid_input",
    message: "Shared queries are available in project channels.",
  });
  assert.equal(calls, 4);
});
