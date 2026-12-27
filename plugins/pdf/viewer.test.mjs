import assert from "node:assert/strict";
import test from "node:test";
import { controls, headerActions } from "./commands.ts";
import {
  firstPage,
  layoutPages,
  paper,
  rowFor,
  stepZoom,
  visibleRows,
  wheelTurn,
} from "./layout.ts";
import { measure, readPosition, remember, restore } from "./position.ts";

const a4 = { width: 595.2756, height: 841.8898 };
const area = { width: 966, height: 768 };
const initial = { view: "continuous", zoom: "auto", rotation: 0 };
function pages(settings = {}, size = area, total = 6) {
  return layoutPages(total, () => a4, size, { ...initial, ...settings }, 5);
}

test("automatic scale, fit and rotation use the actual pages viewport", () => {
  assert.deepEqual(paper(a4, 0), { width: 794, height: 1123 });
  assert.deepEqual(paper(a4, 90), { width: 1123, height: 794 });
  const percent = (settings, size) =>
    Math.round(pages(settings, size).rows[0].scale * 100);
  assert.equal(percent({}), 100);
  assert.equal(percent({ view: "two" }), 57);
  assert.equal(percent({ rotation: 90 }), 82);
  assert.equal(percent({ zoom: "fit-page" }), 64);
  assert.equal(percent({ zoom: "fit-width" }), 116);
  assert.equal(percent({}, { width: 478, height: 662 }), 54);
  assert.equal(percent({}, { width: 600, height: 648 }), 70);
  assert.equal(pages({ zoom: 1 }, { width: 480, height: 500 }).width, 842);
});

test("two pages share a scale, even requests land on the left, and a final odd page fits", () => {
  const layout = pages({ view: "two" }, area, 5);
  assert.equal(firstPage(4, "two"), 3);
  assert.equal(firstPage(4, "continuous"), 4);
  assert.deepEqual(
    rowFor(layout, 4, "two").sheets.map((sheet) => sheet.page),
    [3, 4],
  );
  assert.equal(
    layout.rows[0].sheets[1].left,
    layout.rows[0].sheets[0].width + 16,
  );
  assert.equal(layout.rows[2].sheets.length, 1);
  assert.equal(layout.rows[2].scale, layout.rows[0].scale);
  assert.equal(layout.width, area.width);
});

test("mixed crop boxes and orientations preserve aspect and the next row clears both sheets", () => {
  const sizes = [a4, { width: 860, height: 430 }, { width: 425, height: 680 }];
  for (const rotation of [0, 90, 180, 270]) {
    const result = layoutPages(
      3,
      (n) => sizes[n - 1],
      area,
      { ...initial, view: "two", rotation },
      1,
    );
    const [left, right] = result.rows[0].sheets;
    assert.equal(
      result.rows[1].top,
      24 + Math.max(left.height, right.height) + 16,
    );
    assert.ok(right.left + right.width <= area.width - 48);
    assert.ok(
      Math.abs(right.width / right.height - (rotation % 180 ? 0.5 : 2)) < 0.01,
    );
  }
});

test("an oversized single sheet scrolls before a new wheel input turns the page", () => {
  const layout = pages({ view: "single", zoom: 1 });
  assert.equal(layout.rows.length, 1);
  assert.equal(layout.rows[0].sheets[0].page, 5);
  const end = layout.height - area.height;
  assert.equal(end, 403);
  assert.equal(layout.rows[0].top, 24);
  assert.equal(wheelTurn(0, end, 290), 0);
  assert.equal(wheelTurn(290, end, 290), 0);
  assert.equal(wheelTurn(end, end, 290), 1);
  assert.equal(wheelTurn(end, end, -290), 0);
  assert.equal(wheelTurn(0, end, -290), -1);
  assert.equal(wheelTurn(0, end, 0), 0);
  const big = pages({ view: "single", zoom: 1.5, rotation: 90 });
  assert.equal(big.rows[0].top, 24);
  assert.equal(big.width, big.rows[0].width + 48);
  assert.equal(big.height, big.rows[0].height + 48);
});

test("continuous and thumbnail windows only include nearby sheets on a long document", () => {
  for (const thumbs of [false, true]) {
    const layout = layoutPages(10000, () => a4, area, initial, 1, thumbs);
    for (const number of [1, 3333, 9999, 10000]) {
      const rows = visibleRows(
        layout,
        layout.rows[number - 1].top,
        area.height,
      );
      assert.ok(rows.some((row) => row.sheets[0].page === number));
      assert.ok(rows.length <= (thumbs ? 11 : 4));
    }
  }
});

