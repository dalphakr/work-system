import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import { withCheckedOrdinaryDdlRead } from "@work-system/db/ordinary-ddl-read";
import { workspaces } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";
import { bindMemberViewer } from "../../../packages/db/src/user-sql.ts";
import { context } from "../src/context.ts";
import { readProjectDirectory } from "../src/member-directory.ts";
import { principal } from "../src/modules/account/auth.ts";
import { requests } from "../src/modules/account/request.ts";
import { register } from "../src/modules/projects/index.ts";
import { Registry } from "../src/registry.ts";
import { signup } from "./directory-session.fixture.mjs";

test("DB-05 project views follow project browse/get, membership and archive transitions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "project-views-"));
  const old = join(dir, "previous");
  await mkdir(old);
  const migrations = fileURLToPath(
    new URL("../../../packages/db/migrations", import.meta.url),
  );
  await cp(migrations, old, {
    recursive: true,
    filter: (path) =>
      !path.endsWith(".sql") ||
      basename(path) < "20261202T0800_project_views.sql",
  });
  const data = join(dir, "db");
  let host = await openDatabase(data, undefined, { migrationsDir: old });
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  const a = randomUUID(),
    b = randomUUID();
  await host.db.insert(workspaces).values([
    { id: a, name: "A" },
    { id: b, name: "B", singleton: false },
  ]);
  const secret = randomBytes(32).toString("hex");
  const owner = await signup(host, "Owner", a, secret),
    reader = await signup(host, "Reader", a, secret),
    other = await signup(host, "Other", b, secret);
  async function project(
    workspaceId,
    identifier,
    visibility,
    memberId,
    archived = false,
  ) {
    const id = randomUUID();
    await host.db.insert(projects).values({
      id,
      workspaceId,
      name: identifier,
      identifier,
      visibility,
      archived,
      repository: "org/" + identifier,
      repositoryId: id,
      defaultBranch: "main",
    });
    await host.db
      .insert(projectMembers)
      .values({ projectId: id, userId: memberId, role: "owner" });
    return id;
  }
  const legacy = await project(a, "LEG", "public", owner.id, true);
  await host.close();
  host = await openDatabase(data, undefined, { release: "a".repeat(40) });
  const pub = await project(a, "PUB", "public", owner.id),
    priv = await project(a, "PRV", "private", owner.id),
    foreign = await project(b, "EXT", "public", other.id);
  const registry = new Registry();
  register(registry);
  function as(who, work) {
    return host.db.transaction(async (db) => {
      const { actor, sessionId } = await principal(db, who.state);
      return requests.run({ ...who.state, sessionId }, () =>
        work(context(db, actor), sessionId),
      );
    });
  }
  function command(ctx, name, input) {
    return registry.commands.get("projects." + name).run(input, ctx);
  }
  async function compare(who, expected) {
    return as(who, async (ctx) => {
      const view = await readProjectDirectory(host.userSql, ctx, "member");
      const visible = [
        ...(await command(ctx, "browse", { archived: false })).projects,
        ...(await command(ctx, "browse", { archived: true })).projects,
      ];
      assert.deepEqual(
        view.projects.map((p) => p.id),
        expected.toSorted(),
      );
      assert.deepEqual(visible.map((p) => p.id).sort(), expected.toSorted());
      const joined = await command(ctx, "list", {});
      assert.deepEqual(
        joined.projects.map((p) => p.id).sort(),
        visible
          .filter(
            (p) =>
              !p.archived &&
              view.members.some(
                (m) => m.project_id === p.id && m.member_id === who.id,
              ),
          )
          .map((p) => p.id)
          .sort(),
      );
      for (const p of visible) {
        const detail = await command(ctx, "get", { projectId: p.id });
        const row = view.projects.find((r) => r.id === p.id);
        assert.deepEqual(Object.keys(row), [
          "id",
          "identifier",
          "name",
          "visibility",
          "repository",
          "created_at",
          "archived_at",
        ]);
        for (const key of ["identifier", "name", "visibility", "repository"])
          assert.equal(row[key], detail[key]);
        const roster = view.members.filter((m) => m.project_id === p.id);
        assert.deepEqual(
          roster.map((m) => [m.member_id, m.role]),
          detail.members
            .map((m) => [m.userId, m.role])
            .sort(([x], [y]) => (x < y ? -1 : 1)),
        );
        for (const m of roster) {
          assert.deepEqual(Object.keys(m), [
            "project_id",
            "member_id",
            "role",
            "joined_at",
          ]);
          assert.ok(m.joined_at instanceof Date);
        }
      }
      assert.ok(view.members.every((m) => expected.includes(m.project_id)));
      for (const id of [pub, priv, legacy, foreign].filter(
        (id) => !expected.includes(id),
      ))
        await assert.rejects(command(ctx, "get", { projectId: id }), {
          code: "not_found",
        });
      return view.projects;
    });
  }
  // Inspect and consume a fixed three-view join under the installed DDL guard.
  const joinInput = `select p.id as project,m.id as member from work_system.projects p
    join work_system.project_members pm on pm.project_id=p.id
    join work_system.members m on m.id=pm.member_id order by p.id,m.id`;
  const joinedRows = (who, source) =>
    as(who, (ctx, sessionId) =>
      host.userSql.withProductViewer(
        { db: ctx.db, actor: ctx.actor, sessionId },
        source,
        (conn) =>
          withCheckedOrdinaryDdlRead(conn, joinInput, (same, input) => {
            assert.equal(same, conn);
            assert.equal(input, joinInput);
            return same.unsafe(input);
          }),
        {
          signal: new AbortController().signal,
        },
      ),
    );
  const pairs = (rows) => Array.from(rows, (r) => [r.project, r.member]);
  assert.deepEqual(
    pairs(await joinedRows(owner, "member")),
    [pub, priv, legacy].sort().map((id) => [id, owner.id]),
  );
  assert.deepEqual(pairs(await joinedRows(reader, "member")), [
    [pub, owner.id],
  ]);
  assert.deepEqual(pairs(await joinedRows(other, "member")), [
    [foreign, other.id],
  ]);
  assert.deepEqual(pairs(await joinedRows(owner, "plugin")), []);
  await as(owner, async (ctx, sessionId) => {
    const viewer = { db: ctx.db, actor: ctx.actor, sessionId };
    await host.userSql.withProductViewer(viewer, "plugin", async (conn) => {
      const [r] =
        await conn`select (select count(*) from work_system.members)::int as members,
        (select count(*) from work_system.projects)::int as projects,
        (select count(*) from work_system.project_members)::int as roster`;
      assert.deepEqual({ ...r }, { members: 0, projects: 0, roster: 0 });
    });
    const release = Promise.withResolvers();
    const waiting = [Promise.withResolvers(), Promise.withResolvers()];
    const leases = waiting.map((started) =>
      host.userSql.run("read", async () => {
        started.resolve();
        await release.promise;
      }),
    );
    let calls = 0;
    try {
      await Promise.all(waiting.map((r) => r.promise));
      const controller = new AbortController();
      const attempt = host.userSql.withProductViewer(
        viewer,
        "member",
        async () => {
          calls++;
        },
        { signal: controller.signal },
      );
      controller.abort();
      await assert.rejects(attempt, { name: "AbortError" });
    } finally {
      release.resolve();
      await Promise.all(leases);
    }
    assert.equal(calls, 0);
  });
  // Observe the actual waiter, cancel, and require it to drain while the
  // independent blocker still holds its lock. Never race with a wall-clock sleep.
  for (const table of [
    "work_system_internal.sql_viewer_key",
    "work_system_internal.project_lifecycle",
  ]) {
    await host.db.$client.begin(async (admin) => {
      const controller = new AbortController();
      await admin.unsafe(`lock table ${table} in access exclusive mode`);
      let consumed = false;
      const attempt = as(owner, (ctx, sessionId) =>
        host.userSql.withProductViewer(
          { db: ctx.db, actor: ctx.actor, sessionId },
          "member",
          (conn) =>
            withCheckedOrdinaryDdlRead(conn, joinInput, async () => {
              consumed = true;
            }),
          { signal: controller.signal },
        ),
      );
      const cancelled = assert.rejects(attempt, { name: "AbortError" });
      cancelled.catch(() => {});
      async function waiting() {
        const [row] =
          await admin`select exists(select from pg_locks where relation=${table}::regclass and not granted) as blocked`;
        return row.blocked;
      }
      try {
        const until = performance.now() + 4000;
        while (!(await waiting()) && performance.now() < until) await delay(10);
        assert.equal(await waiting(), true, table);
      } finally {
        controller.abort();
        await cancelled;
      }
      assert.equal(await waiting(), false);
      assert.equal(consumed, false);
    });
  }
  assert.deepEqual(pairs(await joinedRows(reader, "member")), [
    [pub, owner.id],
  ]);
  const initial = await compare(owner, [pub, priv, legacy]);
  assert.equal(initial.find((p) => p.id === legacy).created_at, null);
  assert.equal(initial.find((p) => p.id === legacy).archived_at, null);
  assert.ok(initial.find((p) => p.id === pub).created_at instanceof Date);
  await compare(reader, [pub]);
  await compare(other, [foreign]);
  await host.db
    .insert(projectMembers)
    .values({ projectId: priv, userId: reader.id, role: "member" });
  await compare(reader, [pub, priv]);
  await host.db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, priv),
        eq(projectMembers.userId, reader.id),
      ),
    );
  await compare(reader, [pub]);
  const archive = (archived) =>
    as(owner, (ctx) => command(ctx, "archive", { projectId: pub, archived }));
  await archive(true);
  await compare(reader, []);
  const stamp = async () =>
    (await compare(owner, [pub, priv, legacy])).find((p) => p.id === pub);
  const first = await stamp();
  assert.ok(first.archived_at instanceof Date);
  await archive(true);
  assert.deepEqual((await stamp()).archived_at, first.archived_at);
  await archive(false);
  assert.equal((await stamp()).archived_at, null);
  await compare(reader, [pub]);
  await archive(true);
  const last = await stamp();
  assert.ok(last.archived_at > first.archived_at);
  assert.deepEqual(last.created_at, first.created_at);
  const blank = await as(owner, (ctx) =>
    readProjectDirectory(host.userSql, ctx, "plugin"),
  );
  assert.deepEqual([...blank.projects, ...blank.members], []);
  await as(owner, (ctx, sessionId) =>
    host.userSql.run("read", async (conn) => {
      await bindMemberViewer(conn, { db: ctx.db, actor: ctx.actor, sessionId });
      await conn`select set_config('work_system.project_viewer', current_setting('work_system.viewer'), true)`;
      const [row] =
        await conn`select (select count(*) from work_system.members)::int as directory,
      (select count(*) from work_system.projects)::int as projects,
      (select count(*) from work_system.project_members)::int as roster`;
      assert.deepEqual({ ...row }, { directory: 2, projects: 0, roster: 0 });
    }),
  );

  const catalog = await host.db
    .$client`select c.relname, array_agg(format_type(a.atttypid,a.atttypmod) order by a.attnum) as types,
     c.reloptions, has_table_privilege('ws_sql_writer',c.oid,'UPDATE,INSERT,DELETE') as writable
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     where n.nspname='work_system' and c.relname in ('projects','project_members')
     group by c.oid order by c.relname`;
  assert.deepEqual(
    catalog.map((r) => r.types),
    [
      ["text", "text", "text", "timestamp with time zone"],
      [
        "text",
        "text",
        "text",
        "text",
        "text",
        "timestamp with time zone",
        "timestamp with time zone",
      ],
    ],
  );
  for (const r of catalog) {
    assert.equal(r.writable, false);
    assert.deepEqual(r.reloptions, ["security_barrier=true"]);
  }
  await host.db
    .$client`revoke select on work_system.project_members from ws_sql_reader`;
  assert.equal(await host.userSql.available(), false);
  await host.db
    .$client`grant select on work_system.project_members to ws_sql_reader`;
  assert.equal(await host.userSql.available(), true);
});
