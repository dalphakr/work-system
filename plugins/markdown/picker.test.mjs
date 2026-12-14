import assert from "node:assert/strict";
import test from "node:test";
import { connectHost } from "./bridge.ts";
import { markdownHostPicker } from "./picker.ts";

test("uses a new picker ID and discards a reply after the editor closes", async () => {
  const previous = globalThis.window;
  const frame = new EventTarget();
  const requests = [];
  frame.parent = { postMessage: (message) => requests.push(message) };
  globalThis.window = frame;
  const host = connectHost(() => {});
  const reply = (request, result) => {
    const event = new Event("message");
    Object.assign(event, {
      source: frame.parent,
      origin: "https://work-system.test",
      data: { jsonrpc: "2.0", id: request.id, result },
    });
    frame.dispatchEvent(event);
  };

  try {
    const initialized = host.request("ui/initialize", {});
    reply(requests[0], { hostContext: {} });
    await initialized;
    requests.length = 0;

    const open = markdownHostPicker(host);
    const rect = { x: 1, y: 2, width: 1, height: 20 };
    const abandoned = new AbortController();
    const first = open({ kind: "file", query: "", rect }, abandoned.signal);
    first.update("문서");
    first.key("ArrowRight");
    const rejected = assert.rejects(first.result, { name: "AbortError" });
    abandoned.abort();
    first.key("Enter");
    await rejected;

    const chosen = new AbortController();
    const second = open({ kind: "member", query: "한", rect }, chosen.signal);
    assert.deepEqual(
      requests.map(({ method }) => method),
      [
        "work-system/picker.open",
        "work-system/picker.update",
        "work-system/picker.key",
        "work-system/picker.close",
        "work-system/picker.open",
      ],
    );
    const [oldOpen, update, key, close, newOpen] = requests;
    assert.notEqual(oldOpen.params.pickerId, newOpen.params.pickerId);
    assert.deepEqual(update.params, {
      pickerId: oldOpen.params.pickerId,
      query: "문서",
    });
    assert.deepEqual(key.params, {
      pickerId: oldOpen.params.pickerId,
      key: "ArrowRight",
    });
    assert.deepEqual(close.params, { pickerId: oldOpen.params.pickerId });
    reply(oldOpen, { markdown: "[[different-file]]" });
    reply(newOpen, { markdown: "@한빛" });
    assert.equal(await second.result, "@한빛");
    chosen.abort();
    assert.equal(requests.length, 5);
  } finally {
    host.dispose();
    globalThis.window = previous;
  }
});
