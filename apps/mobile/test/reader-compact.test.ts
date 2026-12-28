import assert from "node:assert/strict";
import test from "node:test";
import { linkedPreview, rowAddress } from "../src/data/read.ts";
import { firstTableComment, largeReaderText } from "../src/reader-text.ts";

test("compact metric controls require both large text and a short viewport", () => {
  assert.equal(largeReaderText(23, 640, true), false);
  assert.equal(largeReaderText(24, 699, true), true);
  assert.equal(largeReaderText(32, 700, true), false);
  assert.equal(largeReaderText(32, 640, true), true);
  assert.equal(largeReaderText(32, 915, false), true);
  assert.equal(largeReaderText(16, 640, false), false);
});

test("the first table comment names the table but excludes a row or other discussion", () => {
  const data = { rdb: "db", schema: "billing", table: "Open orders" };
  assert.equal(
    firstTableComment({ kind: "data", data }),
    "Comment on Open orders",
  );
  assert.equal(
    firstTableComment({
      kind: "data",
      data,
      anchor: { columns: [{ name: "id", type: "integer" }], values: ["12"] },
    }),
    undefined,
  );
  assert.equal(
    firstTableComment({ kind: "data", data: { rdb: "db", schema: "billing" } }),
    undefined,
  );
  assert.equal(
    firstTableComment({
      kind: "data",
      data: { rdb: "db", metric_view: "Revenue" },
    }),
    undefined,
  );
  assert.equal(firstTableComment(), undefined);
});

const row = {
  row_anchor: {
    columns: [{ name: "number", type: "text" }],
    values: ["INV-008"],
  },
  values: {
    number: "INV-008",
    account: "45",
    amount: "1240.00",
    status: "Paid",
    issued: "2026-06-11",
  },
};
const groups = [["account"]];

test("a linked date has its own line without changing its day, amount scale or row key", () => {
  const { number, account, amount, status, issued } = row.values;
  for (const values of [
    row.values,
    { issued, status, account, number, amount },
  ]) {
    const item = { ...row, values };
    assert.deepEqual(linkedPreview(item, groups, true), {
      title: number,
      summary: "1,240.00 · Paid",
      date: issued,
    });
    assert.deepEqual(rowAddress(item), [number]);
    assert.equal(item.values.amount, "1240.00");
  }
  assert.deepEqual(linkedPreview(row, groups), {
    title: number,
    summary: "1,240.00 · Paid · 2026-06-11",
  });
});

test("a protected cell or a timestamp cannot become a visible date line", () => {
  assert.deepEqual(
    linkedPreview(
      {
        ...row,
        references: { issued: { state: "restricted" } },
      },
      groups,
      true,
    ),
    { title: "INV-008", summary: "1,240.00 · Paid · Restricted" },
  );
  const stamp = "2026-06-11T00:00:00Z";
  assert.deepEqual(
    linkedPreview(
      {
        ...row,
        values: { ...row.values, issued: stamp },
      },
      groups,
      true,
    ),
    { title: "INV-008", summary: `1,240.00 · Paid · ${stamp}` },
  );
});
