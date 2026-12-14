import assert from "node:assert/strict";
import test from "node:test";
import { RunLog } from "../src/run-log.ts";

test("native web searches retain reported queries and links in the original item", () => {
  const log = new RunLog();
  let seq = 0;
  const apply = (id, method, fields) =>
    log.apply({
      seq: ++seq,
      kind: "notification",
      method,
      nativeThreadId: "thread",
      nativeTurnId: "turn",
      nativeRequestId: null,
      itemId: id,
      createdAt: "2026-01-01T00:00:00Z",
      payload: { item: { id, type: "webSearch", ...fields } },
    }).entry;
  const first = apply("search", "item/started", {
    query: "",
    action: null,
    results: null,
  });
  assert.equal(first.kind, "web_search");
  assert.deepEqual(first.detail, {});
  const url = "https://example.invalid/news";
  const completed = apply("search", "item/completed", {
    query: "one ...",
    action: { type: "search", query: null, queries: ["one", "two"] },
    results: [
      { type: "text_result", url, title: "News", snippet: "Result body" },
      { type: "text_result", url: url + "/next" },
      { type: "future_result", ref_id: "turn0search2" },
      null,
    ],
  });
  assert.equal(completed.seq, first.seq);
  assert.equal(completed.revision, 2);
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.detail, {
    query: "one\ntwo",
    sources: [{ url, title: "News" }, { url: url + "/next" }],
  });
  assert.deepEqual(
    apply("no-results", "item/completed", {
      query: "three",
      action: { type: "search", query: "three", queries: null },
      results: null,
    }).detail,
    { query: "three" },
  );
  assert.deepEqual(
    apply("open", "item/completed", {
      query: url,
      action: { type: "openPage", url },
      results: [{ url, title: "News" }],
    }).detail,
    {
      openedPages: [{ url, title: "News" }],
      sources: [{ url, title: "News" }],
    },
  );
  assert.deepEqual(
    apply("find", "item/completed", {
      query: "display label",
      action: { type: "findInPage", pattern: "four", url },
      results: [],
    }).detail,
    { query: "four", openedPages: [{ url }] },
  );
  assert.equal(log.rows.length, 4);
});
