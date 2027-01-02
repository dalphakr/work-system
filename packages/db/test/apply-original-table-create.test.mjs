import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  applyOriginalTableCreate,
  OriginalInsertError,
} from "../src/apply-original-table-create.ts";
import { openDatabase } from "../src/connection.ts";
import {
  OrdinaryDdlGuardError,
  withCheckedOrdinaryDdlRead,
} from "../src/ordinary-ddl-read.ts";
import { members, user, workspaces } from "../src/schema/account.ts";
import { builtinRdbMembers } from "../src/schema/builtin-rdb.ts";
import { channels } from "../src/schema/conversations.ts";
import { projectIssues, projects } from "../src/schema/projects.ts";
import {
  checkApprovedTableCreates,
  previewTableCreate,
} from "../src/table-create-preview.ts";
import { openWriteOverlay } from "../src/write-overlay.ts";

const repoMigrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);
const anchorPrivilegesId = "20261202T1315_anchor_reference_privileges";
const anchorKinds = ["members", "projects", "channels", "threads", "issues"];

async function seedEntities(db, workspaceId, id, role = "member") {
  await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
  await db.insert(members).values({ id, workspaceId, role });
  await db.insert(projects).values({
    id,
    workspaceId,
    name: id,
    identifier: id,
    repository: `org/${id}`,
    repositoryId: id,
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(channels).values({
    id,
    workspaceId,
    type: "project",
    creatorId: id,
    name: id,
    projectId: id,
  });
  // Raw columns: the pre-1315 copy below lacks later thread columns.
  await db.$client`
    insert into work_system_internal.threads
      (id, channel_id, root_id, author_id, path, body, is_private)
    values (${id}, ${id}, ${id}, ${id}, '{}', '', true)
  `;
  await db
    .insert(projectIssues)
    .values({ threadId: id, projectId: id, number: 1, title: id });
}

test("1315 migrates a pre-1315 installation with minimal anchor privileges while preserving original data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-create-1315-"));
  const olderMigrations = join(dir, "pre-1315");
  let host;
  t.after(async () => {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  await cp(repoMigrationsDir, olderMigrations, { recursive: true });
  await rm(join(olderMigrations, `${anchorPrivilegesId}.sql`));
  await rm(join(olderMigrations, "20261202T1330_agent_mention_replies.sql"));
  await rm(join(olderMigrations, "20270103T0110_cloud_agent_follow_ups.sql"));
  // The private Cloud delivery binding also references the missing 1330 table.
  await rm(join(olderMigrations, "20261228T0640_agent_context_access.sql"));
  await rm(join(olderMigrations, "20261202T1345_metric_views.sql"));
  await rm(
    join(olderMigrations, "20261202T1745_cloud_agent_conversations.sql"),
  );
  // Both build on agent_mention_replies from 1330.
  await rm(join(olderMigrations, "20261202T1815_cloud_agent_requests.sql"));
  await rm(
    join(olderMigrations, "20261202T1915_cloud_agent_request_kinds.sql"),
  );
  await rm(
    join(olderMigrations, "20261206T1815_cloud_agent_invite_request.sql"),
  );
  await rm(
    join(
      olderMigrations,
      "20261206T1830_cloud_agent_project_delete_request.sql",
    ),
  );
  await rm(join(olderMigrations, "20261207T1845_cloud_agent_events.sql"));

  host = await openDatabase(dir, undefined, {
    migrationsDir: olderMigrations,
    release: "a".repeat(40),
  });
  const workspaceId = randomUUID();
  const memberId = "migrated-member";
  await host.db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Pre-1315 workspace" });
  await seedEntities(host.db, workspaceId, memberId);
  await host.db.insert(builtinRdbMembers).values({ memberId });
  await host.db.$client.begin(async (tx) => {
    await tx`create table work_system_internal.test_approval (id text primary key, version int not null, applied boolean not null default false)`;
    await tx`insert into work_system_internal.test_approval values ('pr-before', 1, false)`;
    await tx`set local role ws_sql_writer`;
    await tx`create table public.existing_items (id bigint primary key, label text not null)`;
    await tx`insert into public.existing_items values (1, 'preserved')`;
  });

  // Simulate a pre-1315 installation where user-sql-roles.sql predated anchor grants.
  await host.db.$client`
    revoke references (id) on work_system_ref.members, work_system_ref.projects,
      work_system_ref.channels, work_system_ref.threads, work_system_ref.issues from ws_sql_writer
  `;
  await host.db
    .$client`revoke usage on schema work_system_ref from ws_sql_writer`;

  // Before 1315: ws_sql_writer lacks USAGE/REFERENCES on work_system_ref.
  const [preRights] = await host.db.$client`
    select has_schema_privilege('ws_sql_writer', 'work_system_ref', 'USAGE') as usage,
      has_column_privilege('ws_sql_writer', 'work_system_ref.members', 'id', 'REFERENCES') as ref_id
  `;
  assert.deepEqual(preRights, { usage: false, ref_id: false });
  assert.equal(await host.userSql.available(), false);
  await assert.rejects(
    host.db.$client.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`create table public.pre_1315_fk (id text references work_system_ref.members(id) on delete set null)`;
    }),
    (err) => err.code === "42501",
  );
  await assert.rejects(
    host.db.transaction((tx) =>
      applyOriginalTableCreate(
        tx,
        { workspaceId, rdbId: workspaceId, memberId },
        {
          schema: "public",
          definition: {
            name: "blocked_pre_1315",
            description: "",
            columns: [
              {
                name: "id",
                type: "bigint",
                defaultValue: "",
                nullable: false,
                primaryKey: true,
                unique: false,
              },
            ],
          },
        },
      ),
    ),
    (err) =>
      err instanceof OriginalInsertError && err.code === "sql_setup_required",
  );

  // Upgrade to current checkout (runs 20261202T1315_anchor_reference_privileges.sql).
  await host.close();
  host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const pg = host.db.$client;

  const [mig] =
    await pg`select id, compat from work_system_internal.ws_migrations where id=${anchorPrivilegesId}`;
  assert.deepEqual(mig, { id: anchorPrivilegesId, compat: "additive" });
  const [binding] = await pg`
    select exists (
      select from pg_constraint
      where conrelid = 'work_system_internal.ws_context_binding'::regclass
        and confrelid = 'work_system_internal.agent_mention_replies'::regclass
        and contype = 'f' and convalidated
    ) as mention_fk
  `;
  assert.equal(binding.mention_fk, true);
  assert.equal(await host.userSql.available(), true);

  // Existing original data and approval version are preserved intact.
  assert.deepEqual(
    Array.from(
      await pg`select id::text as id, label from public.existing_items`,
    ),
    [{ id: "1", label: "preserved" }],
  );
  assert.deepEqual(
    Array.from(
      await pg`select id, version, applied from work_system_internal.test_approval`,
    ),
    [{ id: "pr-before", version: 1, applied: false }],
  );

  // Privilege boundary: only USAGE + REFERENCES(id) for ws_sql_writer; none for reader/sandbox.
  const [postWriter] = await pg`
    select has_schema_privilege('ws_sql_writer', 'work_system_ref', 'USAGE') as usage,
      has_schema_privilege('ws_sql_writer', 'work_system_ref', 'CREATE') as create_schema
  `;
  assert.deepEqual(postWriter, { usage: true, create_schema: false });
  for (const kind of anchorKinds) {
    const [privs] = await pg`
      select has_column_privilege('ws_sql_writer', ${`work_system_ref.${kind}`}, 'id', 'REFERENCES') as ref_id,
        has_table_privilege('ws_sql_writer', ${`work_system_ref.${kind}`}, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') as rw,
        has_schema_privilege('ws_sql_reader', 'work_system_ref', 'USAGE,CREATE') as reader_schema,
        has_schema_privilege('ws_sql_sandbox', 'work_system_ref', 'USAGE,CREATE') as sandbox_schema,
        has_table_privilege('ws_sql_reader', ${`work_system_ref.${kind}`}, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') as reader_tbl,
        has_table_privilege('ws_sql_sandbox', ${`work_system_ref.${kind}`}, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') as sandbox_tbl
    `;
    assert.deepEqual(privs, {
      ref_id: true,
      rw: false,
      reader_schema: false,
      sandbox_schema: false,
      reader_tbl: false,
      sandbox_tbl: false,
    });
    // Live permission enforcement: ws_sql_writer cannot read or write anchor rows.
    for (const stmt of [
      `select id from work_system_ref.${kind}`,
      `insert into work_system_ref.${kind} values ('x')`,
      `update work_system_ref.${kind} set id = id`,
      `delete from work_system_ref.${kind}`,
    ]) {
      await assert.rejects(
        pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx.unsafe(stmt);
        }),
        (err) => err.code === "42501",
      );
    }
    await assert.rejects(
      host.userSql.run("read", (conn) =>
        conn.unsafe(`select id from work_system_ref.${kind}`),
      ),
      (err) => err.code === "42501",
    );
  }
});

