import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { registerBranchSave } from "../src/features/projects/branch-save.ts";
import {
  planTabletAddress,
  rememberRegistration,
  resolveTabletAddress,
  visitWorkspace,
} from "../src/ipad/address.ts";
import { installWorkspaceBridge } from "../src/ipad/registrations.ts";
import { WorkspaceSaveBlocked } from "../src/ipad/workspace-save-blocked.ts";

const main = "https://work.example.test";
const alternate = "https://verified.example.test";
const unknown = "https://other.example.test";
const thread = "11111111-1111-4111-8111-111111111111";
const post = `/#/thread/${thread}`;
const saved = (id, extra = {}) => ({
  id,
  origin: main,
  workspaceId: "one",
  memberId: id,
  signedIn: true,
  hasServerIdentity: true,
  verifiedOrigins: [alternate],
  ...extra,
});
const first = saved("first");
const second = saved("second");
const snapshot = {
  origin: main,
  active: first.id,
  registrations: [first, second],
};
const never = async () => assert.fail("Unexpected address verification");
const plan = (value, source = "link", current = snapshot) =>
  resolveTabletAddress(value, source, current, never);

test("registered and verified origins use the current member, then the latest signed-out registration", async () => {
  const rows = [first, { ...second, lastUsedAt: 25, signedIn: false }];
  for (const origin of [main, alternate]) {
    const current = await plan(origin + post, "link", {
      ...snapshot,
      registrations: rows,
    });
    assert.equal(current.registration.id, first.id);
    const recent = await plan(origin + post, "link", {
      ...snapshot,
      active: "another",
      registrations: rows,
    });
    assert.equal(recent.registration.id, second.id);
    assert.equal(recent.registration.signedIn, false);
    assert.equal(recent.registration.origin, main);
    assert.equal(recent.path, post);
  }
});

test("only IDs still present in the native snapshot contribute to fallback recency", async (t) => {
  const values = new Map();
  globalThis.localStorage = {
    setItem: (k, v) => values.set(k, v),
    getItem: (k) => values.get(k),
  };
  t.after(() => delete globalThis.localStorage);
  rememberRegistration(snapshot);
  rememberRegistration({ ...snapshot, active: second.id });
  const noActive = { ...snapshot, active: "" };
  rememberRegistration(noActive);
  assert.equal(
    (await plan(main + post, "link", noActive)).registration.id,
    second.id,
  );
  rememberRegistration({ ...noActive, registrations: [first] });
  assert.deepEqual([...values.values()], [JSON.stringify([first.id])]);
});

test("a normal Add creates a new sign-in while a pasted work link preserves its destination", async () => {
  for (const address of [main, "work.example.test", "work.example.test/"]) {
    assert.deepEqual(await plan(address, "typed"), {
      kind: "connect",
      server: main,
      path: "/",
      confirm: false,
    });
  }
  const wrapped = `worksystem://open?url=${encodeURIComponent(main + post)}`;
  for (const link of [
    main + post,
    wrapped,
    `work.example.test/threads/${thread}`,
  ]) {
    const target = await plan(link, "typed");
    assert.equal(target.registration.id, first.id);
    assert.equal(target.path, post);
  }
  assert.equal((await plan(main, "link")).registration.id, first.id);
  const fresh = { origin: "", active: "", registrations: [] };
  assert.deepEqual(await plan(unknown + post, "link", fresh), {
    kind: "add",
    server: unknown,
    path: post,
  });
  assert.deepEqual(await plan(unknown + post, "typed", fresh), {
    kind: "connect",
    server: unknown,
    path: post,
    confirm: false,
  });
});

test("file references, data filters, attachment and conflicts links survive the handoff", async () => {
  const sha = "a".repeat(40);
  for (const path of [
    `/projects/DSH/files/Launch%20Plan.md?ref=${sha}#L12-L18`,
    `/projects/DSH/files/report.pdf?ref=${sha}&pullId=${thread}#page=3`,
    `/projects/DSH/compare/app.ts?head=working&base=${sha}`,
    `/projects/DSH/local-changes/app.ts?threadId=${thread}`,
    "/projects/DSH/comments/assets/logo.svg",
    "/data/workspace/schemas/sales/tables/orders?row=a%2Cb,25&branch=June%20sale",
    `/threads/${thread}/conflicts`,
    `/attachments/${thread}`,
    "/#/issue/DSH-001",
  ]) {
    assert.equal((await plan(main + path)).path, path);
    assert.equal((await plan(main + path, "typed")).path, path);
  }
});

