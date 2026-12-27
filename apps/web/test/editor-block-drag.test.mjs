import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const dom = new JSDOM("<!doctype html><main></main>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
const { window } = dom;
window.scrollBy = () => {};
globalThis.DragEvent = window.MouseEvent;
for (const key of [
  "window",
  "customElements",
  "document",
  "location",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "ShadowRoot",
  "getComputedStyle",
  "AbortController",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "CustomEvent",
  "DOMRect",
  "Range",
  "Text",
  "Document",
  "NodeFilter",
  "HTMLInputElement",
  "HTMLButtonElement",
  "KeyboardEvent",
  "MouseEvent",
  "Event",
])
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: window[key],
  });
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");
const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
  logLevel: "error",
});
test.after(async () => {
  await vite.close();
  window.close();
});
const { MarkdownEditor } = await vite.ssrLoadModule("@work-system/editor");

function transferEvent(type, data) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 15,
    clientY: 40,
  });
  Object.defineProperty(event, "dataTransfer", { value: data });
  return event;
}
async function mount(t, layout = "message") {
  let transferred;
  const pane = document.createElement("fieldset");
  document.querySelector("main").append(pane);
  const root = createRoot(pane);
  t.after(() => {
    root.unmount();
    pane.remove();
  });
  root.render(
    React.createElement(MarkdownEditor, {
      value: "Before\n\n> [!warning] Review\n> Private draft\n\nAfter",
      layout,
      blockTransfer: {
        write(_event, text) {
          transferred = text;
        },
        read() {},
      },
      onChange() {},
    }),
  );
  const grip = () => pane.querySelector('[aria-label="Block menu"]');
  await t.waitFor(() => assert.ok(grip()));
  const handle = grip().parentElement;
  const content = pane.querySelector(".ProseMirror");
  const view = content.editor.view;
  const original = view.state.doc;
  const callout = original.firstChild.nodeSize;
  // jsdom has no hit testing or native DataTransfer.
  for (const element of [content, ...content.children])
    element.getBoundingClientRect = () => new DOMRect(0, 0, 320, 100);
  view.posAtCoords = () => ({ pos: callout + 2, inside: callout });
  view.coordsAtPos = () => ({ left: 20, right: 21, top: 35, bottom: 55 });
  content.editor.commands.setTextSelection(callout + 2);
  // jsdom remembers pointer input across tests. Tab to the grip so the
  // editor anchors its menu to the block at the cursor.
  document.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
  );
  grip().focus();
  assert.ok(grip().matches(":focus-visible"));
  // The mock rectangles and handle width start at zero. Only a file
  // document needs the extra selection inset and gap outside the block.
  assert.equal(
    handle.style.getPropertyValue("--block-keyboard-x"),
    layout === "document" ? "-10px" : "0px",
  );
  let preview;
  const data = {
    files: [],
    getData() {
      return "";
    },
    clearData() {},
    setDragImage(node) {
      preview = node;
    },
  };
  handle.dispatchEvent(transferEvent("dragstart", data));
  await t.waitFor(() => assert.equal(handle.style.pointerEvents, "none"));
  assert.ok(preview?.isConnected);
  assert.match(transferred, /Private draft/);
  assert.ok(preview.textContent.includes("Private draft"));
  assert.equal(view.dragging.slice.content.firstChild.type.name, "callout");
  return {
    pane,
    handle,
    grip: grip(),
    view,
    preview,
    original,
    data,
    content,
    root,
  };
}

function dropAtStart({ view, content }, data) {
  view.posAtCoords = () => ({ pos: 1, inside: 0 });
  content.dispatchEvent(transferEvent("drop", data));
}

test("a cancelled handle drag cannot replace the next external drop", async (t) => {
  const ctx = await mount(t);
  ctx.handle.dispatchEvent(transferEvent("dragend", ctx.data));

  assert.equal(ctx.preview.isConnected, false);
  dropAtStart(ctx, {
    files: [],
    getData: (type) => (type === "text/plain" ? "Fresh " : ""),
  });
  assert.equal(ctx.view.state.doc.firstChild.textContent, "Fresh Before");
  assert.equal(ctx.view.state.doc.child(1).type.name, "callout");
  assert.equal(ctx.view.dragging, null);
});

