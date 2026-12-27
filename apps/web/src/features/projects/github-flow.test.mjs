import assert from "node:assert/strict";
import test from "node:test";
import {
  connectAccount,
  setUpGitHubApp,
  startGitHubFlow,
} from "./github-flow.ts";

const input = { organization: "fixture", workspaceName: "Workspace" };
const createUrl = "http://127.0.0.1/fixture/new?state=app-1";
const installUrl = "http://127.0.0.1/apps/fixture/installations/new";
const authUrl = "http://127.0.0.1/login/oauth/authorize?state=member-1";

function host(t, desktop, failure) {
  const calls = [];
  const handle = (step) => {
    calls.push(["reserve", step]);
    return {
      open: async (...args) => {
        calls.push(["open", ...args]);
        if (failure) throw Error("Desktop open failed");
      },
      cancel: () => calls.push(["cancel"]),
    };
  };
  const popup = {
    location: { href: "about:blank" },
    close: () => calls.push(["close"]),
    document: {
      createElement: () => ({
        append(field) {
          this.field = field;
        },
        submit() {
          calls.push([
            "form",
            this.method,
            this.action,
            this.field.name,
            this.field.value,
          ]);
        },
      }),
      body: { append() {} },
    },
  };
  const win = {
    open() {
      calls.push(["popup"]);
      return popup;
    },
    workSystemGitHub: desktop
      ? {
          begin: () => handle("member"),
          beginAppSetup: (step) => handle(step),
        }
      : undefined,
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: win,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  });
  return { calls, popup };
}

function fixture(log) {
  return async ({ name }, data) => {
    log.push([name, data]);
    switch (name) {
      case "projects.github.beginApp":
        return { url: createUrl, manifest: "fixture manifest" };
      case "projects.github.beginInstallation":
        return { url: installUrl, state: "install-1" };
      case "projects.github.authorize":
        return { url: authUrl };
      case "projects.github.callbackResult":
        return { ready: true, code: "code", installationId: "42" };
      case "projects.github.finishApp":
      case "projects.github.installApp":
      case "projects.github.connect":
        return {};
      default:
        throw Error(name);
    }
  };
}
for (const desktop of [true, false]) {
  for (const step of ["create-app", "install"]) {
    test(`${desktop ? "desktop" : "web"} ${step} reserves on click and finishes against the originating command client`, async (t) => {
      const { calls, popup } = host(t, desktop);
      const command = fixture(calls);
      const flow = startGitHubFlow(
        (target) => setUpGitHubApp(command, step, input, target),
        step,
      );
      assert.deepEqual(calls[0], desktop ? ["reserve", step] : ["popup"]);
      assert.equal(await flow.finished, true);
      const create = step === "create-app",
        state = create ? "app-1" : "install-1";
      assert.deepEqual(
        calls.filter(([name]) => name === "projects.github.callbackResult"),
        [["projects.github.callbackResult", { state }]],
      );
      assert.deepEqual(
        calls.at(-2),
        create
          ? ["projects.github.finishApp", { state, code: "code" }]
          : ["projects.github.installApp", { state, installationId: "42" }],
      );
      if (desktop) {
        assert.equal(
          calls.some(([name]) => name === "popup"),
          false,
        );
        assert.deepEqual(calls[2], ["open", create ? createUrl : installUrl]);
      } else if (create)
        assert.deepEqual(calls[2], [
          "form",
          "POST",
          createUrl,
          "manifest",
          "fixture manifest",
        ]);
      else assert.equal(popup.location.href, installUrl);
      assert.deepEqual(calls.at(-1), desktop ? ["cancel"] : ["close"]);
    });
  }
}

for (const desktop of [true, false]) {
  test(`${desktop ? "desktop" : "web"} request completes without an organization or installation ID`, async (t) => {
    const { calls } = host(t, desktop);
    const command = async (def, data) => {
      if (def.name !== "projects.github.callbackResult")
        return fixture(calls)(def, data);
      assert.deepEqual(data, { state: "install-1" });
      return {
        ready: true,
        installationRequested: true,
        code: null,
        installationId: null,
        error: null,
      };
    };
    const flow = startGitHubFlow(
      (target) =>
        setUpGitHubApp(
          command,
          "install",
          { ...input, organization: "" },
          target,
          () => calls.push(["requested"]),
        ),
      "install",
    );
    assert.equal(await flow.finished, true);
    assert.deepEqual(calls.slice(-2), [
      ["requested"],
      [desktop ? "cancel" : "close"],
    ]);
    assert.ok(!calls.some(([name]) => name === "projects.github.installApp"));
  });
}

test("an incomplete callback without a request flag cannot finish installation", async (t) => {
  const { calls } = host(t, true);
  const command = async (def, data) =>
    def.name === "projects.github.callbackResult"
      ? { ready: true, installationId: null }
      : fixture(calls)(def, data);
  await assert.rejects(
    startGitHubFlow(
      (target) =>
        setUpGitHubApp(command, "install", input, target, assert.fail),
      "install",
    ).finished,
    /wasn't finished/,
  );
  assert.ok(!calls.some(([name]) => name === "projects.github.installApp"));
});

test("web member OAuth keeps its popup and the original state", async (t) => {
  const { calls, popup } = host(t, false);
  const flow = startGitHubFlow((target, signal) =>
    connectAccount(fixture(calls), target, signal),
  );
  assert.equal(await flow.finished, true);
  assert.equal(popup.location.href, authUrl);
  assert.deepEqual(calls[0], ["popup"]);
  assert.deepEqual(calls.at(-2), [
    "projects.github.connect",
    { state: "member-1", code: "code" },
  ]);
});

