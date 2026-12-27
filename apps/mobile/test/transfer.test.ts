import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import { projectMediaFormat } from "@work-system/protocol/project-media";

type Message = {
  op: string;
  id: string;
  offset?: number;
  name?: string;
  transfer?: string;
  body?: { knownRevision?: string };
};
const origin = "https://northwind.example.test";
const doc = { projectId: "dashboard", path: "reports/파일.PDF" };
const revision = "a".repeat(40);
const payload = { size: 6, mime: "application/pdf", status: 200, revision };
const seen: Message[] = [];
let handler: (request: Message) => unknown = () => undefined;

// This test runs in its own Node test process. The mock is limited to the OS boundary.
const device = {
  workSystemReceive: (_text: string) => {},
  WorkSystemMobile: {
    postMessage(message: string) {
      const request: Message = JSON.parse(message);
      seen.push(request);
      const value = handler(request);
      queueMicrotask(() =>
        device.workSystemReceive(JSON.stringify({ id: request.id, value })),
      );
    },
  },
};
Object.defineProperty(globalThis, "window", {
  value: device,
  configurable: true,
});
const { Workspace } = await import("../src/api.ts");
const { readProjectMedia } = await import("../src/files/project-media.ts");
const { download, toBase64, fromBase64 } = await import("../src/transfer.ts");
test("the binary bridge preserves byte offsets and final partial groups", () => {
  for (const length of [0, 1, 2, 3, 16_385, attachmentChunkBytes, 192 * 1024]) {
    const buffer = Uint8Array.from({ length: length + 13 }, (_, i) => i % 256);
    const view = buffer.subarray(7, 7 + length);
    const encoded = Buffer.from(view).toString("base64");
    assert.equal(toBase64(view), encoded);
    assert.deepEqual(fromBase64(encoded), view);
  }
  assert.throws(() => fromBase64("ab!c"));
});
function setup() {
  seen.splice(0);
  handler = (m) =>
    m.op === "mediaOpen"
      ? payload
      : m.op === "mediaRead"
        ? { offset: m.offset, data: m.offset ? "BAUG" : "AQID" }
        : true;
  return new Workspace(origin, "ios");
}
const signal = () => new AbortController().signal;

test("iPhone download counts stay scoped and never rewind while the file is decoded", async () => {
  const workspace = setup();
  const progress: [number, number][] = [];
  const transport = handler;
  let id: string | undefined;
  const send = (token: string | undefined, transferred: number, total = 6) =>
    device.workSystemReceive(
      JSON.stringify({ event: "mediaProgress", token, transferred, total }),
    );
  handler = (message) => {
    if (message.op === "mediaOpen") {
      id = message.transfer;
      send(randomUUID(), 3);
      send(id, -1);
      send(id, 1.5);
      send(id, 7);
      send(id, 2, 100 * 1024 ** 2);
      send(id, 2);
      send(id, 1);
      send(id, 5);
    }
    return transport(message);
  };
  const result = await readProjectMedia(
    workspace,
    doc,
    signal(),
    (offset, total) => progress.push([offset, total]),
  );
  send(id, 8, 8);
  assert.deepEqual(progress, [
    [2, 6],
    [5, 6],
    [6, 6],
  ]);
  assert.deepEqual([...result.bytes], [1, 2, 3, 4, 5, 6]);
});

