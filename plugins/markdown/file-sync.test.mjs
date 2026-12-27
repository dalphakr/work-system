import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readMarkdownDraft, readMarkdownFile } from "./file-resource.ts";
import { MarkdownFileSync } from "./file-sync.ts";

function fixture(
  t,
  write,
  initial = { text: "File", etag: "main:1", revision: 4 },
) {
  let disk = initial;
  let readDisk = () => disk;
  let recordEdit;
  let branch = "main";
  const drafts = new Map();
  const writes = [];
  const states = [];
  const editing = [];
  let notices = 0;
  let reads = 0;
  let draftReads = 0;
  const sync = new MarkdownFileSync(
    {
      read: async () => {
        reads++;
        if (disk instanceof Error) throw disk;
        return readDisk();
      },
      write: async (input) => {
        writes.push(input);
        return write(input);
      },
      readDraft: async () => {
        draftReads++;
        return { draft: drafts.get(branch) ?? null };
      },
      keepDraft: async (draft) => {
        drafts.set(draft.ifMatch.split(":")[0], draft);
        return { revision: draft.revision };
      },
      discardDraft: async () => {
        drafts.delete(branch);
      },
      editing(edit) {
        editing.push(edit);
        return recordEdit?.();
      },
      readOnlyNotice: () => {
        notices++;
      },
    },
    true,
    (state) => states.push(state),
  );
  t.after(() => sync.dispose());
  return {
    sync,
    writes,
    states,
    editing,
    onRecordEdit(callback) {
      recordEdit = callback;
    },
    drafts,
    onRead(callback) {
      readDisk = callback;
    },
    setDisk: (value, source = branch) => {
      disk = value;
      branch = source;
    },
    notices: () => notices,
    reads: () => ({ file: reads, draft: draftReads }),
  };
}

test("in-flight edits serialize and keep a later undo dirty until acknowledged", async (t) => {
  let finish;
  const f = fixture(t, (input) =>
    input.revision === 5
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : { etag: "main:3", revision: input.revision },
  );
  await f.sync.load();
  f.sync.edit("한빛\r\n첫 줄");
  const first = f.sync.flush();
  f.sync.edit("File");
  const second = f.sync.flush();
  assert.equal(f.states.at(-1).dirty, true);
  finish({ etag: "main:2", revision: 5 });
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.deepEqual(
    f.writes.map(({ text, ifMatch, revision }) => [text, ifMatch, revision]),
    [
      ["한빛\r\n첫 줄", "main:1", 5],
      ["File", "main:2", 6],
    ],
  );
  const firstHash = createHash("sha256").update("한빛\r\n첫 줄").digest("hex");
  const undoHash = createHash("sha256").update("File").digest("hex");
  assert.deepEqual(f.editing, [
    {
      dirty: true,
      revision: 5,
      digest: firstHash,
      pending: { revision: 5, ifMatch: "main:1", contentHash: firstHash },
    },
    {
      dirty: true,
      revision: 6,
      digest: undoHash,
      pending: { revision: 6, ifMatch: "main:1", contentHash: undoHash },
    },
    { dirty: false, revision: 6, digest: undefined },
  ]);
});

for (const choice of ["reload", "overwrite"]) {
  test(`editing during external refresh allows immediate ${choice} and ignores the late read`, async (t) => {
    const f = fixture(t, ({ revision }) => ({ etag: "main:3", revision }));
    await f.sync.load();
    const reading = Promise.withResolvers();
    const late = Promise.withResolvers();
    f.onRead(() => {
      reading.resolve();
      return late.promise;
    });
    const refresh = f.sync.changed("changed", "main:2");
    await reading.promise;
    f.sync.edit("my draft");
    assert.equal(f.states.at(-1).problem, "conflict");
    assert.deepEqual(f.editing.at(-1).pending, {
      revision: 5,
      ifMatch: "main:1",
      contentHash: createHash("sha256").update("my draft").digest("hex"),
    });
    assert.equal(await f.sync.flush(), false);
    assert.deepEqual(f.writes, []);
    f.onRead(() => ({ text: "latest", etag: "main:2", revision: 5 }));
    assert.equal(await f.sync.resolve(choice, "main:2"), true);
    late.resolve({ text: "stale", etag: "main:2", revision: 4 });
    await refresh;
    assert.equal(
      f.states.at(-1).text,
      choice === "reload" ? "latest" : "my draft",
    );
    assert.equal(f.states.at(-1).dirty, false);
    assert.equal(f.editing.at(-1).pending, undefined);
    assert.deepEqual(
      f.writes,
      choice === "reload"
        ? []
        : [{ text: "my draft", revision: 5, ifMatch: "main:2" }],
    );
  });
}

