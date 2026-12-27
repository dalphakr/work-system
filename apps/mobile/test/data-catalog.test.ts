import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { liveRefresh } from "../src/live-refresh.ts";

type Request = {
  id: string;
  op: string;
  name: string;
  body: { rdb: string; branch?: string; schema: string };
};
const running = new Map<string, Request>();
const sent: Request[] = [];
const device = {
  workSystemReceive(_message: string) {},
  WorkSystemMobile: {
    postMessage(payload: string) {
      const message: Request = JSON.parse(payload);
      if (message.op === "cancel") {
        running.delete(message.id);
        return;
      }
      sent.push(message);
      running.set(message.id, message);
    },
  },
};
Object.defineProperty(globalThis, "window", {
  value: device,
  configurable: true,
});
const { Workspace } = await import("../src/api.ts");
const { tableQueries, tableResults, metricResults } = await import(
  "../src/data/catalog-search.ts"
);

function reply(schema: string, status = 200) {
  const req = [...running.values()].find((r) => r.body.schema === schema);
  assert.ok(req);
  running.delete(req.id);
  const table = {
    name: "orders",
    oid: 1,
    kind: "table",
    description: null,
    thread_count: 2,
    estimated_rows: null,
    branch_status: null,
  };
  const body =
    status === 200
      ? {
          tables: [
            table,
            { ...table, name: "order_totals", oid: 2, kind: "view" },
          ],
        }
      : {
          error: {
            code: status === 404 ? "not_found" : "timeout",
            message: "Unable to load this list.",
          },
        };
  device.workSystemReceive(
    JSON.stringify({ id: req.id, value: { status, body } }),
  );
}

function search(names: string[]) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 20000 } },
  });
  const api = new Workspace("https://reader.example.test", "android");
  const schemas = names.map((name) => ({ name }));
  const route = {
    kind: "database" as const,
    rdbId: randomUUID(),
    branch: randomUUID(),
  };
  const options = tableQueries(api, route, schemas);
  const watchers = options.map((option) => new QueryObserver(cache, option));
  const leave = watchers.map((watcher) => watcher.subscribe(() => {}));
  return {
    api,
    cache,
    route,
    options,
    results: (term: string) =>
      tableResults(
        schemas,
        watchers.map((w) => w.getCurrentResult()),
        term,
      ),
    stop() {
      for (const unsub of leave) unsub();
      cache.clear();
      api.dispose();
    },
  };
}

test("database search keeps other schemas and retries only the failed list on the same branch", async (t) => {
  const s = search(["sales", "marketing", "support", "other"]);
  t.after(() => s.stop());
  assert.equal(running.size, 3);
  reply("sales");
  reply("marketing", 503);
  await setImmediate();
  const partial = s.results("order");
  assert.equal(partial.pending, true);
  assert.deepEqual(
    partial.rows.map((r) => [r.schema, r.table.kind]),
    [
      ["sales", "table"],
      ["sales", "view"],
    ],
  );
  assert.deepEqual(
    partial.failures.map((f) => f.schema),
    ["marketing"],
  );
  reply("other");
  reply("support");
  await setImmediate();
  const before = sent.length;
  assert.equal(s.results("missing").pending, false);
  assert.equal(s.results("totals").rows.length, 3);
  partial.failures[0]?.retry();
  assert.equal(sent.length, before + 1);
  assert.deepEqual(sent.at(-1)?.body, {
    rdb: s.route.rdbId,
    branch: s.route.branch,
    schema: "marketing",
  });
  reply("marketing");
  await setImmediate();
  assert.deepEqual(
    s.results("totals").rows.map((r) => r.schema),
    ["sales", "marketing", "support", "other"],
  );
  assert.equal(s.results("missing").failures.length, 0);
  assert.ok(sent.every((req) => req.name === "table.list"));
});

test("an access change during a list read rechecks it and suppresses its old rows", async (t) => {
  const s = search(["warehouse"]);
  const live = liveRefresh(s.cache, () => true);
  t.after(() => {
    live.dispose();
    s.stop();
  });
  live.invalidate(new Set(["data"]));
  reply("warehouse");
  await setImmediate();
  reply("warehouse", 404);
  await setImmediate();
  const hidden = s.results("order");
  assert.equal(hidden.rows.length, 0);
  assert.ok(hidden.deniedAt > 0);
  hidden.failures[0]?.retry();
  reply("warehouse");
  await setImmediate();
  assert.equal(s.results("order").rows.length, 2);
  assert.equal(s.results("order").deniedAt, 0);
});

test("clearing a large search or ending its session cancels running and queued native calls", async () => {
  const names = Array.from({ length: 240 }, (_, i) => `region_${i}`);
  for (const deactivate of ["navigation", "session"]) {
    const before = sent.length;
    const s = search(names);
    try {
      assert.equal(running.size, 3);
      if (deactivate === "session") s.api.dispose();
      else s.stop();
      await setImmediate();
      assert.equal(running.size, 0);
      assert.equal(sent.length - before, 3);
    } finally {
      s.stop();
    }
  }
});

test("a metric name or label finds its view once and keeps all of the view's labels", () => {
  const common = {
    rdbId: randomUUID(),
    viewName: "Monthly revenue",
    description: "",
  };
  const metrics = [
    { ...common, name: "count_orders", label: "Orders" },
    { ...common, name: "avg", label: "Average order value" },
  ];
  for (const term of ["count_orders", "order", "revenue"]) {
    const views = metricResults(metrics, term);
    assert.equal(views.length, 1);
    assert.deepEqual(views[0]?.labels, ["Orders", "Average order value"]);
  }
});