test("desktop member OAuth opens the approval link through the bridge", async (t) => {
  const { calls } = host(t, true);
  const flow = startGitHubFlow((target, signal) =>
    connectAccount(fixture(calls), target, signal),
  );
  assert.equal(await flow.finished, true);
  assert.deepEqual(calls, [
    ["reserve", "member"],
    ["projects.github.authorize", {}],
    ["open", authUrl],
    ["projects.github.callbackResult", { state: "member-1" }],
    ["projects.github.connect", { state: "member-1", code: "code" }],
    ["cancel"],
  ]);
});

test("desktop member OAuth releases the bridge when the system browser cannot open", async (t) => {
  const { calls } = host(t, true, true);
  await assert.rejects(
    startGitHubFlow((target, signal) =>
      connectAccount(fixture(calls), target, signal),
    ).finished,
    /Desktop open failed/,
  );
  assert.deepEqual(calls.at(-1), ["cancel"]);
  assert.equal(
    calls.some(([name]) => name === "projects.github.callbackResult"),
    false,
  );
});

test("a cancelled desktop member OAuth leaves the retry its own state", async (t) => {
  const { calls } = host(t, true);
  const stalled = Promise.withResolvers(),
    polling = Promise.withResolvers();
  const command = async ({ name }, data) => {
    if (name === "projects.github.authorize")
      return { url: "http://127.0.0.1/login/oauth/authorize?state=old" };
    if (name === "projects.github.callbackResult") {
      polling.resolve();
      return stalled.promise;
    }
    throw Error(`Stale completion ${JSON.stringify(data)}`);
  };
  const first = startGitHubFlow((target, signal) =>
    connectAccount(command, target, signal),
  );
  await polling.promise;
  first.cancel();
  const retry = startGitHubFlow((target, signal) =>
    connectAccount(fixture(calls), target, signal),
  );
  stalled.resolve({ ready: true, code: "stale" });
  await assert.rejects(first.finished, { name: "AbortError" });
  assert.equal(await retry.finished, true);
  assert.deepEqual(
    calls.filter(([name]) => name === "projects.github.connect"),
    [["projects.github.connect", { state: "member-1", code: "code" }]],
  );
  assert.equal(calls.filter(([name]) => name === "cancel").length, 2);
});

test("cancellation invalidates a callback already in flight and a retry has its own state", async (t) => {
  const { calls } = host(t, true);
  const stalled = Promise.withResolvers(),
    polling = Promise.withResolvers();
  const command = async ({ name }, data) => {
    if (name === "projects.github.beginInstallation")
      return { url: installUrl, state: "old" };
    if (name === "projects.github.callbackResult") {
      polling.resolve();
      return stalled.promise;
    }
    throw Error(`Stale completion ${JSON.stringify(data)}`);
  };
  const first = startGitHubFlow(
    (target) => setUpGitHubApp(command, "install", input, target),
    "install",
  );
  await polling.promise;
  first.cancel();
  const retry = startGitHubFlow(
    (target) => setUpGitHubApp(fixture(calls), "install", input, target),
    "install",
  );
  stalled.resolve({ ready: true, installationId: "1" });
  await assert.rejects(first.finished, { name: "AbortError" });
  assert.equal(await retry.finished, true);
  assert.equal(calls.filter(([name]) => name === "cancel").length, 2);
  assert.deepEqual(
    calls.filter(([name]) => name === "projects.github.installApp"),
    [
      [
        "projects.github.installApp",
        { state: "install-1", installationId: "42" },
      ],
    ],
  );
});
test("closing settings before begin returns discards the pending URL", async (t) => {
  const { calls } = host(t, true);
  const begin = Promise.withResolvers();
  const work = startGitHubFlow(
    (target) =>
      setUpGitHubApp(
        ({ name }) => {
          assert.equal(name, "projects.github.beginApp");
          return begin.promise;
        },
        "create-app",
        input,
        target,
      ),
    "create-app",
  );
  work.cancel();
  begin.resolve({ url: createUrl, manifest: "fixture manifest" });
  await assert.rejects(work.finished, { name: "AbortError" });
  assert.deepEqual(calls, [["reserve", "create-app"], ["cancel"]]);
});

for (const phase of ["begin", "open"]) {
  test(`releases the desktop handle after ${phase} fails`, async (t) => {
    const { calls } = host(t, true, phase === "open");
    const command =
      phase === "begin"
        ? async () => {
            throw Error("Begin failed");
          }
        : fixture(calls);
    await assert.rejects(
      startGitHubFlow(
        (target) => setUpGitHubApp(command, "create-app", input, target),
        "create-app",
      ).finished,
      /failed/i,
    );
    assert.deepEqual(calls.at(-1), ["cancel"]);
    assert.equal(
      calls.some(([name]) => name === "projects.github.callbackResult"),
      false,
    );
  });
}

test("install finishes a verified existing installation without opening GitHub or polling", async (t) => {
  const { calls } = host(t, true);
  const command = async ({ name }, data) => {
    calls.push([name, data]);
    if (name === "projects.github.beginInstallation")
      return { state: "resume", url: installUrl, installationId: "42" };
    assert.equal(name, "projects.github.installApp");
    return { ok: true };
  };
  const flow = startGitHubFlow(
    (target) => setUpGitHubApp(command, "install", input, target),
    "install",
  );
  assert.equal(await flow.finished, true);
  assert.deepEqual(calls, [
    ["reserve", "install"],
    ["projects.github.beginInstallation", { recoverExisting: true }],
    ["projects.github.installApp", { state: "resume", installationId: "42" }],
    ["cancel"],
  ]);
});
