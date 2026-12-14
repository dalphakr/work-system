import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/connection.ts";
import { removeEmptyProjectRoot } from "../src/migrations/project-root.ts";
import { projectMembers, projects } from "../src/schema/projects.ts";

test("project-root helper preserves projects and membership and refuses nonempty paths", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "project root upgrade "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  const db = host.db;
  await db.insert(projects).values({
    id: "p1",
    workspaceId: "w1",
    name: "Original",
    identifier: "PRJ",
    repository: "org/example",
    repositoryId: "repo1",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values({ projectId: "p1", userId: "member1", role: "owner" });

  await db.execute(
    sql`alter table work_system_internal.projects add column root_path text not null default ''`,
  );
  await db.execute(
    sql`update work_system_internal.projects set root_path = 'docs'`,
  );
  await assert.rejects(
    db.transaction(removeEmptyProjectRoot),
    /projects\.root_path/,
  );
  assert.equal(
    (
      await db.execute(
        sql`select root_path from work_system_internal.projects where id='p1'`,
      )
    )[0].root_path,
    "docs",
  );

  await db.execute(
    sql`update work_system_internal.projects set root_path = ''`,
  );
  await db.transaction(removeEmptyProjectRoot);
  assert.equal(
    (
      await db.execute(
        sql`select 1 from information_schema.columns where table_schema='work_system_internal' and table_name='projects' and column_name='root_path'`,
      )
    ).length,
    0,
  );
  assert.deepEqual(
    await db
      .select({ id: projects.id, repository: projects.repository })
      .from(projects),
    [{ id: "p1", repository: "org/example" }],
  );
  assert.deepEqual(
    await db
      .select({
        userId: projectMembers.userId,
        projectId: projectMembers.projectId,
      })
      .from(projectMembers),
    [{ userId: "member1", projectId: "p1" }],
  );
});
