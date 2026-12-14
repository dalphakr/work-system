import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbStructureCache as cache } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { signup } from "./directory-session.fixture.mjs";

test("table.list channel count agrees with signed data.query after a viewer loses access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rdb-channel-count-"));
  const host = await openDatabase(dir, undefined, { release: "b".repeat(40) });
  const { db } = host;
  const [{ id: rdb }] = await db
    .insert(workspaces)
    .values({ name: "Counts" })
    .returning();
  const runtime = new QueryRuntime(
    host.userSql,
    rdb,
    "count-fixture",
    new AbortController().signal,
  );
  t.after(async () => {
    await runtime.drainForMaintenance();
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  runtime.activateVerifiedGeneration("count-fixture");
  const registry = makeRegistry(host.userSql.available, runtime);
  const secret = randomBytes(32).toString("hex");
  const a = await signup(host, "Alice", rdb, secret),
    b = await signup(host, "Bob", rdb, secret);
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const call = (who, name, input) =>
    execute(db, registry, name, input, who.state);
  const sqlCount = async (who) => {
    const [{ id }] = await db.$client`select uuidv7() as id`;
    return (
      await call(who, "data.query", {
        query_id: id,
        rdb,
        sql: "select count(*) from work_system.channels",
      })
    ).rows;
  };
  const listCount = async (who) =>
    (await call(who, "table.list", { rdb, schema: "work_system" })).tables.find(
      (row) => row.name === "channels",
    ).estimated_rows;
  async function compare(who, n) {
    assert.deepEqual(await sqlCount(who), [[String(n)]]);
    assert.equal(await listCount(who), n);
  }
  const snapshot = () =>
    db
      .select({ fetchedAt: cache.fetchedAt, fingerprint: cache.fingerprint })
      .from(cache)
      .where(eq(cache.workspaceId, rdb));
  await compare(a, 0);
  const initial = await snapshot();
  assert.equal(initial.length, 1);
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: rdb,
    name: "Private",
    identifier: "COUNTS",
    repository: "org/counts",
    repositoryId: projectId,
    visibility: "private",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values(
    [a, b].map((who) => ({
      projectId,
      userId: who.id,
      role: who === a ? "owner" : "member",
    })),
  );
  async function channel(type, extra = {}, people = []) {
    const id = randomUUID();
    await db.insert(channels).values({
      id,
      workspaceId: rdb,
      name: type,
      creatorId: a.id,
      type,
      ...extra,
    });
    if (people.length)
      await db
        .insert(channelMembers)
        .values(people.map((who) => ({ channelId: id, userId: who.id })));
    return id;
  }
  await channel("workspace", { archived: true });
  await channel("project", { projectId });
  await channel("dm", {}, [a, b]);
  await channel("self", {}, [a]);
  const group = await channel("group_dm", {}, [a, b]);
  const file = await channel("file", { projectId });
  const root = randomUUID();
  await db.insert(threads).values({
    id: root,
    rootId: root,
    path: [],
    channelId: file,
    authorId: a.id,
    isPrivate: true,
    body: "Private",
  });
  await db.insert(threads).values({
    id: randomUUID(),
    rootId: root,
    parentThreadId: root,
    path: [root],
    channelId: file,
    authorId: b.id,
    isPrivate: false,
    body: "Under the private parent",
  });
  await compare(a, 6);
  await compare(b, 4);
  await call(b, "channel.leave", { channelId: group });
  await compare(b, 3);
  await compare(a, 6);
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, b.id),
      ),
    );
  await compare(b, 2);
  await compare(a, 6);
  await db.$client`revoke select on work_system.channels from ws_sql_reader`;
  assert.equal(
    (await call(b, "rdb.get", { rdbId: rdb })).sql_setup_required,
    true,
  );
  await assert.rejects(sqlCount(b), { code: "sql_setup_required" });
  assert.equal(await listCount(b), 2);
  assert.equal(await listCount(a), 6);
  await db.$client`grant select on work_system.channels to ws_sql_reader`;
  await compare(b, 2);
  assert.deepEqual(await snapshot(), initial);
});
