import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  hasSavedScroll,
  isIgnoredScrollTarget,
  isScrollKey,
  resolveScrollTarget,
} from "../src/frame-scroll.ts";

test("hasSavedScroll distinguishes fresh entries from saved positions including zero", () => {
  assert.equal(hasSavedScroll(undefined), false);
  assert.equal(hasSavedScroll({ scroll: 0 }), false);
  assert.equal(hasSavedScroll({ scroll: -1156 }), true);
  assert.equal(hasSavedScroll({ scroll: 450, scrollPath: [0, 0, 0, 0] }), true);
  assert.equal(hasSavedScroll({ scroll: 0, scrollPath: [0, 0, 0, 0] }), true);
});

test("resolveScrollTarget matches path and falls back to data-slot across placement shifts", () => {
  const dom = new JSDOM(
    `<div id="root">
      <div class="screen">
        <header data-slot="header"></header>
        <div data-slot="thread-list"></div>
      </div>
    </div>`,
  );
  const previous = globalThis.HTMLElement;
  globalThis.HTMLElement = dom.window.HTMLElement;
  try {
    const root = dom.window.document.getElementById("root");
    assert.ok(root);
    const list = root.querySelector('[data-slot="thread-list"]');
    assert.ok(list);

    // Floating placement recorded child index [0, 0], while main placement
    // inserts an inline header ahead of the list so the list moves to [0, 1].
    assert.equal(resolveScrollTarget(root, [0, 0], "thread-list"), list);
    assert.equal(resolveScrollTarget(root, [0, 1], "thread-list"), list);
    // While loading a skeleton, a known slot must wait rather than scroll the wrong child.
    assert.equal(resolveScrollTarget(root, [0, 0], "thread-screen-body"), null);
    // Legacy entries without a recorded slot still resolve by DOM path.
    assert.equal(resolveScrollTarget(root, [0, 1]), list);
  } finally {
    globalThis.HTMLElement = previous;
  }
});

test("composer scrollers are ignored and only navigation keys cancel restore", () => {
  const dom = new JSDOM(
    `<div>
      <div data-slot="thread-list"></div>
      <div data-slot="composer"><div class="overflow-y-auto"></div></div>
    </div>`,
  );
  const list = dom.window.document.querySelector('[data-slot="thread-list"]');
  const composerBody = dom.window.document.querySelector(
    '[data-slot="composer"] .overflow-y-auto',
  );
  assert.ok(list && composerBody);
  assert.equal(isIgnoredScrollTarget(list), false);
  assert.equal(isIgnoredScrollTarget(composerBody), true);

  assert.equal(isScrollKey("ArrowDown"), true);
  assert.equal(isScrollKey("PageUp"), true);
  assert.equal(isScrollKey(" "), true);
  assert.equal(isScrollKey("Meta"), false);
  assert.equal(isScrollKey("j"), false);
});
