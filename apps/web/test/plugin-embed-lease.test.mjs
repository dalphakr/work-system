import assert from "node:assert/strict";
import { test } from "node:test";
import { embedLeases } from "../src/features/plugins/embed-lease.ts";
import { embedReference } from "../src/features/plugins/embed-reference.ts";
import { resourceCsp } from "../src/features/plugins/sandbox.ts";

test("input and JSON-RPC traffic never look up an embed guest during navigation", () => {
  const leases = embedLeases(
    assert.fail,
    "https://workspace.test",
    3,
    () => true,
  );
  const event = { source: { parent: {} }, origin: "null", ports: [] };
  leases.receive({
    ...event,
    data: { rowBinding: "input", gesture: "contextMenu" },
  });
  leases.receive({
    ...event,
    data: { jsonrpc: "2.0", id: 9, method: "work-system/contextMenu" },
  });
});

test("the iframe receives a single child document grant bound to its parent and private channel", (t) => {
  t.mock.method(globalThis, "setTimeout", () => 0);
  const oldWindow = globalThis.window;
  globalThis.window = globalThis;
  t.after(() => {
    globalThis.window = oldWindow;
  });
  const origin = "https://workspace.test";
  const guest = {};
  let active = true;
  const leases = embedLeases(
    () => guest,
    origin,
    3,
    () => active,
  );
  const mounts = [],
    closed = [];
  const first = leases.issue({
    mount: (peer, port) => mounts.push([peer, port]),
    close: () => closed.push("first"),
  });
  const second = leases.issue({
    mount: () => assert.fail("unclaimed embed"),
    close: () => closed.push("second"),
  });
  assert.notEqual(first.url, second.url);
  const addresses = [];
  const peer = {
    parent: guest,
    location: { replace: (address) => addresses.push(new URL(address)) },
  };
  const receive = (source, data, ports = []) =>
    leases.receive({ source, data, ports, origin: "null" });
  receive({ ...peer, parent: {} }, { embedClaim: first.id });
  active = false;
  receive(peer, { embedClaim: first.id });
  assert.equal(addresses.length, 0);
  active = true;
  receive(peer, { embedClaim: first.id });
  receive(peer, { embedClaim: first.id });
  assert.equal(addresses.length, 1);
  assert.equal(addresses[0].origin, origin);
  const [, proof] = addresses[0].hash.slice(1).split("/");
  assert.ok(proof && !first.url.includes(proof));
  const { port1, port2 } = new MessageChannel();
  t.after(() => {
    port1.close();
    port2.close();
  });
  receive(peer, { embedBind: first.id }, [port1]);
  receive({ ...peer }, { embedBind: proof }, [port1]);
  assert.equal(mounts.length, 0);
  receive(peer, { embedBind: proof }, [port1]);
  receive(peer, { embedBind: proof }, [port1]);
  assert.deepEqual(mounts, [[peer, port1]]);
  leases.clear();
  leases.clear();
  assert.deepEqual(closed, ["first", "second"]);
});

test("Markdown embeds retain the requested source and size; source policy permits only the host bootstrap path", () => {
  assert.deepEqual(embedReference("![[docs/brief.md#L4-L8|320x180]]"), {
    target: "docs/brief.md#L4-L8",
    size: { width: 320, height: 180 },
  });
  assert.deepEqual(embedReference("![Page](attachment://example)"), {
    target: "attachment://example",
    size: undefined,
  });
  assert.throws(() => embedReference("before ![doc](doc.md)"), {
    code: "invalid_input",
  });
  assert.match(
    resourceCsp({}, [], "https://workspace.test"),
    /frame-src about: https:\/\/workspace\.test\/plugin-embed\.html;/,
  );
  // Only the host opens https frames (06 FM-02, bundled Markdown plugin).
  assert.match(
    resourceCsp({}, [], "https://workspace.test", true),
    /frame-src about: https: https:\/\/workspace\.test\/plugin-embed\.html;/,
  );
});

