import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { prepareStructuredSql as prepare } from "@work-system/db/sql-policy";
import { sql } from "drizzle-orm";

// These fixtures contain only the known tables and expressions below.
const approveFixture = async (batch) => batch.map(() => true);
const prepareStructuredSql = (input, access) =>
  prepare(input, access, approveFixture);

test("DQ-04 preserves UTF-8 statement boundaries and literal semicolons", async () => {
  const statements = [
    "SELECT '한글;🍏' AS title",
    "SELECT /* a;b */ $$one;two$$",
    "SELECT 'it''s;a;b'",
  ];
  const batch = await prepareStructuredSql(
    statements.join("; ") + ";;",
    "read",
  );
  assert.deepEqual(
    batch.map((s) => s.trim()),
    statements,
  );
});

test("P-221 rejects unsupported objects, session control and nested operations", async () => {
  for (const input of [
    "BEGIN",
    "ROLLBACK",
    "SET ROLE reader",
    "RESET ALL",
    "GRANT SELECT ON t TO reader",
    "DO $$BEGIN NULL; END$$",
    "CREATE EXTENSION example",
    "DROP FUNCTION f()",
    "CREATE OR REPLACE PROCEDURE f() LANGUAGE SQL AS $$ SELECT 1 $$",
    "CREATE TRIGGER changed AFTER DELETE ON t EXECUTE FUNCTION f()",
    "ALTER TABLE t DISABLE TRIGGER changed",
    "ALTER TABLE t OWNER TO editor",
    "CREATE RULE skip AS ON DELETE TO t DO INSTEAD NOTHING",
    "CREATE MATERIALIZED VIEW mv AS SELECT 1",
    "REFRESH MATERIALIZED VIEW mv",
    "COPY tasks TO '/tmp/example'",
    "NOTIFY notices",
    "CREATE VIEW v AS SELECT pg_catalog.set_config('timezone','UTC',true)",
    "WITH item AS (SELECT pg_notify('test','') AS n) SELECT n FROM item",
    "CREATE SCHEMA app GRANT USAGE ON SCHEMA app TO reader",
  ])
    await assert.rejects(
      prepareStructuredSql(input, "write"),
      {
        code: "invalid_input",
        message: "This statement isn't allowed in Work System.",
      },
      input,
    );
});

test("D4 checks every schema name and preserves ordinary operations in public", async () => {
  for (const input of [
    "CREATE SCHEMA WORK_SYSTEM",
    "CREATE SCHEMA work_system_ref",
    "CREATE SCHEMA work_system_internal",
    "CREATE SCHEMA work_system_future",
    "CREATE SCHEMA pg_example",
    "CREATE SCHEMA information_schema",
    "ALTER SCHEMA app RENAME TO work_system_hidden",
    "ALTER SCHEMA public RENAME TO app",
    "DROP SCHEMA app, public",
    "DROP SCHEMA work_system_internal",
  ])
    await assert.rejects(
      prepareStructuredSql(input, "write"),
      { code: "invalid_input", message: "This schema name is reserved." },
      input,
    );
  for (const input of [
    'CREATE SCHEMA "Work_System"',
    "CREATE SCHEMA public",
    "CREATE SCHEMA work_systems",
    "CREATE TABLE public.notes (id int)",
    "ALTER TABLE public.notes ADD COLUMN title text",
    "ALTER SCHEMA app RENAME TO inbox",
    "DROP SCHEMA inbox",
  ]) {
    assert.deepEqual(await prepareStructuredSql(input, "write"), [input]);
  }
});