test("the 35% reading point and horizontal scroll survive restored zoom and corrected page sizes", () => {
  const settings = { ...initial, zoom: 1.5 };
  const layout = pages(settings);
  const top = layout.rows[3].top + 165;
  const anchor = measure(layout, area, top, 90);
  assert.equal(anchor.page, 4);
  assert.equal(anchor.atTop, false);
  const saved = restore(layout, area, settings, anchor);
  assert.ok(Math.abs(saved.top - top) < 1);
  assert.ok(Math.abs(saved.left - 90) < 1);
  const corrected = layoutPages(
    6,
    (n) => (n === 2 ? { width: 595, height: 420 } : a4),
    area,
    settings,
    1,
  );
  const next = restore(corrected, area, settings, anchor);
  assert.ok(Math.abs(next.top - corrected.rows[3].top - 165) < 1);
  const aligned = restore(corrected, area, settings, {
    ...anchor,
    atTop: true,
  });
  assert.equal(aligned.top, corrected.rows[3].top - 24);
  const boundary = layout.rows[1].top - area.height * 0.35;
  assert.equal(measure(layout, area, boundary - 1, 0).page, 1);
  assert.equal(measure(layout, area, boundary + 1, 0).page, 2);
});

test("zoom steps start at the drawn scale, including between presets", () => {
  assert.equal(stepZoom(54, 1), 0.67);
  assert.equal(stepZoom(54, -1), 0.5);
  assert.equal(stepZoom(100, 1), 1.1);
  assert.equal(stepZoom(110, -1), 1);
  assert.equal(stepZoom(400, 1), 4);
  assert.equal(stepZoom(25, -1), 0.25);
});

test("header, overflow and floating controls share commands without duplicating actions", () => {
  const actions = [];
  const tools = controls({
    settings: initial,
    page: 3,
    total: 6,
    percent: 57,
    thumbnails: true,
    finding: false,
    change: (value) => actions.push(value),
    jump: (value) => actions.push(value),
    find: () => actions.push("find"),
    zoomBy: (value) => actions.push(value),
  });
  const full = headerActions(tools, false, false);
  const compact = headerActions(tools, false, true);
  const narrow = headerActions(tools, true, true);
  assert.deepEqual(
    narrow.map((item) => item.id),
    ["rotate", "find"],
  );
  assert.deepEqual(
    compact.filter((item) => !item.placement).map((item) => item.id),
    ["rotate"],
  );
  assert.ok(full.every((item) => item.placement === "toolbar"));
  assert.equal(full.length, new Set(full.map((item) => item.id)).size);
  assert.deepEqual(full.find((item) => item.counter).counter, {
    current: 3,
    total: 6,
  });
  assert.ok(
    full
      .filter((item) => item.menu === "Zoom")
      .every((item) => item.menuValue === "57%"),
  );
  full.find((item) => item.id === "page").run(5);
  full.find((item) => item.id === "two").run();
  narrow[0].run();
  narrow[1].run();
  tools.zoom.find((item) => item.label === "Fit page").run();
  assert.deepEqual(actions, [
    5,
    { view: "two" },
    { rotation: 90 },
    "find",
    { zoom: "fit-page" },
  ]);
});

test("position storage is JSON-safe with automatic thumbnails and rejects a stale page", () => {
  let writes = 0;
  globalThis.window = {
    openai: {
      widgetState: null,
      async setWidgetState(data) {
        this.widgetState = data;
        writes++;
      },
    },
  };
  try {
    const anchor = { page: 4, atTop: false, x: 0.15, y: 0.6 };
    remember(anchor, { ...initial, thumbnails: undefined });
    const saved = window.openai.widgetState;
    assert.equal(writes, 1);
    assert.deepEqual(saved, JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(readPosition(6, 4), saved);
    assert.equal(readPosition(6, 3), undefined);
    assert.equal(readPosition(3), undefined);
    remember(anchor, {
      ...initial,
      thumbnails: false,
      rotation: 90,
      zoom: "fit-width",
    });
    assert.equal(readPosition(6).thumbnails, false);
    assert.equal(readPosition(6).rotation, 90);
    assert.equal(readPosition(6).zoom, "fit-width");
  } finally {
    delete globalThis.window;
  }
});