test("DE-06 approved table creation reuses #1668 preview, 5 anchor FKs, chained tables, and atomic rollback", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-create-apply-"));
  const overlayDir = await mkdtemp(join(dir, "overlay-"));
  let host, overlay;
  t.after(async () => {
    await overlay?.close();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir, undefined, {
    release: "c".repeat(40),
    referenceCleanup: true,
  });
  overlay = await openWriteOverlay(overlayDir);
  const { db, userSql } = host;
  const pg = db.$client;

  const workspaceId = randomUUID();
  const memberId = "approver-member";
  const scope = { workspaceId, rdbId: workspaceId, memberId };
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Apply workspace" });
  await seedEntities(db, workspaceId, memberId);
  await db.insert(builtinRdbMembers).values({ memberId });

  await pg.begin(async (tx) => {
    await tx`create table work_system_internal.test_approval (id text primary key, version int not null, approved int not null, tables jsonb not null, applied boolean not null default false)`;
    await tx`create table work_system_internal.test_history (id text primary key)`;
    await tx`set local role ws_sql_writer`;
    await tx`create type public.deal_stage as enum ('open', 'won')`;
    await tx`create table public.accounts (id bigint primary key, code text unique not null)`;
    await tx`insert into public.accounts values (1, 'acct-1')`;
  });

  const dealsProposal = {
    schema: "public",
    definition: {
      name: "Customer Deals",
      description: "Deals' ledger \\ backslash",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: true,
          primaryKey: true,
          unique: false,
        },
        {
          name: "created_at",
          type: "timestamptz",
          defaultValue: "now()",
          nullable: false,
          primaryKey: false,
          unique: false,
        },
        {
          name: "amount",
          type: "numeric(10, 2)",
          defaultValue: "0.00",
          nullable: false,
          primaryKey: false,
          unique: false,
        },
        {
          name: "title",
          type: "varchar(60)",
          defaultValue: "'it''s ok'",
          nullable: false,
          primaryKey: false,
          unique: true,
        },
        {
          name: "cutoff",
          type: "time",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
        },
        {
          name: "stage",
          type: "deal_stage",
          defaultValue: "'open'",
          nullable: false,
          primaryKey: false,
          unique: false,
        },
        {
          name: "account_id",
          type: "bigint",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "accounts",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
        {
          name: "parent_deal_id",
          type: "bigint",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "Customer Deals",
            column: "id",
            onDelete: "SET NULL",
          },
        },
        {
          name: "member_id",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "SET NULL",
          },
        },
        {
          name: "project_id",
          type: "text",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "projects",
            column: "id",
            onDelete: "CASCADE",
          },
        },
        {
          name: "channel_id",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "channels",
            column: "id",
            onDelete: "SET NULL",
          },
        },
        {
          name: "thread_id",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "threads",
            column: "id",
            onDelete: "SET NULL",
          },
        },
        {
          name: "issue_id",
          type: "text",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "issues",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ],
    },
  };

  // Preview via #1668 previewTableCreate to obtain canonical normalized definitions.
  const previewDeals = await userSql.run("read", (conn) =>
    previewTableCreate(conn, overlay, dealsProposal, []),
  );
  const approvedDeals = { schema: "public", definition: previewDeals.after };
  assert.equal(approvedDeals.definition.columns[0].nullable, false);
  assert.equal(
    approvedDeals.definition.columns[1].type,
    "timestamp with time zone",
  );
  assert.equal(approvedDeals.definition.columns[2].type, "numeric(10,2)");
  assert.equal(
    approvedDeals.definition.columns[3].type,
    "character varying(60)",
  );
  assert.equal(
    approvedDeals.definition.columns[4].type,
    "time without time zone",
  );
  assert.equal(approvedDeals.definition.columns[5].type, "public.deal_stage");

  const notesProposal = {
    schema: "public",
    definition: {
      name: "deal_notes",
      description: "Notes per deal",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: true,
          primaryKey: true,
          unique: false,
        },
        {
          name: "deal_id",
          type: "bigint",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "Customer Deals",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ],
    },
  };
  const previewNotes = await userSql.run("read", (conn) =>
    previewTableCreate(conn, overlay, notesProposal, [approvedDeals]),
  );
  const approvedNotes = { schema: "public", definition: previewNotes.after };

  async function saveApproval(id, tables) {
    await pg`insert into work_system_internal.test_approval(id, version, approved, tables)
      values (${id}, 1, 1, ${JSON.stringify(tables)}::text::jsonb)`;
  }
  async function mergeApproval(id, afterApply) {
    return db.transaction(async (tx) => {
      const [review] = await tx.execute(
        sql`select * from work_system_internal.test_approval where id=${id} for update`,
      );
      assert.equal(review.approved, review.version);
      if (review.applied) return "already-applied";
      for (const table of review.tables) {
        await applyOriginalTableCreate(tx, scope, table);
      }
      if (afterApply) await afterApply(tx);
      await tx.execute(
        sql`insert into work_system_internal.test_history values (${id})`,
      );
      await tx.execute(
        sql`update work_system_internal.test_approval set applied = true where id = ${id}`,
      );
      return "applied";
    });
  }

  // 1. Mid-transaction rollback after first table succeeds.
  await saveApproval("rollback-mid", [approvedDeals]);
  await assert.rejects(
    mergeApproval("rollback-mid", () => {
      throw new Error("boom after create");
    }),
    /boom after create/,
  );
  assert.equal(
    (await pg`select to_regclass('public."Customer Deals"') as r`)[0].r,
    null,
  );
  assert.deepEqual(
    (
      await pg`select applied, version, exists(select from work_system_internal.test_history where id='rollback-mid') as history from work_system_internal.test_approval where id='rollback-mid'`
    )[0],
    { applied: false, version: 1, history: false },
  );

  // 2. Failure on second table in the same transaction rolls back the first table too.
  await saveApproval("rollback-second", [
    approvedDeals,
    {
      schema: "public",
      definition: {
        name: "accounts",
        description: "",
        columns: [
          {
            name: "id",
            type: "bigint",
            defaultValue: "",
            nullable: false,
            primaryKey: true,
            unique: false,
          },
        ],
      },
    },
  ]);
  await assert.rejects(
    mergeApproval("rollback-second"),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );
  assert.equal(
    (await pg`select to_regclass('public."Customer Deals"') as r`)[0].r,
    null,
  );
  assert.deepEqual(
    Array.from(await pg`select id::text as id, code from public.accounts`),
    [{ id: "1", code: "acct-1" }],
  );

  // 3. Full approved transaction creating chained tables (Customer Deals -> deal_notes).
  await saveApproval("apply-deals", [approvedDeals, approvedNotes]);
  assert.equal(await mergeApproval("apply-deals"), "applied");
  assert.equal(await mergeApproval("apply-deals"), "already-applied");

  const [meta] = await pg`
    select c.relowner::regrole::text as owner,
      obj_description(c.oid, 'pg_class') as description,
      (select s.relowner::regrole::text from pg_class s where s.oid = pg_get_serial_sequence('public."Customer Deals"', 'id')::regclass) as seq_owner
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'Customer Deals'
  `;
  assert.deepEqual(meta, {
    owner: "ws_sql_writer",
    description: "Deals' ledger \\ backslash",
    seq_owner: "ws_sql_writer",
  });

  // Verify all 5 anchor FKs point to work_system_ref.*(id) with expected ON DELETE actions.
  const anchorFks = Array.from(
    await pg`
      select a.attname as col, fn.nspname as ref_schema, fc.relname as ref_table,
        fa.attname as ref_col, con.confdeltype as del_type
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum = con.conkey[1]
      join pg_class fc on fc.oid = con.confrelid
      join pg_namespace fn on fn.oid = fc.relnamespace
      join pg_attribute fa on fa.attrelid = fc.oid and fa.attnum = con.confkey[1]
      where con.contype = 'f' and n.nspname = 'public' and c.relname = 'Customer Deals'
        and fn.nspname = 'work_system_ref'
      order by fc.relname
    `,
  );
  assert.deepEqual(anchorFks, [
    {
      col: "channel_id",
      ref_schema: "work_system_ref",
      ref_table: "channels",
      ref_col: "id",
      del_type: "n",
    },
    {
      col: "issue_id",
      ref_schema: "work_system_ref",
      ref_table: "issues",
      ref_col: "id",
      del_type: "c",
    },
    {
      col: "member_id",
      ref_schema: "work_system_ref",
      ref_table: "members",
      ref_col: "id",
      del_type: "n",
    },
    {
      col: "project_id",
      ref_schema: "work_system_ref",
      ref_table: "projects",
      ref_col: "id",
      del_type: "c",
    },
    {
      col: "thread_id",
      ref_schema: "work_system_ref",
      ref_table: "threads",
      ref_col: "id",
      del_type: "n",
    },
  ]);

  // ws_sql_reader immediately has SELECT via default privileges.
  assert.deepEqual(
    Array.from(
      await userSql.run(
        "read",
        (conn) => conn`select count(*)::int as n from public."Customer Deals"`,
      ),
    ),
    [{ n: 0 }],
  );

  // ws_sql_writer can insert valid anchor/user rows and FK rejects unknown anchor IDs.
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    const [inserted] = await tx`
      insert into public."Customer Deals"
        (title, account_id, member_id, project_id, channel_id, thread_id, issue_id)
      values ('Deal 1', 1, ${memberId}, ${memberId}, ${memberId}, ${memberId}, ${memberId})
      returning id::text as id
    `;
    await tx`insert into public.deal_notes (deal_id) values (${inserted.id}::bigint)`;
  });
  await assert.rejects(
    pg.begin(async (tx) => {
      await tx`set local role ws_sql_writer`;
      await tx`
        insert into public."Customer Deals"
          (title, account_id, member_id, project_id, channel_id, thread_id, issue_id)
        values ('Bad Anchor', 1, 'no-such-member', ${memberId}, ${memberId}, ${memberId}, ${memberId})
      `;
    }),
    (err) => err.code === "23503",
  );

  // Reference cleanup cascades / sets NULL on the newly created tables.
  await pg`delete from work_system_internal.project_issues where thread_id = ${memberId}`;
  assert.equal(await host.cleanupNextReferenceAnchor(), "done");
  assert.deepEqual(
    Array.from(
      await userSql.run(
        "read",
        (conn) =>
          conn`select (select count(*)::int from public."Customer Deals") as deals,
          (select count(*)::int from public.deal_notes) as notes`,
      ),
    ),
    [{ deals: 0, notes: 0 }],
  );
  // Existing accounts table and approval record remain preserved.
  assert.deepEqual(
    Array.from(await pg`select id::text as id, code from public.accounts`),
    [{ id: "1", code: "acct-1" }],
  );
  assert.deepEqual(
    (
      await pg`select applied, version, exists(select from work_system_internal.test_history where id='apply-deals') as history from work_system_internal.test_approval where id='apply-deals'`
    )[0],
    { applied: true, version: 1, history: true },
  );
});