test("DQ-04 and DV-08 validate the whole batch before the caller executes within its transaction", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-sql-policy-"));
  let host;
  t.after(async () => {
    try {
      await host?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  host = await openDatabase(dir);
  const sent = [];
  const run = async (input) => {
    const statements = await prepareStructuredSql(input, "write");
    return host.db.transaction(async (tx) => {
      let result;
      for (const statement of statements) {
        sent.push(statement);
        result = await tx.execute(sql.raw(statement));
      }
      return result;
    });
  };
  for (const last of ["COMMIT", "SELECT ("]) {
    await assert.rejects(run("CREATE TABLE tasks (id int); " + last), {
      code: last === "COMMIT" ? "invalid_input" : "sql_error",
      statement_index: 2,
    });
    assert.equal(sent.length, 0);
  }
  const rows = await run(`
    CREATE TABLE tasks (id int PRIMARY KEY, title text);
    CREATE INDEX titles ON tasks(title);
    INSERT INTO tasks VALUES (1, '계획;초안'), (2, 'remove');
    UPDATE tasks SET title = '완료;확인' WHERE id=1;
    DELETE FROM tasks WHERE id=2;
    CREATE VIEW task_titles AS SELECT title FROM tasks;
    SELECT title FROM task_titles
  `);
  assert.deepEqual([...rows], [{ title: "완료;확인" }]);
  await assert.rejects(
    run("UPDATE tasks SET title = 'pending'; INSERT INTO tasks(id) VALUES (1)"),
  );
  assert.deepEqual(
    [...(await run("SELECT title FROM tasks"))],
    [{ title: "완료;확인" }],
  );
});

test("DP-07 detects writes inside a read query and across the batch", async () => {
  assert.deepEqual(
    await prepareStructuredSql("WITH v AS (SELECT 1) SELECT * FROM v", "read"),
    ["WITH v AS (SELECT 1) SELECT * FROM v"],
  );
  for (const input of [
    "WITH v AS (DELETE FROM t RETURNING id) SELECT * FROM v",
    "SELECT 1; INSERT INTO t VALUES (1)",
    "SELECT 1 INTO backup",
    "SELECT * FROM t FOR UPDATE",
  ])
    await assert.rejects(prepareStructuredSql(input, "read"), {
      code: "read_only",
    });
});

test("DQ-05 and DQ-12 locate errors in the original input before read-only checks", async () => {
  const prefix = "SELECT '한;🍏';\n-- comment ;\n\n ";
  for (const [suffix, code] of [
    ["COMMIT", "invalid_input"],
    ["CREATE SCHEMA Work_System", "invalid_input"],
    ["INSERT INTO t VALUES (1)", "read_only"],
    ["INSERT INTO t SELECT set_config('timezone','UTC',true)", "invalid_input"],
  ]) {
    await assert.rejects(prepareStructuredSql(prefix + suffix, "read"), {
      code,
      statement_index: 2,
      line: 4,
    });
  }
  const broken = prefix + "SELECT (";
  await assert.rejects(prepareStructuredSql(broken, "write"), {
    code: "sql_error",
    statement_index: 2,
    line: 4,
    position: Array.from(broken).length + 1,
  });
});

test("DQ-12 requires catalog approval for the complete batch", async () => {
  const input = "SELECT pg_catalog.count(*);\nSELECT local_summary(1)";
  const sent = [];
  const inspect = async (batch) => {
    assert.deepEqual(
      batch.map((item) => item.statement_index),
      [1, 2],
    );
    return batch.map((item) => item.sql.includes("pg_catalog.count"));
  };
  await assert.rejects(
    async () => sent.push(...(await prepare(input, "read", inspect))),
    { code: "invalid_input", statement_index: 2, line: 2 },
  );
  assert.equal(sent.length, 0);
  for (const checker of [undefined, async () => [true]])
    await assert.rejects(prepare(input, "write", checker), {
      code: "invalid_input",
    });
  await assert.rejects(
    prepareStructuredSql("SELECT public.local_summary(1)", "write"),
    { code: "invalid_input" },
  );
});

test("DQ-12 reports the first policy rejection across catalog and static checks", async () => {
  const first = "SELECT format_title(title) FROM notes";
  for (const [input, verdict, checked, statement_index, line] of [
    [first + ";\nCOMMIT;\nSELECT 2", false, [first], 1, 1],
    [first + ";\n-- note\nCOMMIT;\nSELECT 2", true, [first], 2, 3],
    ["COMMIT;\n" + first, false, [], 1, 1],
  ]) {
    const inspected = [];
    const executed = [];
    await assert.rejects(
      async () => {
        const statements = await prepare(input, "read", async (prefix) => {
          assert.ok(prefix.length > 0);
          inspected.push(...prefix.map((item) => item.sql));
          return prefix.map(() => verdict);
        });
        executed.push(...statements);
      },
      { code: "invalid_input", statement_index, line },
    );
    assert.deepEqual(inspected, checked);
    assert.deepEqual(executed, []);
  }
});
