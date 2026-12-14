import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { setImmediate as next } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { prepare } from "../../../server/src/modules/plugins/package.ts";

// Exercise the shipped HTML and JSON-RPC messages without reserving the browser slot.
const dir = new URL("../../../../plugins/media/", import.meta.url);
const files = await Promise.all(
  (await readdir(dir)).map(async (path) => ({
    path,
    bytes: await readFile(new URL(path, dir)),
  })),
);
const { server, metadata, content } = prepare(files);
assert.equal(server, null);
const screens = new Map(
  metadata.entrypoints.map((entry) => [entry.type, entry]),
);
assert.deepEqual([...screens.keys()].sort(), ["file", "global", "preview"]);
assert.equal(screens.get("preview").header, false);
assert.equal(screens.get("file").extensions.length, 18);
const script = new TextDecoder()
  .decode(content.get(screens.get("global").screen.path))
  .match(/<script>([\s\S]*?)<\/script>/)[1];
class Element {
  children = [];
  value = "";
  textContent = "";
  hidden = false;
  connected = false;
  constructor(tag) {
    this.tag = tag;
  }
  append(...elements) {
    for (const e of elements) {
      e.parent = this;
      this.children.push(e);
    }
  }
  replaceChildren(...elements) {
    for (const e of this.children) e.parent = null;
    this.children = [];
    this.append(...elements);
  }
  get isConnected() {
    return this.connected || !!this.parent?.isConnected;
  }
  querySelectorAll(tag) {
    return this.children.flatMap((e) => [
      ...(e.tag === tag ? [e] : []),
      ...e.querySelectorAll(tag),
    ]);
  }
  setAttribute() {}
  removeAttribute(name) {
    delete this[name];
  }
}
const elements = new Map(
  ["search", "groups", "status", "retry"].map((id) => {
    const e = new Element(id);
    e.connected = true;
    return [id, e];
  }),
);
const variables = new Map();
const style = {
  setProperty: (key, value) => variables.set(key, value),
  removeProperty: (key) => variables.delete(key),
};
const document = {
  documentElement: { style },
  querySelector: (s) => elements.get(s.slice(1)),
  createElement: (t) => new Element(t),
  createElementNS: (_, t) => new Element(t),
};
const handlers = new Map(),
  calls = [];
let revoked = false,
  failInitialization = true,
  failAudio = true,
  staleThumbnail;
const rows = [
  ["A", "docs/flow.png", "remote", "2026-11-25"],
  ["B", "docs/flow.png", "local", "2026-11-26"],
  ["A", "clips/intro.mp4", "remote", "2026-11-27"],
  ["B", "sound/설명.ogg", "local", "2026-11-28"],
].map(([projectId, path, source, modifiedAt]) => ({
  projectId,
  projectName: "Project " + projectId,
  projectIdentifier: projectId,
  path,
  name: path.split("/").at(-1),
  kind: "file",
  source,
  modifiedAt,
  resourceUri: "ws-file://" + projectId + "/" + path,
  location: { type: "file", projectId, path, source },
}));
const origin = "https://fixture.invalid";
const deliver = (data) =>
  handlers.get("message")({
    data: { jsonrpc: "2.0", ...data },
    source: parent,
    origin,
  });
