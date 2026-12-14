import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { parentDocument } from "../src/features/plugins/document-reference.ts";
import { observeFramePages } from "../src/features/plugins/frame-pages.ts";

const url = "https://example.com/?view=one";

test("only a live renderer and its particular child can finish preparing a page", async (t) => {
  const host = new EventTarget();
  const oldWindow = globalThis.window;
  globalThis.window = host;
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  const dom = new JSDOM("<iframe></iframe>");
  t.after(() => dom.window.close());
  const frame = dom.window.document.querySelector("iframe");
  dom.window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  dom.window.cancelAnimationFrame = () => {};
  const renderer = { length: 2, parent: frame.contentWindow, postMessage() {} };
  const first = { parent: renderer },
    second = { parent: renderer };
  renderer[0] = first;
  renderer[1] = second;
  const requests = [];
  host.workSystemFramePages = {
    prepare(input, leaf) {
      const grant = Promise.withResolvers();
      requests.push({ input, leaf, ...grant });
      return grant.promise;
    },
  };
  const controller = observeFramePages(
    () => renderer,
    (value) => value === url,
    frame,
  );
  t.after(() => controller.dispose());
  function send(source, data, ports = []) {
    const event = Object.assign(new Event("message"), {
      source,
      data,
      ports,
      origin: "null",
    });
    host.dispatchEvent(event);
  }
  function mount(index, source = renderer, target = url) {
    const messages = [];
    const port = {
      close() {},
      postMessage(value) {
        messages.push(value);
      },
    };
    send(source, { type: "ws-frame-page-mount", index, url: target }, [port]);
    return { messages, port };
  }
  function identify(binding, leaf) {
    const { instanceId } = binding.messages[0];
    send(leaf, { type: "ws-frame-page-ready", instanceId });
  }
  assert.equal(mount(0, first).messages.length, 0);
  assert.equal(mount(0, renderer, url + "2").messages[0].type, "closed");
  const a = mount(0),
    b = mount(1);
  identify(a, second);
  assert.equal(requests.length, 0);
  identify(a, first);
  identify(b, second);
  assert.deepEqual(
    requests.map((r) => r.leaf),
    [first, second],
  );
  assert.notEqual(requests[0].input.instanceId, requests[1].input.instanceId);
  assert.equal(requests[0].input.documentId, requests[1].input.documentId);
  let firstReleased = 0,
    secondReleased = 0;
  requests[0].resolve(() => {
    firstReleased++;
  });
  await Promise.resolve();
  assert.equal(a.messages.at(-1).type, "load");
  a.port.onmessage();
  assert.equal(firstReleased, 1);
  controller.refresh();
  requests[1].resolve(() => {
    secondReleased++;
  });
  await Promise.resolve();
  assert.equal(secondReleased, 1);
  assert.equal(
    b.messages.some((m) => m.type === "load"),
    false,
  );
  host.workSystemFramePages = {
    ...host.workSystemFramePages,
    presentation: "native",
  };
  const native = mount(0);
  identify(native, first);
  assert.notEqual(requests[2].input.documentId, requests[0].input.documentId);
  let nativeReleased = 0;
  const placements = [];
  requests[2].resolve(
    Object.assign(
      () => {
        nativeReleased++;
      },
      {
        place(value) {
          placements.push(value);
        },
      },
    ),
  );

  await Promise.resolve();
  assert.deepEqual(
    native.messages.map((message) => message.type),
    ["identify", "observe"],
  );
  assert.deepEqual(placements, [null]);
  assert.equal(nativeReleased, 0);
  controller.dispose();
  assert.deepEqual(
    native.messages.map((message) => message.type),
    ["identify", "observe", "closed"],
  );
  assert.equal(nativeReleased, 1);
});

test("File permissions follow rendered iframe declarations in the current saved source", () => {
  const doc = parentDocument("attachment://qa-document", "qa-view");
  const tag = (target) => `{% iframe src="${target}" /%}`;
  const code = "https://example.com/code";
  const html = "https://example.com/html";
  let revisions = 0;
  const stop = doc.onRevision(() => {
    revisions++;
  });
  doc.record(
    [
      tag(url),
      "```md",
      tag(code),
      "```",
      "{% html %}",
      tag(html),
      "{% /html %}",
    ].join("\n\n"),
  );
  assert.equal(doc.hasFramePage(url), true);
  assert.equal(doc.hasFramePage(code), false);
  assert.equal(doc.hasFramePage(html), false);
  assert.equal(doc.hasFramePage(url + "2"), false);
  doc.record(undefined);
  assert.equal(doc.hasFramePage(url), false);
  assert.equal(revisions, 2);
  stop();
});
