import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(
  new URL("../src/features/plugins/openai-compat.js", import.meta.url),
  "utf8",
);
class TestMessageEvent extends Event {
  constructor(type, init) {
    super(type);
    Object.assign(this, init);
  }
}
const tick = () => new Promise((resolve) => setTimeout(resolve));
// Objects made inside the guest context have that context's prototypes.
const plain = (value) => JSON.parse(JSON.stringify(value));

function guest(widgetState) {
  const window = new EventTarget();
  const requests = [];
  const globals = [];
  const parent = {
    postMessage: (message) => requests.push(structuredClone(message)),
  };
  window.addEventListener("openai:set_globals", (event) =>
    globals.push(event.detail.globals),
  );
  runInNewContext(source, {
    window,
    parent,
    document: {
      currentScript: {
        dataset: widgetState === undefined ? {} : { widgetState },
        remove() {},
      },
    },
    navigator: { language: "en-US" },
    Blob,
    URL,
    CustomEvent,
    MessageEvent: TestMessageEvent,
    setTimeout,
  });
  const fromHost = (data) =>
    window.dispatchEvent(
      new TestMessageEvent("message", { source: parent, origin: "null", data }),
    );
  return { window, requests, globals, fromHost, parent };
}

test("a window.openai-only view is initialized by the compatibility script and reads the host values", async () => {
  const { window, requests, globals, fromHost } = guest();
  window.dispatchEvent(new Event("load"));
  await tick();
  const [initialize] = requests;
  assert.equal(initialize.method, "ui/initialize");
  fromHost({
    jsonrpc: "2.0",
    id: initialize.id,
    result: {
      protocolVersion: "2026-01-26",
      hostContext: {
        theme: "light",
        locale: "ko-KR",
        displayMode: "fullscreen",
        containerDimensions: { width: 800, height: 600 },
      },
    },
  });
  await tick();
  assert.equal(requests[1].method, "ui/notifications/initialized");
  assert.equal(window.openai.locale, "ko-KR");
  assert.equal(window.openai.displayMode, "fullscreen");
  assert.equal(window.openai.maxHeight, 600);
  assert.equal(window.openai.toolInput, null);
  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-input",
    params: { arguments: { company: "Hanbit" } },
  });
  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      content: [],
      structuredContent: { rows: 2 },
      _meta: { cursor: "a" },
    },
  });
  assert.deepEqual(window.openai.toolInput, { company: "Hanbit" });
  assert.deepEqual(window.openai.toolOutput, { rows: 2 });
  assert.deepEqual(window.openai.toolResponseMetadata, { cursor: "a" });
  assert.deepEqual(plain(globals.at(-1)), {
    toolOutput: { rows: 2 },
    toolResponseMetadata: { cursor: "a" },
  });
  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/host-context-changed",
    params: { displayMode: "inline" },
  });
  assert.equal(window.openai.displayMode, "inline");

  const call = window.openai.callTool("search", { query: "a" });
  const toolCall = requests.at(-1);
  assert.equal(toolCall.method, "tools/call");
  assert.deepEqual(toolCall.params, {
    name: "search",
    arguments: { query: "a" },
  });
  fromHost({ jsonrpc: "2.0", id: toolCall.id, result: { content: [] } });
  assert.deepEqual(await call, { content: [] });
  const denied = window.openai.callTool("other", {});
  fromHost({
    jsonrpc: "2.0",
    id: requests.at(-1).id,
    error: { code: -32600, message: "Forbidden", data: { code: "forbidden" } },
  });
  await assert.rejects(denied, { message: "Forbidden", code: "forbidden" });
  assert.equal(typeof window.openai.requestClose, "undefined");
});