test("a completed file is reauthorized, never replayed across a changed access decision", async () => {
  const api = setup();
  const steps: number[] = [];
  const original = await readProjectMedia(api, doc, signal(), (n) =>
    steps.push(n),
  );
  assert.deepEqual([...original.bytes], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(steps, [3, 6]);
  assert.deepEqual(
    seen.map((m) => m.op),
    ["mediaOpen", "mediaRead", "mediaRead", "mediaClose"],
  );
  assert.equal(new Set(seen.map((m) => m.transfer)).size, 1);
  handler = () => ({ status: 204, revision });
  const saved = await readProjectMedia(api, doc, signal(), undefined, original);
  assert.equal(saved, original);
  assert.equal(seen.at(-2)?.body?.knownRevision, revision);
  assert.equal(seen.at(-1)?.op, "mediaClose");
  handler = () => ({ status: 204, revision: "b".repeat(40) });
  await assert.rejects(
    readProjectMedia(api, doc, signal(), undefined, saved),
    /verified/,
  );
  handler = () => ({ status: 403 });
  await assert.rejects(readProjectMedia(api, doc, signal(), undefined, saved), {
    status: 403,
  });
  let expired = 0;
  api.expired = () => {
    expired++;
  };
  handler = () => ({ status: 401 });
  await assert.rejects(readProjectMedia(api, doc, signal(), undefined, saved), {
    status: 401,
  });
  assert.equal(expired, 1);
});

test("only authorized project media enters the binary bridge, never URLs or a device path", async () => {
  const api = setup();
  for (const path of [
    "https://example.test/demo.pdf",
    "/tmp/secret.pdf",
    "images/../file.pdf",
    "~/file.mp4",
    "code.ts",
    "document.md",
    "table.xlsx",
    "logo.png",
  ]) {
    await assert.rejects(readProjectMedia(api, { ...doc, path }, signal()));
  }
  assert.equal(seen.length, 0);
  assert.equal(projectMediaFormat("draft.pdf")?.limit, 50 * 1024 ** 2);
  assert.equal(projectMediaFormat("video.mp4")?.limit, 100 * 1024 ** 2);
});

test("reject incomplete, oversized and mismatched media and close each transport handle", async () => {
  const api = setup();
  for (const metadata of [
    { status: 204, revision },
    { ...payload, size: -1 },
    { ...payload, size: 50 * 1024 ** 2 + 1 },
    { ...payload, size: 3.4 },
    { ...payload, mime: "text/html" },
    { ...payload, revision: "broken" },
  ]) {
    handler = () => metadata;
    await assert.rejects(readProjectMedia(api, doc, signal()), /verified/);
    assert.equal(seen.at(-1)?.op, "mediaClose");
  }
  for (const next of [
    { offset: 1, data: "AQID" },
    { offset: 0, data: "" },
    { offset: 0, data: "QUJDREVGRw==" },
  ]) {
    handler = (m) => (m.op === "mediaOpen" ? payload : next);
    await assert.rejects(readProjectMedia(api, doc, signal()), /verified/);
    assert.equal(seen.at(-1)?.op, "mediaClose");
  }
});

test("going back or signing out between chunks cancels the download", async () => {
  for (const action of ["back", "sign out"]) {
    const api = setup();
    const controller = new AbortController();
    await assert.rejects(
      readProjectMedia(api, doc, controller.signal, () => {
        if (action === "back") controller.abort();
        else api.dispose();
      }),
      { name: "AbortError" },
    );
    assert.deepEqual(
      seen.map((m) => m.op),
      ["mediaOpen", "mediaRead", "mediaClose"],
    );
  }
});

test("metadata rechecks preserve a playing chat attachment and hide it on revocation", async () => {
  const api = setup(),
    id = randomUUID();
  handler = (m) => ({
    status: 200,
    body:
      m.name === "attachment.get"
        ? { id, name: "demo.wav", size: 3, ready: true, preview: null }
        : { data: "AQID" },
  });
  const clip = await download(api, id, signal());
  assert.equal(await download(api, id, signal(), undefined, clip), clip);
  assert.deepEqual(
    seen.map((m) => m.name),
    ["attachment.get", "attachment.read", "attachment.get"],
  );
  handler = () => ({ status: 404 });
  await assert.rejects(download(api, id, signal(), undefined, clip), {
    status: 404,
  });
});

test("the Android reader consumes exactly the authorized byte count from a one-use, local stream", async (t) => {
  const api = setup();
  handler = () => ({ ...payload, localStream: true });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", {
    value: { origin: "https://appassets.androidplatform.net" },
    configurable: true,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else Reflect.deleteProperty(globalThis, "location");
  });
  let count = 6;
  const responses = t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      assert.equal(url, "/reader");
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      assert.equal(options.mode, "same-origin");
      assert.equal(
        new Headers(options.headers).get("x-work-system-transfer"),
        seen.at(-1)?.transfer,
      );
      return new Response(new Uint8Array(count).fill(42), {
        headers: { "content-type": "application/octet-stream" },
      });
    },
  );
  assert.deepEqual(
    [...(await readProjectMedia(api, doc, signal())).bytes],
    [42, 42, 42, 42, 42, 42],
  );
  for (count of [0, 5, 7])
    await assert.rejects(readProjectMedia(api, doc, signal()), /verified/);
  Object.defineProperty(globalThis, "location", {
    value: { origin: "https://northwind.example.test" },
  });
  await assert.rejects(readProjectMedia(api, doc, signal()), /verified/);
  assert.equal(responses.mock.calls.length, 4);
  assert.equal(seen.filter((v) => v.op === "mediaRead").length, 0);
  assert.equal(seen.filter((v) => v.op === "mediaClose").length, 5);
});

