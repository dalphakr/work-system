import assert from "node:assert/strict";
import test from "node:test";
import {
  registerBranchSave,
  saveBeforeBranchSwitch,
} from "../src/features/projects/branch-save.ts";
import { installWorkspaceBridge } from "../src/ipad/registrations.ts";
import { WorkspaceSaveBlocked } from "../src/ipad/workspace-save-blocked.ts";
import { registrationRemoval } from "../src/registration-removal.ts";

const origin = "https://one.invalid";
const active = {
  origin,
  id: "a",
  workspaceId: "workspace",
  memberId: "owner",
  hasServerIdentity: true,
  signedIn: true,
  verifiedOrigins: [],
  notifications: 0,
};
const peer = { ...active, id: "b", memberId: "peer", notifications: 3 };
const counts = { agentThreads: 0, dataChanges: 2 };

async function fixture(t) {
  const calls = [];
  const events = new EventTarget();
  globalThis.window = Object.assign(events, {
    location: { replace: () => calls.push("replace") },
    clearTimeout,
    setTimeout,
  });
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: () => null,
  });
  globalThis.localStorage = { removeItem: () => calls.push("purge") };
  events.addEventListener("work-system:save-layout", () =>
    calls.push("layout"),
  );
  const snapshot = { origin, active: active.id, registrations: [active, peer] };
  const requests = [];
  let version = "first";
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const name = url.slice("/__ipad/".length);
    const body = JSON.parse(opts.body);
    requests.push([name, body]);
    if (name !== "registrations") calls.push(name);
    const reply = (value) => Response.json({ value });
    if (name === "choose" || name === "registrations" || name === "unread")
      return reply(snapshot);
    if (name === "registration/work") return reply({ ...counts, version });
    if (name === "registration/address")
      return reply(
        body.verifyOnly
          ? { verified: true, origins: [body.address] }
          : { ok: true, origin: body.address, sessionValid: true },
      );
    if (name === "registration/remove")
      return reply(
        body.expected.version === version
          ? { removed: true }
          : { removed: false, counts: { ...counts, version } },
      );
    assert.fail(name);
  });
  const installed = installWorkspaceBridge({
    manage: () => calls.push("manage"),
    add: () => calls.push("add"),
    changed() {},
  });
  const bridge = window.workSystemWorkspaces;
  t.after(() => {
    installed.stop();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
  });
  await installed.refresh();
  const register = (projectId, save, settled, actor = active) => {
    const stop = registerBranchSave({ ...actor, projectId }, save, settled);
    t.after(stop);
    return stop;
  };
  return {
    calls,
    requests,
    bridge,
    installed,
    snapshot,
    register,
    changeVersion() {
      version = "second";
    },
  };
}

test("blocked iPad files hold every active registration change before layout or native I/O", async (t) => {
  const { bridge, installed, register, calls } = await fixture(t);
  register("one", async () => false);
  await bridge.countLocalWork(active);
  for (const run of [
    () => bridge.select(peer),
    () => bridge.openAddWorkspace(""),
    () => installed.choose({ add: true }),
    () =>
      installed.choose({ address: "https://two.invalid", trustedLAN: false }),
    () => bridge.updateAddress(active, "https://new.invalid"),
    () => bridge.verifyOrigin("https://other.invalid"),
    () => bridge.removeIfUnchanged(active, counts),
  ])
    await assert.rejects(run(), WorkspaceSaveBlocked);
  assert.deepEqual(calls, ["registration/work"]);
  assert.equal(bridge.origin, origin);
  assert.deepEqual(bridge.verifiedOrigins, []);
});

test("unsaved files keep removal counts and return to the affected editor", async (t) => {
  const { bridge, register, calls } = await fixture(t);
  register("one", async () => false);
  const states = [];
  let opened = 0;
  const removal = registrationRemoval(
    bridge,
    active,
    (state) => states.push(state),
    () => opened++,
  );
  await removal.count();
  const counted = states.at(-1);
  assert.equal(counted.state, "counted");
  assert.equal(await removal.confirm(), false);
  assert.equal(opened, 1);
  assert.deepEqual(states.at(-1), counted);
  assert.deepEqual(calls, ["registration/work"]);
});

