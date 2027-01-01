import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function setup(t, platform) {
  const dom = new JSDOM("<main></main>", {
    url: "https://recordings.example.test",
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = window.document;
  for (const name of [
    "Node",
    "NodeFilter",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "Element",
    "ShadowRoot",
    "MutationObserver",
    "DOMRect",
    "Event",
    "CustomEvent",
    "PointerEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "AbortController",
    "AbortSignal",
  ])
    globalThis[name] = window[name];
  window.matchMedia = () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const { createElement: h } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const loader = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    mode: platform === "ipad" ? "ipad" : "test",
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  const clients = new Set();
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    for (const client of clients) client.dispose();
    await loader.close();
    await settle();
    dom.window.close();
    delete globalThis.workSystemTranscription;
    delete globalThis.window;
    delete globalThis.document;
  });
  return { h, root, flushSync, loader, clients };
}

for (const platform of ["mac", "ipad"]) {
  test(`${platform} settings follow the active recording client and never delete posts`, async (t) => {
    const { h, root, flushSync, loader, clients } = await setup(t, platform);
    const { useWorkspaceRecordings } = await loader.ssrLoadModule(
      "/src/features/account/recording-retention.ts",
    );
    const { useCaptureClient } = await loader.ssrLoadModule(
      "/src/features/conversations/transcription/client.ts",
    );
    const scope = JSON.stringify(["team", "me", platform]);
    const originals = ["older", "newer"].map((id, index) => ({
      id,
      scope,
      channelId: "room",
      state: "archived",
      modelSelectionVersion: 1,
      source: "room",
      isPrivate: true,
      incomplete: false,
      durationMs: 2000,
      recordedAt: `2020-01-0${index + 1}T00:00:00Z`,
      expires: index + 1,
    }));
    const writes = [];
    let enabled = false;
    let delay;
    globalThis.workSystemTranscription = window.workSystemTranscription = {
      async vault(input) {
        const { memberId, workspaceId, op } = input;
        if (op === "list") {
          if (workspaceId !== "team" || memberId !== "me") return { rows: [] };
          const copy = originals.map((item) => JSON.stringify(item));
          await delay;
          return { rows: copy, deleteAfterOrganizing: enabled };
        }
        writes.push(input);
        if (op === "retention") {
          enabled = input.deleteAfterOrganizing;
          return { deleteAfterOrganizing: enabled };
        }
        assert.equal(op, "forget");
        const index = originals.findIndex((row) => row.id === input.id);
        assert.ok(index >= 0);
        originals.splice(index, 1);
        return {};
      },
    };
    const command = t.mock.fn(async () => {
      throw Error("No server calls expected");
    });
    let model;
    function Capture(props) {
      clients.add(useCaptureClient(props));
      model = useWorkspaceRecordings(props);
      return null;
    }
    function open(workspaceId, memberId) {
      const session = {
        workspace: { id: workspaceId },
        member: { id: memberId, name: "Alex" },
      };
      flushSync(() => root.render(h(Capture, { command, session })));
    }
    const ids = () => model.state.archive?.originals.map((row) => row.rootId);
    open("team", "me");
    await settle();
    assert.deepEqual(ids(), ["newer", "older"]);
    assert.equal(model.state.archive.deleteAfterOrganizing, false);
    await model.setPreference(true);
    await settle();
    assert.equal(model.state.archive.deleteAfterOrganizing, true);
    assert.deepEqual(ids(), ["newer", "older"]);
    flushSync(() => model.select("older"));
    assert.equal(model.state.selected.rootId, "older");
    const previous = model;
    let release;
    delay = new Promise((resolve) => {
      release = resolve;
    });
    const late = model.refresh();
    open("team", "other");
    assert.equal(model.state.selected, undefined);
    assert.equal(ids(), undefined);
    release();
    await late;
    await settle();
    assert.deepEqual(ids(), []);
    assert.equal(await previous.confirm("older"), false);
    assert.equal(await previous.setPreference(false), false);
    open("other", "me");
    await settle();
    assert.deepEqual(ids(), []);
    open("team", "me");
    await settle();
    assert.equal(model.state.selected, undefined);
    assert.deepEqual(ids(), ["newer", "older"]);
    enabled = false;
    window.dispatchEvent(
      new window.Event(
        platform === "ipad" ? "work-system:ipad-resumed" : "focus",
      ),
    );
    await settle();
    assert.equal(model.state.archive.deleteAfterOrganizing, false);
    model.select("older");
    assert.equal(await model.confirm("older"), true);
    await settle();
    assert.deepEqual(ids(), ["newer"]);
    const owner = { workspaceId: "team", memberId: "me" };
    assert.deepEqual(writes, [
      { ...owner, op: "retention", deleteAfterOrganizing: true },
      { ...owner, op: "forget", id: "older" },
    ]);
    assert.equal(command.mock.callCount(), 0);
  });
}