const parent = {
  postMessage(message) {
    const msg = structuredClone(message);
    calls.push(msg);
    const reply = (result) =>
      queueMicrotask(() => deliver({ id: msg.id, result }));
    if (msg.method === "ui/initialize" && failInitialization) {
      queueMicrotask(() =>
        deliver({ id: msg.id, error: { message: "fixture" } }),
      );
      return;
    }
    if (msg.method === "ui/initialize")
      reply({
        hostContext: {
          theme: "light",
          styles: { variables: { "--color-text-primary": "#000" } },
        },
      });
    if (msg.method === "work-system/command") {
      const {
        name,
        input: { extension, kind },
      } = msg.params;
      assert.equal(name, "customFile.list");
      assert.equal(kind, "file");
      if (failAudio && extension === "ogg") {
        queueMicrotask(() =>
          deliver({ id: msg.id, error: { message: "fixture" } }),
        );
        return;
      }
      reply({
        items: rows.filter(
          (r) =>
            r.name.endsWith("." + extension) &&
            !(revoked && r.projectId === "B"),
        ),
      });
    }
    if (msg.method === "work-system/resources/mediaUrl") {
      if (msg.params.uri.includes("//B/") && !revoked) {
        staleThumbnail = () =>
          reply({ url: origin + "/old.png", expiresAt: "2099-01-01" });
        return;
      }
      reply({ url: origin + "/thumb.png", expiresAt: "2099-01-01" });
    }
    if (msg.method === "work-system/open") reply({});
  },
};
runInNewContext(script, {
  document,
  window: { parent, addEventListener: (name, fn) => handlers.set(name, fn) },
  setTimeout,
  clearTimeout,
  queueMicrotask,
  URL,
});
const settle = () => next();
const groups = elements.get("groups"),
  search = elements.get("search"),
  status = elements.get("status"),
  retry = elements.get("retry");
const buttons = () =>
  groups.querySelectorAll("button").filter((e) => e.className === "file");
const names = () =>
  buttons().map((e) => e.querySelectorAll("strong")[0].textContent);
await settle();
assert.equal(retry.hidden, false);
search.value = "설명";
search.oninput();
assert.equal(retry.hidden, false);
assert.equal(status.textContent, "Couldn't load files");
failInitialization = false;
retry.onclick();
await settle();
search.value = "";
search.oninput();
assert.equal(
  calls.filter((m) => m.method === "work-system/command").length,
  18,
);
assert.equal(status.textContent, "Couldn't load some files");
failAudio = false;
retry.onclick();
await settle();
assert.equal(
  calls.filter((m) => m.method === "work-system/command").length,
  19,
);
assert.deepEqual(names(), ["intro.mp4", "flow.png", "설명.ogg", "flow.png"]);
search.value = "설명".normalize("NFD");
search.oninput();
assert.deepEqual(names(), ["설명.ogg"]);
buttons()[0].onclick({ detail: 0 });
await settle();
assert.deepEqual(
  calls.findLast((m) => m.method === "work-system/open").params,
  { target: rows[3].location, element: "fileRow", gesture: "keyboard" },
);
search.value = "flow";
search.oninput();
await settle();
const [a, b] = buttons();
a.onclick({ detail: 1 });
b.onauxclick({ button: 1, preventDefault() {} });
await settle();
assert.deepEqual(
  calls
    .filter((m) => m.method === "work-system/open")
    .slice(-2)
    .map((m) => m.params.target),
  [rows[0].location, rows[1].location],
);
assert.equal(style.colorScheme, "light");
assert.equal(variables.get("--color-text-primary"), "#000");
const beforeAppearance = calls.length;
const currentSearch = search.value;
deliver({
  method: "ui/notifications/host-context-changed",
  params: {
    theme: "dark",
    styles: { variables: { "--color-text-secondary": "#a3a3a3" } },
  },
});
deliver({
  method: "ui/notifications/host-context-changed",
  params: { containerDimensions: { height: 480 } },
});
assert.equal(style.colorScheme, "dark");
assert.equal(variables.has("--color-text-primary"), false);
assert.equal(variables.get("--color-text-secondary"), "#a3a3a3");
assert.equal(calls.length, beforeAppearance);
assert.equal(search.value, currentSearch);
revoked = true;
deliver({ method: "ui/notifications/host-context-changed", params: {} });
assert.equal(buttons().length, 0);
search.oninput();
assert.equal(status.textContent, "");
const n = calls.length;
b.onclick({ detail: 1 });
assert.equal(calls.length, n);
staleThumbnail();
await settle();
assert.deepEqual(names(), ["flow.png"]);
assert.ok(
  groups.querySelectorAll("img").every((e) => e.src !== origin + "/old.png"),
);
search.value = "absent";
search.oninput();
assert.equal(status.textContent, 'No files match "absent"');
deliver({ id: 900, method: "ui/resource-teardown", params: {} });
assert.equal(buttons().length, 0);
console.log(
  "Media package: 3 parsed screens, 18 extensions, headerless Preview, Global lookup/retry/search/open/revocation passed.",
);