test("rejects drifted names/FKs/types, DB-06/DB-14 violations, role/membership failures, and DDL contention", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-create-reject-"));
  const unguardedDir = join(dir, "unguarded");
  let host, unguardedHost, unguardedConn;
  t.after(async () => {
    await unguardedConn?.end({ timeout: 5 });
    await unguardedHost?.close();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir, undefined, { release: "d".repeat(40) });
  const { db, userSql } = host;
  const pg = db.$client;

  const workspaceId = randomUUID();
  const ownerId = "owner-1";
  const memberId = "member-1";
  const scope = { workspaceId, rdbId: workspaceId, memberId };
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Reject workspace" });
  await seedEntities(db, workspaceId, ownerId, "owner");
  await db
    .insert(user)
    .values({ id: memberId, name: "Member", email: "m@example.test" });
  await db
    .insert(members)
    .values({ id: memberId, workspaceId, role: "member" });
  await db.insert(builtinRdbMembers).values({ memberId });

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create type public.ephemeral_kind as enum ('a', 'b')`;
    await tx`create type public.occupied_type as enum ('x')`;
    await tx`create table public.existing_tbl (id bigint primary key)`;
    await tx`create view public.existing_view as select 1 as n`;
    await tx`create table public.parent_rename (id bigint primary key)`;
    await tx`create table public.parent_drop_unique (id bigint primary key, code text constraint uq_code unique)`;
    await tx`create table public.parent_type_change (id bigint primary key)`;
    await tx`create table public.parent_recreated (id bigint primary key)`;
  });
  // Separate owner table to test revoking REFERENCES privilege.
  await pg`create table public.parent_priv (id bigint primary key)`;
  await pg`grant references (id) on public.parent_priv to ws_sql_writer`;

  const apply = (table, customScope = scope) =>
    db.transaction((tx) => applyOriginalTableCreate(tx, customScope, table));
  const idCol = {
    name: "id",
    type: "bigint",
    defaultValue: "",
    nullable: false,
    primaryKey: true,
    unique: false,
  };
  const makeTable = (
    name,
    columns = [idCol],
    schema = "public",
    description = "",
  ) => ({
    schema,
    definition: { name, description, columns },
  });

  // 1. Original name collisions (table, view, type).
  for (const occupied of ["existing_tbl", "existing_view", "occupied_type"]) {
    await assert.rejects(
      apply(makeTable(occupied)),
      (err) => err instanceof OriginalInsertError && err.code === "conflict",
    );
  }

  // 2. Referenced table renamed, unique dropped, type changed, privilege revoked, enum dropped.
  await pg`alter table public.parent_rename rename to parent_renamed`;
  await assert.rejects(
    apply(
      makeTable("child_renamed", [
        idCol,
        {
          name: "pid",
          type: "bigint",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "parent_rename",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  await pg`alter table public.parent_drop_unique drop constraint uq_code`;
  await assert.rejects(
    apply(
      makeTable("child_no_uq", [
        idCol,
        {
          name: "pcode",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "parent_drop_unique",
            column: "code",
            onDelete: "SET NULL",
          },
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  await pg`alter table public.parent_type_change alter column id type text`;
  await assert.rejects(
    apply(
      makeTable("child_bad_type", [
        idCol,
        {
          name: "pid",
          type: "bigint",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "parent_type_change",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  await pg`revoke references (id) on public.parent_priv from ws_sql_writer`;
  await assert.rejects(
    apply(
      makeTable("child_no_ref_priv", [
        idCol,
        {
          name: "pid",
          type: "bigint",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "parent_priv",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  await pg`drop type public.ephemeral_kind`;
  await assert.rejects(
    apply(
      makeTable("child_dropped_enum", [
        idCol,
        {
          name: "kind",
          type: "public.ephemeral_kind",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  // Un-normalized / drifted type or nullability.
  await assert.rejects(
    apply(
      makeTable("unnormalized_type", [
        idCol,
        {
          name: "at",
          type: "timestamptz",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );
  await assert.rejects(
    apply(makeTable("unnormalized_pk", [{ ...idCol, nullable: true }])),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  // 3. DB-06 and DB-14 violations + NUL description.
  await assert.rejects(
    apply(
      makeTable("bad_anchor_action", [
        idCol,
        {
          name: "m",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
      ]),
    ),
    (err) =>
      err instanceof OriginalInsertError &&
      err.code === "conflict" &&
      /SET NULL or CASCADE/.test(err.message),
  );
  await assert.rejects(
    apply(
      makeTable("bad_anchor_notnull", [
        idCol,
        {
          name: "m",
          type: "text",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ]),
    ),
    (err) =>
      err instanceof OriginalInsertError &&
      err.code === "conflict" &&
      /must allow NULL/.test(err.message),
  );
  await assert.rejects(
    apply(
      makeTable("bad_anchor_target", [
        idCol,
        {
          name: "pr",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "pull_requests",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ]),
    ),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );
  await assert.rejects(
    apply(
      makeTable("bypass_ref_schema", [
        idCol,
        {
          name: "m",
          type: "text",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system_ref",
            table: "members",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
      ]),
    ),
    (err) =>
      err instanceof OriginalInsertError &&
      err.code === "conflict" &&
      /reserved/.test(err.message),
  );
  for (const reserved of [
    "work_system",
    "work_system_ref",
    "work_system_internal",
    "pg_temp",
  ]) {
    await assert.rejects(
      apply(makeTable("blocked_ns", [idCol], reserved)),
      (err) => err instanceof OriginalInsertError && err.code === "conflict",
    );
  }
  await assert.rejects(
    apply(makeTable("nul_desc", [idCol], "public", "bad\0desc")),
    (err) => err instanceof OriginalInsertError && err.code === "conflict",
  );

  // 4. Membership & scope checks.
  await assert.rejects(
    apply(makeTable("wrong_rdb"), { ...scope, rdbId: randomUUID() }),
    (err) => err instanceof OriginalInsertError && err.code === "forbidden",
  );
  await pg`delete from work_system_internal.builtin_rdb_members where member_id = ${memberId}`;
  await assert.rejects(
    apply(makeTable("non_participant")),
    (err) => err instanceof OriginalInsertError && err.code === "forbidden",
  );
  // Workspace owner may apply without an explicit builtin_rdb_members row.
  await apply(makeTable("owner_created"), {
    workspaceId,
    rdbId: workspaceId,
    memberId: ownerId,
  });
  assert.ok(
    (await pg`select to_regclass('public.owner_created') as r`)[0].r !== null,
  );
  await db.insert(builtinRdbMembers).values({ memberId });

  // 5. Role setup & non-escalation checks -> sql_setup_required.
  await pg`revoke references (id) on work_system_ref.issues from ws_sql_writer`;
  try {
    await assert.rejects(
      apply(makeTable("no_anchor_ref")),
      (err) =>
        err instanceof OriginalInsertError && err.code === "sql_setup_required",
    );
  } finally {
    await pg`grant references (id) on work_system_ref.issues to ws_sql_writer`;
  }
  await pg`revoke usage on schema work_system_ref from ws_sql_writer`;
  try {
    await assert.rejects(
      apply(makeTable("no_anchor_usage")),
      (err) =>
        err instanceof OriginalInsertError && err.code === "sql_setup_required",
    );
  } finally {
    await pg`grant usage on schema work_system_ref to ws_sql_writer`;
  }
  await pg`revoke create on schema public from ws_sql_writer`;
  try {
    await assert.rejects(
      apply(makeTable("no_public_create")),
      (err) =>
        err instanceof OriginalInsertError && err.code === "sql_setup_required",
    );
  } finally {
    await pg`grant create on schema public to ws_sql_writer`;
  }
  await pg`grant select on work_system_ref.members to ws_sql_writer`;
  try {
    await assert.rejects(
      apply(makeTable("overprivileged_select")),
      (err) =>
        err instanceof OriginalInsertError && err.code === "sql_setup_required",
    );
  } finally {
    await pg`revoke select on work_system_ref.members from ws_sql_writer`;
  }
  await pg`grant create on schema work_system_ref to ws_sql_writer`;
  try {
    await assert.rejects(
      apply(makeTable("overprivileged_create")),
      (err) =>
        err instanceof OriginalInsertError && err.code === "sql_setup_required",
    );
  } finally {
    await pg`revoke create on schema work_system_ref from ws_sql_writer`;
  }

  // 6. Concurrent guarded reader -> OrdinaryDdlGuardError("busy") without blocking.
  let releaseReader;
  const holdReader = new Promise((resolve) => {
    releaseReader = resolve;
  });
  let readerLocked;
  const waitReader = new Promise((resolve) => {
    readerLocked = resolve;
  });
  const activeRead = userSql.run("read", (conn) =>
    withCheckedOrdinaryDdlRead(conn, "select 1", async () => {
      readerLocked();
      await holdReader;
      return "done";
    }),
  );
  await waitReader;
  try {
    await assert.rejects(
      apply(makeTable("busy_while_reading")),
      (err) => err instanceof OrdinaryDdlGuardError && err.reason === "busy",
    );
  } finally {
    releaseReader();
  }
  assert.equal(await activeRead, "done");

  // 7. Missing work_system.release GUC on release-guarded DB fails with 42501, NOT conflict.
  const [portRow] = await pg`select inet_server_port() as port`;
  const pgPass = await readFile(join(dir, "postgres.secret"), "utf8");
  unguardedConn = postgres(
    `postgres://work_system:${pgPass}@127.0.0.1:${portRow.port}/postgres`,
    {
      max: 1,
      onnotice: () => {},
      connection: { search_path: "work_system_internal,pg_catalog" },
    },
  );
  const unguardedDb = drizzle(unguardedConn);
  await assert.rejects(
    unguardedDb.transaction((tx) =>
      applyOriginalTableCreate(tx, scope, makeTable("no_release_guc")),
    ),
    (err) => !(err instanceof OriginalInsertError) && err.code === "42501",
  );
  assert.equal(
    (await pg`select to_regclass('public.no_release_guc') as r`)[0].r,
    null,
  );

  // 8. Unguarded DB (no ws_require_release trigger) -> OrdinaryDdlGuardError("unavailable").
  unguardedHost = await openDatabase(unguardedDir);
  const uWs = randomUUID();
  const uMember = "u-owner";
  await unguardedHost.db
    .insert(workspaces)
    .values({ id: uWs, name: "Unguarded" });
  await seedEntities(unguardedHost.db, uWs, uMember, "owner");
  await assert.rejects(
    unguardedHost.db.transaction((tx) =>
      applyOriginalTableCreate(
        tx,
        { workspaceId: uWs, rdbId: uWs, memberId: uMember },
        makeTable("no_guard_trigger"),
      ),
    ),
    (err) =>
      err instanceof OrdinaryDdlGuardError && err.reason === "unavailable",
  );

  // 9. Boundary: #1668 newTableDefinition carries logical (schema,table,column) without past FK target OID.
  // Dropping and recreating parent_recreated with the same name & compatible PK binds to the recreated OID.
  const [{ old_oid: oldOid }] =
    await pg`select 'public.parent_recreated'::regclass::oid as old_oid`;
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`drop table public.parent_recreated`;
    await tx`create table public.parent_recreated (id bigint primary key)`;
  });
  const [{ new_oid: newOid }] =
    await pg`select 'public.parent_recreated'::regclass::oid as new_oid`;
  assert.notEqual(newOid, oldOid);
  await apply(
    makeTable("child_recreated_parent", [
      idCol,
      {
        name: "pid",
        type: "bigint",
        defaultValue: "",
        nullable: true,
        primaryKey: false,
        unique: false,
        references: {
          schema: "public",
          table: "parent_recreated",
          column: "id",
          onDelete: "CASCADE",
        },
      },
    ]),
  );
  const [bound] = await pg`
    select con.confrelid::oid as target_oid
    from pg_constraint con
    where con.contype = 'f' and con.conrelid = 'public.child_recreated_parent'::regclass
  `;
  assert.equal(bound.target_oid, newOid);
});

