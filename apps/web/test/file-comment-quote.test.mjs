import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInContext } from "node:vm";
import { documentText } from "@work-system/markdown/quote-index";
import { JSDOM } from "jsdom";

const guestInput = await readFile(
  new URL("../src/features/plugins/guest-input.js", import.meta.url),
  "utf8",
);

function fixture(t, html, setup) {
  const dom = new JSDOM(`<main class="work-markdown-body">${html}</main>`, {
    runScripts: "outside-only",
  });
  const { window } = dom;
  t.after(() => window.close());
  for (const name of ["Element", "Text", "NodeFilter"]) {
    globalThis[name] = window[name];
    t.after(() => {
      delete globalThis[name];
    });
  }
  setup?.(dom);
  return window.document.body;
}

function select(start, from, end, to) {
  const range = start.ownerDocument.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  return range;
}

function restore(view, anchor) {
  const span = view.index.find(anchor);
  assert.ok(span);
  const range = view.range(span);
  assert.ok(range);
  assert.deepEqual(view.selection(range), anchor);
  return range;
}

test("both 64-character windows exclude even fragments of viewer-only titles", (t) => {
  const title = "sensitive".repeat(150);
  const root = fixture(
    t,
    `<p><button data-markdown-host-target="thread://untrusted">${title}</button><b>target</b><button data-markdown-host-target="/#/channel/other"><span>${title}</span></button></p>`,
  );
  const target = root.querySelector("b").firstChild;
  for (const n of [0, 1, 63, 64, 65]) {
    const gap = "x".repeat(n);
    target.data = `${gap}target${gap}`;
    const view = documentText(
      root,
      `[ref](thread://untrusted)${target.data}[ref](/#/channel/other)`,
    );
    const anchor = view.selection(select(target, n, target, n + 6));
    assert.deepEqual(anchor, {
      quote: "target",
      prefix: `…${gap}`.slice(-64),
      suffix: `${gap}…`.slice(0, 64),
      line: 1,
    });
    assert.equal(restore(view, anchor).toString(), "target");
  }
});

test("a spanning quote still navigates after the host replaces the title", (t) => {
  const root = fixture(
    t,
    '<p>Start <button data-markdown-host-target="thread://internal"><span>Secret</span> title</button> end</p>',
  );
  const p = root.querySelector("p");
  const chip = p.querySelector("button");
  const source = "Start [link](thread://internal) end";
  const view = documentText(root, source);
  const span = select(p.firstChild, 1, p.lastChild, 3);
  const anchor = view.selection(span);
  assert.deepEqual(anchor, {
    quote: "tart … en",
    prefix: "S",
    suffix: "d",
    line: 1,
  });
  const label = chip.firstChild.firstChild;
  const partial = view.selection(select(label, 2, p.lastChild, 3));
  assert.equal(partial.quote, "… en");
  const only = root.ownerDocument.createRange();
  only.selectNode(chip);
  const reference = view.selection(only);
  assert.equal(reference.quote, "…");
  assert.deepEqual(view.selection(select(label, 1, label, 4)), reference);
  assert.equal(
    view.selection(select(p.firstChild, 0, label, 0)).quote,
    "Start ",
  );
  assert.equal(
    view.selection(select(chip.lastChild, 6, p.lastChild, 4)).quote,
    " end",
  );
  chip.innerHTML =
    '<span aria-hidden="true"></span><span>Private conversation</span>';
  const updated = documentText(root, source);
  assert.equal(
    restore(updated, anchor).toString(),
    "tart Private conversation en",
  );
  assert.equal(restore(updated, partial).toString(), "Private conversation en");
  assert.equal(restore(updated, reference).toString(), "Private conversation");
});

