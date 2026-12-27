import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  pluginBridgeResults,
  pluginOpenResult,
} from "@work-system/protocol/plugins";
import { lineIndex, lineSelection } from "./anchors.ts";
import {
  access,
  context,
  extensions,
  linkedFile,
  textSync,
  toolInput,
  unsupportedEol,
} from "./document.ts";
import manifest from "./plugin.json" with { type: "json" };
import { display, fileMenu } from "./preferences.ts";

const uri = "ws-file://example";
const local = {
  resourceUri: uri,
  name: "app.TS",
  writable: true,
  canComment: true,
};
const initial = {
  uri,
  text: "\ufeff서울 🐈\r\nDay 2\r\n",
  _meta: { etag: "base", revision: 7 },
};
function fixture(t, { file = initial, draft = null, writable = true } = {}) {
  const events = [];
  let status;
  let disk = file;
  let rejectWrite = false;
  let loseRead = false;
  let failEditing = false;
  const host = {
    async request(method, params) {
      events.push({ method, params });
      if (
        method === "work-system/resources/readWithDraft" ||
        method === "resources/read"
      ) {
        if (loseRead) throw new Error("No access");
        return { draft, contents: [disk] };
      }
      if (method === "work-system/editing" && failEditing)
        throw new Error("Denied");
      if (method === "openai/resources/write") {
        if (rejectWrite || params.ifMatch !== disk._meta.etag)
          throw Object.assign(new Error("Changed"), { code: "conflict" });
        disk = {
          uri,
          text: params.text,
          _meta: {
            revision: params.revision,
            etag: `saved-${params.revision}`,
          },
        };
        return disk._meta;
      }
      if (method === "work-system/resources/keepDraft")
        return { kept: true, revision: params.revision };
      return {};
    },
  };
  const session = textSync(host, uri, writable, (next) => {
    status = next;
  });
  t.after(() => session.dispose());
  return {
    ...session,
    get state() {
      return status;
    },
    get disk() {
      return disk;
    },
    set disk(value) {
      disk = value;
    },
    events,
    writes: () =>
      events
        .filter((e) => e.method === "openai/resources/write")
        .map((e) => e.params),
    conflict: () => {
      rejectWrite = true;
    },
    denyRead: () => {
      loseRead = true;
    },
    denyEditing: (deny = true) => {
      failEditing = deny;
    },
  };
}

