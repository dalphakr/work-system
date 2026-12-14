import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DescriptionDraft } from "../src/features/projects/description-draft.ts";

test("only the current PR generation can replace the original local draft after a resume", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const key = "author/issue/draft";
  const form = new DescriptionDraft(storage, key);
  storage.setItem(key, JSON.stringify({ body: "Own draft" }));
  const first = form.start(randomUUID(), "Own draft");
  const resumed = new DescriptionDraft(storage, key);
  assert.equal(resumed.owns(first), true);
  storage.setItem(key, JSON.stringify({ body: "Manually edited" }));
  assert.equal(resumed.owns(first), false);
  assert.equal(resumed.stop(), first.id);
  assert.equal(resumed.stop(), undefined);
  storage.setItem(key, JSON.stringify({ body: "Own draft" }));
  assert.equal(resumed.owns(first), false);
  const retry = resumed.start(randomUUID(), "Own draft");
  assert.equal(form.owns(first), false);
  assert.equal(form.owns(retry), true);
  const other = new DescriptionDraft(storage, "reviewer/issue/draft");
  assert.equal(other.owns(retry), false);
});
