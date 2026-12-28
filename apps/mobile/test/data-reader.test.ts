import assert from "node:assert/strict";
import test from "node:test";
import type { OriginalRowsPage } from "@work-system/protocol/rdb-structure";
import {
  alignColumnStops,
  baselineOffsets,
  chipLayout,
  edgeFade,
  fitColumns,
  groupDigits,
  holdRows,
  includesRecord,
  keyLines,
  keyParts,
  labelFit,
  nameParts,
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

test("the last stop fits whole fields and preserves the preceding amount", () => {
  const columns = [id, label, label, money, label, label];
  const preferred = [76, 122, 85, 86, 85, 220];
  for (const viewport of [402, 412]) {
    const widths = alignColumnStops(columns, preferred, viewport);
    assert.deepEqual(widths, [76, 122, 85, 86, 85, viewport - 76 - 85]);
    const end = widths.reduce((sum, w) => sum + w, 0) - viewport;
    assert.equal(end, 293);
    // Swiping back one column aligns the amount with the pinned key.
    // Choosing Total in the sort menu also leaves the region in view.
    assert.equal(end - (widths[3] ?? 0), 207);
    assert.equal(sortOffset(widths, 3, end, viewport), 122);
    assert.equal(sortOffset(widths, 5, 0, viewport), end);
    assert.equal(edgeFade(widths, end + viewport), 0);
  }
  assert.equal(preferred[5], 220);
  const large = [116, 204, 204, 148];
  assert.deepEqual(
    alignColumnStops(columns.slice(0, 4), large, 320),
    [116, 204, 204, 204],
  );
  assert.deepEqual(
    alignColumnStops([id, label, money], [76, 220, 220], 320),
    [76, 244, 244],
  );
  assert.deepEqual(
    alignColumnStops([id, money, money], [76, 80, 86], 402),
    [76, 80, 86],
  );
});

test("at each settled header the moving lane has no partial number", () => {
  const columns = [id, label, money, money, label, money, label];
  for (const viewport of [320, 360, 375, 402, 412, 710]) {
    for (let count = 2; count <= columns.length; count++) {
      const visible = columns.slice(0, count);
      const sizes = fitColumns(
        visible,
        [48, 154, 128, 62, 183, 141, 112],
        viewport,
        16,
      );
      const widths = alignColumnStops(visible, sizes, viewport);
      const lane = viewport - (widths[0] ?? 0);
      const extent = widths.slice(1).reduce((sum, w) => sum + w, 0) - lane;
      assert.equal(widths[0], sizes[0]);
      let startAt = 0;
      for (let i = 1; i < widths.length && startAt < extent; i++) {
        let remaining = lane;
        for (let j = i; j < widths.length && remaining > 0; j++) {
          if (visible[j] === money) assert.ok((widths[j] ?? 0) <= remaining);
          remaining -= widths[j] ?? 0;
        }
        startAt += widths[i] ?? 0;
      }
      if (extent > 0) assert.equal(startAt, extent);
    }
  }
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

test("paired keys keep the complete prefix and names split only at a spaced separator", () => {
  const value = "NORTH-008-04-PARK-007";
  const parts = keyParts(value);
  assert.ok(parts);
  assert.deepEqual(parts, { prefix: "NORTH-008-04-", suffix: "PARK-007" });
  assert.equal(parts.prefix + parts.suffix, value);
  assert.deepEqual(nameParts("West · Trail · Upper"), {
    qualifier: "West",
    name: "Trail · Upper",
  });
  for (const name of ["West·East", "West · ", " · East", "Winter park"])
    assert.equal(nameParts(name), undefined);
});

test("the name and its header borrow four units only when a qualifier then fits", () => {
  const key = { ...label, name: "trail_id" };
  const title = { ...label, name: "trail" };
  const row: OriginalRowsPage["rows"][number] = {
    rowKey: null,
    thread_count: 0,
    branch_status: null,
    values: { trail_id: "PINE-009-03-LAKE-01", trail: "Upper valley · North" },
  };
  const measure = (text: string) => text.length * 15;
  const caption = (text: string) => text.length * 14;
  const fit = (width: number, item = row, name = title) =>
    labelFit([key, name], [item], width, 16, true, measure, caption);
  // Both captions measure 168. The identifier needs 196 including padding.
  assert.deepEqual(fit(392), { width: 196, compact: false });
  assert.deepEqual(fit(391), { width: 196, compact: true });
  assert.deepEqual(fit(388), { width: 196, compact: true });
  assert.deepEqual(fit(387), { width: 196, compact: false });
  assert.deepEqual(fit(320), { width: 140, compact: false });
  assert.equal(fit(392, row, { ...title, name: "notes" }), undefined);
  assert.equal(
    fit(392, { ...row, references: { trail: { state: "restricted" } } }),
    undefined,
  );
  assert.equal(
    fit(392, { ...row, references: { trail_id: { state: "deleted" } } }),
    undefined,
  );
  assert.equal(
    fit(392, { ...row, values: { ...row.values, trail: "Evergreen" } })?.width,
    196,
  );
});

test("the final suffix baseline anchors wrapped and unqualified neighbors", () => {
  for (const [key, name, next] of [
    [58, 58, 26],
    [58, 90, 26],
    [88, 56, 26],
    [88.5, undefined, 26.75],
  ] as const) {
    const offsets = baselineOffsets(key, name, next);
    const line = key + offsets.key;
    assert.equal(next + offsets.next, line);
    if (name === undefined) assert.equal(offsets.name, 0);
    else assert.equal(name + offsets.name, line);
    assert.equal(Math.min(offsets.key, offsets.name), 0);
  }
});

test("both name and next label snap beside the same key without exposing a sliver", () => {
  const columns = [id, label, label, label];
  for (const [viewport, large, pin] of [
    [320, true, 171],
    [402, true, 206],
    [412, true, 206],
    [402, false, 181],
  ] as const) {
    const lane = viewport - pin;
    const widths = fitColumns(
      columns,
      [450, 600, lane - 24 - 47, 200],
      viewport,
      16,
      large,
      pin,
    );
    assert.deepEqual(widths.slice(0, 3), [pin, lane, lane]);
    assert.equal(edgeFade(widths, viewport), 0);
    assert.equal(edgeFade(widths, viewport + lane), 0);
    assert.equal(sortOffset(widths, 2, 0, viewport), lane);
    assert.equal(sortOffset(widths, 1, lane, viewport), 0);
  }
  assert.deepEqual(
    fitColumns(columns, [450, 600, 124, 200], 402, 16, true, 206),
    [206, 196, 148, 220],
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
