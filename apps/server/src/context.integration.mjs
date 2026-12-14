import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { workspaces } from "@work-system/db/schema/account";
import { sql } from "drizzle-orm";
import { commandContext } from "./context.ts";

async function open(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws separate commits "));
  const { db, close } = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Pool" });
  return { db, actor: { workspaceId, memberId: randomUUID(), role: "member" } };
}

/** Resolves to "done" once every promise settled, or "timeout". */
function within(promises, ms) {
  for (const promise of promises) promise.catch(() => {});
  return Promise.race([
    Promise.allSettled(promises).then(() => "done"),
    new Promise((resolve) => setTimeout(() => resolve("timeout"), ms).unref()),
  ]);
}

const select = (db) => db.execute(sql`select 1`);
const audience = { type: "channel", id: randomUUID() };

test("separate commits run while every pooled connection holds a command", async (t) => {
  const { db, actor } = await open(t);
  // The server's pool has 8 connections. Every command waits until all of
  // them hold one, then commits separately (an Issue completion's merge record
  // or a GitHub token refresh).
  let entered = 0;
  let enterAll;
  const allEntered = new Promise((resolve) => {
    enterAll = resolve;
  });
  const commands = Array.from({ length: 8 }, () =>
    db.transaction(async (tx) => {
      await select(tx);
      if (++entered === 8) enterAll();
      await allEntered;
      return commandContext(db, tx, actor, []).commitNow(select);
    }),
  );
  assert.equal(await within(commands, 5000), "done");
  for (const command of commands) await command;
});

test("a command that emitted commits separately while others wait to announce", async (t) => {
  const { db, actor } = await open(t);
  let emitted;
  const announced = new Promise((resolve) => {
    emitted = resolve;
  });
  // The first command holds the workspace's event sequence row until it ends,
  // like an Issue completion recording its second merge after the first PR's
  // events.
  const first = db.transaction(async (tx) => {
    const ctx = commandContext(db, tx, actor, []);
    await ctx.emit("test.first", {}, audience);
    emitted();
    // The others announce their start meanwhile and wait for that row.
    await new Promise((resolve) => setTimeout(resolve, 300));
    return ctx.commitNow(select);
  });
  await announced;
  const others = Array.from({ length: 4 }, () =>
    db.transaction(async (tx) => {
      await select(tx);
      await commandContext(db, tx, actor, []).emitNow(
        "test.other",
        {},
        audience,
      );
    }),
  );
  assert.equal(await within([first, ...others], 5000), "done");
  for (const command of [first, ...others]) await command;
});
