import assert from "node:assert/strict";
import test from "node:test";
import { localCommand } from "../src/features/local/client.ts";
import {
  displayCommand,
  reviewDevicePermission,
} from "../src/features/plugins/device-permission.ts";
import { openView, viewGateway } from "../src/features/plugins/gateway.ts";
import { ownView } from "../src/features/plugins/media.ts";

const initial = {
  pluginId: "finder",
  releaseId: "release-a",
  pluginName: "Finder",
  source: "Project A · plugins/finder",
  addedBy: "Workspace owner",
  command: "node",
  args: ["./Finder Tags.mjs", "--label", ""],
  cwd: "",
  allowed: false,
  missingEnv: [],
};

test("an Allow click approves only the displayed member, release and command", async () => {
  let current = initial;
  const reviews = [Promise.withResolvers(), Promise.withResolvers()];
  const shown = [...reviews];
  const approvals = [];
  const rpc = async (name, input) => {
    assert.equal(input.expectedMemberId, "member");
    if (name === "local.plugin.deviceStatus") return current;
    assert.equal(name, "local.plugin.allow");
    approvals.push(input.releaseId);
    if (input.releaseId !== current.releaseId) throw Error("Release changed");
    return { ...current, allowed: true };
  };
  const ready = reviewDevicePermission(
    "finder",
    new AbortController().signal,
    (prompt) => {
      if (prompt) shown.shift().resolve(prompt);
    },
    "member",
    rpc,
  );
  const first = await reviews[0].promise;
  assert.deepEqual(first.status, initial);
  assert.equal(
    displayCommand(first.status),
    'node "./Finder Tags.mjs" --label ""',
  );
  assert.deepEqual(approvals, []);
  current = { ...initial, releaseId: "release-b", args: ["changed.mjs"] };
  first.allow();
  const next = await reviews[1].promise;
  assert.equal(displayCommand(next.status), "node changed.mjs");
  first.allow();
  assert.deepEqual(approvals, ["release-a"]);
  next.allow();
  next.allow();
  assert.equal((await ready).releaseId, "release-b");
  assert.deepEqual(approvals, ["release-a", "release-b"]);
});

test("an already allowed device skips review and a closed prompt cannot approve", async () => {
  const controller = new AbortController();
  const seen = Promise.withResolvers();
  let calls = 0;
  const rpc = async () => {
    calls++;
    return initial;
  };
  const pending = reviewDevicePermission(
    "finder",
    controller.signal,
    (p) => seen.resolve(p),
    "member",
    rpc,
  );
  const prompt = await seen.promise;
  controller.abort();
  prompt.allow();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(calls, 1);
  const ready = await reviewDevicePermission(
    "finder",
    new AbortController().signal,
    assert.fail,
    "member",
    async (name) => {
      assert.equal(name, "local.plugin.deviceStatus");
      return { ...initial, allowed: true, missingEnv: ["TAG_PREFIX"] };
    },
  );
  assert.deepEqual(ready.missingEnv, ["TAG_PREFIX"]);
});

test("an installed device view sends open, tools, plugin resources and one close to its issuing runtime", async (t) => {
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture",
      }),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  const target = {
    source: "installed",
    pluginId: "finder",
    entrypoint: "global",
  };
  const grant = {
    viewId: "bound",
    hostViewId: "bound",
    pluginId: "finder",
    releaseId: "release-a",
    entrypoint: "global",
    input: {},
    result: null,
    toolName: null,
    resource: { uri: "ui://finder/home", mimeType: "text/html", text: "" },
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
    hostContext: {
      workspace: { id: "w", name: "W" },
      member: { id: "member", name: "M" },
      path: "/",
    },
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.origin, "http://127.0.0.1:43210");
    const name = url.pathname.split("/").at(-1);
    const input = JSON.parse(init.body);
    calls.push(name);
    if (name === "local.plugin.open") {
      assert.equal(input.releaseId, grant.releaseId);
      assert.equal(input.pluginId, target.pluginId);
      return Response.json(grant);
    }
    assert.equal(input.viewId, grant.viewId);
    if (name === "local.plugin.callTool") return Response.json({ content: [] });
    if (name === "local.plugin.readResource")
      return Response.json({ contents: [] });
    return Response.json({ ok: true });
  });
  const lease = ownView(
    openView(target, undefined, undefined, "release-a"),
    (i) => localCommand("local.plugin.closeView", i),
  );
  const gateway = viewGateway(
    target,
    await lease.ready,
    new AbortController().signal,
  );
  await gateway.tool("listTags");
  await gateway.resource("ui://finder/tags");
  await Promise.all([lease.close(), lease.close()]);
  assert.deepEqual(calls, [
    "local.plugin.open",
    "local.plugin.callTool",
    "local.plugin.readResource",
    "local.plugin.closeView",
  ]);
});