test("a slow file must finish before selection, which does not queue a second shortcut", async (t) => {
  const { bridge, register, calls } = await fixture(t);
  const gate = Promise.withResolvers();
  register("one", async (reason) => {
    assert.equal(reason, "workspace");
    calls.push("writing");
    await gate.promise;
    calls.push("saved");
    return true;
  });
  register("two", async () => {
    calls.push("second");
    return true;
  });
  register(
    "other",
    async () => assert.fail("another member's file"),
    undefined,
    peer,
  );
  const selecting = bridge.select(peer);
  await assert.rejects(bridge.openAddWorkspace(""), WorkspaceSaveBlocked);
  assert.deepEqual(calls, ["writing"]);
  gate.resolve();
  await selecting;
  assert.deepEqual(calls, [
    "writing",
    "saved",
    "second",
    "layout",
    "choose",
    "replace",
  ]);
});

test("failed saves, newer edits and a replaced editor are not accepted as acknowledgments", async (t) => {
  const { bridge, register, calls } = await fixture(t);
  const stop = register("one", async () => {
    throw new Error("Out of storage");
  });
  await assert.rejects(bridge.select(peer), WorkspaceSaveBlocked);
  stop();
  let dirty = false;
  const first = register(
    "one",
    async () => true,
    () => !dirty,
  );
  const second = register("two", async () => {
    dirty = true;
    return true;
  });
  await assert.rejects(
    bridge.updateAddress(active, "https://new.invalid"),
    WorkspaceSaveBlocked,
  );
  second();
  dirty = false;
  const changed = register("two", async () => {
    first();
    register("one", async () => true);
    return true;
  });
  await assert.rejects(bridge.select(peer), WorkspaceSaveBlocked);
  assert.deepEqual(calls, []);
  changed();
  await bridge.openAddWorkspace("");
  assert.deepEqual(calls, ["add"]);
});

test("inactive registration work and address recovery keep their count checks during a file conflict", async (t) => {
  const { bridge, register, calls, changeVersion } = await fixture(t);
  register("one", async () => false);
  const removal = registrationRemoval(bridge, peer, () => {});
  await removal.count();
  changeVersion();
  assert.equal(await removal.confirm(), false);
  assert.equal(await removal.confirm(), true);
  assert.deepEqual(calls, [
    "registration/work",
    "layout",
    "registration/remove",
    "layout",
    "registration/remove",
    "purge",
  ]);
  assert.equal(
    (await bridge.updateAddress(peer, "https://new.invalid")).ok,
    true,
  );
  assert.equal(calls.includes("replace"), false);
});

test("a repeated work count cannot substitute a new removal version while the editor is saving", async (t) => {
  const { bridge, register, calls, requests, changeVersion } = await fixture(t);
  const gate = Promise.withResolvers();
  register("one", async () => {
    await gate.promise;
    return true;
  });
  await bridge.countLocalWork(active);
  const removing = bridge.removeIfUnchanged(active, counts);
  changeVersion();
  await bridge.countLocalWork(active);
  gate.resolve();
  assert.equal((await removing).removed, false);
  assert.equal(requests.at(-1)[1].expected.version, "first");
  assert.equal(calls.includes("purge"), false);
  assert.equal((await bridge.removeIfUnchanged(active, counts)).removed, true);
  assert.deepEqual(calls.slice(-4), [
    "layout",
    "registration/remove",
    "purge",
    "replace",
  ]);
});

test("an account replacement or unmounted bridge cancels a pending save without selecting its target", async (t) => {
  const { bridge, installed, register, snapshot, calls } = await fixture(t);
  const gate = Promise.withResolvers();
  register("one", async () => {
    await gate.promise;
    return true;
  });
  const moving = bridge.select(peer);
  snapshot.active = peer.id;
  await installed.refresh();
  gate.resolve();
  await assert.rejects(moving, WorkspaceSaveBlocked);
  const pending = bridge.verifyOrigin("https://new.invalid");
  installed.stop();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(calls, []);
});

test("a successful verification preserves the origin and an ordinary branch change remains project scoped", async (t) => {
  const { bridge, register, calls } = await fixture(t);
  register("one", async (reason) => {
    calls.push(reason ?? "branch");
    return true;
  });
  register("two", async () => {
    calls.push("other project");
    return true;
  });
  await saveBeforeBranchSwitch({ ...active, projectId: "one" });
  assert.deepEqual(calls, ["branch"]);
  const url = "https://verified.invalid";
  assert.deepEqual(await bridge.verifyOrigin(url), {
    verified: true,
    origins: [url],
  });
  assert.deepEqual(bridge.verifiedOrigins, [url]);
  assert.equal(bridge.origin, origin);
  assert.deepEqual(calls, [
    "branch",
    "workspace",
    "other project",
    "registration/address",
  ]);
  assert.equal((await bridge.updateAddress(active, url)).ok, true);
  assert.deepEqual(calls.slice(-3), [
    "layout",
    "registration/address",
    "replace",
  ]);
});
