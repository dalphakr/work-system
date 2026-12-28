import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  barTicks,
  postedRange,
  reportColumns,
  valueTicks,
} from "../src/files/report-layout.ts";

test("weekly labels thin evenly from the first bar and stay inside the grid", () => {
  const widths = [31, 33, 38, 39, 40];
  const narrow = barTicks(196, widths);
  assert.equal(narrow.interval, 1);
  assert.equal(narrow.centers.at(-1), 176);
  assert.equal(barTicks(248, widths).interval, 0);
  assert.equal(barTicks(196, [34]).centers[0], 98);
  assert.equal(barTicks(100, [42, 42]).interval, 0);
  assert.equal(barTicks(99, [42, 42]).interval, 1);
});

test("the grid retains the weekly, filtered and single-category steps", () => {
  assert.deepEqual(
    valueTicks([21480, 10200]),
    [0, 5000, 10000, 15000, 20000, 25000],
  );
  assert.deepEqual(
    valueTicks([3960, 8200, 6880]),
    [0, 2000, 4000, 6000, 8000, 10000],
  );
  assert.deepEqual(valueTicks([1240]), [0, 500, 1000, 1500]);
  assert.deepEqual(valueTicks([-20, 25]), [-20, -10, 0, 10, 20, 30]);
});

test("every snap exposes complete fields including the final amount and status", () => {
  const channels = reportColumns(378, [78, 58, 85, 76, 118]);
  assert.deepEqual(channels.starts, [1, 3]);
  const orders = reportColumns(286, [54, 104, 62, 70, 82]);
  assert.deepEqual(orders.starts, [1, 3]);
  const narrow = reportColumns(286, [72, 56, 85, 76, 140]);
  assert.deepEqual(narrow.starts, [1, 3, 4]);
  for (const width of [234, 286, 368, 378, 650]) {
    for (const measured of [
      [128, 220, 114, 136, 178],
      [78, 58, 85, 76, 190],
      [300, 420, 58, 110, 54],
    ]) {
      const { sizes, starts } = reportColumns(width, measured);
      const pane = width - (sizes[0] ?? 0);
      assert.equal(sizes.length, measured.length);
      starts.forEach((start, index) => {
        const group = sizes.slice(start, starts[index + 1]);
        assert.equal(
          group.reduce((sum, n) => sum + n, 0),
          pane,
        );
        for (const [offset, size] of group.entries()) {
          const previous = index && offset === 0 ? 34 : 0;
          const next =
            index + 1 < starts.length && offset === group.length - 1 ? 34 : 0;
          assert.ok(size >= previous + next + 1);
          if (group.length > 1)
            assert.ok(
              size - previous - next >= (measured[start + offset] ?? 0),
            );
        }
      });
    }
  }
});

test("a short sheet reveals the whole query and only complete preceding posts", () => {
  // The query originally ends below the sheet. Its chart and the older
  // message at the channel edge must both stay outside the painted range.
  const ends = [220, 316, 364, 426, 642];
  const range = postedRange(404, 166, ends, [76, 10]);
  assert.deepEqual(range, { first: 76, last: 426, shift: -40 });
  assert.deepEqual(postedRange(200, 166, ends, [76]), {
    first: 166,
    last: 316,
    shift: -130,
  });
});

test("a partially scrolled source returns as a whole heading or leaves only the bar", () => {
  const ends = [72, 206, 285];
  assert.deepEqual(postedRange(114, -20, ends, []), {
    first: -20,
    last: 72,
    shift: 32,
  });
  assert.equal(postedRange(113, -20, ends, []), null);
  assert.equal(postedRange(12, 200, [254], []), null);
  assert.equal(postedRange(350, 180, [], []), null);
});

