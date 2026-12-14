import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { checkStructuredRead } from "@work-system/db/structured-read";
import { sql } from "drizzle-orm";

test("DQ-12 resolves read objects before sending any statement", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "structured-read-"));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  await host.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE ws_sql_writer`);
    await tx.execute(sql`SET LOCAL search_path = public, work_system`);
    await tx.execute(
      sql`CREATE FUNCTION public.sum(text) RETURNS text LANGUAGE SQL AS 'SELECT $1'`,
    );
    await tx.execute(
      sql`CREATE FUNCTION public.choose_amount(integer, boolean) RETURNS integer LANGUAGE SQL AS 'SELECT $1'`,
    );
    await tx.execute(
      sql`CREATE OPERATOR public.+ (FUNCTION=public.choose_amount, LEFTARG=integer, RIGHTARG=boolean)`,
    );
    await tx.execute(
      sql`CREATE VIEW public.overload_control AS SELECT sum('4'::text) AS v`,
    );
    await tx.execute(
      sql`CREATE FUNCTION public.lower(integer) RETURNS text LANGUAGE SQL AS 'SELECT $1::text'`,
    );
    await tx.execute(
      sql`CREATE VIEW public.lower_implicit AS SELECT lower('A') AS v`,
    );
    await tx.execute(
      sql`CREATE VIEW public.lower_explicit AS SELECT lower('A'::text) AS v`,
    );
    await tx.execute(sql`CREATE TABLE public.dq12_example(val text)`);
    await tx.execute(
      sql`CREATE FUNCTION public.fixture_label(text) RETURNS text LANGUAGE SQL AS 'SELECT $1'`,
    );
    await tx.execute(sql`CREATE TABLE public.order_lines (amount integer)`);
    await tx.execute(sql`INSERT INTO public.order_lines VALUES (2), (3), (5)`);
    await tx.execute(
      sql`CREATE VIEW public.visible_lines AS SELECT amount FROM public.order_lines WHERE amount >= 3`,
    );
    await tx.execute(
      sql`CREATE MATERIALIZED VIEW public.saved_lines AS SELECT amount FROM public.visible_lines`,
    );
    await tx.execute(
      sql`CREATE FUNCTION public.keep_amount(integer) RETURNS integer LANGUAGE SQL AS 'SELECT $1'`,
    );
    await tx.execute(
      sql`CREATE VIEW public.formatted_lines AS SELECT public.keep_amount(amount) AS amount FROM public.order_lines`,
    );
  });
  // The stored rule identifies PostgreSQL's chosen overload without calling it.
  const [binding] = await host.db.execute(sql`
    SELECT EXISTS (
      SELECT FROM pg_rewrite r JOIN pg_depend d
      ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
      WHERE r.ev_class='public.overload_control'::regclass AND d.refclassid='pg_proc'::regclass
        AND d.refobjid='public.sum(text)'::regprocedure
    ) AS matched
  `);
  assert.equal(binding.matched, true);
  const metadata = [];
  const inspect = (input) =>
    host.userSql.run("read", (conn) => {
      const traced = new Proxy(conn, {
        apply(target, receiver, args) {
          // Record tagged templates (including nested SQL fragments) and check their bound parameters.
          assert.ok(
            !args
              .flat(Infinity)
              .some(
                (value) => typeof value === "string" && value.includes(input),
              ),
            "preflight forwarded the input",
          );
          metadata.push(args[0].join("?"));
          return Reflect.apply(target, receiver, args);
        },
        get(target, key) {
          assert.notEqual(key, "unsafe", "preflight cannot submit client SQL");
          return Reflect.get(target, key);
        },
      });
      return checkStructuredRead(traced, input);
    });
  await t.test(
    "views, stored materialized rows and a known integer aggregate",
    async () => {
      for (const source of ["visible_lines", "saved_lines"]) {
        assert.equal(
          await inspect(
            `SELECT count(*) AS n, sum(amount) AS total FROM ${source} WHERE amount < 4`,
          ),
          undefined,
        );
      }
      const control = await host.userSql.run(
        "read",
        (conn) =>
          conn`SELECT count(*) AS n, sum(amount) AS total FROM visible_lines WHERE amount < 4`,
      );
      assert.deepEqual(Array.from(control), [{ n: "1", total: "3" }]);
      assert.equal(
        await inspect(
          "SELECT (SELECT sum(amount) FROM visible_lines) AS total",
        ),
        undefined,
      );
    },
  );
  await t.test(
    "a visible sum(text) leaves the exact built-in sum(integer) available",
    async () => {
      assert.equal(
        await inspect("SELECT sum(amount) FROM order_lines"),
        undefined,
      );
      assert.equal(
        await inspect(
          "WITH v AS (SELECT amount FROM visible_lines) SELECT pg_catalog.sum(amount) FROM v",
        ),
        undefined,
      );
    },
  );
  for (const [label, statement] of [
    ["user-defined exact overload", "SELECT sum('4'::text)"],
    [
      "user-defined operator implementation",
      "SELECT amount + true FROM order_lines",
    ],
    [
      "user-defined function in an ordinary view",
      "SELECT amount FROM formatted_lines",
    ],
    [
      "unknown literal resolves to an untrusted text overload",
      "SELECT sum('4')",
    ],
    [
      "unrelated lower overload is still rejected with integer input",
      "SELECT lower(4)",
    ],
    [
      "table outside the SQL reader boundary",
      "SELECT id FROM work_system_ref.issues",
    ],
  ])
    await t.test(label, async () => {
      await assert.rejects(
        inspect(`SELECT 1;\n-- next\n${statement};\nSELECT 2`),
        { code: "invalid_input", statement_index: 2, line: 3 },
      );
    });
  await t.test(
    "unknown and explicit text both bind pg_catalog.lower(text) under the reader path",
    async () => {
      // These fixture rules each have a single constant call. PostgreSQL's stored
      // analyzed rule identifies the selected proc even for pinned built-ins,
      // which do not appear as dependencies in pg_depend.
      const bindings = await host.userSql.run(
        "read",
        (c) => c`
        select r.ev_class::regclass::text as source,
          (regexp_match(r.ev_action::text, ':funcid ([0-9]+)'))[1]::oid
            = 'pg_catalog.lower(text)'::regprocedure::oid as matched
        from pg_catalog.pg_rewrite r where r.rulename='_RETURN'
          and r.ev_class in ('public.lower_implicit'::regclass,'public.lower_explicit'::regclass)
        order by source`,
      );
      assert.deepEqual(
        bindings.map((r) => r.matched),
        [true, true],
      );
      assert.equal(await inspect("SELECT lower('A') AS v"), undefined);
      const control = await host.userSql.run(
        "read",
        (conn) => conn`SELECT lower('A') AS v,lower('A'::text) AS explicit`,
      );
      assert.deepEqual(Array.from(control), [{ v: "a", explicit: "a" }]);
      assert.equal(await inspect("SELECT lower('A'::text) AS v"), undefined);
    },
  );
  await assert.rejects(inspect("SELECT 1;\nUPDATE order_lines SET amount=1"), {
    code: "read_only",
    statement_index: 2,
    line: 2,
  });
  await assert.rejects(
    inspect(
      "WITH changed AS (DELETE FROM order_lines RETURNING amount) SELECT * FROM changed",
    ),
    { code: "read_only", statement_index: 1, line: 1 },
  );
  await t.test("policy rejection in a write precedes read_only", async () => {
    for (const [statement, code] of [
      ["SELECT sum('4'::text) INTO totals", "invalid_input"],
      ["SELECT sum(amount) INTO totals FROM order_lines", "read_only"],
      ["SELECT sum('4'::text) FROM order_lines FOR UPDATE", "invalid_input"],
      ["CREATE TABLE totals AS SELECT sum('4'::text)", "invalid_input"],
      ["CREATE VIEW totals AS SELECT sum('4'::text)", "invalid_input"],
      ["INSERT INTO order_lines VALUES (keep_amount(1))", "invalid_input"],
      ["INSERT INTO order_lines VALUES (1)", "read_only"],
      ["UPDATE order_lines SET amount=keep_amount(amount)", "invalid_input"],
      [
        "WITH changed AS (DELETE FROM order_lines RETURNING sum('4'::text)) SELECT * FROM changed",
        "invalid_input",
      ],
      [
        "CREATE TABLE draft (amount text DEFAULT sum('4'::text))",
        "invalid_input",
      ],
    ]) {
      await assert.rejects(
        inspect(`SELECT 1;\n-- write\n${statement}`),
        { code, statement_index: 2, line: 3 },
        statement,
      );
    }
  });
  await t.test(
    "the same read_only decision requires allowed expressions across all five write shapes",
    async () => {
      for (const [expression, code] of [
        ["fixture_label('x'::text)", "invalid_input"],
        ["pg_catalog.lower('x'::text)", "read_only"],
      ]) {
        for (const statement of [
          `SELECT ${expression} INTO public.collected`,
          `INSERT INTO public.dq12_example(val) SELECT ${expression}`,
          `UPDATE public.dq12_example SET val=${expression}`,
          `SELECT ${expression} FROM public.dq12_example FOR UPDATE`,
          `WITH changed AS (DELETE FROM public.dq12_example RETURNING val) SELECT ${expression} FROM changed`,
        ])
          await assert.rejects(
            inspect(`SELECT 1;\n-- write\n${statement};\nSELECT 2`),
            { code, statement_index: 2, line: 3 },
            statement,
          );
      }
    },
  );
  await t.test(
    "plain table and index DDL is read_only after checking column and index expressions",
    async () => {
      for (const [statement, code] of [
        ["CREATE TABLE public.dq12_new (id integer)", "read_only"],
        [
          "ALTER TABLE public.dq12_example ADD COLUMN ordinal integer",
          "read_only",
        ],
        ["CREATE INDEX dq12_val ON public.dq12_example (val)", "read_only"],
        [
          "CREATE TABLE public.dq12_new (val text DEFAULT fixture_label('x'::text))",
          "invalid_input",
        ],
        [
          "ALTER TABLE public.dq12_example ADD COLUMN tag text DEFAULT fixture_label('x'::text)",
          "invalid_input",
        ],
        [
          "CREATE INDEX dq12_val ON public.dq12_example ((fixture_label(val)))",
          "invalid_input",
        ],
        [
          "CREATE INDEX dq12_val ON public.dq12_example (val) WHERE fixture_label(val) IS NOT NULL",
          "invalid_input",
        ],
        [
          "CREATE TABLE public.dq12_new (val text DEFAULT pg_catalog.lower('x'::text))",
          "read_only",
        ],
        [
          "CREATE INDEX dq12_val ON public.dq12_example ((pg_catalog.lower(val)))",
          "read_only",
        ],
      ])
        await assert.rejects(
          inspect(`SELECT 1;\n-- DDL\n${statement};\nSELECT 2`),
          { code, statement_index: 2, line: 3 },
          statement,
        );
    },
  );
  await t.test(
    "only the migrated members and viewer rules qualify for product directory reads",
    async () => {
      const list =
        "SELECT id, name, email, avatar_url, role, status, created_at FROM work_system.members";
      const count = "SELECT count(*) FROM work_system.members";
      await inspect(list);
      await inspect(count);
      for (const input of [
        "SELECT token FROM work_system.members",
        "SELECT * FROM work_system_internal.verified_directory_viewer",
        "SELECT * FROM work_system_internal.ws_member",
        "SELECT * FROM work_system_internal.sql_viewer_key",
        "SELECT * FROM work_system.other_view",
      ])
        await assert.rejects(inspect(input), { code: "invalid_input" });
      // Same name, owner, OID, seven output fields, barrier and grants. Only
      // the stored rule changes. Restore the original rule between controls.
      const admin = host.db.$client;
      await admin`create view public.members as select public.fixture_label(val) as name from public.dq12_example`;
      await admin`grant select on public.members to ws_sql_reader`;
      await assert.rejects(inspect("SELECT name FROM members"), {
        code: "invalid_input",
      });
      await inspect(list);
      await assert.rejects(
        inspect("ALTER TABLE work_system.members ADD COLUMN extra text"),
        { code: "read_only" },
      );
      await inspect(list);
      for (const name of [
        "work_system.members",
        "work_system_internal.verified_directory_viewer",
      ]) {
        const [original] =
          await admin`select pg_get_viewdef(${name}::regclass) as definition`;
        await admin.unsafe(
          `create or replace view ${name} with (security_barrier=true) as select * from (${original.definition.trim().replace(/;$/, "")}) saved where false`,
        );
        await assert.rejects(inspect(list), { code: "invalid_input" });
        await admin.unsafe(
          `create or replace view ${name} with (security_barrier=true) as ${original.definition}`,
        );
        await inspect(list);
      }
    },
  );
  await t.test(
    "ordinary and directory source tables share the read index policy",
    async () => {
      const admin = host.db.$client;
      const directory = "SELECT count(*) FROM work_system.members";
      const roster = "SELECT count(*) FROM work_system.project_members";
      const tables = [
        [
          "public.dq12_example",
          "val",
          "SELECT count(*) FROM public.dq12_example",
        ],
        ["work_system_internal.ws_member", "id", directory],
        ["work_system_internal.ws_user", "id", directory],
        ["work_system_internal.ws_session", "id", directory],
        ["work_system_internal.sql_viewer_key", "singleton", directory],
        ["work_system_internal.project_members", "user_id", roster],
        ["work_system_internal.projects", "id", roster],
        ["work_system_internal.project_lifecycle", "project_id", roster],
        ...[
          ["channels", "id"],
          ["channel_members", "channel_id"],
          ["channel_archive_times", "channel_id"],
          ["threads", "id"],
        ].map(([table, col]) => [
          "work_system_internal." + table,
          col,
          "SELECT count(*) FROM work_system.channels",
        ]),
      ];
      for (const [table, column, query] of tables) {
        const index = table.split(".")[0] + ".dq_neutral_idx";
        for (const [definition, allowed] of [
          [`(${column})`, true],
          [`(${column}) where ${column} is not null`, false],
          [`((${column} is not null))`, false],
        ]) {
          await admin.unsafe(
            `create index dq_neutral_idx on ${table} ${definition}`,
          );
          try {
            if (allowed) await inspect(query);
            else
              await assert.rejects(
                inspect(query),
                { code: "invalid_input" },
                table,
              );
          } finally {
            await admin.unsafe(`drop index ${index}`);
          }
        }
      }
    },
  );
  await t.test(
    "the migrated owner index exception requires its stored definition",
    async () => {
      const admin = host.db.$client;
      const query = "SELECT id, name FROM work_system.members";
      const [original] =
        await admin`select pg_get_indexdef('work_system_internal.ws_single_owner'::regclass) as definition`;
      await inspect(query);
      await admin`drop index work_system_internal.ws_single_owner`;
      try {
        await admin`create unique index ws_single_owner on work_system_internal.ws_member(workspace_id) where role = 'member'`;
        await assert.rejects(inspect(query), { code: "invalid_input" });
      } finally {
        await admin`drop index if exists work_system_internal.ws_single_owner`;
        await admin.unsafe(original.definition);
      }
      await inspect(query);
    },
  );
  await t.test(
    "signed projects and memberships certify every view on their own dependency path",
    async () => {
      const projects =
        "select id,identifier,name,visibility,repository,created_at,archived_at from work_system.projects";
      const roster =
        "select project_id,member_id,role,joined_at from work_system.project_members";
      await inspect(projects);
      await inspect(roster);
      const admin = host.db.$client;
      for (const view of [
        "work_system.project_members",
        "work_system.projects",
        "work_system_internal.verified_project_viewer",
      ]) {
        const [row] =
          await admin`select pg_get_viewdef(${view}::regclass) as definition`;
        const original = row.definition.trim().replace(/;$/, "");
        try {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as select * from (${original}) saved where false`,
          );
          await assert.rejects(inspect(roster), { code: "invalid_input" });
          if (view === "work_system.project_members") await inspect(projects);
          else
            await assert.rejects(inspect(projects), { code: "invalid_input" });
          await inspect("select id from work_system.members");
        } finally {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as ${original}`,
          );
        }
      }
      await inspect(roster);
      for (const input of [
        "select user_id from work_system.project_members",
        "select * from work_system_internal.projects",
        "select * from work_system_internal.verified_project_viewer",
      ])
        await assert.rejects(inspect(input), { code: "invalid_input" });
    },
  );
  await t.test(
    "channel proofs require both migrated views and the three installed channel index definitions",
    async () => {
      const input = "select count(*) from work_system.channels";
      const admin = host.db.$client;
      for (const view of [
        "work_system.channels",
        "work_system_internal.verified_channel_viewer",
      ]) {
        const [row] =
          await admin`select pg_get_viewdef(${view}::regclass) as definition`;
        const original = row.definition.trim().replace(/;$/, "");
        try {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as select * from (${original}) v where false`,
          );
          await assert.rejects(inspect(input), { code: "invalid_input" });
        } finally {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as ${original}`,
          );
        }
      }
      for (const name of [
        "channels_room_name",
        "channels_default",
        "channels_folder_main",
      ]) {
        const index = "work_system_internal." + name;
        const [row] =
          await admin`select pg_get_indexdef(${index}::regclass) as definition`;
        await admin.unsafe("drop index " + index);
        try {
          await admin.unsafe(
            row.definition.replace(/ WHERE .+$/, " WHERE false"),
          );
          await assert.rejects(inspect(input), { code: "invalid_input" });
        } finally {
          await admin.unsafe("drop index if exists " + index);
          await admin.unsafe(row.definition);
        }
      }
      await inspect(input);
      await assert.rejects(
        inspect("select * from work_system_internal.channels"),
        { code: "invalid_input" },
      );
    },
  );
  await t.test(
    "thread reads prove both the channel scope and the Markdown masking dependencies",
    async () => {
      const input = "select body from work_system.threads";
      await inspect(input);
      const admin = host.db.$client;
      for (const view of [
        "work_system_internal.readable_threads",
        "work_system_internal.plugin_sql_posts",
        "work_system_internal.verified_plugin_sql_viewer",
        "work_system_internal.verified_thread_viewer",
        "work_system.channels",
      ]) {
        const [{ definition }] =
          await admin`select pg_get_viewdef(${view}::regclass) as definition`;
        const original = definition.trim().replace(/;$/, "");
        try {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as select * from (${original}) v where false`,
          );
          await assert.rejects(inspect(input), { code: "invalid_input" });
        } finally {
          await admin.unsafe(
            `create or replace view ${view} with (security_barrier=true) as ${original}`,
          );
        }
      }
      await assert.rejects(
        inspect("select * from work_system_internal.thread_body_parts"),
        { code: "invalid_input" },
      );
    },
  );
  await t.test(
    "pull directory reads require the migrated data PR index and issue scope",
    async () => {
      const input = "select count(*) from work_system.pull_requests";
      const index = "work_system_internal.data_only_pull_open_issue";
      await inspect(input);
      const admin = host.db.$client;
      const [{ definition }] =
        await admin`select pg_get_indexdef(${index}::regclass) as definition`;
      try {
        await admin.unsafe("drop index " + index);
        await admin.unsafe(definition.replace(/ WHERE .+$/, " WHERE false"));
        await assert.rejects(inspect(input), { code: "invalid_input" });
        await inspect("select count(*) from work_system.issues");
      } finally {
        await admin.unsafe("drop index if exists " + index);
        await admin.unsafe(definition);
      }
      await assert.rejects(
        inspect("select * from work_system_internal.project_pull_requests"),
        { code: "invalid_input" },
      );
    },
  );
  assert.ok(metadata.length > 0);
  for (const template of metadata)
    assert.match(
      template.trim(),
      /^(\(idx\.relam>=16384\s+or exists|set local search_path = (pg_catalog, pg_temp|public, work_system)$|with inspected_views as|select (current_user as role|c\.oid as id|t\.oid as id|p\.proargtypes=|o\.oprresult as result))/,
    );
});
