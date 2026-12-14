import assert from "node:assert/strict";
import test from "node:test";
import { afterTransaction, trackTransactions } from "../src/index.ts";

// A stand-in database whose transaction runs the work once.
function database() {
  const db = { transaction: async (work) => work({}) };
  trackTransactions(db);
  return db;
}

test("a failing observation neither fails a commit nor hides the command error", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = database();
  const ran = [];
  const observe = (name, fail) =>
    afterTransaction(async () => {
      ran.push(name);
      if (fail) throw new Error(`${name} failed`);
    });

  const committed = await db.transaction(async () => {
    observe("first", true);
    observe("second", false);
    return "done";
  });
  assert.equal(committed, "done");
  assert.deepEqual(ran, ["first", "second"]);

  await assert.rejects(
    db.transaction(async () => {
      observe("third", true);
      throw new Error("command failed");
    }),
    /command failed/,
  );
  assert.deepEqual(ran, ["first", "second", "third"]);
  assert.equal(console.error.mock.callCount(), 2);
});