test("retries an initial read with the same file and enables editing only after it loads", async (t) => {
  const f = fixture(
    t,
    () => assert.fail("Retry must not write"),
    new Error("Temporary read failure"),
  );
  assert.equal(await f.sync.load(), false);
  assert.equal(f.states.at(-1).problem, "load-failed");
  assert.equal(f.states.at(-1).editable, false);
  f.setDisk({ text: "Restored", etag: "main:1", revision: 4 });
  assert.equal(await f.sync.load(), true);
  assert.equal(f.states.at(-1).problem, null);
  assert.equal(f.states.at(-1).editable, true);
  assert.equal(f.states.at(-1).text, "Restored");
  assert.deepEqual(f.reads(), { file: 2, draft: 2 });
});

test("overwrite sends the banner ETag and never retries against a newer ETag", async (t) => {
  const diskEtag = "main:3";
  const f = fixture(t, (input) => {
    if (input.ifMatch !== diskEtag)
      throw Object.assign(new Error("changed"), { code: "conflict" });
    return { etag: "main:4", revision: input.revision };
  });
  await f.sync.load();
  f.sync.edit("draft");
  await f.sync.changed("changed", "main:2");
  assert.equal(await f.sync.resolve("overwrite"), false);
  await f.sync.changed("changed", "main:3");
  assert.equal(await f.sync.resolve("overwrite", "main:2"), false);
  assert.equal(await f.sync.flush(), false);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(f.states.at(-1).text, "draft");
  assert.equal(await f.sync.resolve("overwrite", "main:3"), true);
  assert.deepEqual(
    f.writes.map(({ ifMatch }) => ifMatch),
    ["main:2", "main:3"],
  );
});

test("reload accepts the matching disk notification but preserves edits on a newer version", async (t) => {
  const f = fixture(t, () => assert.fail("Reload must not write"));
  await f.sync.load();
  f.sync.edit("draft");
  await f.sync.changed("changed", "main:2");
  const disk = { text: "external", etag: "main:2", revision: 5 };
  f.onRead(async () => {
    await f.sync.changed("changed", "main:3");
    return disk;
  });
  assert.equal(await f.sync.resolve("reload"), false);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(f.states.at(-1).text, "draft");
  f.onRead(async () => {
    await f.sync.changed("changed", disk.etag);
    return disk;
  });
  assert.equal(await f.sync.resolve("reload"), true);
  assert.equal(f.states.at(-1).dirty, false);
  assert.equal(f.states.at(-1).text, "external");
});

test("recreate is conditional on absence and keeps the current disk file on a race", async (t) => {
  const f = fixture(t, (input) => {
    assert.equal(input.ifMatch, null);
    throw Object.assign(new Error("recreated by another writer"), {
      code: "conflict",
    });
  });
  await f.sync.load();
  f.sync.edit("draft");
  await f.sync.changed("deleted");
  assert.equal(await f.sync.resolve("recreate"), false);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(f.writes.length, 1);
});

test("keepEditing saves only a draft for the old source and resumes when it returns", async (t) => {
  const f = fixture(t, (input) => ({
    etag: "main:2",
    revision: input.revision,
  }));
  await f.sync.load();
  f.sync.edit("main draft");
  f.setDisk({ text: "other branch", etag: "other:1", revision: 1 }, "other");
  await f.sync.changed("sourceChanged");
  assert.equal(await f.sync.resolve("keepEditing"), true);
  f.sync.edit("new draft text");
  assert.equal(await f.sync.flush(), true);
  assert.deepEqual(f.drafts.get("main"), {
    text: "new draft text",
    revision: 6,
    ifMatch: "main:1",
  });
  assert.deepEqual(f.writes, []);
  assert.equal(f.drafts.has("other"), false);
  f.setDisk({ text: "File", etag: "main:1", revision: 4 }, "main");
  await f.sync.changed("sourceChanged");
  assert.equal(f.states.at(-1).text, "new draft text");
  assert.equal(await f.sync.flush(), true);
  assert.deepEqual(f.writes, [
    { text: "new draft text", ifMatch: "main:1", revision: 6 },
  ]);
  assert.equal(f.drafts.has("main"), false);
});

