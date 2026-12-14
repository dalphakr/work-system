import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  fileViewerStatus,
  previousFileViewer,
  trackFileViewer,
} from "../src/features/plugins/file-embed-installation.ts";
import { savedWidgetReleaseChanged } from "../src/features/plugins/saved-widget.ts";

test("a disabled viewer reopens only for the current readable declaration", async (t) => {
  const view = {},
    pluginId = crypto.randomUUID(),
    markdown = "![[accounts/Hanbit.company]]";
  const originalWindow = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => {
    globalThis.window = originalWindow;
  });
  let status = "not_found",
    state = "active",
    declared = true,
    check,
    declaration;
  let requests = 0,
    reloads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return status === "not_found"
      ? Response.json(
          { error: { code: "not_found", message: "Missing." } },
          { status: 404 },
        )
      : Response.json({ status, displayName: "CRM" });
  });
  const notify = (id) =>
    window.dispatchEvent(
      new CustomEvent(savedWidgetReleaseChanged, { detail: id }),
    );
  const messages = [];
  const port = new EventTarget();
  port.postMessage = (message) => messages.push(message);
  const tracked = trackFileViewer(
    view,
    markdown,
    { pluginId, displayName: "CRM" },
    { mount() {}, close() {} },
    {
      get: () => ({ state }),
      subscribe(fn) {
        check = fn;
        return () => {};
      },
    },
    {
      hasEmbed: () => declared,
      watchEmbed(_, fn) {
        declaration = fn;
        return () => {};
      },
    },
    true,
    assert.fail,
  );
  tracked.mount({}, port, () => reloads++);
  await setImmediate();
  assert.deepEqual(previousFileViewer(view, markdown), {
    pluginId,
    displayName: "CRM",
  });
  assert.equal(previousFileViewer({}, markdown), undefined);
  assert.equal(requests, 1);
  notify(crypto.randomUUID());
  await setImmediate();
  assert.equal(requests, 1);
  assert.equal(
    (await fileViewerStatus(pluginId, new AbortController().signal, "CRM"))
      .displayName,
    "CRM",
  );
  await assert.rejects(
    fileViewerStatus(pluginId, new AbortController().signal),
    { code: "not_found" },
  );
  status = "enabled";
  state = "checking";
  check();
  notify(pluginId);
  await setImmediate();
  assert.deepEqual(messages.at(-1), { hidden: true });
  assert.equal(reloads, 0);
  state = "active";
  check();
  await setImmediate();
  assert.equal(reloads, 1);
  declared = false;
  declaration();
  notify(pluginId);
  await setImmediate();
  assert.deepEqual(messages.at(-1), { hidden: true });
  assert.equal(previousFileViewer(view, markdown), undefined);
  assert.equal(reloads, 1);
  tracked.close();
});