test("DR-12 checkApprovedTableCreates validates dependencies, ordering, drift, enum/schema savepoints with zero original writes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "table-create-check-"));
  let host, overlay;
  t.after(async () => {
    await overlay?.close();
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir, undefined, { release: "e".repeat(40) });
  overlay = await openWriteOverlay();
  const pg = host.db.$client;

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create schema sales`;
    await tx`create type sales.order_state as enum ('draft', 'paid')`;
    await tx`create table public.accounts (id bigint generated by default as identity primary key, code text unique not null)`;
    await tx`insert into public.accounts (code) values ('a-1')`;
  });

  const preview = (table, prior = []) =>
    host.userSql.run("read", (conn) =>
      previewTableCreate(conn, overlay, table, prior),
    );
  const check = (entries) =>
    host.userSql.run("read", (conn) =>
      checkApprovedTableCreates(conn, overlay, entries),
    );

  const parentRaw = {
    schema: "public",
    definition: {
      name: "chk_parent",
      description: "Parent",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: true,
          primaryKey: true,
          unique: false,
        },
        {
          name: "account_id",
          type: "bigint",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "accounts",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
        {
          name: "member_id",
          type: "text",
          defaultValue: "",
          nullable: true,
          primaryKey: false,
          unique: false,
          references: {
            schema: "work_system",
            table: "members",
            column: "id",
            onDelete: "SET NULL",
          },
        },
      ],
    },
  };
  const parent = {
    schema: "public",
    definition: (await preview(parentRaw)).after,
  };
  const childRaw = {
    schema: "public",
    definition: {
      name: "chk_child",
      description: "Child",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: true,
          primaryKey: true,
          unique: false,
        },
        {
          name: "parent_id",
          type: "bigint",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "chk_parent",
            column: "id",
            onDelete: "CASCADE",
          },
        },
      ],
    },
  };
  const child = {
    schema: "public",
    definition: (await preview(childRaw, [parent])).after,
  };
  const salesOrderRaw = {
    schema: "sales",
    definition: {
      name: "orders",
      description: "Sales orders",
      columns: [
        {
          name: "id",
          type: "bigint",
          defaultValue: "generated by default as identity",
          nullable: true,
          primaryKey: true,
          unique: false,
        },
        {
          name: "state",
          type: "order_state",
          defaultValue: "'draft'",
          nullable: false,
          primaryKey: false,
          unique: false,
        },
      ],
    },
  };
  const salesOrder = {
    schema: "sales",
    definition: (await preview(salesOrderRaw)).after,
  };

  // 1. Clean dependent chain + custom schema enum succeeds with zero original writes.
  const [seqBefore] =
    await pg`select last_value::text as last_value from pg_sequences where schemaname='public' and sequencename='accounts_id_seq'`;
  assert.deepEqual(
    await check([
      { id: "p", table: parent },
      { id: "c", table: child },
      { id: "s", table: salesOrder },
    ]),
    [],
  );
  const [afterClean] = await pg`
    select to_regclass('public.chk_parent') as p,
      to_regclass('public.chk_child') as c,
      to_regclass('sales.orders') as s,
      (select last_value::text from pg_sequences where schemaname='public' and sequencename='accounts_id_seq') as seq`;
  assert.deepEqual(
    { ...afterClean },
    { p: null, c: null, s: null, seq: seqBefore.last_value },
  );

  // 2. Wrong order (child before parent) flags child only.
  assert.deepEqual(
    await check([
      { id: "c", table: child },
      { id: "p", table: parent },
    ]),
    ["c"],
  );

  // 3. Savepoint rollback of failed non-public schema+enum table does not break subsequent table in same schema+enum.
  const brokenSalesOrder = {
    schema: "sales",
    definition: {
      ...salesOrder.definition,
      name: "broken_orders",
      columns: [
        ...salesOrder.definition.columns,
        {
          name: "bad_ref",
          type: "bigint",
          defaultValue: "",
          nullable: false,
          primaryKey: false,
          unique: false,
          references: {
            schema: "public",
            table: "missing_target",
            column: "id",
            onDelete: "RESTRICT",
          },
        },
      ],
    },
  };
  assert.deepEqual(
    await check([
      { id: "broken", table: brokenSalesOrder },
      { id: "ok", table: salesOrder },
    ]),
    ["broken"],
  );

  // 4. Approved column drift (unnormalized nullable or type) is flagged as conflict.
  const drifted = {
    schema: "public",
    definition: {
      ...parent.definition,
      columns: parent.definition.columns.map((col, i) =>
        i === 0 ? { ...col, nullable: true } : col,
      ),
    },
  };
  assert.deepEqual(await check([{ id: "drift", table: drifted }]), ["drift"]);

  // 5. Enum recreated without default label flags conflict.
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`drop type sales.order_state`;
    await tx`create type sales.order_state as enum ('paid')`;
  });
  assert.deepEqual(await check([{ id: "s", table: salesOrder }]), ["s"]);

  // 6. Colliding parent with incompatible schema flags both parent and dependent child.
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.chk_parent (code text primary key)`;
  });
  assert.deepEqual(
    await check([
      { id: "p", table: parent },
      { id: "c", table: child },
    ]),
    ["p", "c"],
  );

  // 7. Dropping colliding parent restores clean check.
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`drop table public.chk_parent`;
  });
  assert.deepEqual(
    await check([
      { id: "p", table: parent },
      { id: "c", table: child },
    ]),
    [],
  );
});
