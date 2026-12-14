import assert from "node:assert/strict";
import test from "node:test";
import { guardAppExit } from "../src/app-exit.ts";

function exit(frames, listen, confirmQuit) {
  const target = new EventTarget(),
    finished = [],
    flushed = [];
  target.addEventListener("work-system:before-close-frame", listen);
  const event = new CustomEvent("work-system:before-app-exit", {
    cancelable: true,
    detail: { finish: (approved) => finished.push(approved) },
  });
  guardAppExit(
    target,
    frames,
    event,
    () => flushed.push(true),
    undefined,
    confirmQuit,
  );
  return { finished, flushed, event };
}
test("a clean app exit flushes the layout and lets the native default proceed", () => {
  const calls = [];
  const { event, finished, flushed } = exit(
    ["tab", "floating", "drawer"],
    (e) => calls.push(e.detail.frameId),
  );
  assert.deepEqual(calls, ["tab", "floating", "drawer"]);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(finished, []);
  assert.deepEqual(flushed, [true]);
});
test("quit waits for both editors, and Cancel in the second retains every frame", () => {
  const pending = [];
  const { event, finished, flushed } = exit(["first", "second"], (e) => {
    e.preventDefault();
    pending.push(e.detail);
  });
  assert.ok(event.defaultPrevented);
  assert.equal(pending.length, 1);
  pending[0].close();
  pending[0].close();
  assert.equal(pending.length, 2);
  pending[1].cancel();
  pending[1].close();
  assert.deepEqual(finished, [false]);
  assert.deepEqual(flushed, []);
});
test("discard or save accepts restart exactly once after the dirty frame", () => {
  let decide;
  const { event, finished, flushed } = exit(["dirty", "clean"], (e) => {
    if (e.detail.frameId === "dirty") {
      e.preventDefault();
      decide = e.detail;
    }
  });
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(finished, []);
  decide.close();
  decide.cancel();
  assert.deepEqual(finished, [true]);
  assert.deepEqual(flushed, [true]);
});
test("running agents hold the exit until the member answers Quit or Cancel (04 3-11)", async () => {
  for (const quit of [false, true]) {
    let answer;
    const asked = new Promise((resolve) => {
      answer = resolve;
    });
    const { event, finished, flushed } = exit(
      ["tab"],
      () => {},
      () => asked,
    );
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(finished, []);
    answer(quit);
    await asked;
    await Promise.resolve();
    assert.deepEqual(finished, [quit]);
    assert.deepEqual(flushed, quit ? [true] : []);
  }
});
test("an editor's Cancel ends the exit before running agents are asked about", () => {
  let asked = 0;
  const { finished } = exit(
    ["dirty"],
    (e) => {
      e.preventDefault();
      e.detail.cancel();
    },
    () => {
      asked++;
      return Promise.resolve(true);
    },
  );
  assert.equal(asked, 0);
  assert.deepEqual(finished, [false]);
});

test("workspace sign-out waits for member cache cleanup before revoking the native session", async (t) => {
  const { createServer } = await import("vite");
  const { fileURLToPath } = await import("node:url");
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
  });
  t.after(() => vite.close());
  const { signOutOfWorkspace } = await vite.ssrLoadModule(
    "/src/features/local/agent-exit-confirm.tsx",
  );
  const session = { workspace: { id: "workspace" }, member: { id: "member" } };
  const scope = {
    expectedWorkspaceId: "workspace",
    expectedMemberId: "member",
  };
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:4000",
        token: "test",
      }),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  const entered = Promise.withResolvers();
  const clean = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const name = new URL(url).pathname.split("/").at(-1);
    calls.push(name);
    if (name === "local.agent.unsyncedThreads")
      return Response.json({ count: 0 });
    if (name === "local.agent.cacheClear") {
      assert.deepEqual(JSON.parse(init.body), { ...scope, redownload: false });
      entered.resolve();
      await clean.promise;
    } else {
      assert.equal(name, "local.agent.resumeCacheAfterFailedSignOut");
      assert.deepEqual(JSON.parse(init.body), scope);
    }
    return Response.json({ ok: true });
  });
  const leave = () => calls.push("signed-out screen");
  const revoke = async (command) => {
    calls.push(command.name);
  };
  const pending = signOutOfWorkspace(session, leave, revoke);
  await entered.promise;
  assert.deepEqual(calls, [
    "local.agent.unsyncedThreads",
    "local.agent.cacheClear",
  ]);
  clean.resolve();
  await pending;
  assert.deepEqual(calls.slice(2), ["auth.signOut", "signed-out screen"]);

  calls.length = 0;
  await assert.rejects(
    signOutOfWorkspace(session, leave, async () => {
      throw Error("Server refused sign-out");
    }),
    /Server refused sign-out/,
  );
  assert.deepEqual(calls, [
    "local.agent.unsyncedThreads",
    "local.agent.cacheClear",
    "local.agent.resumeCacheAfterFailedSignOut",
  ]);

  delete window.workSystemLocal;
  calls.length = 0;
  await signOutOfWorkspace(session, leave, revoke);
  assert.deepEqual(calls, ["auth.signOut", "signed-out screen"]);
});