test("a view with its own MCP Apps client initializes once, and a late client gets the one delivery replayed", async () => {
  const early = guest();
  early.fromHost({
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: "2026-01-26", hostContext: { theme: "light" } },
  });
  early.window.dispatchEvent(new Event("load"));
  await tick();
  assert.deepEqual(early.requests, []);

  const late = guest();
  late.window.dispatchEvent(new Event("load"));
  await tick();
  late.fromHost({
    jsonrpc: "2.0",
    id: late.requests[0].id,
    result: { protocolVersion: "2026-01-26", hostContext: {} },
  });
  await tick();
  const input = {
    jsonrpc: "2.0",
    method: "ui/notifications/tool-input",
    params: { arguments: { id: 7 } },
  };
  late.fromHost(input);
  const seen = [];
  late.window.addEventListener("message", (event) => {
    if (event.source === late.parent) seen.push(event.data);
  });
  late.fromHost({
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: "2026-01-26", hostContext: {} },
  });
  await tick();
  assert.deepEqual(seen.slice(1), [input]);
});

test("widgetState starts from the saved value and setWidgetState stores through the host", async () => {
  const { window, requests, fromHost } = guest(JSON.stringify({ tab: 2 }));
  assert.deepEqual(plain(window.openai.widgetState), { tab: 2 });
  const saving = window.openai.setWidgetState({ tab: 3 });
  assert.deepEqual(window.openai.widgetState, { tab: 3 });
  const [request] = requests;
  assert.equal(request.method, "work-system/widgetState");
  assert.deepEqual(request.params, { state: { tab: 3 } });
  fromHost({ jsonrpc: "2.0", id: request.id, result: {} });
  await saving;
});

test("an answer widget can distinguish an unlinked bundle from an ordinary read failure", {
  timeout: 3000,
}, async (t) => {
  const { connectResultGuest } = await import(
    "../src/features/plugins/result-guest.ts"
  );
  const { embedTransport } = await import(
    "../src/features/plugins/embed-lease.ts"
  );
  const { CommandError } = await import("../src/api.ts");
  const { window, parent, fromHost } = guest();
  const { port1, port2 } = new MessageChannel();
  const errors = [];
  parent.postMessage = (message) => port2.postMessage(message);
  port2.onmessage = ({ data }) => {
    if (data.method === "ui/notifications/sandbox-resource-ready") {
      window.dispatchEvent(new Event("load"));
    } else {
      if (data.error) errors.push(data.error);
      fromHost(data);
    }
  };
  const record = {
    id: "result",
    pluginId: "crm",
    releaseId: "release",
    resource: { uri: "ui://crm/company-card", text: "<main>CRM</main>" },
    csp: {},
    input: {},
    result: null,
  };
  const ready = Promise.withResolvers();
  const message = "Link a local folder to download this bundle.";
  const uri = "ws-file://FLOW/hanbit.company";
  const disconnect = connectResultGuest(
    embedTransport(port1),
    async () => record,
    new AbortController().signal,
    {
      startProxy: () =>
        port2.postMessage({
          jsonrpc: "2.0",
          method: "ui/notifications/sandbox-proxy-ready",
          params: {},
        }),
      ready: ready.resolve,
      failed: () => ready.reject(new Error("Widget failed to initialize")),
      resize() {},
      files: {
        async read(id) {
          if (id === uri)
            throw new CommandError("local_folder_required", message, 409);
          if (id === "ws-file://FLOW/notes.txt")
            return {
              contents: [{ uri: id, mimeType: "text/plain", text: "Notes" }],
            };
          throw new Error("Read failed");
        },
      },
    },
  );
  t.after(() => {
    disconnect();
    port1.close();
    port2.close();
  });
  await ready.promise;
  const { downloadUrl } = await window.openai.getFileDownloadUrl({
    fileId: "ws-file://FLOW/notes.txt",
  });
  t.after(() => URL.revokeObjectURL(downloadUrl));
  assert.equal(await (await fetch(downloadUrl)).text(), "Notes");
  await assert.rejects(window.openai.getFileDownloadUrl({ fileId: uri }), {
    message,
    code: "local_folder_required",
  });
  await assert.rejects(
    window.openai.getFileDownloadUrl({ fileId: "ws-file://FLOW/other" }),
    {
      message: "Read failed",
      code: -32603,
    },
  );
  assert.deepEqual(errors, [
    { code: -32603, message, data: { code: "local_folder_required" } },
    { code: -32603, message: "Read failed" },
  ]);
});