test("reload after a branch change waits for replacement and the new view uses fresh metadata", async (t) => {
  const old = fixture(t, () =>
    assert.fail("The old view cannot write to the new branch"),
  );
  await old.sync.load();
  old.sync.edit("discarded changes on main");
  const nextFile = { text: "other branch", etag: "other:1", revision: 0 };
  old.setDisk(nextFile, "other");
  await old.sync.changed("sourceChanged");
  assert.equal(await old.sync.resolve("reload"), true);
  assert.deepEqual(old.states.at(-1), {
    text: "",
    dirty: false,
    editable: false,
    reopening: true,
    problem: null,
  });
  await old.sync.changed("changed", "other:1");
  old.sync.setWritable(false);
  old.sync.setWritable(true);
  old.sync.edit("ignored input on the old view");
  assert.equal(await old.sync.flush(), true);
  assert.deepEqual(old.reads(), { file: 1, draft: 1 });
  assert.deepEqual(old.writes, []);

  const reopened = fixture(
    t,
    (input) => ({ etag: "other:2", revision: input.revision }),
    nextFile,
  );
  await reopened.sync.load();
  assert.equal(reopened.states.at(-1).text, nextFile.text);
  reopened.sync.edit("new edit on other");
  assert.equal(await reopened.sync.flush(), true);
  assert.deepEqual(reopened.writes, [
    { text: "new edit on other", ifMatch: "other:1", revision: 1 },
  ]);
});

test("a clean source change freezes the old view until the shell replaces it", async (t) => {
  const f = fixture(t, () =>
    assert.fail("The old view cannot write to the new branch"),
  );
  await f.sync.load();
  f.setDisk({ text: "other branch", etag: "other:1", revision: 0 }, "other");
  await f.sync.changed("sourceChanged");
  await f.sync.changed("changed", "other:1");
  f.sync.setWritable(false);
  f.sync.setWritable(true);
  f.sync.edit("ignored");
  assert.equal(f.states.at(-1).editable, false);
  assert.equal(f.states.at(-1).problem, "source-changed");
  assert.deepEqual(f.reads(), { file: 1, draft: 1 });
  assert.equal(await f.sync.flush(), true);
});

test("reopening an old source does not overwrite a changed file or discard its draft", async (t) => {
  const f = fixture(
    t,
    () => assert.fail("The changed disk file must be preserved"),
    {
      text: "external",
      etag: "main:2",
      revision: 1,
    },
  );
  f.drafts.set("main", { text: "draft", revision: 7, ifMatch: "main:1" });
  assert.equal(await f.sync.load(), true);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(f.states.at(-1).text, "draft");
  assert.equal(await f.sync.flush(), false);
  assert.equal(await f.sync.resolve("reload"), true);
  assert.equal(f.states.at(-1).text, "external");
  assert.equal(f.drafts.has("main"), false);
});

test("late save acknowledgments cannot restore an edit after write access is revoked", async (t) => {
  let finish;
  const f = fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await f.sync.load();
  f.sync.edit("draft");
  const pending = f.sync.flush();
  f.sync.setWritable(false);
  finish({ etag: "main:2", revision: 5 });
  assert.equal(await pending, false);
  assert.equal(f.states.at(-1).text, "File");
  assert.equal(f.states.at(-1).editable, false);
  assert.equal(f.states.at(-1).dirty, false);
});

test("missing revision and preview-style read-only opens never issue a write", async (t) => {
  const f = fixture(t, () => assert.fail("readonly write"), {
    text: "Read",
    etag: "main:1",
  });
  await f.sync.load();
  f.sync.edit("ignored");
  assert.equal(f.notices(), 1);
  assert.equal(f.states.at(-1).editable, false);
  assert.equal(f.states.at(-1).text, "Read");
  assert.equal(f.sync.assetBase(), undefined);
});

test("undoing an unsaved query reports the saved bytes at the new editing revision", async (t) => {
  const f = fixture(t, () =>
    assert.fail("Undo before auto-save must not write"),
  );
  await f.sync.load();
  const initial = f.sync.queryInput();
  f.sync.edit("수정");
  assert.deepEqual(f.sync.queryInput(), {
    revision: { etag: "main:1", revision: 5 },
    documentText: "수정",
  });
  f.sync.edit("File");
  assert.deepEqual(f.sync.queryInput(), {
    revision: { etag: initial.revision.etag, revision: 6 },
  });
  assert.equal(f.editing.at(-1).dirty, false);
  assert.equal(f.editing.at(-1).digest, undefined);
});