test("an unverified HTTPS origin must prove its identity before reusing an account", async () => {
  const seen = [];
  const target = await resolveTabletAddress(
    unknown + post,
    "link",
    snapshot,
    async (row, origin) => {
      seen.push([row.id, origin]);
      return row.id === second.id;
    },
  );
  assert.deepEqual(seen, [
    [first.id, unknown],
    [second.id, unknown],
  ]);
  assert.equal(target.registration.origin, main);
  assert.equal(target.registration.id, second.id);
  assert.equal(target.path, post);
  assert.deepEqual(
    await resolveTabletAddress(
      unknown + post,
      "link",
      snapshot,
      async () => false,
    ),
    { kind: "add", server: unknown, path: post },
  );
  const http = "http://work.example.test";
  assert.deepEqual(await plan(http + post), {
    kind: "add",
    server: http,
    path: post,
  });
  assert.equal((await plan(http + post, "typed")).confirm, true);
});

test("account links always start a separate login and ask before contacting an unknown server", async () => {
  for (const path of ["/invite/test-invite", "/reset/test-reset/"]) {
    for (const origin of [main, unknown, "http://office.local:8080"]) {
      for (const source of ["typed", "link"]) {
        assert.deepEqual(await plan(origin + path, source), {
          kind: "connect",
          server: origin,
          path,
          confirm: origin !== main,
        });
      }
    }
  }
});

test("reject invalid envelopes, local routes, external redirects and embedded credentials without echoing input", () => {
  for (const value of [
    "file:///tmp/doc",
    "javascript:alert(1)",
    "https:////invalid.test/",
    "//invalid.test",
    "https://owner:secret@work.example.test/#/thread/x",
    "https://@work.example.test",
    `${main}//unrelated.test`,
    `${main}/\\invalid.test`,
    `${main}/api/commands/auth.signIn`,
    `${main}/__ipad/registration/remove#/thread/x`,
    `${main}/oauth/consent`,
    `${main}/invite/test-secret?next=test`,
    `${main}/reset/test-secret#hidden`,
    `${main}/projects/DSH/files/doc.md#L9-L5`,
    `${main}/projects/DSH/files/a%2Fb.md`,
    `${main}/data/workspace/schemas/sales/tables/orders?row=1&row=2`,
    "worksystem://open?url=https://work.example.test&url=https://untrusted.test",
    "worksystem://wrong?url=https://work.example.test",
    "worksystem://open?url=file:///tmp/doc",
  ]) {
    for (const source of ["typed", "link"])
      assert.throws(() => planTabletAddress(value, source, snapshot), {
        message: "Invalid workspace link.",
      });
  }
  assert.throws(() => planTabletAddress("work.example.test", "link", snapshot));
});

test("each handoff replaces the old account URL and reloads on the same local origin", (t) => {
  const origin = "http://127.0.0.1:6000";
  const calls = [];
  globalThis.window = {
    location: {
      origin,
      pathname: "/invite/old",
      reload: () => calls.push("reload"),
    },
    history: {
      replaceState(_state, _title, url) {
        assert.ok(url instanceof URL);
        assert.equal(url.origin, origin);
        calls.push(url.href);
      },
    },
  };
  t.after(() => delete globalThis.window);
  const file = "/projects/A/files/June%20plan.md?ref=main#L4";
  for (const path of [post, "/data/workspace", file]) {
    visitWorkspace(path);
    assert.deepEqual(calls.splice(0), [origin + path, "reload"]);
  }
  for (const input of [
    "https://untrusted.test/",
    "//untrusted.test",
    "/\\redirect.test",
    "/projects/..//untrusted.test",
    "/%2e//untrusted.test",
  ])
    assert.throws(() => visitWorkspace(input));
  assert.deepEqual(calls, []);
});

test("a blocked editor prevents Add, proof and selection, including a received address", async (t) => {
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
  });
  globalThis.document = new EventTarget();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path);
    return Response.json({ value: snapshot });
  });
  const bridge = installWorkspaceBridge({
    manage() {},
    changed() {},
    add() {
      assert.fail("Add covered the editor");
    },
  });
  const unregister = registerBranchSave(
    { ...first, projectId: "one" },
    async () => false,
  );
  t.after(() => {
    unregister();
    bridge.stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  await bridge.refresh();
  await assert.rejects(bridge.presentAdd(unknown, post), WorkspaceSaveBlocked);
  await assert.rejects(
    resolveTabletAddress(unknown + post, "link", snapshot, bridge.prove),
    WorkspaceSaveBlocked,
  );
  await assert.rejects(bridge.choose({ id: second.id }), WorkspaceSaveBlocked);
  assert.deepEqual(calls, ["/__ipad/registrations"]);
});

test("a registration moved during confirmation cannot inherit a stale link and proof never sends its route", async (t) => {
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
  });
  globalThis.document = new EventTarget();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    const data = JSON.parse(options.body);
    calls.push({ path, data });
    if (path === "/__ipad/registration/address")
      return Response.json({ value: { verified: true, origins: [unknown] } });
    return Response.json({ value: snapshot });
  });
  const bridge = installWorkspaceBridge({
    manage() {},
    changed() {},
    add() {
      assert.fail("Unexpected Add");
    },
  });
  t.after(() => {
    bridge.stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  await bridge.refresh();
  const result = await resolveTabletAddress(
    unknown + post,
    "link",
    snapshot,
    bridge.prove,
  );
  assert.equal(result.registration.id, first.id);
  assert.deepEqual(calls.at(-1), {
    path: "/__ipad/registration/address",
    data: {
      id: first.id,
      origin: main,
      memberId: first.memberId,
      workspaceId: first.workspaceId,
      address: unknown,
      verifyOnly: true,
    },
  });
  await assert.rejects(
    bridge.choose({ id: first.id }, { ...first, origin: alternate }),
    WorkspaceSaveBlocked,
  );
  assert.equal(calls.length, 2);
});

