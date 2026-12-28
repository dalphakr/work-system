import assert from "node:assert/strict";
import test from "node:test";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import {
  chipLayout,
  edgeFade,
  fitColumns,
  groupDigits,
  holdRows,
  includesRecord,
  keyLines,
  numeric,
  periodBounds,
  sortOffset,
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
    assert.equal(sizes[1], 220);
    assert.deepEqual(fitColumns([id], [900], width, 16), [width]);
  }
  assert.deepEqual(
    fitColumns([id, label, money], [48, 54, 90], 402, 16),
    [76, 208, 118],
  );
});

test("the right edge fills a partial amount with adjacent text and retains text previews", () => {
  const columns = [id, label, label, money];
  assert.deepEqual(
    fitColumns(columns, [48, 98, 61, 58], 320, 16),
    [76, 122, 122, 86],
  );
  assert.deepEqual(
    fitColumns(columns, [48, 98, 97, 58], 320, 16),
    [76, 122, 122, 86],
  );
  assert.deepEqual(
    fitColumns(columns, [48, 98, 125, 58], 384, 16),
    [76, 122, 186, 86],
  );
  assert.deepEqual(
    fitColumns([id, money, label], [48, 190, 100], 320, 16),
    [76, 214, 128],
  );
  assert.deepEqual(
    fitColumns([id, label, label], [48, 196, 80], 320, 16),
    [76, 196, 108],
  );
  assert.deepEqual(
    fitColumns([id, label, label], [144, 196, 80], 320, 16),
    [144, 128, 108],
  );
});

test("a menu sort reveals the column once beside the key and leaves visible columns in place", () => {
  const widths = [76, 122, 85, 88, 106, 220];
  assert.equal(sortOffset(widths, 3, 0, 320), 122);
  assert.equal(sortOffset(widths, 3, 0, 402), 0);
  assert.equal(sortOffset(widths, 3, 0, 412), 0);
  assert.equal(sortOffset(widths, 3, 207, 320), 207);
  assert.equal(sortOffset(widths, 1, 207, 320), 0);
  assert.equal(sortOffset(widths, 0, 122, 320), 122);
  assert.equal(sortOffset(widths, -1, 122, 320), 122);
  assert.equal(sortOffset(widths, 5, 0, 320), 377);
  assert.equal(edgeFade(widths, 320), 32);
  assert.equal(edgeFade(widths, 371), 0);
  assert.equal(edgeFade(widths, 381), 10);
  assert.equal(edgeFade(widths, 402), 31);
  assert.equal(edgeFade(widths, 697), 0);
});

test("the toolbar changes all three controls together at scaled width boundaries", () => {
  for (const scale of [1, 1.5, 2]) {
    for (const reset of [false, true]) {
      const full = (reset ? 388 : 314) * scale;
      const labels = (reset ? 280 : 220) * scale;
      assert.equal(chipLayout(full, scale, reset), "full");
      assert.equal(chipLayout(full - 1, scale, reset), "labels");
      assert.equal(chipLayout(labels, scale, reset), "labels");
      assert.equal(chipLayout(labels - 1, scale, reset), "icons");
    }
  }
});

test("large text keeps the next amount beyond the first two snaps and reveals it on sort", () => {
  const columns = [id, label, label, money, label];
  const measured = [88, 206, 118, 124, 170];
  const widths = fitColumns(columns, measured, 320, 16, true);
  assert.deepEqual(widths, [116, 204, 204, 148, 198]);
  const empty = fitColumns(columns, [88, 134, 116, 110, 88], 320, 16, true);
  assert.deepEqual(empty.slice(0, 2), widths.slice(0, 2));
  assert.equal(edgeFade(widths, 320), 0);
  assert.equal(edgeFade(widths, 524), 0);
  assert.equal(sortOffset(widths, 3, 0, 320), 408);
  assert.equal(sortOffset(widths, 3, 408, 320), 408);
  assert.equal(edgeFade(widths, 728), 32);
  assert.equal(edgeFade(widths, 870), 0);
  assert.deepEqual(fitColumns(columns, measured, 320, 16, true), widths);
  assert.equal(fitColumns([id, label], [540, 300], 320, 16, true)[0], 176);
  assert.equal(fitColumns([id, label], [540, 300], 412, 16, true)[0], 227);
});

test("large pinned keys drop whole leading tokens while keeping distinct suffixes intact", () => {
  const measure = (value: string) => Array.from(value).length;
  for (const suffix of ["BAY-001", "BAY-002", "PARK-007"]) {
    const key = `NORTH-008-04-${suffix}`;
    assert.deepEqual(keyLines(key, 9, measure), { prefix: "…008-04-", suffix });
    assert.deepEqual(
      keyLines(key, 12, measure, (v) => measure(v) * 0.8),
      {
        prefix: "NORTH-008-04-",
        suffix,
      },
    );
    assert.equal(keyLines(key, 22, measure), undefined);
    assert.equal(keyLines(key, 5, measure), undefined);
  }
  assert.equal(keyLines("0000000000000004", 10, measure), undefined);
  assert.equal(keyLines("M-345", 4, measure), undefined);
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
