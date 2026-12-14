import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
  logLevel: "error",
});
after(() => vite.close());
const { dataApplyPreview } = await vite.ssrLoadModule(
  "/src/features/conversations/agent-issue-approval.ts",
);

const cell = (text, type = "text") => ({ type, text });
const first = {
  op: "update",
  before: {
    id: cell("1", "integer"),
    name: cell("Planning"),
    note: cell(null),
  },
  after: { name: cell("Approved"), note: cell("NULL") },
};
const removed = {
  op: "delete",
  before: { id: cell("2", "integer") },
  after: null,
};
const inserted = {
  op: "insert",
  before: null,
  after: { name: cell("New row") },
};
const sample = [first, removed, inserted, inserted, inserted];
const params = {
  command: "data.apply",
  reason: "Apply the verified customer changes.",
  effect: {
    title: "Apply changes to Customer workspace?",
    rdbId: "613be871-4d0d-4b83-8f2c-951ddc0cb7bf",
    tables: [
      {
        schema: "public",
        table: "customers",
        insert: 4,
        update: 1,
        delete: 1,
        sample,
      },
    ],
    metricViews: [{ name: "daily_customers", operation: "edit" }],
  },
};

test("the Agent's apply approval shows the server's typed first five rows and full counts", () => {
  const card = dataApplyPreview(params);
  assert.equal(card?.title, "Apply changes to Customer workspace?");
  assert.equal(card.reason, params.reason);
  assert.deepEqual(card.irreversible, ["Delete 1 row"]);
  assert.deepEqual(card.affected, ["Edit metric view daily_customers"]);
  const [table] = card.tables;
  assert.equal(table.target.databaseName, "Customer workspace");
  assert.deepEqual(table.target.counts, { added: 4, modified: 1, deleted: 1 });
  assert.equal(table.rows.length, 5);
  assert.deepEqual(table.rows[0], {
    key: "0",
    change: "modified",
    values: { id: "1", name: "Approved", note: "NULL" },
    previousValues: { name: "Planning", note: null },
  });
  assert.deepEqual(table.rows[1].values, { id: "2" });
  assert.equal(table.rows[1].change, "deleted");
  assert.equal(table.rows[2].change, "added");
});

test("missing or invalid data apply preview values never become a typed approval", () => {
  assert.equal(
    dataApplyPreview({ ...params, command: "thread.update" }),
    undefined,
  );
  for (const sample of [
    [first],
    [
      { ...first, after: { name: "untyped" } },
      ...params.effect.tables[0].sample.slice(1),
    ],
  ]) {
    assert.equal(
      dataApplyPreview({
        ...params,
        effect: {
          ...params.effect,
          tables: [{ ...params.effect.tables[0], sample }],
        },
      }),
      undefined,
    );
  }
});
