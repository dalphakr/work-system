import assert from "node:assert/strict";
import test from "node:test";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import {
  fitColumns,
  groupDigits,
  holdRows,
  includesRecord,
  numeric,
  periodBounds,
} from "../src/data/values.tsx";

const id = {
  name: "id",
  type: "integer",
  primary_key: true,
  unique: true,
  nullable: false,
  description: null,
  default_value: null,
};
const label = { ...id, name: "name", type: "text", primary_key: false };
const money = { ...label, type: "numeric(25, 4)" };

test("table values keep precision, scale, and nonnumeric content", () => {
  assert.equal(
    groupDigits("-90071992547409931234.0009"),
    "-90,071,992,547,409,931,234.0009",
  );
  assert.equal(groupDigits("1220.00"), "1,220.00");
  assert.equal(groupDigits("0.0123"), "0.0123");
  assert.equal(groupDigits("3.0e8"), "3.0e8");
  assert.equal(groupDigits("1,504"), "1,504");
  assert.ok(numeric(money.type));
  assert.ok(!numeric("numeric[]"));
  assert.ok(!numeric("interval"));
});

test("a change in width or column visibility keeps the pinned key within the available space", () => {
  for (const width of [320, 402, 412, 710]) {
    const sizes = fitColumns([id, label, money], [900, 500, 320], width, 16);
    assert.equal(sizes[0], Math.round(width * 0.45));
    assert.equal(sizes[2], 220);
    assert.ok((sizes[1] ?? 0) >= 220);
    assert.deepEqual(fitColumns([id], [900], width, 16), [width]);
  }
  assert.deepEqual(
    fitColumns([id, label, money], [48, 54, 90], 402, 16),
    [76, 208, 118],
  );
});

test("metric periods include the local day and send an exclusive end across leap year boundaries", () => {
  const late = new Date(2024, 2, 1, 23, 59);
  assert.equal(periodBounds("All time", late), undefined);
  assert.deepEqual(periodBounds("Last 30 days", late), {
    from: "2024-02-01",
    to: "2024-03-02",
  });
  assert.deepEqual(periodBounds("Last 12 months", new Date(2024, 1, 28)), {
    from: "2023-02-28",
    to: "2024-02-29",
  });
  assert.deepEqual(periodBounds("Last 30 days", new Date(2026, 0, 2)), {
    from: "2025-12-04",
    to: "2026-01-03",
  });
});

test("opening a record does not retain its old reference when a live response masks only that cell", () => {
  const original: OriginalRowsPage["rows"][number] = {
    rowKey: null,
    thread_count: 0,
    branch_status: null,
    values: { owner: "A" },
  };
  const page = (row: typeof original, relationOid = 9): OriginalRowsPage => ({
    rows: [row],
    relationOid,
    row_count: 1,
    count_kind: "exact",
    next_cursor: null,
  });
  const countOnly = { ...original, thread_count: 1 };
  const edit = { ...original, values: { owner: "B" } };
  const hidden: typeof original = {
    ...original,
    references: { owner: { state: "restricted" } },
  };
  const deleted: typeof original = {
    ...original,
    references: { owner: { state: "deleted" } },
  };
  assert.equal(includesRecord([countOnly], original), true);
  assert.equal(holdRows([page(original)], [page(countOnly)]), false);
  assert.equal(holdRows([page(original)], [page(edit)]), true);
  assert.equal(holdRows([page(original)], [page(edit, 10)]), false);
  assert.equal(holdRows([page(original)], undefined), false);
  assert.equal(includesRecord([], original), false);
  for (const current of [hidden, deleted]) {
    assert.equal(includesRecord([current], original), false);
    assert.equal(holdRows([page(original)], [page(current)]), false);
    assert.equal(holdRows([page(edit)], [page(current)]), false);
  }
});
