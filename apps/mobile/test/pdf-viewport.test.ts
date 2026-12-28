import assert from "node:assert/strict";
import test from "node:test";
import { pageLayout } from "../src/files/pdf-layout.ts";
import {
  isDoubleTap,
  type PdfView,
  pageStart,
  reflowTop,
} from "../src/files/pdf-viewport.ts";

test("opening, jumping to the last sheet and returning from the page dock keep the cue outside the PDF", () => {
  const layout = pageLayout(4, 296, 0, new Map());
  for (const inset of [32, 48]) {
    assert.equal(pageStart(layout, 1, inset), 0);
    const top = pageStart(layout, 4, inset);
    const pinnedHeight = inset - 8;
    const sheet = layout.top(4) + inset - top;
    assert.equal(sheet, pinnedHeight + 12);
    assert.equal(sheet - 12, pinnedHeight);
    assert.equal(layout.windowAt(top - inset, 340, 4).current, 4);
    const view: PdfView = { layout, page: 4, zoom: 1, top, left: 0, inset };
    const dock = reflowTop(view, layout, 0);
    assert.equal(dock, layout.top(4) - 8);
    assert.equal(
      reflowTop({ ...view, top: dock, inset: 0 }, layout, inset),
      top,
    );
    assert.equal(pageStart(layout, 2, inset), layout.top(2) + inset - 8);
  }
});

test("measuring earlier sheets and scaling preserve the same position inside a mixed document", () => {
  const initial = pageLayout(4, 296, 0, new Map());
  const ratios = new Map([
    [1, 0.8],
    [2, 1.6],
    [3, 1.2],
  ]);
  const measured = pageLayout(4, 296, 0, ratios);
  const scaled = pageLayout(4, 296 * 3.5, 0, ratios);
  const view: PdfView = {
    layout: initial,
    page: 3,
    zoom: 1,
    left: 0,
    inset: 48,
    top: pageStart(initial, 3, 48) + initial.height(3) * 0.25,
  };
  const actual = reflowTop(view, measured, 48);
  assert.ok(
    Math.abs(actual - pageStart(measured, 3, 48) - measured.height(3) / 4) <
      0.001,
  );
  const next = reflowTop({ ...view, layout: measured, top: actual }, scaled, 0);
  assert.ok(
    Math.abs(next - pageStart(scaled, 3, 0) - scaled.height(3) / 4) < 0.001,
  );
  const restored = reflowTop(
    { ...view, layout: scaled, zoom: 3.5, top: next, inset: 0 },
    measured,
    48,
  );
  assert.ok(Math.abs(restored - actual) < 0.001);
});

test("two nearby touch clicks qualify without a native double click", () => {
  const tap = { timeStamp: 420, clientX: 143, clientY: 295 };
  assert.equal(isDoubleTap(undefined, tap), false);
  assert.equal(
    isDoubleTap(tap, { ...tap, timeStamp: 604, clientY: 304 }),
    true,
  );
  assert.equal(isDoubleTap(tap, { ...tap, timeStamp: 791 }), false);
  assert.equal(isDoubleTap(tap, { ...tap, clientX: 181 }), false);
});
