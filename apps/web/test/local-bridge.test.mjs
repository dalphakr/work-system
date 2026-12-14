import assert from "node:assert/strict";
import test from "node:test";
import { failureReason } from "../src/action-failure.ts";
import * as local from "../src/features/local/client.ts";
import { chooseWorkspaceFolder } from "../src/features/local/workspace-folder.ts";

function bridge(t) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "window", saved);
    else delete globalThis.window;
  });
  const device = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:41873",
      token: "fixture",
    }),
    chooseFolder: async () => null,
    chooseHarnessExecutable: async () => null,
  };
  globalThis.window = { workSystemLocal: device };
  return device;
}

const session = {
  workspace: { id: "workspace", name: "Example" },
  member: { id: "author" },
};
const raw = "native-fixture /private/qa/only token-should-not-appear";
const prepare = (signal) =>
  local.localCommand("local.preparePrivatePullCommit", {}, signal);
function safe(error) {
  assert.ok(error instanceof local.LocalCommandError);
  assert.equal(error.code, "runtime_unavailable");
  assert.equal(error.message, "Restart Work System and try again.");
  assert.equal(failureReason(error), error.message);
  assert.doesNotMatch(
    String(error) + JSON.stringify(error),
    /native-fixture|private\/qa|token-should-not-appear/,
  );
  return true;
}

test("03 PR-07: native rejections become safe, actionable errors before any local request", async (t) => {
  const device = bridge(t);
  const requests = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true }),
  );
  const initial = device.discovery;
  for (const error of [raw, "", null, { message: raw }, new Error(raw)]) {
    device.discovery = () => Promise.reject(error);
    await assert.rejects(prepare(), safe);
  }
  device.discovery = () => {
    throw raw;
  };
  await assert.rejects(prepare(), safe);
  device.discovery = async () => ({ baseUrl: raw, token: raw });
  await assert.rejects(prepare(), safe);
  assert.equal(requests.mock.callCount(), 0);
  device.discovery = initial;
  assert.deepEqual(await prepare(), { ok: true });
  assert.equal(requests.mock.callCount(), 1);
});

test("LF-04, 04 7-1: both picker cancellations are quiet; IPC failure is not a cancellation", async (t) => {
  const device = bridge(t);
  const requests = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  assert.equal(await chooseWorkspaceFolder(session), null);
  assert.equal(await local.chooseHarnessExecutable("claude"), null);
  device.chooseFolder = () => Promise.reject(raw);
  device.chooseHarnessExecutable = () => Promise.reject(raw);
  await assert.rejects(chooseWorkspaceFolder(session), safe);
  await assert.rejects(local.chooseHarnessExecutable("codex"), safe);
  delete device.chooseHarnessExecutable;
  assert.equal(await local.chooseHarnessExecutable("codex"), null);
  assert.equal(requests.mock.callCount(), 0);
});

test("04 1-2: a rejected file can be replaced without restarting the app", async (t) => {
  const device = bridge(t);
  for (const harness of ["codex", "claude"]) {
    device.chooseHarnessExecutable = async () => ({
      ok: false,
      code: "invalid_executable",
      message: raw,
    });
    await assert.rejects(local.chooseHarnessExecutable(harness), (error) => {
      assert.ok(error instanceof local.LocalCommandError);
      assert.equal(error.code, "invalid_executable");
      assert.equal(failureReason(error), "Choose an executable file.");
      assert.doesNotMatch(JSON.stringify(error), /native-fixture/);
      return true;
    });
    device.chooseHarnessExecutable = async () => ({ ok: true });
    assert.deepEqual(await local.chooseHarnessExecutable(harness), {
      ok: true,
    });
  }
});

test("LF-07: preserve command errors and cancellation, including abort during discovery", async (t) => {
  const device = bridge(t);
  const requests = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error: {
          code: "repository_mismatch",
          message: "Choose the linked repository.",
          count: 2,
        },
      },
      { status: 409 },
    ),
  );
  await assert.rejects(
    prepare(),
    (e) =>
      e instanceof local.LocalCommandError &&
      e.code === "repository_mismatch" &&
      e.count === 2 &&
      e.message === "Choose the linked repository.",
  );
  for (const error of [
    new local.LocalCommandError("cancelled", "Clone stopped."),
    new DOMException("Cancelled", "AbortError"),
  ]) {
    device.discovery = () => Promise.reject(error);
    await assert.rejects(prepare(), (e) => e === error);
  }
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  device.discovery = () => pending.promise;
  const late = prepare(controller.signal);
  controller.abort();
  pending.reject(raw);
  await assert.rejects(late, (e) => e === controller.signal.reason);
  assert.equal(requests.mock.callCount(), 1);
});
