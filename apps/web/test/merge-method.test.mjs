import assert from "node:assert/strict";
import test from "node:test";
import {
  preferredMergeMethod,
  saveMergeMethod,
} from "../src/features/projects/merge-method.ts";

test("a device remembers each project's choice while repository policy still takes precedence", (t) => {
  const stored = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "localStorage"));
  const methods = ["merge", "rebase"];
  assert.equal(preferredMergeMethod("ws", "one", methods), "merge");
  saveMergeMethod("ws", "one", "rebase");
  assert.equal(preferredMergeMethod("ws", "one", methods), "rebase");
  assert.equal(preferredMergeMethod("ws", "two", methods), "merge");
  assert.equal(preferredMergeMethod("ws", "one", ["merge"]), "merge");
  stored.clear();
  assert.equal(preferredMergeMethod("ws", "one", methods), "merge");
});
