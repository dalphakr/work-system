import assert from "node:assert/strict";
import test from "node:test";
import { deletionExcerpt } from "../src/modules/cloud-agents/deletion-excerpt.ts";

test("deletion preview counts omitted visible lines without including their content", () => {
  const first = "x".repeat(280);
  assert.deepEqual(deletionExcerpt(first), { excerpt: first });
  const data = deletionExcerpt([first, "rest", " ", "last"].join("\r\n"));
  assert.deepEqual(data, { excerpt: `${"x".repeat(279)}…`, moreLines: 2 });
  assert.deepEqual(deletionExcerpt(`${"x".repeat(278)}😀y`), {
    excerpt: `${"x".repeat(278)}…`,
  });
  assert.deepEqual(deletionExcerpt(`${"x".repeat(278)}\nsecond`), {
    excerpt: `${"x".repeat(278)}…`,
    moreLines: 1,
  });
});
