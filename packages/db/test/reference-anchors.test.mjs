import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import { openDatabase } from "../src/connection.ts";
import { members, user, workspaces } from "../src/schema/account.ts";
import { projectIssues, projects } from "../src/schema/projects.ts";

const kinds = ["members", "projects", "channels", "threads", "issues"];
const ws = randomUUID();
async function seed(db, id) {
  await db.insert(user).values({ id, name: id, email: id + "@example.test" });
  await db.insert(members).values({ id, workspaceId: ws, role: "member" });
  await db.insert(projects).values({
    id,
    workspaceId: ws,
    name: id,
    identifier: id,
    repository: "org/" + id,
    repositoryId: id,
    defaultBranch: "main",
    visibility: "private",
  });
  // This fixture seeds both the pre-anchor schema and the current schema.
  await db.execute(sql`
    insert into work_system_internal.channels
      (id, workspace_id, type, creator_id, name, project_id)
    values (${id}, ${ws}, 'project', ${id}, ${id}, ${id})
  `);
  await db.execute(sql`
    insert into work_system_internal.threads
      (id, channel_id, root_id, author_id, path, body, is_private)
    values (${id}, ${id}, ${id}, ${id}, '{}', '', true)
  `);
  await db
    .insert(projectIssues)
    .values({ threadId: id, projectId: id, number: 1, title: id });
}

