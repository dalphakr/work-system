import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { readDocumentData } from "@work-system/protocol/reader-document";
import {
  postedSource,
  readDocument,
  remoteSource,
} from "../src/files/document-data.ts";

// The shared chart projection imports browser styles through the grid.
const styles = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css")
      ? { format: "module", source: "", shortCircuit: true }
      : next(url, context);
  },
});
const { buildDocumentQueryChart } = await import("@work-system/markdown");
styles.deregister();
const endpoint = {
  postMessage(_payload: string) {
    throw new Error("Unexpected native request");
  },
};
const phone = {
  webkit: { messageHandlers: { workSystemMobile: endpoint } },
  workSystemReceive(_message: string) {},
};
Object.defineProperty(globalThis, "window", {
  value: phone,
  configurable: true,
});
const { Workspace } = await import("../src/api.ts");
const workspace = () => new Workspace("https://fixture.example.test", "ios");
const now = "2026-12-27T00:00:00.000Z";
const post = {
  id: "post",
  isPrivate: false,
  deletedAt: null,
  createdAt: now,
  editedAt: null,
};
const query = {
  kind: "query",
  block: "counts",
  variables: { person: "Ada" },
} as const;
const source = { kind: "thread", threadId: "post", revision: now } as const;
const column = { type: "numeric", displayType: "number" };
const response = readDocumentData.output.parse({
  kind: "query",
  data: {
    columns: [
      { name: "label", type: "text", displayType: "text" },
      { name: "total", ...column },
      { name: "total", ...column },
      { name: "total (2)", ...column },
    ],
    rows: [
      ["A", "2", null, "9007199254740993"],
      ["A", "3", "1", "0"],
    ],
    truncated: true,
    resultAt: now,
    branch: "original",
  },
});

test("the native bridge reads only declared results from an identified revision", async (t) => {
  const send = t.mock.method(endpoint, "postMessage", (payload: string) => {
    const { id, op, name, body } = JSON.parse(payload);
    assert.equal(op, "command");
    assert.equal(name, "reader.documentData");
    assert.deepEqual(body, { source, request: query });
    queueMicrotask(() =>
      phone.workSystemReceive(
        JSON.stringify({ id, value: { status: 200, body: response } }),
      ),
    );
  });
  const api = workspace();
  const signal = new AbortController().signal;
  const result = await readDocument(api, source, query, signal);
  assert.equal(result.kind, "query");
  assert.equal(result.resultAt, now);
  const extra = { ...query, sql: "select 1" };
  await assert.rejects(readDocument(api, source, extra, signal), {
    code: "invalid_input",
  });
  assert.equal(send.mock.callCount(), 1);
  api.dispose();
});

test("only a visible posted revision or a remote Markdown blob is eligible", () => {
  assert.deepEqual(postedSource(post), source);
  assert.deepEqual(postedSource({ ...post, isPrivate: true }), source);
  assert.equal(postedSource({ ...post, deletedAt: now }), undefined);
  const editedAt = "2026-12-27T01:00:00.000Z";
  assert.equal(postedSource({ ...post, editedAt })?.revision, editedAt);
  const route = {
    projectId: "p",
    path: "reports/Status.MARKDOWN",
    line: 3,
    ref: "a".repeat(40),
  };
  const revision = "b".repeat(40);
  assert.equal(remoteSource(route), undefined);
  assert.equal(remoteSource(route, "main"), undefined);
  assert.equal(
    remoteSource({ ...route, path: "../draft.md" }, revision),
    undefined,
  );
  assert.equal(
    remoteSource({ ...route, refOrigin: { kind: "local-head" } }, revision),
    undefined,
  );
  assert.equal(
    remoteSource({ ...route, path: "Status.mdx" }, revision),
    undefined,
  );
  const bound = remoteSource(route, revision);
  assert.ok(bound);
  assert.equal("line" in bound, false);
  assert.equal(bound.revision, revision);
  assert.equal(bound.ref, route.ref);
  assert.ok(
    readDocumentData.input.safeParse({ source: bound, request: query }).success,
  );
});

test("one named result serves tables, values and charts without sending SQL", async (t) => {
  const api = workspace();
  const signal = new AbortController().signal;
  const call = t.mock.method(api, "call", async () => response);
  const result = await readDocument(api, source, query, signal);
  assert.deepEqual(call.mock.calls[0]?.arguments, [
    readDocumentData,
    { source, request: query },
    signal,
  ]);
  assert.equal(result.kind, "query");
  assert.equal(result.data.rowCount, 2);
  assert.equal(result.data.truncated, true);
  assert.deepEqual(result.data.rows[0]?.values, {
    label: "A",
    total: "2",
    "total (3)": null,
    "total (2)": "9007199254740993",
  });
  assert.deepEqual(
    buildDocumentQueryChart(result.data, { x: "label", y: "sum(total)" }).data,
    [{ category: "A", value: 5 }],
  );
});

test("dropdowns and metrics retain typed values and reject a mismatched response", async (t) => {
  const api = workspace();
  const signal = new AbortController().signal;
  const dropdown = { kind: "dropdown", inputId: "person" } as const;
  const metric = { kind: "metric", metric: "count" } as const;
  const choices = {
    kind: "dropdown",
    data: { truncated: false, options: [{ label: "No", value: false }] },
  };
  const card = {
    kind: "metric",
    data: {
      branch: "original",
      resultAt: now,
      label: "Count",
      value: "9007199254740993",
    },
  };
  const results = [choices, card, choices];
  t.mock.method(api, "call", async () =>
    readDocumentData.output.parse(results.shift()),
  );
  assert.deepEqual(await readDocument(api, source, dropdown, signal), choices);
  assert.deepEqual(await readDocument(api, source, metric, signal), card);
  await assert.rejects(
    readDocument(api, source, query, signal),
    /Unexpected document result/,
  );
});

test("two reads per workspace, with no delivery after abort or sign-out", async (t) => {
  const api = workspace();
  const releases: (() => void)[] = [];
  const call = t.mock.method(api, "call", async () => {
    await new Promise<void>((resolve) => releases.push(resolve));
    return response;
  });
  const read = (signal = new AbortController().signal) =>
    readDocument(api, source, query, signal);
  const cancelled = new AbortController();
  const first = read(),
    second = read(),
    queued = read(cancelled.signal),
    next = read();
  assert.equal(call.mock.callCount(), 2);
  cancelled.abort();
  await assert.rejects(queued, { name: "AbortError" });
  releases.shift()?.();
  await first;
  assert.equal(call.mock.callCount(), 3);
  const last = read();
  api.dispose();
  await assert.rejects(last, { name: "AbortError" });
  for (const release of releases) release();
  await Promise.all(
    [second, next].map((p) => assert.rejects(p, { name: "AbortError" })),
  );
  assert.equal(call.mock.callCount(), 3);
});
