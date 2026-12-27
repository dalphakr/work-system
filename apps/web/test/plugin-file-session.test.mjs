import assert from "node:assert/strict";
import test from "node:test";
import { ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { fileSession } from "../src/features/plugins/file-session.ts";
import {
  decodePlugin,
  pluginLocation,
  pluginTarget,
} from "../src/features/plugins/location.ts";

const uri = "ws-file://project/notes.md";
const file = { uri, local: true, writable: true };
test("SDK resource metadata and the acknowledged edit revision survive the host", async () => {
  const sent = [];
  const session = fileSession("grant", file, async (name, input) => {
    sent.push([name, input]);
    if (name === "local.plugin.read")
      return {
        contents: [
          {
            uri,
            text: "saved",
            _meta: { etag: "old", editVersion: 0, source: "private" },
          },
        ],
      };
    return { etag: "new", editVersion: input.editVersion };
  });
  const read = ReadResourceResultSchema.parse(await session.read(uri));
  assert.deepEqual(read.contents[0]._meta, {
    etag: "old",
    revision: 0,
    editVersion: 0,
  });
  const input = { uri, text: "changed", ifMatch: "old", revision: 1 };
  assert.deepEqual(await session.write(input), { etag: "new", revision: 1 });
  assert.deepEqual(sent[1], [
    "local.plugin.write",
    { uri, text: "changed", ifMatch: "old", editVersion: 1, viewId: "grant" },
  ]);
  const stale = fileSession("grant", file, async () => ({
    etag: "old",
    editVersion: 0,
  }));
  await assert.rejects(stale.write(input), { code: "conflict" });
});
test("a draft and its observed revision stay bound to the open file", async () => {
  const sent = [];
  const session = fileSession("grant", file, async (name, input) => {
    sent.push([name, input]);
    if (name === "local.plugin.read")
      return {
        contents: [{ uri, text: "", _meta: { etag: "old", editVersion: 0 } }],
      };
    return { kept: true, editVersion: input.editVersion };
  });
  await session.read(uri);
  assert.deepEqual(session.version(), { uri, ifMatch: "old", revision: 0 });
  session.noteEdit(5);
  const draft = { uri, ifMatch: "old", revision: 2, text: "unsaved" };
  await session.draft("keepDraft", draft);
  assert.deepEqual(sent[1], [
    "local.plugin.keepDraft",
    { uri, ifMatch: "old", editVersion: 2, text: "unsaved", viewId: "grant" },
  ]);
  await assert.rejects(
    session.draft("keepDraft", { ...draft, uri: uri + "x" }),
    { code: "forbidden" },
  );
  assert.deepEqual(session.version(), { uri, ifMatch: "old", revision: 5 });
});
test("a read-only attachment tab restores without a project path or PR ref", () => {
  const target = {
    pluginId: "media",
    entrypoint: "file",
    attachmentId: "87654321-4321-4321-8321-123456789abc",
  };
  assert.deepEqual(decodePlugin(pluginLocation(target)), {
    ...target,
    source: "installed",
  });
  for (const other of [
    { projectId: "p" },
    { filePath: "a.png" },
    { fileSource: "local" },
    { ref: "1".repeat(40) },
    { threadId: "t" },
    { entrypoint: "global" },
  ]) {
    assert.equal(
      pluginTarget.safeParse({ ...target, ...other }).success,
      false,
    );
  }
});

test("canonical sidecars round trip the read, write and draft revision", async () => {
  const sent = [];
  const session = fileSession("grant", file, async (name, input) => {
    sent.push([name, input]);
    if (name === "local.plugin.read")
      return {
        contents: [{ uri, text: "before", _meta: { etag: "v0", revision: 0 } }],
      };
    if (name === "local.plugin.write")
      return { etag: "v1", revision: input.revision };
    if (name === "local.plugin.readDraft")
      return { draft: { text: "draft", ifMatch: "v1", editVersion: 2 } };
    return { relativePath: "assets/pasted.png" };
  });
  await session.read(uri);
  const write = { uri, ifMatch: "v0", revision: 1, text: "after" };
  assert.deepEqual(await session.write(write), { etag: "v1", revision: 1 });
  assert.deepEqual(sent[1], [
    "local.plugin.write",
    { viewId: "grant", ...write },
  ]);
  assert.deepEqual(await session.draft("readDraft", { uri }), {
    draft: { text: "draft", ifMatch: "v1", revision: 2 },
  });
  assert.deepEqual(session.version(), { uri, ifMatch: "v1", revision: 2 });
});

test("overwrite sends the etag of the visible banner and another disk change requires new consent", async () => {
  const { diskConflict } = await import(
    "../src/features/plugins/disk-conflict.ts"
  );
  const writes = [];
  let disk = "shown",
    reads = 0;
  const guest = {
    async request(request) {
      writes.push(request.params);
      return {
        saved:
          request.params.choice === "reload" || request.params.etag === disk,
      };
    },
  };
  const snapshot = () => {
    reads++;
    return diskConflict(guest, disk, new AbortController().signal);
  };
  const first = snapshot();
  disk = "changed again";
  assert.equal(await first.resolve("overwrite"), false);
  assert.equal(reads, 1);
  const second = snapshot();
  assert.equal(await second.resolve("overwrite"), true);
  assert.deepEqual(writes, [
    { choice: "overwrite", etag: "shown" },
    { choice: "overwrite", etag: "changed again" },
  ]);
});

test("source reload requires a fresh authorized view and a versioned first read of the same file", async () => {
  const { prepareSourceReload } = await import(
    "../src/features/plugins/source-reload.ts"
  );
  const original = {
    viewId: "old",
    hostContext: { file: { resourceUri: uri } },
  };
  const replacement = { ...original, viewId: "new" };
  const abort = new AbortController();
  let reads = 0;
  const read = async (resourceUri) => {
    ++reads;
    return {
      contents: [
        {
          uri: resourceUri,
          text: "new branch",
          _meta: { etag: "new-branch-etag", revision: 0 },
        },
      ],
    };
  };
  await assert.rejects(
    prepareSourceReload(original, original, read, abort.signal),
    /fresh view/,
  );
  await assert.rejects(
    prepareSourceReload(
      original,
      {
        ...replacement,
        hostContext: { file: { resourceUri: uri + "/other" } },
      },
      read,
      abort.signal,
    ),
    /fresh view/,
  );
  assert.equal(reads, 0);
  await assert.rejects(
    prepareSourceReload(
      original,
      replacement,
      async () => {
        throw new Error("not_found");
      },
      abort.signal,
    ),
    /not_found/,
  );
  await assert.rejects(
    prepareSourceReload(
      original,
      replacement,
      async () => ({ contents: [{ uri, text: "unversioned" }] }),
      abort.signal,
    ),
  );
  assert.deepEqual(
    await prepareSourceReload(original, replacement, read, abort.signal),
    { etag: "new-branch-etag", revision: 0 },
  );
  await assert.rejects(
    prepareSourceReload(
      original,
      replacement,
      async (path) => {
        abort.abort();
        return read(path);
      },
      abort.signal,
    ),
    { name: "AbortError" },
  );
});

test("source observation distinguishes checkout changes from deletion and coalesces concurrent refreshes", async () => {
  const { sourceObserver } = await import(
    "../src/features/plugins/source-observer.ts"
  );
  const abort = new AbortController();
  const updates = [];
  let respond;
  let checks = 0;
  const watch = sourceObserver(
    () => {
      ++checks;
      return new Promise((resolve) => {
        respond = resolve;
      });
    },
    async (next, previous) => {
      updates.push([previous.state, next.state]);
    },
    abort.signal,
  );
  assert.equal(await watch.check(), undefined);
  watch.record("first");
  const away = watch.check();
  assert.equal(watch.check(), away);
  assert.equal(checks, 1);
  respond({ sameSource: false, state: "sourceChanged" });
  assert.equal((await away).state, "sourceChanged");
  const back = watch.check();
  respond({ sameSource: true, state: "deleted" });
  await back;
  const stale = watch.check();
  watch.record("saved");
  respond({ sameSource: true, state: "present", etag: "before-save" });
  assert.equal((await stale).etag, "saved");
  const final = watch.check();
  abort.abort();
  respond({ sameSource: true, state: "deleted" });
  await assert.rejects(final, { name: "AbortError" });
  assert.deepEqual(updates, [
    ["present", "sourceChanged"],
    ["sourceChanged", "deleted"],
  ]);
});

test("an edit on the pre-refresh text conflicts even after the observer consumed the change", async () => {
  const { sourceObserver } = await import(
    "../src/features/plugins/source-observer.ts"
  );
  const abort = new AbortController();
  const present = (etag) => ({ sameSource: true, state: "present", etag });
  let disk = present("outside");
  const updates = [];
  const watch = sourceObserver(
    async () => disk,
    async (next) => {
      updates.push(next);
    },
    abort.signal,
  );
  const digest = "a".repeat(64);
  const edit = {
    dirty: true,
    revision: 2,
    digest,
    pending: { revision: 2, ifMatch: "before", contentHash: digest },
  };
  watch.record("before");
  await watch.check();
  await watch.check();
  assert.deepEqual(updates, [disk]);
  assert.equal(watch.conflictEtag(edit), "outside");
  assert.equal(
    watch.conflictEtag({
      ...edit,
      pending: { ...edit.pending, ifMatch: "outside" },
    }),
    undefined,
  );
  for (const patch of [
    { dirty: false },
    { revision: 3 },
    { digest: "b".repeat(64) },
    { pending: undefined },
    { pending: [] },
  ])
    assert.equal(watch.conflictEtag({ ...edit, ...patch }), undefined);
  watch.record("own-save");
  assert.equal(watch.conflictEtag(edit), undefined);
  disk = { sameSource: true, state: "deleted" };
  await watch.check();
  assert.equal(watch.conflictEtag(edit), undefined);
  disk = { sameSource: false, state: "sourceChanged" };
  await watch.check();
  assert.equal(watch.conflictEtag(edit), undefined);
  disk = present("returned");
  await watch.check();
  assert.equal(watch.conflictEtag(edit), undefined);
  disk = present("new");
  await watch.check();
  assert.equal(watch.conflictEtag(edit), "new");
  abort.abort();
  assert.equal(watch.conflictEtag(edit), undefined);
});

test("only the linked writable document receives recovery data, including from legacy runtimes", async () => {
  const draft = { ifMatch: "disk", text: "mine", editVersion: 7 };
  const calls = [];
  const read = (binding, response) =>
    fileSession("open", binding, async (method, input) => {
      calls.push([method, input]);
      return response;
    });
  for (const binding of [
    { ...file, writable: false },
    { ...file, local: false },
    { ...file, uri: `${uri}x` },
  ])
    await assert.rejects(read(binding, {}).read(uri, true), {
      code: "forbidden",
    });
  assert.deepEqual(calls, []);
  const contents = [
    { uri, text: "saved", _meta: { etag: "disk", revision: 2 } },
  ];
  const session = read(file, { draft, contents, sourceVerified: true });
  const result = await session.read(uri, true);
  assert.deepEqual(calls, [
    ["local.plugin.readDraft", { viewId: "open", uri, includeResource: true }],
  ]);
  assert.deepEqual(result.recovery.draft, {
    ifMatch: "disk",
    text: "mine",
    revision: 7,
  });
  assert.deepEqual(session.version(), { uri, revision: 7, ifMatch: "disk" });
  const stale = read(file, {
    contents,
    draft: { ...draft, ifMatch: "earlier" },
  });
  await stale.read(uri, true);
  assert.equal(stale.version().revision, 2);
  const legacy = await read(file, { draft }).read(uri, true);
  assert.deepEqual(legacy.contents, []);
  assert.deepEqual(legacy.recovery.draft, result.recovery.draft);
  assert.equal(legacy.sourceVerified, undefined);
  await assert.rejects(
    read(file, { contents, deleted: true, draft }).read(uri, true),
  );
  await assert.rejects(
    read(file, { contents: [{ uri: `${uri}x`, text: "" }], draft }).read(
      uri,
      true,
    ),
  );
});

const root = "ws-file://PRA/Reports/Plan.bundle";
const path = "data/first draft.bin";
const child = `${root}/data/first%20draft.bin`;
const other = `${root}/assets/icon.png`;
const folder = { ...file, kind: "folder", uri: root };
const list = (
  items = [
    { uri: child, path, etag: "disk" },
    { uri: other, path: "assets/icon.png", etag: "image" },
  ],
) => ({
  contents: [
    { uri: root, mimeType: "application/json", text: JSON.stringify(items) },
  ],
});
const bytes = (uri) => ({
  contents: [
    {
      uri,
      blob: "AAEC",
      _meta: { etag: uri === child ? "disk" : "image", revision: 1 },
    },
  ],
  sourceVerified: true,
});

test("a folder's draft and observer bind one listed member and ignore sibling reads", async () => {
  const calls = [];
  const draft = { text: "AQID", ifMatch: "disk", revision: 4 };
  const session = fileSession("folder-view", folder, async (method, input) => {
    calls.push([method, input]);
    if (input.uri === root) return list();
    if (method === "local.plugin.read") return bytes(input.uri);
    assert.equal(input.uri, child);
    if (method === "local.plugin.readDraft")
      return input.includeResource ? { ...bytes(child), draft } : { draft };
    if (method === "local.plugin.keepDraft")
      return { kept: true, revision: input.revision };
    if (method === "local.plugin.discardDraft") return { discarded: true };
    assert.equal(method, "local.plugin.write");
    return { etag: "new", revision: input.revision };
  });
  const denied = { code: "forbidden" };
  const recover = (uri) => session.draft("readDraft", { uri });
  await assert.rejects(recover(child), denied);
  assert.equal(calls.length, 0);
  await session.read(root);
  for (const bad of [
    root,
    `${root}2/data/first%20draft.bin`,
    `${child}?ref=x`,
    `${root}/other`,
    `${root}/data%2Ffirst%20draft.bin`,
  ])
    await assert.rejects(recover(bad), denied);
  assert.equal(calls.length, 1);
  assert.deepEqual(await recover(child), { draft });
  await session.read(child);
  assert.deepEqual(session.version(), {
    uri: child,
    ifMatch: "disk",
    revision: 4,
  });
  const read = await session.read(child, true);
  assert.equal(read.recovery.draft.text, draft.text);
  assert.equal(session.sourceUri(), child);
  assert.deepEqual(session.version(), {
    uri: child,
    ifMatch: "disk",
    revision: 4,
  });
  await session.read(other);
  await session.read(root);
  await assert.rejects(recover(other), denied);
  await assert.rejects(session.read(other, true), denied);
  assert.equal(session.sourceUri(), child);
  session.noteEdit(5);
  await session.draft("keepDraft", { ...draft, uri: child, revision: 5 });
  await session.write({
    uri: child,
    ifMatch: "disk",
    revision: 5,
    blob: draft.text,
  });
  assert.deepEqual(session.version(), {
    uri: child,
    ifMatch: "new",
    revision: 5,
  });
  assert.deepEqual(calls.at(-1)[1], {
    uri: child,
    ifMatch: "disk",
    revision: 5,
    blob: draft.text,
    viewId: "folder-view",
  });
  await session.draft("discardDraft", {
    uri: child,
    revision: 5,
    ifMatch: "disk",
  });
});

test("redirects, versioned JSON, pinned resources and previews cannot authorize folder recovery", async () => {
  const item = { path, uri: child, etag: "disk" };
  const versioned = list();
  versioned.contents[0]._meta = { etag: "file", revision: 1 };
  for (const response of [
    versioned,
    list([item, item]),
    list([{ ...item, uri: other }]),
    list([{ ...item, path: "../outside", uri: `${root}/../outside` }]),
  ]) {
    const session = fileSession("v", folder, async () => response);
    await assert.rejects(session.read(root));
    await assert.rejects(session.draft("readDraft", { uri: child }), {
      code: "forbidden",
    });
  }
  for (const binding of [
    { ...folder, kind: "file" },
    { ...folder, local: false },
    { ...folder, writable: false },
  ]) {
    const session = fileSession("v", binding, async () => list());
    await session.read(root);
    await assert.rejects(session.read(child, true), { code: "forbidden" });
  }
});

test("branch reload verifies the same folder member on the new grant before retiring an editor", async () => {
  const { prepareSourceReload } = await import(
    "../src/features/plugins/source-reload.ts"
  );
  const original = {
    viewId: "a",
    hostContext: { file: { resourceUri: root, kind: "folder" } },
  };
  const replacement = { ...original, viewId: "b" };
  const paths = [];
  const reload = (listing) =>
    prepareSourceReload(
      original,
      replacement,
      async (uri) => {
        paths.push(uri);
        return uri === root ? listing : bytes(uri);
      },
      new AbortController().signal,
      child,
    );
  await assert.rejects(reload(list([])));
  assert.deepEqual(paths, [root]);
  assert.deepEqual(await reload(list()), { etag: "disk", revision: 1 });
  assert.deepEqual(paths, [root, root, child]);
});