const ready: Extract<QueryBlockResult, { state: "ready" }> = {
  state: "ready",
  columns: [
    { name: "region", kind: "text", type: "text" },
    { name: "revenue", kind: "number", type: "numeric" },
  ],
  rows: [
    { key: "1", values: { region: "West", revenue: null }, threadCount: 0 },
    {
      key: "2",
      values: { region: "East", revenue: "1240.00" },
      threadCount: 0,
    },
    {
      key: "3",
      values: { region: "East", revenue: "9007199254740993.51" },
      threadCount: 0,
    },
  ],
  rowCount: 3,
  truncated: false,
};

test("untitled bars identify the plotted metric and preserve exact non-null values", async () => {
  const styles = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css")
        ? { format: "module", source: "", shortCircuit: true }
        : next(url, context);
    },
  });
  try {
    const { buildDocumentQueryChart } = await import("@work-system/markdown");
    const { reportPoints } = await import("../src/files/report-bars.tsx");
    const plot = buildDocumentQueryChart(ready, { x: "region", y: "revenue" });
    const points = reportPoints(plot, ready);
    assert.deepEqual(
      points.map(({ label, value }) => [label, value]),
      [
        ["East revenue", "1,240.00"],
        ["East revenue", "9,007,199,254,740,993.51"],
      ],
    );
    assert.equal(
      reportPoints(plot, ready, "Revenue by region")[0]?.label,
      "East",
    );
  } finally {
    styles.deregister();
  }
});

test("query detail numbers SQL source lines once and uses only the authorized result time and order", async () => {
  const styles = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css")
        ? { format: "module", source: "", shortCircuit: true }
        : next(url, context);
    },
  });
  try {
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
    });
    const { ResultBody } = await import("../src/files/report-screen.tsx");
    const sourceSql =
      "select region, revenue\n  from sales.orders\n where region is not null";
    const render = (
      time?: string,
      result: QueryBlockResult = ready,
      posted = false,
    ) =>
      renderToStaticMarkup(
        createElement(ResultBody, {
          posted,
          info: {
            block: {
              name: "totals",
              sql: sourceSql,
              sourceSql,
              dependencies: [],
              requiresCompilation: false,
            },
            result,
            time,
            refresh: () => assert.fail("Unexpected query refresh"),
          },
        }),
      );
    const absent = render();
    assert.equal(absent.match(/class="fr-sql-number"/g)?.length, 3);
    assert.match(absent, /2ch/);
    assert.match(absent, /3 rows/);
    assert.doesNotMatch(absent, /<time| · /);
    assert.match(absent, /NULL.*1,240\.00.*9,007,199,254,740,993\.51/s);
    const time = "2026-12-01T06:00:00.000Z";
    const stamped = render(time);
    assert.ok(stamped.includes(time));
    assert.match(stamped, /3 rows · /);
    const single = { ...ready, rowCount: 1, rows: ready.rows.slice(1, 2) };
    const posted = render(time, single, true);
    assert.match(posted, /1 row · /);
    assert.ok(posted.includes(time));
    assert.match(posted, /1,240\.00/);
    assert.equal(posted.match(/class="fr-sql-number"/g)?.length, 3);
    assert.doesNotMatch(render(undefined, single, true), /<time| · /);
    const empty = render(undefined, { ...ready, rows: [], rowCount: 0 }, true);
    assert.match(empty, /0 rows/);
    assert.match(empty, /No results/);
    assert.doesNotMatch(empty, /<table|<time| · /);
    const failure = render(
      time,
      { state: "error", message: "Column not found" },
      true,
    );
    assert.match(failure, /The query failed: Column not found\./);
    assert.match(failure, /fix the query on desktop/);
    const denied = render(time, { state: "no-access" }, true);
    assert.match(denied, /No access/);
    for (const status of [
      failure,
      denied,
      render(time, { state: "loading" }, true),
    ]) {
      assert.doesNotMatch(status, /<table|<time|fr-result-meta|1,240/);
    }
  } finally {
    Reflect.deleteProperty(globalThis, "window");
    styles.deregister();
  }
});