test("a query waits for its editing acknowledgment and cannot use a rejected draft", async (t) => {
  const f = fixture(t, () => assert.fail("Unexpected write"));
  await f.sync.load();
  let finish;
  f.onRecordEdit(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.sync.edit("draft");
  let ready = false;
  const recording = f.sync.waitForQueryEdit().then(() => {
    ready = true;
  });
  await Promise.resolve();
  assert.equal(ready, false);
  finish();
  await recording;
  assert.equal(ready, true);
  f.onRecordEdit(() => Promise.reject(new Error("View closed")));
  f.sync.edit("another draft");
  await assert.rejects(f.sync.waitForQueryEdit(), /editing status/);
});

for (const [reason, choice, expectedMatch] of [
  ["changed", "overwrite", "main:2"],
  ["deleted", "recreate", null],
]) {
  test(`Keep my changes still writes after undo to the old text (${reason})`, async (t) => {
    const f = fixture(t, ({ revision }) => ({ etag: "main:3", revision }));
    await f.sync.load();
    f.sync.edit("수정");
    await f.sync.changed(reason, expectedMatch ?? undefined);
    f.sync.edit("File");
    assert.equal(f.states.at(-1).dirty, true);
    assert.equal(await f.sync.flush(), false);
    assert.deepEqual(f.writes, []);
    assert.equal(
      await f.sync.resolve(choice, expectedMatch ?? undefined),
      true,
    );
    assert.deepEqual(f.writes, [
      { text: "File", revision: 6, ifMatch: expectedMatch },
    ]);
    assert.equal(f.states.at(-1).dirty, false);
    assert.equal(f.sync.queryInput().revision.etag, "main:3");
  });
}

test("Reload must not discard text entered while an earlier save settles", async (t) => {
  const pending = Promise.withResolvers();
  const f = fixture(t, () => pending.promise);
  await f.sync.load();
  f.sync.edit("draft");
  const saving = f.sync.flush();
  f.setDisk({ text: "external", etag: "main:2", revision: 6 });
  await f.sync.changed("changed", "main:2");
  const reload = f.sync.resolve("reload");
  f.sync.edit("선택 후 새로 입력한 문장");
  pending.resolve({ etag: "main:1a", revision: 5 });
  assert.equal(await saving, false);
  assert.equal(await reload, false);
  assert.equal(f.states.at(-1).text, "선택 후 새로 입력한 문장");
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(await f.sync.resolve("reload"), true);
  assert.equal(f.states.at(-1).text, "external");
});

test("returning to the original branch keeps edits made during draft lookup", async (t) => {
  const f = fixture(t, ({ revision }) => ({ etag: "main:2", revision }));
  await f.sync.load();
  f.sync.edit("첫 임시 저장");
  await f.sync.changed("sourceChanged");
  assert.equal(await f.sync.resolve("keepEditing"), true);
  const returning = f.sync.changed("sourceChanged");
  await Promise.resolve();
  f.sync.edit("두 번째 입력");
  await returning;
  assert.equal(f.states.at(-1).text, "두 번째 입력");
  assert.equal(await f.sync.flush(), true);
  assert.equal(f.writes.at(-1)?.text, "두 번째 입력");
});

test("input during the disk read on branch return still goes to the original file", async (t) => {
  const f = fixture(t, ({ revision }) => ({ etag: "main:2", revision }));
  await f.sync.load();
  f.sync.edit("원래 문장");
  await f.sync.changed("sourceChanged");
  await f.sync.resolve("keepEditing");
  const reading = Promise.withResolvers();
  const disk = Promise.withResolvers();
  f.onRead(() => {
    reading.resolve();
    return disk.promise;
  });
  const returning = f.sync.changed("sourceChanged");
  await reading.promise;
  f.sync.edit("새 문장");
  disk.resolve({ text: "File", etag: "main:1", revision: 4 });
  await returning;
  assert.equal(f.states.at(-1).text, "새 문장");
  assert.equal(await f.sync.flush(), true);
  assert.deepEqual(f.writes, [
    { text: "새 문장", revision: 6, ifMatch: "main:1" },
  ]);
});

test("failed reload does not discard a restored draft or enable an automatic write", async (t) => {
  const f = fixture(t, () => assert.fail("No automatic conflict resolution"));
  const draft = { text: "복구", revision: 7, ifMatch: "main:0" };
  f.drafts.set("main", draft);
  await f.sync.load();
  f.setDisk(new Error("Unreadable"));
  assert.equal(await f.sync.resolve("reload"), false);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.deepEqual(f.drafts.get("main"), draft);
  assert.equal(await f.sync.flush(), false);
  assert.deepEqual(f.writes, []);
  f.setDisk({ text: "복구됨", etag: "main:1", revision: 8 });
  assert.equal(await f.sync.resolve("reload"), true);
  assert.equal(f.drafts.has("main"), false);
  assert.equal(f.states.at(-1).text, "복구됨");
});

test("a missing file on branch return can be recreated with the original draft", async (t) => {
  const f = fixture(t, ({ revision }) => ({ etag: "main:3", revision }));
  await f.sync.load();
  f.sync.edit("지켜야 할 문장");
  await f.sync.changed("sourceChanged");
  await f.sync.resolve("keepEditing");
  f.setDisk(Object.assign(new Error("Deleted"), { code: "not_found" }));
  await f.sync.changed("sourceChanged");
  assert.equal(f.states.at(-1).problem, "deleted");
  assert.equal(await f.sync.flush(), false);
  assert.equal(await f.sync.resolve("recreate"), true);
  assert.deepEqual(f.writes, [
    { text: "지켜야 할 문장", revision: 5, ifMatch: null },
  ]);
});

test("an intervening disk change invalidates a pending overwrite after undo", async (t) => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const f = fixture(t, () => {
    started.resolve();
    return pending.promise;
  });
  await f.sync.load();
  f.sync.edit("편집");
  await f.sync.changed("changed", "main:2");
  f.sync.edit("File");
  const overwriting = f.sync.resolve("overwrite", "main:2");
  await started.promise;
  f.setDisk({ text: "another editor", etag: "main:3", revision: 7 });
  await f.sync.changed("changed", "main:3");
  pending.resolve({ etag: "main:2a", revision: 6 });
  assert.equal(await overwriting, false);
  assert.equal(f.states.at(-1).problem, "conflict");
  assert.equal(f.states.at(-1).text, "File");
  assert.equal(await f.sync.flush(), false);
  assert.equal(f.writes.length, 1);
});

