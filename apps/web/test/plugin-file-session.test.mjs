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