async function sessionHost(t) {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    mode: "ipad",
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(() => server.close());
  const { installWorkspaceBridge: install } = await server.ssrLoadModule(
    "/src/ipad/registrations.ts",
  );
  const { requestCommand } = await server.ssrLoadModule("/src/api.ts");
  const { tabletRequest } = await server.ssrLoadModule("/src/ipad/git/disk.ts");
  const { visibleReadSignal } = await server.ssrLoadModule(
    "/src/ipad/session-requests.ts",
  );
  globalThis.window = Object.assign(new EventTarget(), { clearTimeout });
  const root = { setAttribute: t.mock.fn() };
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: (id) => (id === "root" ? root : null),
  });
  const bridge = install({ manage() {}, changed() {}, add() {} });
  t.after(() => {
    bridge.stop();
    delete globalThis.window;
    delete globalThis.document;
  });
  return { bridge, requestCommand, tabletRequest, visibleReadSignal, root };
}

test("reload pauses new requests, but an editor veto and a cached return preserve the document", async (t) => {
  const { requestCommand, tabletRequest } = await sessionHost(t);
  class Navigation extends Event {
    get isTrusted() {
      return true;
    }
  }
  const sent = [];
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    sent.push({ path, signal });
    return Response.json({ value: {} });
  });
  window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  await tabletRequest("checkout", {});
  const pending = requestCommand("projects.list", {});
  const exit = new Navigation("beforeunload", { cancelable: true });
  window.dispatchEvent(exit);
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(tabletRequest("checkout", {}), { name: "AbortError" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].signal.aborted, false);

  exit.preventDefault();
  await requestCommand("projects.get", {});
  window.dispatchEvent(new Navigation("beforeunload"));
  window.dispatchEvent(
    Object.assign(new Event("pagehide"), { persisted: true }),
  );
  window.dispatchEvent(new Event("pageshow"));
  await tabletRequest("journal", {});
  assert.deepEqual(
    sent.map((entry) => entry.path),
    ["/__ipad/checkout", "/api/commands/projects.get", "/__ipad/journal"],
  );
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(sent.every((entry) => entry.signal.aborted));
  await assert.rejects(requestCommand("projects.list", {}), {
    name: "AbortError",
  });
  assert.equal(sent.length, 3);
});

test("a failed selection preserves active requests and a committed change retires both transports", async (t) => {
  const { bridge, requestCommand, tabletRequest, visibleReadSignal, root } =
    await sessionHost(t);
  const sent = new Map();
  let refuse = true;
  t.mock.method(globalThis, "fetch", async (path, { signal }) => {
    if (path === "/__ipad/registrations")
      return Response.json({ value: snapshot });
    if (path === "/__ipad/choose") {
      assert.equal(visibleReadSignal().aborted, true);
      assert.equal(signal.aborted, false);
      return refuse
        ? Response.json(
            { error: { code: "busy", message: "Busy." } },
            { status: 409 },
          )
        : Response.json({ value: { ...snapshot, active: second.id } });
    }
    sent.set(path, signal);
    return Response.json({ value: {} });
  });
  await bridge.refresh();
  const caller = new AbortController();
  await tabletRequest("checkout", {}, caller.signal);
  await requestCommand("channel.list", {});
  const file = sent.get("/__ipad/checkout");
  const list = sent.get("/api/commands/channel.list");
  await assert.rejects(bridge.choose({ id: second.id }, second), {
    code: "busy",
  });
  assert.equal(visibleReadSignal().aborted, false);
  assert.equal(root.setAttribute.mock.callCount(), 0);
  assert.equal(file.aborted, false);
  assert.equal(list.aborted, false);
  const one = new AbortController();
  await requestCommand("projects.list", {}, one.signal);
  one.abort();
  assert.equal(sent.get("/api/commands/projects.list").aborted, true);
  assert.equal(list.aborted, false);
  refuse = false;
  await bridge.choose({ id: second.id }, second);
  assert.equal(caller.signal.aborted, false);
  assert.deepEqual(
    root.setAttribute.mock.calls.map((call) => call.arguments),
    [["data-ipad-retired", ""]],
  );
  assert.equal(file.aborted, true);
  assert.equal(list.aborted, true);
  assert.equal(visibleReadSignal().aborted, true);
  await assert.rejects(requestCommand("unread.getSummary", {}), {
    name: "AbortError",
  });
  await assert.rejects(tabletRequest("journal", {}), { name: "AbortError" });
  assert.equal(sent.size, 3);
});