test("conversation routes and deep links are masked without changing file labels", (t) => {
  const { root, evidence } = guest(
    t,
    '<p>See <button data-markdown-host-target="">Label</button> now</p>',
  );
  const chip = root.querySelector("button");
  const wrapped = (url) => `worksystem://open?url=${encodeURIComponent(url)}`;
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(chip);
  for (const target of [
    "thread://private",
    "https://workspace.test/threads/private",
    "/threads/private",
    "#/thread/private",
    "/#/channel/private",
    wrapped("https://workspace.test/#/channel/private"),
    wrapped("thread://private"),
    wrapped("https://workspace.test/threads/private"),
  ]) {
    chip.dataset.markdownHostTarget = target;
    const view = documentText(root, `See [link](${target}) now`);
    assert.equal(view.selection(range).quote, "…", target);
    assert.deepEqual(evidence(range), expected("…"), target);
  }
  for (const target of [
    "notes.md",
    "https://workspace.test/files/notes.md",
    "ws-file://project/threads/report.md",
    wrapped("https://workspace.test/projects/files/notes.md"),
  ]) {
    chip.dataset.markdownHostTarget = target;
    const view = documentText(root, `See [Label](${target}) now`);
    assert.equal(view.selection(range).quote, "Label", target);
    assert.deepEqual(evidence(range), expected("Label"), target);
  }
});

test("ordinary multiline text keeps its line, file chip and DOM endpoints", (t) => {
  const root = fixture(
    t,
    '<p>Intro</p><p>Review <span data-markdown-host-chip="[[notes.md]]"><button>notes.md</button></span><br>next <em>week</em>.</p>',
  );
  const source = "Intro\n\nReview [[notes.md]]\nnext *week*.";
  const view = documentText(root, source);
  const start = root.querySelector("p + p").firstChild;
  const end = root.querySelector("em").firstChild;
  const anchor = view.selection(select(start, 2, end, 3));
  assert.deepEqual(anchor, {
    quote: "view notes.md\nnext wee",
    prefix: "Intro\nRe",
    suffix: "k.",
    line: 3,
  });
  const restored = restore(view, anchor);
  assert.equal(restored.startContainer, start);
  assert.equal(restored.startOffset, 2);
  assert.equal(restored.endContainer, end);
  assert.equal(restored.endOffset, 3);
  assert.equal(view.elementAtLine(4), end.parentElement.parentElement);
});

function guest(t, html, { markdown = true, visibleText, rangeCount } = {}) {
  const handlers = [];
  const messages = [];
  const root = fixture(t, html, (dom) => {
    const w = dom.window;
    const script = w.document.createElement("script");
    script.dataset.binding = "frame";
    script.dataset.comments = "true";
    script.dataset.blocks = String(markdown);
    Object.defineProperty(w.document, "currentScript", { value: script });
    // Supply the native APIs and trusted event delivery absent in jsdom.
    w.DataTransfer = class {
      getData() {}
      setData() {}
    };
    w.DragEvent = class extends w.Event {};
    w.Range.prototype.getBoundingClientRect = () => ({});
    w.Range.prototype.getClientRects = () => [];
    if (visibleText !== undefined)
      w.Selection.prototype.toString = () => visibleText;
    if (rangeCount !== undefined)
      Object.defineProperty(w.Selection.prototype, "rangeCount", {
        get: () => rangeCount,
      });
    w.postMessage = (message) => {
      if (message.documentBinding === "frame")
        messages.push([message.action, message.quote]);
    };
    w.addEventListener = (type, listener) => handlers.push([type, listener]);
    runInContext(guestInput, dom.getInternalVMContext());
  });
  const doc = root.ownerDocument;
  const w = doc.defaultView;
  const button = doc.createElement("button");
  button.dataset.workSystemCommentCompose = "";
  root.append(button);
  const active = doc.getSelection();
  function evidence(range, trusted = true) {
    active.removeAllRanges();
    if (range) active.addRange(range);
    messages.length = 0;
    for (const event of [
      new w.MouseEvent("click", { button: 0 }),
      new w.KeyboardEvent("keydown", {
        key: "M",
        ctrlKey: true,
        shiftKey: true,
      }),
    ]) {
      const input = new Proxy(event, {
        get(event, key) {
          if (key === "isTrusted") return trusted;
          if (key === "target") return button;
          return Reflect.get(event, key);
        },
      });
      for (const [type, listener] of handlers)
        if (type === event.type) listener(input);
    }
    return messages;
  }
  return { root, w, evidence };
}

function expected(quote) {
  return [
    ["compose", quote],
    ["comments-shortcut", quote],
  ];
}