test("DB-06 backfills existing IDs and recovers committed anchor removals after restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "db-06 "));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const old = join(dir, "old");
  await mkdir(old);
  for (const name of [
    "0000_baseline.sql",
    "20261202T0345_internal_product_schema.sql",
  ])
    await cp(
      new URL("../migrations/" + name, import.meta.url),
      join(old, name),
    );
  host = await openDatabase(dir, undefined, { migrationsDir: old });
  await host.db.insert(workspaces).values({ id: ws, name: "anchor test" });
  await seed(host.db, "before");
  await host.close();
  host = await openDatabase(dir);
  const anchorIds = async (db, table) =>
    Array.from(
      await db.execute(
        sql`SELECT id FROM work_system_ref.${sql.identifier(table)} ORDER BY id`,
      ),
      (row) => row.id,
    );
  for (const kind of kinds)
    assert.deepEqual(await anchorIds(host.db, kind), ["before"]);
  await assert.rejects(
    host.db.transaction(async (tx) => {
      await seed(tx, "abort");
      for (const kind of kinds)
        assert.deepEqual(await anchorIds(tx, kind), ["abort", "before"]);
      throw new Error("cancel");
    }),
    /cancel/,
  );
  await host.db.transaction((tx) => seed(tx, "after"));
  for (const kind of kinds)
    assert.deepEqual(await anchorIds(host.db, kind), ["after", "before"]);

  const run = (s) => host.db.execute(sql.raw(s));
  for (const kind of kinds)
    await assert.rejects(
      host.userSql.run(
        "read",
        (conn) => conn`SELECT id FROM work_system_ref.${conn(kind)}`,
      ),
      (error) => error.code === "42501",
    );
  for (const role of ["ws_sql_reader", "ws_sql_sandbox"]) {
    const [rights] = await host.db.execute(sql`
      SELECT has_schema_privilege(${role}, 'work_system_ref', 'USAGE') AS browse,
        has_schema_privilege(${role}, 'work_system_ref', 'CREATE') AS create_schema,
        has_function_privilege(${role}, 'work_system_internal.cleanup_next_reference_anchor()', 'EXECUTE') AS cleanup
    `);
    assert.deepEqual(rights, {
      browse: false,
      create_schema: false,
      cleanup: false,
    });
  }
  const [writerRights] = await host.db.execute(sql`
    SELECT has_schema_privilege('ws_sql_writer', 'work_system_ref', 'USAGE') AS usage,
      has_schema_privilege('ws_sql_writer', 'work_system_ref', 'CREATE') AS create_schema,
      has_function_privilege('ws_sql_writer', 'work_system_internal.cleanup_next_reference_anchor()', 'EXECUTE') AS cleanup
  `);
  assert.deepEqual(writerRights, {
    usage: true,
    create_schema: false,
    cleanup: false,
  });
  for (const kind of kinds) {
    const [tableRights] = await host.db.execute(sql`
      SELECT has_column_privilege('ws_sql_writer', ${"work_system_ref." + kind}, 'id', 'REFERENCES') AS ref_id,
        has_table_privilege('ws_sql_writer', ${"work_system_ref." + kind}, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AS read_write
    `);
    assert.deepEqual(tableRights, { ref_id: true, read_write: false });
  }
  await run("CREATE ROLE anchor_worker");
  await run(
    "GRANT USAGE ON SCHEMA work_system_internal,work_system_ref TO anchor_worker",
  );
  await run(
    "GRANT EXECUTE ON FUNCTION work_system_internal.cleanup_next_reference_anchor() TO anchor_worker",
  );
  await run(
    "GRANT SELECT, DELETE, UPDATE(retry_at) ON work_system_internal.reference_anchor_removals TO anchor_worker",
  );
  for (const kind of kinds)
    await host.db.execute(
      sql`GRANT SELECT(id),DELETE ON work_system_ref.${sql.identifier(kind)} TO anchor_worker`,
    );
  const clean = () =>
    host.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE anchor_worker`);
      const [row] = await tx.execute(
        sql`SELECT work_system_internal.cleanup_next_reference_anchor() AS result`,
      );
      return row.result;
    });
  const jobs = async () =>
    Array.from(
      await run(
        "SELECT kind,id FROM work_system_internal.reference_anchor_removals ORDER BY kind,id",
      ),
    );
  await run(
    "CREATE TABLE public.assigned (id text REFERENCES work_system_ref.issues(id) ON DELETE SET NULL)",
  );
  await run(
    "CREATE TABLE public.tasks (id text PRIMARY KEY REFERENCES work_system_ref.issues(id) ON DELETE CASCADE)",
  );
  await run(
    "CREATE TABLE public.approvals (task text REFERENCES public.tasks(id) ON DELETE RESTRICT)",
  );
  await run("INSERT INTO public.assigned VALUES ('before')");
  await run("INSERT INTO public.tasks VALUES ('before')");
  await run("INSERT INTO public.approvals VALUES ('before')");
  await run(
    "UPDATE work_system_internal.threads SET deleted_at=now() WHERE id='before'",
  );
  assert.deepEqual(await jobs(), [{ kind: "threads", id: "before" }]);
  assert.equal(await clean(), "done");
  assert.deepEqual(await anchorIds(host.db, "threads"), ["after"]);
  assert.deepEqual(await anchorIds(host.db, "issues"), ["after", "before"]);
  await assert.rejects(
    host.db.transaction(async (tx) => {
      await tx.execute(
        sql`DELETE FROM work_system_internal.project_issues WHERE thread_id='before'`,
      );
      assert.equal(
        (
          await tx.execute(
            sql`SELECT id FROM work_system_internal.reference_anchor_removals`,
          )
        ).length,
        1,
      );
      assert.equal(await clean(), "empty");
      throw new Error("cancel");
    }),
    /cancel/,
  );
  assert.deepEqual(await jobs(), []);
  await run(
    "DELETE FROM work_system_internal.project_issues WHERE thread_id='before'",
  );
  assert.equal(await clean(), "retry");
  assert.equal(
    (
      await run(
        "SELECT 1 FROM work_system_internal.project_issues WHERE thread_id='before'",
      )
    ).length,
    0,
  );
  assert.deepEqual(await jobs(), [{ kind: "issues", id: "before" }]);
  assert.equal((await run("SELECT id FROM public.assigned"))[0].id, "before");
  await host.close();
  host = await openDatabase(dir);
  await run("DELETE FROM public.approvals");
  await run(
    "UPDATE work_system_internal.reference_anchor_removals SET retry_at=now()",
  );
  await assert.rejects(
    host.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE anchor_worker`);
      const [row] = await tx.execute(
        sql`SELECT work_system_internal.cleanup_next_reference_anchor() AS result`,
      );
      assert.equal(row.result, "done");
      throw new Error("interrupted before commit");
    }),
    /interrupted before commit/,
  );
  assert.deepEqual(await jobs(), [{ kind: "issues", id: "before" }]);
  assert.equal((await run("SELECT id FROM public.assigned"))[0].id, "before");
  assert.equal((await run("SELECT id FROM public.tasks")).length, 1);
  assert.deepEqual((await Promise.all([clean(), clean()])).sort(), [
    "done",
    "empty",
  ]);
  assert.equal((await run("SELECT id FROM public.assigned"))[0].id, null);
  assert.equal((await run("SELECT id FROM public.tasks")).length, 0);
  assert.deepEqual(await anchorIds(host.db, "issues"), ["after"]);
  assert.deepEqual(await anchorIds(host.db, "threads"), ["after"]);
  for (const table of ["threads", "channels", "projects", "ws_member"])
    await host.db.execute(
      sql`DELETE FROM work_system_internal.${sql.identifier(table)} WHERE id='before'`,
    );
  for (let i = 0; i < 4; i++) assert.equal(await clean(), "done");
  for (const kind of kinds)
    assert.deepEqual(await anchorIds(host.db, kind), ["after"]);
  assert.equal(await clean(), "empty");
});
