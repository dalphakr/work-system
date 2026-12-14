import assert from "node:assert/strict";
import test from "node:test";
import {
  pluginAppKind,
  rememberAppNames,
} from "../src/features/plugins/app-address.ts";
import { pluginLocation } from "../src/features/plugins/location.ts";
import {
  beginHistoryCheck,
  finishHistoryCheck,
  historyTargets,
} from "../src/history-access.ts";
import { checkHistoryLocations } from "../src/history-checks.ts";
import { current, fresh, navigate, restore, serialize } from "../src/layout.ts";
import { browserLocation, browserUrl } from "../src/location-url.ts";

const origin = "https://work.example.test";
const threadId = "0f0d7c3e-3d4b-4c3a-9f58-6c1d2b8e1a10";
const crm = { id: "plugin-crm", name: "crm" };
const session = { workspace: { id: "ws" }, member: { id: "member" } };

function withWindow(t) {
  const previous = globalThis.window;
  globalThis.window = { location: new URL(origin) };
  t.after(() => {
    globalThis.window = previous;
    rememberAppNames([]);
  });
}

test("07 PE-02 Global, Thread and details addresses use the installation's workspace name", (t) => {
  withWindow(t);
  rememberAppNames([crm]);
  const cases = [
    [pluginLocation({ pluginId: crm.id, entrypoint: "global" }), "/apps/crm"],
    [
      pluginLocation({
        pluginId: crm.id,
        entrypoint: "global",
        path: "/deals/7 & 8%",
      }),
      "/apps/crm/deals/7%20%26%208%25",
    ],
    [
      pluginLocation({
        pluginId: crm.id,
        entrypoint: "thread",
        threadId,
        path: "/board?",
      }),
      `/threads/${threadId}/apps/crm/board%3F`,
    ],
    [
      { kind: "plugin-details", id: JSON.stringify(["installed", crm.id]) },
      "/apps/crm/details",
    ],
  ];
  for (const [location, path] of cases) {
    assert.equal(browserUrl(location).href, origin + path);
    assert.deepEqual(browserLocation(new URL(path, origin)), location);
  }
  // Development plugins, file views and unknown installations keep the fragment.
  for (const location of [
    pluginLocation({ source: "dev", pluginId: crm.id, entrypoint: "global" }),
    pluginLocation({ pluginId: "other", entrypoint: "global" }),
    pluginLocation({
      pluginId: crm.id,
      entrypoint: "file",
      projectId: "project",
      filePath: "a.crm",
    }),
  ]) {
    const url = browserUrl(location);
    assert.equal(url.pathname, "/");
    assert.deepEqual(browserLocation(url), {
      kind: location.kind,
      id: location.id,
    });
  }
  for (const invalid of ["/apps/CRM", "/apps/crm?x=1", "/apps/c"])
    assert.equal(browserLocation(new URL(invalid, origin)), undefined);
});

test("an app address read before the catalog opens the named installation in place, or Not found", async (t) => {
  withWindow(t);
  const address = new URL(`/threads/${threadId}/apps/crm/deals`, origin);
  const pending = browserLocation(address);
  assert.equal(pending.kind, pluginAppKind);
  // The pending location keeps its address until it resolves.
  assert.equal(browserUrl(pending).href, address.href);
  const missing = browserLocation(new URL("/apps/gone", origin));
  const state = fresh(pending);
  navigate(state, state.focus, missing, { target: "new-tab" });
  assert.equal(
    state.historyAccess.locations[
      JSON.stringify([missing.kind, missing.id, undefined])
    ],
    "checking",
  );
  const targets = historyTargets(state);
  const epoch = state.historyAccess.epoch;
  const calls = [];
  await checkHistoryLocations(
    session,
    targets,
    new AbortController().signal,
    (checked, readable, updates) =>
      finishHistoryCheck(state, epoch, checked, readable, updates),
    {
      desktop: () => false,
      local: () => assert.fail("unexpected sidecar call"),
      posts: async () => [],
      remote: async (name, input) => {
        calls.push(name);
        if (name === "plugin.list") return { plugins: [crm] };
        assert.equal(name, "navigation.checkLocations");
        assert.deepEqual(input.locations, [{ kind: "thread", id: threadId }]);
        return { readable: [true] };
      },
    },
  );
  assert.deepEqual(calls.sort(), ["navigation.checkLocations", "plugin.list"]);
  const opened = pluginLocation({
    pluginId: crm.id,
    entrypoint: "thread",
    threadId,
    path: "/deals",
  });
  const [first, second] = Object.values(state.frames);
  assert.deepEqual(
    { kind: current(first).kind, id: current(first).id },
    { kind: opened.kind, id: opened.id },
  );
  assert.equal(current(second).kind, pluginAppKind);
  assert.equal(
    state.historyAccess.locations[
      JSON.stringify([missing.kind, missing.id, undefined])
    ],
    "denied",
  );
  // A reload restores the resolved installation.
  assert.ok(
    historyTargets(restore(serialize(state))).some(
      ({ kind, id }) => kind === "plugin" && id === opened.id,
    ),
  );
  beginHistoryCheck(state);
});

test("a reloaded app address keeps the restored tab, and a new window address opens its own", (t) => {
  withWindow(t);
  const screen = pluginLocation({ pluginId: crm.id, entrypoint: "global" });
  const saved = serialize(fresh(screen));
  // The catalog is not loaded yet, so the address is the pending kind.
  const pending = browserLocation(new URL("/apps/crm", origin));
  assert.equal(pending.kind, pluginAppKind);
  const reloaded = restore(saved, pending, true);
  assert.equal(Object.keys(reloaded.frames).length, 1);
  assert.equal(current(reloaded.frames[reloaded.focus]).id, screen.id);
  const opened = restore(saved, pending);
  assert.equal(Object.keys(opened.frames).length, 2);
  assert.equal(current(opened.frames[opened.focus]).kind, pluginAppKind);
});
