import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

test("workspace ready replays the full snapshot and GitHub opening requires a live click", async () => {
  const window = new EventTarget(),
    document = new EventTarget();
  const activation = { isActive: false };
  window.top = window;
  const origin = "https://server.example",
    active = { origin, memberId: "a", workspaceId: "ws" };
  const first = { ...active, notifications: 1 },
    other = { ...active, memberId: "b", notifications: 5 };
  let rows = [first, other];
  const calls = [];
  document.querySelector = () => ({ content: origin });
  window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        calls.push({ name, args });
        if (name === "unread_snapshot")
          return { active, registrations: [...rows] };
      },
    },
  };
  const shellKey = 'work-system:shell:v1:["w","a"]';
  const storage = new Map([
    [shellKey, '{"focus":"one","tabs":["one","two"]}'],
    ["unrelated", "keep-private"],
  ]);
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    {
      window,
      document,
      localStorage: {
        get length() {
          return storage.size;
        },
        key: (i) => [...storage.keys()][i],
        getItem: (k) => storage.get(k),
      },
      CustomEvent,
      location: { origin: "http://127.0.0.1:12345" },
      navigator: { userActivation: activation },
    },
  );
  assert.deepEqual(Object.entries(window.__workSystemReadShells()), [
    [shellKey, storage.get(shellKey)],
  ]);
  storage.set(shellKey, '{"focus":"two","tabs":["one","two"]}');
  assert.equal(
    window.__workSystemReadShells()[shellKey],
    storage.get(shellKey),
  );
  const snapshots = [];
  window.addEventListener("work-system:workspace-unread", (e) =>
    snapshots.push(e.detail),
  );
  window.dispatchEvent(
    new CustomEvent("work-system:workspace-unread-ready", { detail: active }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.workSystemWorkspaces.origin, origin);
  assert.deepEqual(snapshots.at(-1), { active, registrations: [first, other] });
  rows = [first];
  window.dispatchEvent(new Event("work-system:desktop-unread-changed"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(snapshots.at(-1), { active, registrations: [first] });
  assert.throws(() => window.workSystemGitHub.begin());
  assert.throws(() => window.workSystemGitHub.beginAppSetup("create-app"));
  activation.isActive = true;
  const abandoned = window.workSystemGitHub.begin();
  abandoned.cancel();
  await assert.rejects(
    abandoned.open("https://github.com/login/oauth/authorize"),
  );
  const login = window.workSystemGitHub.begin();
  const url =
    "https://github.com/login/oauth/authorize?client_id=example&state=fixture&code_challenge=fixture&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fserver.example%2Fgithub%2Fcallback";
  await login.open(url);
  await assert.rejects(login.open(url));
  assert.deepEqual(
    calls
      .filter((c) => c.name === "open_github" && c.args.address)
      .map((c) => c.args.address),
    [url],
  );
  assert.throws(() => window.workSystemGitHub.beginAppSetup("edit"));
  const create = window.workSystemGitHub.beginAppSetup("create-app");
  await create.open("create-url");
  assert.deepEqual(
    { ...calls.at(-1).args },
    { setup: "create-app", address: "create-url" },
  );
  await assert.rejects(create.open("create-url"));
  const install = window.workSystemGitHub.beginAppSetup("install");
  install.cancel();
  await assert.rejects(install.open("install-url"));
  assert.deepEqual(
    { ...calls.at(-1).args },
    { setup: "install", address: null },
  );
});

test("links leaving the workspace open in the system browser and refusals are reported", async () => {
  const window = new EventTarget(),
    document = new EventTarget();
  window.top = window;
  document.querySelector = () => null;
  const native = [];
  window.open = (...args) => {
    native.push(args);
    return null;
  };
  const opened = [];
  let refuse;
  window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        if (name !== "open_external") return;
        opened.push(args.address);
        if (refuse) throw refuse;
      },
    },
  };
  const clicks = [];
  const listen = document.addEventListener.bind(document);
  document.addEventListener = (type, listener, options) => {
    if (type === "click") clicks.push({ listener, options });
    listen(type, listener, options);
  };
  const errors = [];
  window.addEventListener("work-system:external-link-error", (event) =>
    errors.push(event.detail.message),
  );
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    {
      window,
      document,
      localStorage: { length: 0, key: () => null, getItem: () => null },
      CustomEvent,
      URL,
      location: {
        origin: "http://127.0.0.1:12345",
        href: "http://127.0.0.1:12345/#/thread/1",
      },
      navigator: { userActivation: { isActive: true } },
    },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(
    window.open("https://github.com/acme/app/pull/3", "_blank", "noopener"),
    null,
  );
  window.open("about:blank", "work-system-github", "popup");
  window.open("/#/thread/2", "_blank");
  assert.deepEqual(opened, ["https://github.com/acme/app/pull/3"]);
  assert.deepEqual(
    native.map(([address]) => address),
    ["about:blank", "/#/thread/2"],
  );

  // Every click delegation is a bubble-phase listener, after page handlers.
  const click = clicks.at(-1);
  assert.notEqual(click.options, true);
  const press = (href, init = {}) => {
    const event = {
      button: 0,
      defaultPrevented: false,
      target: { closest: () => ({ href }) },
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...init,
    };
    click.listener(event);
    return event.defaultPrevented;
  };
  assert.equal(press("https://chatgpt.com/auth/device"), true);
  assert.equal(
    press("https://example.com/docs", { defaultPrevented: true }),
    true,
  );
  assert.equal(press("https://example.com/docs", { button: 1 }), false);
  assert.equal(press("http://127.0.0.1:12345/#/thread/3"), false);
  assert.equal(press("blob:http://127.0.0.1:12345/download"), false);
  // Team-internal hosts and mail links open like any other address.
  assert.equal(press("mailto:team@example.com"), true);
  assert.equal(press("http://intranet:8080/wiki"), true);
  assert.equal(press("http://10.0.0.8/dashboard"), true);
  assert.deepEqual(opened.slice(1), [
    "https://chatgpt.com/auth/device",
    "mailto:team@example.com",
    "http://intranet:8080/wiki",
    "http://10.0.0.8/dashboard",
  ]);

  // Sign-in details and other schemes are refused before reaching the app.
  assert.equal(press("https://user:secret@example.com/"), true);
  assert.equal(press("file:///etc/hosts"), true);
  assert.equal(window.open("vscode://file/etc/hosts"), null);
  assert.equal(opened.length, 5);
  assert.deepEqual(errors, [
    "Links with sign-in details can't open from Work System.",
    "Only http, https and mailto links can open from Work System.",
    "Only http, https and mailto links can open from Work System.",
  ]);

  refuse = "Open the link from the workspace.";
  assert.equal(press("http://example.com/plain"), true);
  await settle();
  assert.equal(errors.at(-1), "Open the link from the workspace.");
  refuse = new Error("native failure");
  window.open("https://example.com/next");
  await settle();
  assert.equal(errors.at(-1), "Couldn't open the link in your browser.");

  await assert.rejects(
    window.workSystemExternal.open("ftp://files.example.com/"),
    { message: "Only http, https and mailto links can open from Work System." },
  );
  await assert.rejects(window.workSystemExternal.open("/#/thread/4"), {
    message: "This link isn't valid.",
  });
  // The caller of the explicit API shows its own error, not a second notice.
  assert.equal(errors.length, 5);
  for (const scheme of ["javascript:", "VbScRiPt:"]) {
    assert.equal(press(scheme), true);
    assert.equal(window.open(scheme), null);
    await assert.rejects(window.workSystemExternal.open(scheme), /Only http/);
  }
  assert.equal(native.length, 2);
  assert.equal(errors.length, 9);
});

