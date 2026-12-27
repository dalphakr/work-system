import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { splitTimeline, videoLayout } from "../src/files/video-layout.ts";

test("time width and optional captions determine when seeking needs its own row", () => {
  assert.equal(splitTimeline(320, 58, 3, false), true);
  assert.equal(splitTimeline(412, 86, 3, false), false);
  assert.equal(splitTimeline(360, 86, 2, false), false);
  assert.equal(splitTimeline(360, 86, 3, false), true);
  assert.equal(splitTimeline(320, 58, 3, true), true);
  assert.equal(splitTimeline(827, 100, 3, true), false);
});

test("the Android controls follow the picture as captions change or move below it", () => {
  const small = {
    height: 180,
    top: 0,
    bottom: 84,
    full: false,
    allowBand: true,
  };
  assert.deepEqual(videoLayout({ ...small, caption: 0 }), {
    band: false,
    center: 48,
    compact: false,
  });
  assert.deepEqual(videoLayout({ ...small, caption: 24 }), {
    band: false,
    center: 31,
    compact: true,
  });
  assert.deepEqual(videoLayout({ ...small, caption: 122 }), {
    band: true,
    center: 48,
    compact: true,
  });
  const wide = { ...small, height: 232, bottom: 48 };
  assert.equal(videoLayout({ ...wide, caption: 24 }).center, 116);
  assert.equal(videoLayout({ ...wide, caption: 44 }).center, 65);
  assert.equal(videoLayout({ ...wide, caption: 92 }).center, 41);
  const rotated = { ...wide, height: 412, top: 56, bottom: 56, full: true };
  assert.equal(videoLayout({ ...rotated, caption: 24 }).center, 206);
});

test("the inline iPhone band is only needed when the native controls cannot clear the caption", () => {
  const frame = {
    height: 180,
    top: 42,
    bottom: 42,
    full: false,
    allowBand: true,
  };
  assert.equal(videoLayout({ ...frame, caption: 24 }).band, false);
  assert.equal(videoLayout({ ...frame, caption: 64 }).band, true);
  assert.equal(videoLayout({ ...frame, height: 226, caption: 44 }).band, false);
  assert.equal(videoLayout({ ...frame, full: true, caption: 64 }).band, false);
});

test("file report access loss removes the selected filter and values but keeps the reading context", async () => {
  const styles = registerHooks({
    load(url, context, next) {
      return url.endsWith(".css")
        ? { format: "module", source: "", shortCircuit: true }
        : next(url, context);
    },
  });
  try {
    await import("@work-system/markdown");
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
    });
    const { ReportDisplay } = await import("../src/files/report-display.tsx");
    const render = (
      display: import("../src/files/report-display.tsx").Display,
    ) =>
      renderToStaticMarkup(
        createElement(ReportDisplay, {
          display,
          report: true,
          filters: ["Market: South"],
          view: () => assert.fail("Unexpected navigation"),
          info: {
            block: {
              name: "sales",
              sourceSql: "",
              sql: "",
              dependencies: ["market"],
              requiresCompilation: false,
            },
            result: { state: "no-access" },
            refresh: () => assert.fail("Unexpected refresh"),
          },
        }),
      );
    const inline = render({ kind: "inline", column: "total" });
    assert.match(inline, /aria-hidden="true">—/);
    assert.match(inline, /sr-only">No access/);
    const value = render({
      kind: "big",
      value: { data: "sales", value: "total", title: "Sales total" },
    });
    assert.match(value, /Sales total/);
    assert.match(value, /No access/);
    const chart = render({
      kind: "chart",
      chart: {
        type: "bar",
        data: "sales",
        x: "week",
        y: "total",
        title: "Sales trend",
      },
    });
    assert.match(chart, /<figcaption>Sales trend/);
    assert.match(chart, /No access/);
    assert.doesNotMatch(inline + value + chart, /South|Unavailable|<strong>/);
  } finally {
    styles.deregister();
    Reflect.deleteProperty(globalThis, "window");
  }
});