test("one recovery request restores unsaved Markdown without writing over changed or deleted files", async (t) => {
  const uri = "ws-file://project/README.md";
  const draft = { text: "unsaved", revision: 8, ifMatch: "original" };
  const combined = "work-system/resources/readWithDraft";
  for (const problem of [null, "conflict", "deleted", "load-failed"]) {
    const calls = [];
    const host = {
      async request(method, params) {
        calls.push([method, params]);
        if (problem === "load-failed")
          throw Object.assign(new Error("Revoked"), { code: "forbidden" });
        if (problem === "deleted")
          return { contents: [], draft, deleted: true };
        return {
          draft,
          contents: [
            {
              uri,
              text: "on disk",
              _meta: { etag: problem ? "external" : "original", revision: 2 },
            },
          ],
        };
      },
    };
    let state;
    const sync = new MarkdownFileSync(
      {
        readDraft: () => readMarkdownDraft(host, uri),
        read: () => readMarkdownFile(host, uri),
        editing() {},
        write: () => assert.fail("unexpected write"),
      },
      true,
      (next) => {
        state = next;
      },
    );
    t.after(() => sync.dispose());
    assert.equal(await sync.load(), problem !== "load-failed");
    assert.equal(state.problem, problem);
    assert.equal(state.text, problem === "load-failed" ? "" : draft.text);
    if (problem) assert.equal(state.editable && !state.dirty, false);
    assert.deepEqual(calls, [[combined, { uri }]]);
    sync.dispose();
  }
});

test("only an unsupported recovery method falls back to the old draft request", async () => {
  const uri = "ws-file://project/README.md";
  const methods = [];
  const draft = { text: "draft", revision: 3, ifMatch: "original" };
  const host = {
    async request(method) {
      methods.push(method);
      if (method === "work-system/resources/readDraft") return { draft };
      throw Object.assign(new Error("Unsupported"), { code: "-32601" });
    },
  };
  assert.deepEqual(await readMarkdownDraft(host, uri), {
    draft,
    file: undefined,
  });
  assert.deepEqual(methods, [
    "work-system/resources/readWithDraft",
    "work-system/resources/readDraft",
  ]);
});