test("a transient Preview failure can retry the same Markdown, with the parent grant on every open", async (t) => {
  const { prepareFileEmbed } = await import(
    "../src/features/plugins/file-embed.ts"
  );
  const oldWindow = globalThis.window;
  globalThis.window = { location: new URL("https://workspace.test/") };
  t.after(() => {
    globalThis.window = oldWindow;
  });
  const id = "385a816e-29ca-4bc3-a9c4-89313475eae3";
  const markdown = "![](attachment://" + id + ")";
  const parent = {
    viewId: "parent-view",
    hostContext: {
      file: {
        resourceUri: "ws-file://DEMO/plan.md",
        projectId: "project",
        path: "plan.md",
        name: "plan.md",
      },
    },
  };
  const opens = [],
    closed = [];
  let denied = false;
  t.mock.method(globalThis, "fetch", async (raw, { body }) => {
    const input = JSON.parse(body),
      name = raw.split("/").at(-1);
    if (name === "plugin.resolveLinks") {
      assert.equal(input.viewId, "parent-view");
      return Response.json({
        items: [
          denied
            ? { found: false }
            : {
                found: true,
                kind: "file",
                name: "notes.md",
                icon: "file-text",
              },
        ],
      });
    }
    if (name === "plugin.get")
      return Response.json({ runOn: "server", displayName: "CRM" });
    if (name === "plugin.resolveAttachment")
      return Response.json({
        viewer: {
          pluginId: "cd8b8056-f82f-4044-96bb-d9b4b6ae0e99",
          releaseId: "72851ef2-1eb4-43ae-9e58-2354352d9365",
          preview: { header: false },
        },
      });
    if (name === "plugin.open") {
      opens.push(input);
      if (opens.length === 1)
        return Response.json(
          { error: { code: "unavailable", message: "Retry" } },
          { status: 503 },
        );
      return Response.json({
        viewId: "child-view",
        pluginId: "cd8b8056-f82f-4044-96bb-d9b4b6ae0e99",
        releaseId: "72851ef2-1eb4-43ae-9e58-2354352d9365",
        entrypoint: "preview",
        toolName: null,
        input: {},
        result: null,
        csp: { connectDomains: [], frameDomains: [], resourceDomains: [] },
        resource: {
          uri: "ui://file/preview",
          mimeType: "text/html",
          text: "<main>Private child</main>",
        },
        hostContext: {
          workspace: { id: "workspace", name: "Workspace" },
          member: { id: "member", name: "Reader" },
          path: "/",
          writable: false,
          canComment: false,
        },
      });
    }
    if (name === "plugin.viewStatus")
      return Response.json({
        state: "active",
        writable: false,
        canComment: false,
        attachment: true,
      });
    if (name === "plugin.closeView") {
      closed.push(input.viewId);
      return Response.json({ ok: true });
    }
    throw new Error(name);
  });
  let mounted;
  const prepare = () =>
    prepareFileEmbed(
      markdown,
      parent,
      { entrypoint: "file", source: "installed" },
      [],
      new AbortController().signal,
      (_peer, _port, preview, child, _access, _ancestors, widget) => {
        mounted = { preview, child, widget };
        return () => {};
      },
    );
  await assert.rejects(prepare(), /Retry/);
  const lease = await prepare();
  assert.deepEqual(
    opens.map(({ parentViewId, entrypoint, attachmentId }) => ({
      parentViewId,
      entrypoint,
      attachmentId,
    })),
    [1, 2].map(() => ({
      parentViewId: "parent-view",
      entrypoint: "preview",
      attachmentId: id,
    })),
  );
  assert.equal(mounted, undefined);
  lease.mount({}, {});
  assert.equal(mounted.child.viewId, "child-view");
  assert.equal(mounted.widget.header, false);
  lease.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(closed, ["child-view"]);
  denied = true;
  const missing = await prepare();
  let fallback;
  missing.mount(
    {},
    {
      postMessage: (value) => {
        fallback = value;
      },
    },
  );
  assert.deepEqual(fallback, { label: "Preview unavailable" });
  assert.equal(opens.length, 2);
});

test("widget Reload obtains a fresh child and ignores a delayed close from the retired document", async (t) => {
  const previous = globalThis.window;
  globalThis.window = globalThis;
  t.after(() => {
    globalThis.window = previous;
  });
  const parent = {};
  const mounted = [],
    closed = [],
    navigations = [];
  const peer = {
    parent,
    location: {
      replace(address) {
        navigations.push(new URL(address));
      },
    },
  };
  const leases = embedLeases(
    () => parent,
    "https://workspace.test",
    2,
    () => true,
  );
  t.after(() => leases.clear());
  const content = (name) => ({
    mount() {
      mounted.push(name);
    },
    close() {
      closed.push(name);
    },
  });
  let release;
  const staged = new Promise((resolve) => {
    release = resolve;
  });
  const first = leases.issue(content("first"), () => staged);
  const receive = (data, ports = []) =>
    leases.receive({ origin: "null", source: peer, data, ports });
  receive({ embedClaim: first.id });
  function bind() {
    const { port1, port2 } = new MessageChannel();
    t.after(() => {
      port1.close();
      port2.close();
    });
    const proof = navigations.at(-1).hash.slice(1).split("/")[1];
    receive({ embedBind: proof }, [port1]);
    return port1;
  }
  const old = bind();
  const message = (data) =>
    old.dispatchEvent(new MessageEvent("message", { data }));
  message({ widgetAction: "reload", jsonrpc: "2.0", method: "test" });
  assert.equal(navigations.length, 1);
  message({ widgetAction: "reload" });
  release(content("fresh"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(navigations[0].search, navigations[1].search);
  assert.notEqual(navigations[0].hash, navigations[1].hash);
  bind();
  message({ closed: true });
  assert.deepEqual(mounted, ["first", "fresh"]);
  assert.deepEqual(closed, ["first"]);
  leases.clear();
  assert.deepEqual(closed, ["first", "fresh"]);
});