test("menu and shortcuts cannot overlap workspace switches, and failures allow a new choice", async () => {
  const window = new EventTarget(),
    document = new EventTarget();
  window.top = window;
  let rejectFirst;
  const first = new Promise((_, reject) => {
    rejectFirst = reject;
  });
  const calls = [];
  window.__TAURI__ = {
    core: {
      invoke(name, args) {
        if (name !== "select_registration") return;
        calls.push(args.key.memberId);
        if (calls.length === 1) return first;
        if (calls.length === 2) return Promise.reject("private details");
      },
    },
  };
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    { window, document, CustomEvent },
  );
  const select = window.workSystemWorkspaces.select;
  const pending = select({ memberId: "owner" });
  await select({ memberId: "member" });
  assert.deepEqual(calls, ["owner"]);
  rejectFirst({ code: "server_denied", reason: "The server denied access." });
  await assert.rejects(pending, {
    message: "Couldn't open the workspace. The server denied access.",
  });
  await assert.rejects(select({ memberId: "member" }), {
    message: "Couldn't open the workspace.",
  });
  await select({ memberId: "owner" });
  assert.deepEqual(calls, ["owner", "member", "owner"]);
});

test("the initial menu is scoped and obsolete responses cannot repopulate it", async () => {
  const window = new EventTarget(),
    document = new EventTarget();
  window.top = window;
  const requests = [],
    delivered = [];
  window.__TAURI__ = {
    core: {
      invoke(name, { ready }) {
        assert.equal(name, "unread_snapshot");
        const pending = Promise.withResolvers();
        requests.push({ ready, ...pending });
        return pending.promise;
      },
    },
  };
  vm.runInNewContext(
    await readFile(
      new URL("../src-tauri/src/bridge.js", import.meta.url),
      "utf8",
    ),
    { window, document, CustomEvent },
  );
  window.addEventListener("work-system:workspace-unread", (event) =>
    delivered.push(event.detail),
  );
  const a = { origin: "https://a.example", workspaceId: "w", memberId: "a" };
  const b = { ...a, memberId: "b" };
  const initial = { active: a, registrations: [a, b] };
  const next = { active: b, registrations: [b] };
  const start = (detail) =>
    window.dispatchEvent(
      new CustomEvent("work-system:workspace-unread-ready", { detail }),
    );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  document.readyState = "interactive";
  document.dispatchEvent(new Event("readystatechange"));
  assert.equal(requests[0].ready, false);
  requests[0].resolve(initial);
  await settle();
  const read = window.workSystemWorkspaces.initialRegistrations;
  assert.equal(read(a), initial);
  assert.equal(read(b), undefined);
  assert.equal(read({ ...a, origin: "https://b.example" }), undefined);
  assert.equal(read({ ...a, workspaceId: "different" }), undefined);
  assert.deepEqual(delivered, []);
  start(a);
  assert.deepEqual(delivered, [initial]);
  assert.equal(read(a), undefined);
  assert.equal(requests[1].ready, true);
  window.dispatchEvent(new Event("work-system:workspace-unread-stop"));
  start(b);
  requests[1].resolve(initial);
  await settle();
  assert.equal(requests[2].ready, true);
  assert.deepEqual(delivered, [initial]);
  requests[2].resolve(next);
  await settle();
  assert.deepEqual(delivered, [initial, next]);
  const changed = () =>
    window.dispatchEvent(new Event("work-system:desktop-unread-changed"));
  changed();
  changed();
  requests[3].resolve({ active: b, registrations: [a, b] });
  await settle();
  assert.equal(requests[4].ready, false);
  assert.deepEqual(delivered, [initial, next]);
  requests[4].resolve(null);
  await settle();
  assert.equal(delivered.at(-1), null);
  changed();
  window.dispatchEvent(new Event("work-system:unauthenticated"));
  changed();
  requests[5].resolve(next);
  await settle();
  assert.equal(delivered.length, 3);
  assert.equal(requests.length, 6);
});