test("The same 128 extensions open in File and Preview without claiming Markdown", () => {
  assert.equal(new Set(extensions).size, 128);
  for (const screen of manifest.extensions["work-system"].screens) {
    if (screen.type !== "global")
      assert.deepEqual(screen.extensions, extensions);
  }
  assert.ok(!extensions.includes("md") && !extensions.includes("markdown"));
});
test("Line numbers and minimap are independent live settings with safe defaults", () => {
  assert.equal(display(undefined, 600, false).lineNumbers, "on");
  assert.equal(display(undefined, 600, false).minimap.enabled, true);
  const settings = { lineNumbers: false, minimap: true };
  assert.equal(display(settings, 599, false).minimap.enabled, false);
  assert.equal(display(settings, 600, false).minimap.enabled, true);
  assert.equal(display(settings, 710, false).folding, false);
  assert.equal(display({ minimap: false }, 1424, false).lineNumbers, "on");
  assert.equal(display(settings, 1424, true).minimap.enabled, false);
  assert.equal(display({}, 1424, true).folding, false);
});
test("A writable grant never promotes a preview, attachment, revision or unknown extension", () => {
  assert.equal(access(local, {}, false).writable, true);
  assert.equal(access(local, { writable: false }, false).writable, false);
  assert.equal(access(local, {}, true).writable, false);
  assert.equal(access(local, { attachment: true }, false).canComment, false);
  for (const patch of [
    { name: "README.md" },
    { name: "a.exe" },
    { ref: "abc" },
    { refOrigin: { kind: "pull" } },
    { attachment: true },
    { resourceUri: "attachment://id" },
    { writable: undefined },
  ]) {
    assert.equal(access({ ...local, ...patch }, {}, false).writable, false);
  }
});
test("A changed file is saved conditionally with its BOM, CRLF and Unicode intact", async (t) => {
  const c = fixture(t);
  assert.equal(await c.sync.load(), true);
  assert.equal(c.state.text, initial.text);
  assert.equal(c.writes().length, 0);
  const text = initial.text.replace("Day 2", "다음 🥚");
  c.sync.edit(text);
  assert.equal(c.state.dirty, true);
  const edit = c.events.find((e) => e.method === "work-system/editing").params;
  assert.equal(
    edit.pending.contentHash,
    createHash("sha256").update(text).digest("hex"),
  );
  assert.equal(edit.pending.ifMatch, "base");
  assert.equal(await c.sync.flush(), true);
  assert.deepEqual(c.writes(), [{ uri, text, ifMatch: "base", revision: 8 }]);
  assert.equal(c.state.dirty, false);
  c.sync.edit(`${text}!`);
  await c.sync.flush();
  assert.equal(c.writes()[1].ifMatch, "saved-8");
});
test("An untouched empty file is editable and a reverted edit never writes", async (t) => {
  const c = fixture(t, { file: { ...initial, text: "" } });
  await c.sync.load();
  assert.equal(c.state.editable, true);
  c.sync.edit("a");
  c.sync.edit("");
  assert.equal(await c.sync.flush(), true);
  assert.equal(c.writes().length, 0);
});
test("A matching draft is saved once and discarded only after acknowledgment", async (t) => {
  const c = fixture(t, {
    draft: { text: "recovered", ifMatch: "base", revision: 10 },
  });
  await c.sync.load();
  assert.equal(c.state.text, "recovered");
  await c.sync.flush();
  assert.equal(c.writes()[0].revision, 10);
  assert.ok(
    c.events.findIndex((e) => e.method.endsWith("discardDraft")) >
      c.events.findIndex((e) => e.method.endsWith("/write")),
  );
});
test("Stale drafts wait for explicit reload without an original write", async (t) => {
  const c = fixture(t, {
    draft: { text: "stale", ifMatch: "old", revision: 6 },
  });
  await c.sync.load();
  assert.equal(c.state.problem, "conflict");
  assert.equal(await c.sync.flush(), false);
  assert.equal(await c.sync.resolve("reload"), true);
  assert.equal(c.state.text, initial.text);
  assert.equal(c.writes().length, 0);
});
test("Changing branch keeps the draft against its original source", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.sync.edit("draft");
  await c.sync.changed("sourceChanged");
  assert.equal(await c.sync.flush(), false);
  assert.equal(await c.sync.resolve("keepEditing"), true);
  assert.deepEqual(
    c.events.find((e) => e.method.endsWith("keepDraft")).params,
    { uri, revision: 8, ifMatch: "base", text: "draft" },
  );
  assert.equal(c.writes().length, 0);
});
test("An external edit is re-read when clean and requires matching confirmation when dirty", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.disk = { uri, text: "remote", _meta: { etag: "two", revision: 9 } };
  await c.sync.changed("changed", "two");
  assert.equal(c.state.text, "remote");
  c.sync.edit("mine");
  c.disk = { uri, text: "other", _meta: { etag: "three", revision: 9 } };
  await c.sync.changed("changed", "three");
  assert.equal(await c.sync.flush(), false);
  assert.equal(await c.overwrite("two"), false);
  assert.equal(c.writes().length, 0);
  assert.equal(await c.overwrite("three"), true);
  assert.equal(c.writes()[0].ifMatch, "three");
});
test("Conflict overwrite rejects a replacement with mixed line endings or unreadable bytes", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.sync.edit("mine");
  await c.sync.changed("changed", "two");
  c.disk = { uri, text: "a\r\nb\nc", _meta: { etag: "two", revision: 8 } };
  assert.equal(await c.overwrite("two"), false);
  c.disk = { uri, blob: "//8=", _meta: { etag: "two", revision: 8 } };
  assert.equal(await c.overwrite("two"), false);
  assert.equal(c.writes().length, 0);
});
test("Mixed, CR-only and unversioned files can be read but not rewritten", async (t) => {
  for (const file of [
    { ...initial, text: "first\nsecond\r\n" },
    { ...initial, text: "a\rb\r" },
    { uri, text: "no etag" },
    { ...initial, _meta: { etag: "a" } },
  ]) {
    const c = fixture(t, { file });
    assert.equal(await c.sync.load(), true);
    assert.equal(c.state.editable, false);
    assert.equal(c.state.text, file.text);
    c.sync.edit("other");
    await c.sync.flush();
    assert.equal(c.writes().length, 0);
  }
  assert.equal(unsupportedEol("a\r\nb\r\n"), false);
  assert.equal(unsupportedEol("a\nb\n"), false);
});
test("Invalid reads, mixed drafts and binary resources never become empty write targets", async (t) => {
  for (const input of [
    { file: { ...initial, text: "a\0b" } },
    { file: { ...initial, text: "bad\ud800" } },
    { file: { ...initial, uri: "ws-file://other" } },
    { file: { uri, blob: "/w==" } },
    { draft: { ifMatch: "base", revision: 10, text: "a\nb\r\n" } },
  ]) {
    const c = fixture(t, input);
    assert.equal(await c.sync.load(), false);
    assert.equal(c.state.problem, "load-failed");
    c.sync.edit("replacement");
    await c.sync.flush();
    assert.equal(c.writes().length, 0);
  }
});
test("Base64 attachments decode strictly in read-only mode", async (t) => {
  const c = fixture(t, {
    file: {
      uri,
      blob: Buffer.from(initial.text).toString("base64"),
      _meta: initial._meta,
    },
    writable: false,
  });
  assert.equal(await c.sync.load(), true);
  assert.equal(c.state.text, initial.text);
  assert.equal(c.state.editable, false);
  assert.equal(c.events[0].method, "resources/read");
});
test("Revoking access cancels edits before write and a new grant re-reads the source", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.sync.edit("private");
  const saving = c.sync.flush();
  c.dispose(true);
  await saving;
  assert.equal(c.writes().length, 0);
  const granted = fixture(t, { file: { ...initial, text: "latest" } });
  await granted.sync.load();
  assert.equal(granted.state.text, "latest");
});
test("A failed editing notification keeps dirty text and blocks the write", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.denyEditing();
  c.sync.edit("unsaved");
  assert.equal(await c.sync.flush(), false);
  assert.equal(c.writes().length, 0);
  assert.equal(c.state.problem, "save-failed");
  assert.equal(c.state.dirty, true);
});
test("A temporary failure to report an edit can be retried without another keystroke", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.denyEditing();
  c.sync.edit("retry");
  assert.equal(await c.sync.flush(), false);
  c.denyEditing(false);
  assert.equal(await c.sync.flush(), true);
  assert.equal(c.writes().length, 1);
});
test("A denied read never starts a write and can be reopened by a new grant", async (t) => {
  const c = fixture(t);
  c.denyRead();
  assert.equal(await c.sync.load(), false);
  assert.equal(c.state.editable, false);
  c.sync.edit("forbidden");
  await c.sync.flush();
  assert.equal(c.writes().length, 0);
});
test("A rejected conditional write does not retry without a conflict decision", async (t) => {
  const c = fixture(t);
  await c.sync.load();
  c.conflict();
  c.sync.edit("changed");
  assert.equal(await c.sync.flush(), false);
  assert.equal(c.state.problem, "conflict");
  assert.equal(await c.sync.flush(), false);
  assert.equal(c.writes().length, 1);
});
test("Comment selection uses protocol-valid line anchors, follows moved code and detects deletion", () => {
  const text = "one\r\n  first();\r\n  second();\r\nlast";
  const result = lineSelection(text, 5, text.indexOf("last"), 2);
  assert.equal(result.anchor.label, "Lines 2–3");
  assert.ok(
    pluginBridgeResults["work-system/comments.selection"].safeParse({
      selection: result,
    }).success,
  );
  assert.deepEqual(lineIndex(`zero\n${text}`)(result.anchor), {
    start: 3,
    end: 4,
  });
  assert.equal(lineIndex("one\nlast")(result.anchor), null);
  assert.equal(lineSelection(text, 8, 8, 2).anchor.label, "Line 2");
  assert.equal(lineSelection("  ", 0, 0, 1), null);
  assert.equal(lineIndex(text)({ ...result.anchor, plugin: "other" }), null);
});

