import assert from "node:assert/strict";
import test from "node:test";
import { fileQueryEditors } from "../src/features/plugins/file-query-editors.ts";

test("a File result without its RDB invalidates the old editor token for that query", () => {
  const editors = fileQueryEditors();
  const query = { sql: "select 1", rdb: "warehouse", branch: "original" };
  const first = editors.record("total", query);
  const other = editors.record("summary", query);
  assert.deepEqual(editors.read("total", first), query);

  assert.equal(
    editors.record("total", { sql: "select 2", branch: "original" }),
    undefined,
  );
  assert.equal(editors.read("total", first), undefined);
  assert.deepEqual(editors.read("summary", other), query);

  const next = { ...query, sql: "select 3", rdb: "workspace" };
  const token = editors.record("total", next);
  assert.notEqual(token, first);
  assert.equal(editors.read("total", first), undefined);
  assert.deepEqual(editors.read("total", token), next);
  editors.clear();
  assert.equal(editors.read("total", token), undefined);
  assert.equal(editors.read("summary", other), undefined);
});
