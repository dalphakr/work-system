import assert from "node:assert/strict";
import test from "node:test";
import { connectHost } from "./bridge.ts";

function mount(t, readerLayout) {
  const previous = globalThis.window;
  const frame = new EventTarget();
  const sent = [];
  frame.parent = { postMessage: (message) => sent.push(message) };
  globalThis.window = frame;
  const host = connectHost(() => {});
  t.after(() => {
    host.dispose();
    globalThis.window = previous;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reply = (call, result) => {
    frame.dispatchEvent(
      Object.assign(new Event("message"), {
        source: frame.parent,
        origin: "https://workspace.example",
        data: { jsonrpc: "2.0", id: call.id, result },
      }),
    );
  };
  const ready = host.request("ui/initialize", {});
  reply(sent.shift(), {
    hostContext: { "work-system/context": { readerLayout } },
  });
  return { host, ready, sent, reply };
}

test("an iPad file read can finish after ten seconds without another request", async (t) => {
  const { host, ready, sent, reply } = mount(t, "ipad");
  await ready;
  for (const method of [
    "resources/read",
    "work-system/resources/readWithDraft",
    "work-system/resources/readDraft",
  ]) {
    const response = host.request(method, {});
    t.mock.timers.tick(11_000);
    assert.equal(sent.length, 1);
    reply(sent.shift(), { value: method });
    assert.deepEqual(await response, { value: method });
  }
});

test("tablet reads stay bounded, closing cancels them and writes keep their original deadline", async (t) => {
  const { host, ready, sent, reply } = mount(t, "ipad");
  await ready;
  const timedOut = /file host did not respond/;
  const read = assert.rejects(host.request("resources/read", {}), timedOut);
  const write = assert.rejects(
    host.request("openai/resources/write", {}),
    timedOut,
  );
  t.mock.timers.tick(10_000);
  await write;
  t.mock.timers.tick(20_000);
  await read;
  const closed = assert.rejects(
    host.request("resources/read", {}),
    /file view closed/,
  );
  reply(sent[0], { stale: true });
  host.dispose();
  await closed;
  assert.equal(sent.length, 3);
});

test("other hosts keep the ten-second deadline for reading files", async (t) => {
  const { host, ready, sent } = mount(t);
  await ready;
  const read = assert.rejects(
    host.request("resources/read", {}),
    /file host did not respond/,
  );
  t.mock.timers.tick(10_000);
  await read;
  assert.equal(sent.length, 1);
});