const baseContext = {
  workspace: { id: "ws", name: "Workspace" },
  member: { id: "user", name: "Member" },
  path: "/",
  size: { width: 710 },
};
test("Full project descriptors survive initialize, tool input and live display updates", () => {
  const project = pluginOpenResult.shape.hostContext.parse({
    ...baseContext,
    writable: true,
    canComment: true,
    attachment: false,
    file: {
      ...local,
      projectId: "project",
      path: "src/app.TS",
      kind: "file",
      lines: { start: 4, end: 9 },
      heading: "ignored",
      page: 1,
    },
  });
  const descriptor = linkedFile.parse(project.file);
  assert.deepEqual(descriptor, {
    ...local,
    attachment: false,
    lines: { start: 4, end: 9 },
  });
  assert.deepEqual(
    toolInput.parse({ arguments: { ...project, extra: true } }).arguments.file,
    descriptor,
  );
  for (const minimap of [true, false]) {
    const parsed = context.parse({
      theme: "dark",
      displayMode: "fullscreen",
      containerDimensions: { width: 710 },
      "work-system/saveBanner": true,
      "work-system/context": {
        ...project,
        fileWorkspace: true,
        fileMenu: true,
        backgroundJobs: true,
        displayOptions: { lineNumbers: true, minimap, anotherSetting: true },
      },
    });
    const ws = parsed["work-system/context"];
    assert.deepEqual(ws.file, descriptor);
    assert.equal(access(ws.file, ws, false).writable, true);
    assert.equal(
      display(ws.displayOptions, 710, false).minimap.enabled,
      minimap,
    );
    assert.equal(display(ws.displayOptions, 710, false).lineNumbers, "on");
  }
  const settings = context.parse({
    "work-system/context": {
      ...baseContext,
      displayOptions: { lineNumbers: false, minimap: true },
    },
  });
  assert.deepEqual(settings["work-system/context"], {
    displayOptions: { lineNumbers: false, minimap: true },
  });
});
test("Attachment and pinned host descriptors retain read-only restrictions", () => {
  const attachmentId = "937261f0-0cd6-4132-90be-71c37abb3043";
  for (const file of [
    {
      name: "notes.txt",
      resourceUri: `attachment://${attachmentId}`,
      attachmentId,
      attachment: true,
      canComment: false,
      writable: false,
    },
    {
      ...local,
      projectId: "p",
      path: "src/app.TS",
      ref: "a".repeat(40),
      refOrigin: { kind: "pull", pullId: "pull" },
    },
  ]) {
    const actual = pluginOpenResult.shape.hostContext.parse({
      ...baseContext,
      file,
    });
    const ws = context.parse({
      "work-system/context": { ...actual, displayOptions: { minimap: false } },
    })["work-system/context"];
    assert.equal(access(ws.file, ws, false).writable, false);
    assert.equal(access(ws.file, ws, true).canComment, false);
    assert.deepEqual(
      toolInput.parse({ arguments: actual }).arguments.file,
      ws.file,
    );
    assert.equal(ws.displayOptions.minimap, false);
  }
});
test("Stripping extra context fields still rejects malformed file grants and preferences", () => {
  for (const patch of [
    { name: "" },
    { resourceUri: "file:///etc/example" },
    { writable: "true" },
    { attachment: 1 },
    { lines: { start: 4, end: 3 } },
    { lines: { start: 0, end: 2 } },
  ]) {
    const file = { ...local, projectId: "p", path: "src/app.TS", ...patch };
    assert.equal(
      context.safeParse({ "work-system/context": { file } }).success,
      false,
    );
    assert.equal(toolInput.safeParse({ arguments: { file } }).success, false);
  }
  assert.equal(
    context.safeParse({
      "work-system/context": { displayOptions: { minimap: "false" } },
    }).success,
    false,
  );
});

test("Both menu contracts remove Replace entirely when editing is revoked", () => {
  for (const legacy of [false, true]) {
    const writable = fileMenu(1, true, legacy);
    assert.deepEqual(
      writable.items.map(({ id }) => id),
      ["find", "replace"],
    );
    assert.equal(writable.items[1].icon, legacy ? "text" : "replace");
    const readOnly = fileMenu(2, false, legacy);
    assert.equal(readOnly.save, false);
    assert.deepEqual(readOnly.items, [
      {
        id: "find",
        label: "Find…",
        icon: "find",
        ...(legacy ? {} : { shortcut: "⌘F" }),
      },
    ]);
    assert.equal(fileMenu(3, true, legacy).items[1].id, "replace");
  }
});
