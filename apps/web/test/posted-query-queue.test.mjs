import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { CommandError } from "../src/api.ts";
import {
  readPostedQuery,
  readUpdatedPostedQuery,
} from "../src/features/conversations/posted-query-queue.ts";

test("document reads share two slots and skip requests abandoned while waiting", async () => {
  const signal = new AbortController().signal;
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const starts = [];
  const read = (name, wait, current = signal) =>
    readPostedQuery(current, async () => {
      starts.push(name);
      return wait.promise;
    });
  const a = read("direct", first);
  const b = read("indirect", second);
  const old = new AbortController();
  const cancelled = read("old input", first, old.signal);
  const options = read("options", first);
  const other = read("unrelated", first);
  old.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual(starts, ["direct", "indirect"]);
  second.reject(new Error("revoked"));
  await assert.rejects(b, /revoked/);
  assert.deepEqual(starts, ["direct", "indirect", "options"]);
  first.resolve();
  await Promise.all([a, options, other]);
  assert.deepEqual(starts, ["direct", "indirect", "options", "unrelated"]);
});

test("an updated post waits for a busy database and leaves other conflicts visible", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signal = new AbortController().signal;
  const busy = new CommandError(
    "conflict",
    "Database is busy. Try again.",
    409,
  );
  let attempts = 0;
  const ready = readUpdatedPostedQuery(signal, async () => {
    if (++attempts < 3) throw busy;
    return "version two";
  });
  await setImmediate();
  assert.equal(attempts, 1);
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(attempts, 2);
  t.mock.timers.tick(2000);
  assert.equal(await ready, "version two");
  assert.equal(attempts, 3);

  const conflict = new CommandError(
    "conflict",
    "The branch row has changed.",
    409,
  );
  await assert.rejects(
    readUpdatedPostedQuery(signal, async () => {
      throw conflict;
    }),
    (error) => error === conflict,
  );
});

test("revoking an updated post read cancels its pending database retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const access = new AbortController();
  const busy = new CommandError(
    "conflict",
    "Database is busy. Try again.",
    409,
  );
  let attempts = 0;
  const rejected = assert.rejects(
    readUpdatedPostedQuery(access.signal, async () => {
      attempts++;
      throw busy;
    }),
    { name: "AbortError" },
  );
  await setImmediate();
  access.abort();
  await rejected;
  t.mock.timers.tick(3000);
  assert.equal(attempts, 1);
});
