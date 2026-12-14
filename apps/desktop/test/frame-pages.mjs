import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(
  new URL("../src-tauri/src/frame-pages.js", import.meta.url),
  "utf8",
);

function fixture() {
  const events = new EventTarget();
  const calls = [];
  const location = new URL("http://127.0.0.1:54321/");
  const window = {
    webkit: {
      messageHandlers: {
        workSystemFramePage: { postMessage: (p) => calls.push(p) },
      },
    },
  };
  const proxy = { parent: window };
  const renderer = { parent: proxy };
  proxy[0] = renderer;
  const frame = {
    isConnected: true,
    contentWindow: proxy,
    src: location.origin + "/__desktop/plugin-proxy.html",
    hasAttribute: () => false,
    getAttribute: (key) => (key === "sandbox" ? "allow-scripts" : null),
    getBoundingClientRect: () => ({
      left: 100,
      top: 20,
      right: 500,
      bottom: 400,
    }),
  };
  const document = {
    hidden: false,
    querySelectorAll: () => [frame],
    head: {
      querySelector: () => ({ content: "/__desktop/plugin-proxy.html" }),
    },
  };
  vm.runInNewContext(source.replace("/* native nonce */", '"fixture"'), {
    URL,
    window,
    top: window,
    location,
    document,
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: events.addEventListener.bind(events),
  });
  return { host: window.workSystemFramePages, frame, renderer, calls, events };
}

const layout = {
  full: [100, 20, 100, 80],
  clip: [100, 20, 100, 80],
  rounded: [],
  viewportWidth: 800,
};
test("two rows with the same page retain independent input, placement and document lifetimes", async () => {
  const { host, renderer, calls, events } = fixture();
  const documentId = randomUUID();
  const row = () => ({
    documentId,
    instanceId: randomUUID(),
    url: "https://example.com/",
  });
  const first = row(),
    second = row();
  const leafA = { parent: renderer },
    leafB = { parent: renderer };
  Object.assign(renderer, { 0: leafA, 1: leafB, length: 2 });
  const a = await host.prepare(first, leafA);
  const b = await host.prepare(second, leafB);
  a.place(layout);
  a();
  renderer[0] = leafB;
  delete renderer[1];
  renderer.length = 1;
  a.place(layout);
  b.place(layout);
  assert.deepEqual(
    calls.map((c) => [c.action, c.instanceId]),
    [
      ["prepare", first.instanceId],
      ["prepare", second.instanceId],
      ["place", first.instanceId],
      ["release", first.instanceId],
      ["place", second.instanceId],
    ],
  );
  assert.equal(host.isPresent(documentId, first.instanceId), false);
  assert.equal(host.isPresent(documentId, second.instanceId), true);
  assert.equal(host.isPresent(randomUUID(), second.instanceId), false);
  events.dispatchEvent(new Event("pagehide"));
  assert.equal(host.isPresent(documentId, second.instanceId), false);
  b();
  assert.equal(calls.filter((c) => c.action === "release").length, 2);
});

test("a stale proxy, revoked leaf or placement outside the host frame cannot display a page", async () => {
  const { host, frame, renderer, calls } = fixture();
  const params = {
    documentId: randomUUID(),
    instanceId: randomUUID(),
    url: "https://example.com/",
  };
  const leaf = { parent: renderer };
  Object.assign(renderer, { 0: leaf, length: 1 });
  await assert.rejects(
    host.prepare({ ...params, url: "http://example.com/" }, leaf),
  );
  await assert.rejects(
    host.prepare({ ...params, url: "https://a:b@example.com/" }, leaf),
  );
  await assert.rejects(host.prepare(params, { parent: { parent: {} } }));
  const release = await host.prepare(params, leaf);
  release.place({ ...layout, clip: [0, 0, 200, 300] });
  assert.equal(calls.at(-1).action, "hide");
  release.place(null);
  assert.equal(calls.at(-1).action, "hide");
  frame.isConnected = false;
  assert.equal(host.isPresent(params.documentId, params.instanceId), false);
  release.place(layout);
  assert.equal(calls.at(-1).action, "release");
});
