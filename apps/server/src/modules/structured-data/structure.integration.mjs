import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { principal } from "../account/auth.ts";

test("a cold catalog works without SQL roles and expires after five minutes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "original-structure-"));
  const host = await openDatabase(dir);
  t.after(async () => {
    try {
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const { db } = host;
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Initial" })
    .returning();
  const memberId = randomUUID();
  await db
    .insert(user)
    .values({ id: memberId, name: "Owner", email: "catalog@example.test" });
  const actor = { memberId, workspaceId: workspace.id, role: "owner" };
  await db
    .insert(members)
    .values({ id: memberId, workspaceId: workspace.id, role: "owner" });
  const registry = makeRegistry(host.userSql.available);
  const cmd = (name, input) =>
    db.transaction((tx) =>
      registry.commands.get(name).run(input, context(tx, actor)),
    );
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await db.$client`revoke select on work_system.projects from ws_sql_reader`;
  assert.equal(
    (await cmd("rdb.get", { rdbId: workspace.id })).sql_setup_required,
    true,
  );
  const list = () => cmd("schema.list", { rdb: "workspace" });
  const initial = await list();
  assert.ok(
    initial.schemas.some((s) => s.name === "work_system" && s.table_count >= 3),
  );
  const product = await cmd("table.list", {
    rdb: "workspace",
    schema: "work_system",
  });
  assert.equal(
    product.tables.find((row) => row.name === "members").estimated_rows,
    1,
  );
  await db.$client`create schema after_snapshot`;
  await db.$client`create table after_snapshot.items(id int)`;
  await db.$client`create table after_snapshot.empty_partitioned(id int) partition by range(id)`;
  now += 299999;
  assert.deepEqual(await list(), initial);
  now += 1;
  assert.ok(
    (await list()).schemas.some(
      (s) => s.name === "after_snapshot" && s.table_count === 2,
    ),
  );
  const rows = (
    await cmd("table.list", { rdb: "workspace", schema: "after_snapshot" })
  ).tables;
  assert.deepEqual(
    rows.map((r) => [r.kind, r.estimated_rows]),
    [
      ["table", null],
      ["table", null],
    ],
  );
  t.mock.restoreAll();
  await db.$client`grant select on work_system.projects to ws_sql_reader`;
  await t.test(
    "member-scoped counts match the three signed product views across a revocation",
    async () => {
      const secret = randomBytes(32).toString("hex");
      const a = await signup(host, "catalog-a", workspace.id, secret);
      const b = await signup(host, "catalog-b", workspace.id, secret);
      const projectId = randomUUID();
      await db.insert(projects).values({
        id: projectId,
        workspaceId: workspace.id,
        name: "Private",
        visibility: "private",
        identifier: "PRIVATE",
        repository: "catalog/private",
        repositoryId: projectId,
        defaultBranch: "main",
      });
      await db.insert(projectMembers).values(
        [a, b].map((person) => ({
          projectId,
          userId: person.id,
          role: person === a ? "owner" : "member",
        })),
      );
      async function compare(person) {
        return db.transaction(async (tx) => {
          const { actor, sessionId } = await principal(tx, person.state);
          const [signed] = await host.userSql.withProductViewer(
            { db: tx, actor, sessionId },
            "member",
            (conn) => conn`
          select (select count(*)::int from work_system.members) as members,
                 (select count(*)::int from work_system.projects) as projects,
                 (select count(*)::int from work_system.project_members) as project_members`,
          );
          const { tables } = await registry.commands
            .get("table.list")
            .run(
              { rdb: "workspace", schema: "work_system" },
              context(tx, actor),
            );
          for (const [name, n] of Object.entries(signed))
            assert.equal(
              tables.find((row) => row.name === name).estimated_rows,
              n,
              name,
            );
          return signed;
        });
      }
      assert.deepEqual(await compare(a), await compare(b));
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, b.id),
          ),
        );
      assert.deepEqual(await compare(b), {
        members: 3,
        projects: 0,
        project_members: 0,
      });
      assert.deepEqual(await compare(a), {
        members: 3,
        projects: 1,
        project_members: 1,
      });
    },
  );
});