test("recording controls preserve saved audio and require confirmation on all four layouts", async (t) => {
  const { h, root, flushSync, loader } = await setup(t);
  const ui = (file) =>
    loader.ssrLoadModule(
      `/@fs/${fileURLToPath(new URL(`../../../packages/ui/src/${file}`, import.meta.url))}`,
    );
  const { RecordingSettings } = await ui(
    "screens/settings/recording-settings.tsx",
  );
  const { useRecordingRetention } = await ui(
    "hooks/use-recording-retention.ts",
  );
  const { Dialog } = await ui("components/ui/dialog.tsx");
  const { SettingsDialogContent } = await ui(
    "screens/settings/settings-dialog.tsx",
  );
  const find = (selector) => document.querySelector(selector);
  const click = (element) => flushSync(() => element.click());
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  // Reproduce the bundled order. The phone shell sets a neutral icon color
  // after loading the recording controls. Check the rendered SVG itself.
  const styles = [
    "../../../packages/ui/src/screens/settings/recording-settings.css",
    "../../mobile/src/styles/controls.css",
  ];
  for (const file of styles) {
    const style = document.createElement("style");
    style.textContent = readFileSync(new URL(file, import.meta.url), "utf8");
    document.head.append(style);
  }
  const neutral = document.createElement("button");
  neutral.className = "f-iconbtn";
  document.body.append(neutral);
  for (const platform of ["mac", "ipad", "ios", "android"]) {
    document.documentElement.dataset.platform = platform;
    const phone = platform === "ios" || platform === "android";
    const dialog = () => find(phone ? "dialog[open]" : '[role="alertdialog"]');
    const writes = [];
    let fail = true;
    let archive = {
      deleteAfterOrganizing: false,
      originals: [
        {
          rootId: "a",
          source: "room",
          recordedAt: "2025-04-15T12:00:00Z",
          durationMs: 12000,
          isPrivate: true,
          incomplete: true,
        },
      ],
    };
    const client = {
      subscribeRetention: () => () => {},
      getRecordingRetention: async () => archive,
      async setDeleteAfterOrganizing(enabled) {
        archive = { ...archive, deleteAfterOrganizing: enabled };
      },
      async deleteOriginal(id) {
        writes.push(id);
        if (fail) throw Error("Unavailable");
        archive = { ...archive, originals: [] };
      },
    };
    function Panel() {
      const settings = useRecordingRetention(client);
      const body = h(RecordingSettings, { settings, platform });
      return phone
        ? body
        : h(
            Dialog,
            { open: true },
            h(
              SettingsDialogContent,
              { section: "recordings", canManageWorkspace: false },
              body,
            ),
          );
    }
    flushSync(() => root.render(h(Panel)));
    await frame();
    await settle();
    const pref = find('[role="switch"]');
    assert.ok(pref, platform);
    if (phone) {
      const style = getComputedStyle(pref);
      assert.deepEqual(
        ["--track-width", "--track-height", "--track-inset"].map((name) =>
          style.getPropertyValue(name).trim(),
        ),
        ["40px", "24px", platform === "ios" ? "2px" : "3px"],
      );
    } else {
      const track = getComputedStyle(pref);
      const thumb = getComputedStyle(
        pref.querySelector('[data-slot="switch-thumb"]'),
      );
      assert.deepEqual([track.width, track.height], ["28px", "16px"]);
      assert.deepEqual([thumb.width, thumb.height], ["14px", "14px"]);
    }
    assert.equal(pref.getAttribute("aria-checked"), "false");
    assert.equal(
      document.getElementById(pref.getAttribute("aria-labelledby")).textContent,
      "Delete local audio after organizing",
    );
    assert.match(
      document.getElementById(pref.getAttribute("aria-describedby"))
        .textContent,
      /Keep existing audio, posts and transcripts/,
    );
    click(pref);
    await settle();
    assert.equal(pref.getAttribute("aria-checked"), "true");
    const trash = find('[aria-label^="Delete audio,"]');
    assert.equal(trash.textContent, "");
    const icon = trash.querySelector("svg");
    assert.ok(icon);
    assert.equal(icon.getAttribute("stroke"), "currentColor");
    assert.equal(getComputedStyle(icon).color, "var(--destructive)");
    assert.equal(getComputedStyle(neutral).color, "var(--m-ink)");
    assert.match(
      trash.getAttribute("aria-label"),
      /2025.*12 s · Private · Incomplete/,
    );
    click(trash);
    await frame();
    assert.ok(dialog(), platform);
    assert.equal(document.activeElement.textContent, "Cancel");
    click(document.activeElement);
    await frame();
    assert.equal(dialog(), null);
    assert.deepEqual(writes, []);
    click(trash);
    await frame();
    assert.match(dialog().textContent, /Posts and transcripts stay unchanged/);
    const action = () =>
      [...dialog().querySelectorAll("button")].find(
        (b) => b.textContent !== "Cancel",
      );
    assert.equal(action().textContent, "Delete");
    click(action());
    await settle();
    assert.ok(dialog().querySelector('[role="alert"]'));
    assert.equal(action().textContent, "Try again");
    fail = false;
    click(action());
    await settle();
    await frame();
    assert.equal(dialog(), null);
    assert.deepEqual(writes, ["a", "a"]);
    assert.equal(find('[aria-label^="Delete audio,"]'), null);
    assert.match(document.body.textContent, /No saved recordings/);
    assert.equal(document.activeElement.textContent, "Saved audio");
    flushSync(() => root.render(null));
  }
});
