import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { alias, integer, pgSchema } from "drizzle-orm/pg-core";
import { openDatabase } from "../src/connection.ts";
import { lockTarget } from "../src/index.ts";

test("joined row locks select only the named table across update, no key update, and share", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-lock-target-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { db, close } = await openDatabase(dir);
  try {
    const schema = pgSchema("queue_fixture");
    const jobs = schema.table("jobs", {
      id: integer().primaryKey(),
      parent: integer().notNull(),
    });
    const parents = schema.table("parents", { id: integer().primaryKey() });
    await db.execute(sql`create schema queue_fixture`);
    await db.execute(sql`create table ${parents}(id int primary key)`);
    await db.execute(
      sql`create table ${jobs}(id int primary key, parent int not null references ${parents}(id))`,
    );
    await db.insert(parents).values({ id: 1 });
    await db.insert(jobs).values([
      { id: 1, parent: 1 },
      { id: 2, parent: 1 },
    ]);

    // Without lockTarget, PostgreSQL rejects schema-qualified FOR ... OF with 42601.
    await assert.rejects(
      db.transaction((tx) =>
        tx
          .select({ id: jobs.id })
          .from(jobs)
          .innerJoin(parents, eq(jobs.parent, parents.id))
          .for("update", { of: jobs }),
      ),
      (error) => (error?.cause?.code ?? error?.code) === "42601",
    );

    const first = (tx, table, strength) =>
      tx
        .select({ id: table.id })
        .from(table)
        .innerJoin(parents, eq(table.parent, parents.id))
        .orderBy(table.id)
        .limit(1)
        .for(strength, { of: lockTarget(table), skipLocked: true });
    for (const strength of ["update", "no key update", "share"]) {
      await db.transaction(async (holder) => {
        assert.deepEqual(await first(holder, jobs, strength), [{ id: 1 }]);
        await db.transaction(async (contender) => {
          // A joined parent is available to writers while job 1 is held by another connection.
          assert.deepEqual(
            await contender
              .select({ id: parents.id })
              .from(parents)
              .for("update", { noWait: true }),
            [{ id: 1 }],
          );
          if (strength === "share")
            assert.deepEqual(await first(contender, jobs, "share"), [
              { id: 1 },
            ]);
          assert.deepEqual(
            await first(contender, alias(jobs, "pending"), "update"),
            [{ id: 2 }],
          );
        });
      });
      assert.deepEqual(
        await db.transaction((tx) => first(tx, jobs, "update")),
        [{ id: 1 }],
      );
    }
  } finally {
    await close();
  }
});