test("a normal handle drop moves only the callout and undo restores the original", async (t) => {
  const ctx = await mount(t);
  dropAtStart(ctx, ctx.data);
  ctx.handle.dispatchEvent(transferEvent("dragend", ctx.data));
  assert.equal(ctx.preview.isConnected, false);
  assert.equal(ctx.view.state.doc.firstChild.type.name, "callout");
  assert.equal(ctx.view.state.doc.childCount, 3);
  assert.equal(ctx.view.dragging, null);
  ctx.content.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "z",
      code: "KeyZ",
      metaKey: navigator.platform.includes("Mac"),
      ctrlKey: !navigator.platform.includes("Mac"),
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.deepEqual(ctx.view.state.doc.toJSON(), ctx.original.toJSON());
});

test("leaving the tab while dragging removes the detached draft preview", async (t) => {
  const { root, preview } = await mount(t);
  flushSync(() => root.render(null));
  assert.equal(preview.isConnected, false);
});

test("a fresh pointer after a lost dragend clears the preview and releases the handle", async (t) => {
  const { handle, view, preview, content, original } = await mount(t);
  content.dispatchEvent(
    new window.MouseEvent("pointerdown", { bubbles: true }),
  );
  assert.equal(preview.isConnected, false);
  assert.equal(handle.dataset.dragging, "false");
  assert.ok(view.dragging === null);
  assert.equal(view.state.doc, original);
});

test("Escape after a missing dragend releases the block before the next click", async (t) => {
  const { grip, handle, view, preview, original } = await mount(t);
  let globalEscape = false;
  const escapeEvent = new window.KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  window.addEventListener(
    "keydown",
    (e) => {
      globalEscape = e === escapeEvent && !e.defaultPrevented;
    },
    { once: true },
  );
  grip.dispatchEvent(escapeEvent);
  assert.equal(globalEscape, true);
  assert.ok(view.dragging === null);
  assert.equal(preview.isConnected, false);
  assert.equal(handle.dataset.dragging, "false");
  grip.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  grip.dispatchEvent(
    new window.MouseEvent("click", { detail: 1, bubbles: true }),
  );
  await t.waitFor(() =>
    assert.ok(
      document
        .querySelector('[aria-label="Block actions"]')
        ?.textContent.includes("Change icon"),
    ),
  );
  assert.equal(view.state.doc, original);
  assert.equal(view.state.selection.node, original.child(1));
  assert.doesNotMatch(
    document.querySelector('[aria-label="Block actions"]').textContent,
    /select block/i,
  );
});

test("a retained hidden pane drops the preview but keeps the draft on return", async (t) => {
  const { pane, view, handle, original, preview } = await mount(t, "document");
  pane.hidden = true;
  await Promise.resolve();
  assert.equal(preview.isConnected, false);
  assert.equal(handle.dataset.dragging, "false");
  assert.ok(view.dragging === null);
  pane.hidden = false;
  assert.ok(view.dom.isConnected);
  assert.equal(view.state.doc, original);
});

test("starting a drag in another editor ends only the previous drag", async (t) => {
  const first = await mount(t);
  const second = await mount(t, "document");
  assert.equal(first.preview.isConnected, false);
  assert.ok(first.view.dragging === null);
  assert.equal(first.handle.dataset.dragging, "false");
  first.pane.hidden = true;
  await Promise.resolve();
  assert.equal(second.preview.isConnected, true);
  assert.equal(second.handle.dataset.dragging, "true");
  dropAtStart(second, second.data);
  second.handle.dispatchEvent(transferEvent("dragend", second.data));
  assert.equal(second.view.state.doc.firstChild.type.name, "callout");
  assert.equal(second.preview.isConnected, false);
  assert.equal(first.view.state.doc, first.original);
});

test("pointer movement within the same callout can reveal its handle again after cancelling", async (t) => {
  const { content, handle, data } = await mount(t);
  const title = content.querySelector("[data-callout-title]");
  async function hover(x) {
    title.dispatchEvent(
      new window.MouseEvent("mousemove", {
        bubbles: true,
        clientX: x,
        clientY: 40,
      }),
    );
    await new Promise(requestAnimationFrame);
    assert.notEqual(handle.style.visibility, "hidden");
  }
  handle.dispatchEvent(transferEvent("dragend", data));
  await hover(20);
  handle.dispatchEvent(transferEvent("dragstart", data));
  await t.waitFor(() => assert.equal(handle.style.pointerEvents, "none"));
  handle.dispatchEvent(transferEvent("dragend", data));
  assert.equal(handle.style.visibility, "hidden");
  await hover(25);
});