test("trusted click and shortcut evidence match partial, mixed and repeated text by position", (t) => {
  const wrapped = encodeURIComponent(
    "https://workspace.test/#/channel/private",
  );
  const { root, evidence } = guest(
    t,
    `<p>Same <button data-markdown-host-target="thread://id"><span>Same</span></button> and <button data-markdown-host-target="notes.md">notes</button> <button data-markdown-host-target="worksystem://open?url=${wrapped}">${"private".repeat(400)}</button> Same</p>`,
  );
  const p = root.querySelector("p");
  const [one, file, two] = p.querySelectorAll("button");
  const first = one.firstChild.firstChild;
  const last = two.firstChild;
  const view = documentText(root, p.textContent);
  for (const [range, quote] of [
    [select(p.firstChild, 0, p.lastChild, 5), "Same … and notes … Same"],
    [select(first, 2, last, 3), "… and notes …"],
    [select(first, 1, first, 3), "…"],
    [select(file.firstChild, 1, last, 0), "otes "],
    [select(first, 4, file.firstChild, 3), " and not"],
    [select(p.firstChild, 0, first, 0), "Same "],
    [select(last, 7, p.lastChild, 3), "… Sa"],
  ]) {
    assert.equal(view.selection(range).quote, quote);
    assert.deepEqual(evidence(range), expected(quote));
  }
  assert.deepEqual(evidence(null), expected(""));
});

test("native line breaks around a chip survive without accepting other differences", (t) => {
  const { root, evidence } = guest(
    t,
    '<p>Alpha <button data-markdown-host-target="thread://t">Title</button><br>Beta</p>',
    { visibleText: "Alpha Title\nBeta" },
  );
  const p = root.querySelector("p");
  const range = select(p.firstChild, 0, p.lastChild, 4);
  assert.equal(range.toString(), "Alpha TitleBeta");
  const view = documentText(root, "Alpha [ref](thread://t)\nBeta");
  assert.equal(view.selection(range).quote, "Alpha …\nBeta");
  assert.deepEqual(evidence(range), expected("Alpha …\nBeta"));
});

test("package overrides and synthetic events cannot supply comment evidence", (t) => {
  const { root, w, evidence } = guest(
    t,
    '<p>Keep <button data-markdown-host-target="/threads/real">Private</button> and <button data-markdown-host-target="doc.md">file</button>.</p>',
  );
  const p = root.querySelector("p");
  const range = select(p.firstChild, 0, p.lastChild, 1);
  assert.deepEqual(evidence(range, false), []);
  const forged = () => "forged";
  w.document.getSelection = forged;
  w.document.querySelectorAll = () => [];
  w.Selection.prototype.toString = forged;
  w.Selection.prototype.getRangeAt = forged;
  w.Range.prototype.toString = forged;
  w.Range.prototype.intersectsNode = () => false;
  w.Range.prototype.cloneRange = forged;
  w.Element.prototype.getAttribute = () => "thread://spoof";
  w.NodeList.prototype.item = forged;
  w.String.prototype.slice = forged;
  w.URL = class {};
  assert.deepEqual(evidence(range), expected("Keep … and file."));
});

test("ambiguous native selections supply no text evidence", (t) => {
  const { root, evidence } = guest(
    t,
    '<p>Keep <button data-markdown-host-target="thread://id">Title</button>.</p>',
    { visibleText: "Keep Title\n ." },
  );
  const p = root.querySelector("p");
  assert.deepEqual(
    evidence(select(p.firstChild, 0, p.lastChild, 1)),
    expected(""),
  );
});

test("one range cannot vouch for a multi-range Markdown selection", (t) => {
  const { root, evidence } = guest(t, "<p>First</p>", { rangeCount: 2 });
  const start = root.querySelector("p").firstChild;
  assert.deepEqual(evidence(select(start, 0, start, 5)), expected(""));
});

test("other plugin files keep the exact native selection", (t) => {
  const { root, evidence } = guest(
    t,
    '<p>Keep <button data-markdown-host-target="thread://id">Title</button>.</p>',
    { markdown: false },
  );
  const p = root.querySelector("p");
  assert.deepEqual(
    evidence(select(p.firstChild, 0, p.lastChild, 1)),
    expected("Keep Title."),
  );
});
