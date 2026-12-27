import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { embedTransport } from "../src/features/plugins/embed-lease.ts";
import { withOpenaiFallback } from "../src/features/plugins/openai-compat-transport.ts";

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

async function connectedFrame(t) {
  const { port1, port2 } = new MessageChannel();
  const bridge = new AppBridge(
    null,
    { name: "Host", version: "1" },
    {},
    {
      hostContext: { theme: "dark" },
    },
  );
  t.after(async () => {
    await bridge.close();
    port1.close();
    port2.close();
  });
  await bridge.connect(withOpenaiFallback(embedTransport(port1)));
  const frame = guest();
  return {
    ...frame,
    bridge,
    async exchange(request) {
      const reply = once(port2, "message");
      port2.postMessage(request);
      const [message] = await reply;
      assert.equal(message.id, request.id);
      return message;
    },
    async fallback() {
      frame.window.dispatchEvent(new Event("load"));
      await tick();
      return frame.requests[0];
    },
  };
}

const editor = {
  jsonrpc: "2.0",
  method: "ui/initialize",
  id: 1,
  params: {
    protocolVersion: "2026-01-26",
    appInfo: { name: "Editor", version: "1" },
    appCapabilities: { experimental: { "work-system/fileSync": {} } },
  },
};

test("a delayed package reply cannot let the fallback replace fileSync", {
  timeout: 3000,
}, async (t) => {
  const frame = await connectedFrame(t);
  const packageReply = await frame.exchange(editor);
  const fallback = await frame.fallback();
  const declined = await frame.exchange(fallback);
  assert.equal(declined.error?.code, -32600);
  frame.fromHost(declined);
  await tick();
  frame.fromHost({ jsonrpc: "2.0", id: 7, method: "ping", params: {} });
  frame.fromHost(packageReply);
  await tick();
  assert.deepEqual(frame.requests, [fallback]);
  assert.equal(frame.window.openai.theme, "dark");
  assert.deepEqual(frame.bridge.getAppVersion(), editor.params.appInfo);
  assert.deepEqual(
    frame.bridge.getAppCapabilities(),
    editor.params.appCapabilities,
  );
});

test("a denied package handshake stays denied and a fresh frame initializes independently", {
  timeout: 3000,
}, async (t) => {
  const frame = await connectedFrame(t);
  const denied = await frame.exchange({ ...editor, params: {} });
  assert.ok(denied.error);
  frame.fromHost(denied);
  const fallback = await frame.fallback();
  const declined = await frame.exchange(fallback);
  assert.ok(declined.error);
  frame.fromHost(declined);
  await tick();
  assert.equal(frame.bridge.getAppCapabilities(), undefined);
  assert.deepEqual(frame.requests, [fallback]);

  const fresh = await connectedFrame(t);
  const request = await fresh.fallback();
  const reply = await fresh.exchange(request);
  fresh.fromHost(reply);
  await tick();
  assert.equal(fresh.requests[1].method, "ui/notifications/initialized");
  assert.deepEqual(fresh.bridge.getAppCapabilities(), {});
  assert.equal(frame.bridge.getAppCapabilities(), undefined);
});

test("a late client takes over from a successful fallback without inheriting capabilities", {
  timeout: 3000,
}, async (t) => {
  const frame = await connectedFrame(t);
  const init = await frame.fallback();
  frame.fromHost(await frame.exchange(init));
  await tick();
  assert.deepEqual(frame.bridge.getAppCapabilities(), {});
  const late = { ...editor, params: { ...editor.params, appCapabilities: {} } };
  frame.fromHost(await frame.exchange(late));
  const input = {
    jsonrpc: "2.0",
    method: "ui/notifications/tool-input",
    params: { arguments: { current: true } },
  };
  const inputs = [];
  frame.window.addEventListener("message", ({ data }) => {
    if (data.method === input.method) inputs.push(data);
  });
  frame.fromHost(input);
  await tick();
  assert.deepEqual(inputs, [input]);
  assert.deepEqual(frame.bridge.getAppVersion(), editor.params.appInfo);
  assert.deepEqual(frame.bridge.getAppCapabilities(), {});
});

test("a retired guest cannot start or finish fallback initialization", async () => {
  const before = guest();
  before.window.dispatchEvent(new Event("load"));
  before.window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.deepEqual(before.requests, []);
  const after = guest();
  after.window.dispatchEvent(new Event("load"));
  await tick();
  after.fromHost({
    jsonrpc: "2.0",
    id: after.requests[0].id,
    result: { protocolVersion: "2026-01-26", hostContext: { theme: "dark" } },
  });
  after.window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(after.requests.length, 1);
  assert.equal(after.window.openai.theme, "light");
});