test("parallel attachment reads share three slots and assemble out-of-order replies at their original offsets", async (t) => {
  const api = setup();
  const size = attachmentChunkBytes * 4 + 7;
  const progress: number[] = [];
  let active = 0,
    peak = 0;
  const delivered: number[] = [];
  const starts: string[] = [];
  const first = randomUUID(),
    second = randomUUID();
  t.mock.method(
    api,
    "call",
    async (
      command: { name: string },
      { id, offset }: { id: string; offset: number },
    ) => {
      if (command.name === "attachment.get")
        return { id, name: "recording.wav", preview: null, ready: true, size };
      assert.equal(command.name, "attachment.read");
      const index = offset / attachmentChunkBytes;
      starts.push(`${id}@${index}`);
      peak = Math.max(peak, ++active);
      if (index === 0)
        await new Promise<void>((resolve) => setImmediate(resolve));
      const data = Buffer.alloc(
        Math.min(size - offset, attachmentChunkBytes),
        index + 1,
      ).toString("base64");
      if (id === first) delivered.push(index);
      active--;
      return { data };
    },
  );
  const result = await Promise.all([
    download(api, first, signal(), (n) => progress.push(n)),
    download(api, second, signal()),
  ]);
  assert.equal(peak, 3);
  assert.equal(starts.length, 10);
  assert.equal(new Set(starts).size, 10);
  assert.notEqual(delivered[0], 0);
  assert.deepEqual(
    progress,
    [...progress].sort((a, b) => a - b),
  );
  assert.equal(progress.at(-1), size);
  for (const item of result) {
    assert.equal(item.bytes.length, size);
    assert.ok(
      item.bytes.every(
        (v, i) => v === 1 + Math.floor(i / attachmentChunkBytes),
      ),
    );
  }
});

test("a missing or revoked part aborts other reads and never returns a partial attachment", async (t) => {
  for (const reason of ["revoked", "short", "dismissed"]) {
    const api = setup();
    const id = randomUUID();
    const controller = new AbortController();
    let cancelled = 0;
    t.mock.method(
      api,
      "call",
      async (
        command: { name: string },
        { offset }: { offset: number },
        signal: AbortSignal,
      ) => {
        if (command.name === "attachment.get")
          return {
            id,
            name: "note.pdf",
            ready: true,
            preview: null,
            size: attachmentChunkBytes * 5,
          };
        if (offset === 0) {
          await Promise.resolve();
          if (reason === "revoked") throw new Error("Access withdrawn");
          if (reason === "dismissed") controller.abort();
          return { data: "AA==" };
        }
        return new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled++;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      },
    );
    await assert.rejects(
      download(api, id, controller.signal),
      reason === "revoked"
        ? /Access withdrawn/
        : reason === "short"
          ? /incomplete/
          : { name: "AbortError" },
    );
    assert.equal(cancelled, 2);
  }
});
