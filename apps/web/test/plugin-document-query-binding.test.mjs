import assert from "node:assert/strict";
import test from "node:test";
import { documentQueryBinding } from "../src/features/plugins/document-query-binding.ts";

const uri = "ws-file://FLOW/docs/report.md";
const signal = new AbortController().signal;
const digest = "a".repeat(64);
const target = (etag, revision) => ({
  query_id: "revenue",
  revision: { etag, revision },
});

test("File query binding serializes edit, undo, save and clean against the observed etag", async () => {
  const calls = [];
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name, args) => {
      calls.push({ name, ...args });
      return { rows: [] };
    },
    () => {},
  );
  await assert.rejects(binding.run(target("disk:1", 1), signal), {
    code: "conflict",
  });
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:1", revision: 1 }),
  );
  const edit = binding.edit({ dirty: true, revision: 2, digest });
  const undo = binding.edit({ dirty: false, revision: 3 });
  const next = binding.edit({ dirty: true, revision: 4, digest });
  const save = binding.fileIO("write", async (record) =>
    record({ etag: "disk:2", revision: 4 }),
  );
  const clean = binding.edit({ dirty: false, revision: 4, digest });
  const result = await binding.run(target("disk:2", 4), signal);
  await Promise.all([edit, undo, next, save, clean]);
  assert.deepEqual(result, { rows: [] });
  assert.deepEqual(
    calls.map(({ name, viewId, uri: file, etag, revision, digest }) => [
      name,
      viewId,
      file,
      etag,
      revision,
      digest,
    ]),
    [
      ["local.plugin.noteDocumentEdit", "file", uri, "disk:1", 2, digest],
      ["local.plugin.noteDocumentEdit", "file", uri, "disk:1", 3, undefined],
      ["local.plugin.noteDocumentEdit", "file", uri, "disk:1", 4, digest],
      ["local.plugin.noteDocumentEdit", "file", uri, "disk:2", 4, undefined],
      ["local.plugin.runDocumentQuery", "file", uri, "disk:2", 4, undefined],
    ],
  );
});

test("an in-flight query can't return after the next edit or an access invalidation", async () => {
  for (const change of ["edit", "access"]) {
    let begin, release;
    const started = new Promise((resolve) => {
      begin = resolve;
    });
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    const binding = documentQueryBinding(
      "file",
      uri,
      async (name) => {
        if (name === "local.plugin.runDocumentQuery") {
          begin();
          await hold;
          return { rows: [["stale"]] };
        }
      },
      () => {},
    );
    await binding.fileIO("read", async (record) =>
      record({ etag: "disk:1", revision: 1 }),
    );
    const running = binding.run(target("disk:1", 1), signal);
    const rejected = assert.rejects(running, { code: "conflict" });
    await started;
    if (change === "edit")
      await binding.edit({ dirty: true, revision: 2, digest });
    else binding.invalidate();
    release();
    await rejected;
  }
});

test("old dirty notices cannot authorize a query, and clean or a fresh read recovers", async () => {
  const calls = [];
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name, input) => {
      calls.push([name, input]);
      return { rows: [] };
    },
    () => {},
  );
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:1", revision: 1 }),
  );
  await binding.edit({ dirty: true, revision: 2 });
  await assert.rejects(binding.run(target("disk:1", 2), signal), {
    code: "conflict",
  });
  assert.deepEqual(calls, []);
  await binding.edit({ dirty: false, revision: 3 });
  await binding.run(target("disk:1", 3), signal);
  await binding.edit({ dirty: true, revision: 4 });
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:2", revision: 5 }),
  );
  await binding.run(target("disk:2", 5), signal);
  assert.deepEqual(
    calls.map(([name, input]) => [name, input.etag, input.revision]),
    [
      ["local.plugin.noteDocumentEdit", "disk:1", 3],
      ["local.plugin.runDocumentQuery", "disk:1", 3],
      ["local.plugin.runDocumentQuery", "disk:2", 5],
    ],
  );
});

test("an in-flight query for the same edit can finish while autosave awaits its ACK", async () => {
  let beginQuery, releaseQuery, beginWrite, releaseWrite;
  const queried = new Promise((resolve) => {
    beginQuery = resolve;
  });
  const queryHeld = new Promise((resolve) => {
    releaseQuery = resolve;
  });
  const writing = new Promise((resolve) => {
    beginWrite = resolve;
  });
  const writeHeld = new Promise((resolve) => {
    releaseWrite = resolve;
  });
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name) => {
      if (name === "local.plugin.runDocumentQuery") {
        beginQuery();
        await queryHeld;
        return { rows: [["current"]] };
      }
    },
    () => {},
  );
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:1", revision: 1 }),
  );
  await binding.edit({ dirty: true, revision: 2, digest });
  const run = binding.run(target("disk:1", 2), signal);
  await queried;
  const save = binding.fileIO("write", async (record) => {
    beginWrite();
    await writeHeld;
    record({ etag: "disk:2", revision: 2 });
  });
  await writing;
  try {
    releaseQuery();
    assert.deepEqual(await run, { rows: [["current"]] });
  } finally {
    releaseWrite();
    await save;
  }
  await assert.rejects(binding.run(target("disk:1", 2), signal), {
    code: "conflict",
  });
});

test("dropdowns use the recorded edit during autosave and reject a result after the ACK", async () => {
  const writing = Promise.withResolvers();
  const writeHeld = Promise.withResolvers();
  const oldReply = Promise.withResolvers();
  const oldRead = Promise.withResolvers();
  const calls = [];
  const options = { options: [{ value: "A", label: "A" }], truncated: false };
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name, input) => {
      if (name !== "local.plugin.listDocumentDropdownOptions") return;
      calls.push(input);
      if (input.query === "delayed") {
        oldRead.resolve();
        await oldReply.promise;
      }
      return options;
    },
    () => {},
  );
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:1", revision: 1 }),
  );
  await binding.edit({ dirty: true, revision: 2, digest });
  const save = binding.fileIO("write", async (record) => {
    writing.resolve();
    await writeHeld.promise;
    record({ etag: "disk:2", revision: 2 });
  });
  await writing.promise;
  const request = {
    inputId: "team",
    revision: { etag: "disk:1", revision: 2 },
    documentText: "actual draft",
  };
  try {
    assert.deepEqual(await binding.dropdown(request, signal), options);
    assert.deepEqual(calls[0], {
      viewId: "file",
      uri,
      etag: "disk:1",
      revision: 2,
      inputId: "team",
      documentText: "actual draft",
      query: undefined,
    });
    const rejected = assert.rejects(
      binding.dropdown({ ...request, query: "delayed" }, signal),
      { code: "conflict" },
    );
    await oldRead.promise;
    writeHeld.resolve();
    await save;
    oldReply.resolve();
    await rejected;
  } finally {
    writeHeld.resolve();
    oldReply.resolve();
    await save;
  }
});

test("a File Metric is bound to its observed draft and drops old replies after save", async () => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const calls = [];
  const result = { value: "9" };
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name, input) => {
      if (name === "local.plugin.runDocumentMetric") {
        calls.push(input);
        if (input.documentText) {
          started.resolve();
          await reply.promise;
        }
        return result;
      }
    },
    () => {},
  );
  const request = {
    metric: "revenue",
    revision: { etag: "disk:1", revision: 1 },
  };
  await assert.rejects(binding.metric(request, signal), { code: "conflict" });
  await binding.fileIO("read", async (record) => record(request.revision));
  assert.deepEqual(await binding.metric(request, signal), result);
  await binding.edit({ dirty: true, revision: 2, digest });
  const stale = assert.rejects(
    binding.metric(
      {
        ...request,
        revision: { etag: "disk:1", revision: 2 },
        documentText: "observed draft",
        fresh: true,
      },
      signal,
    ),
    { code: "conflict" },
  );
  try {
    await started.promise;
    const revision = { etag: "disk:2", revision: 2 };
    await binding.fileIO("write", async (record) => record(revision));
    await binding.edit({ dirty: false, revision: 2 });
    assert.deepEqual(
      await binding.metric({ ...request, revision }, signal),
      result,
    );
  } finally {
    reply.resolve();
    await stale;
  }
  assert.deepEqual(calls, [
    {
      viewId: "file",
      uri,
      etag: "disk:1",
      revision: 1,
      metric: "revenue",
      documentText: undefined,
      fresh: undefined,
    },
    {
      viewId: "file",
      uri,
      etag: "disk:1",
      revision: 2,
      metric: "revenue",
      documentText: "observed draft",
      fresh: true,
    },
    {
      viewId: "file",
      uri,
      etag: "disk:2",
      revision: 2,
      metric: "revenue",
      documentText: undefined,
      fresh: undefined,
    },
  ]);
});

test("a draft for a different checkout does not register edits or run a query on the new branch", async () => {
  let sameSource = true;
  const sent = [];
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name) => {
      sent.push(name);
      return { rows: [] };
    },
    () => {},
    () => sameSource,
  );
  await binding.fileIO("read", async (record) =>
    record({ etag: "disk:1", revision: 1 }),
  );
  sameSource = false;
  await binding.edit({ dirty: true, revision: 2, digest });
  await assert.rejects(binding.run(target("disk:1", 2), signal), {
    code: "conflict",
  });
  sameSource = true;
  await assert.rejects(binding.run(target("disk:1", 2), signal), {
    code: "conflict",
  });
  assert.deepEqual(sent, []);
  await binding.edit({ dirty: true, revision: 3, digest });
  await binding.run(target("disk:1", 3), signal);
  assert.deepEqual(sent, [
    "local.plugin.noteDocumentEdit",
    "local.plugin.runDocumentQuery",
  ]);
});

test("an edit refusal becomes a local draft only after a verified checkout change", async () => {
  const { LocalCommandError } = await import("../src/features/local/client.ts");
  for (const moved of [true, false]) {
    let stillOriginal = true;
    let reads = 0;
    let attempts = 0;
    const binding = documentQueryBinding(
      "file",
      uri,
      async () => {
        attempts++;
        throw new LocalCommandError("forbidden", "no access");
      },
      () => {},
      () => stillOriginal,
      async () => {
        reads++;
        stillOriginal = !moved;
      },
    );
    await binding.fileIO("read", async (record) =>
      record({ etag: "d1", revision: 1 }),
    );
    const change = binding.edit({ dirty: true, revision: 2, digest });
    if (moved) {
      await change;
      await assert.rejects(binding.run(target("d1", 2), signal), {
        code: "conflict",
      });
    } else await assert.rejects(change, { code: "forbidden" });
    assert.equal(reads, 1);
    assert.equal(attempts, 1);
  }
});

test("a late edit cannot bind its digest to an external read or block the subsequent reload", async () => {
  const sent = [];
  const binding = documentQueryBinding(
    "file",
    uri,
    async (name, args) => {
      sent.push([name, args.etag, args.revision, args.digest]);
      return { rows: [] };
    },
    () => {},
  );
  const read = () =>
    binding.fileIO("read", async (record) =>
      record({ etag: "outside", revision: 1 }),
    );
  await read();
  await binding.edit({
    dirty: true,
    revision: 2,
    digest,
    conflictEtag: "outside",
  });
  await assert.rejects(binding.run(target("outside", 2), signal), {
    code: "conflict",
  });
  assert.deepEqual(sent, []);
  await read();
  await binding.edit({ dirty: false, revision: 1 });
  await binding.run(target("outside", 1), signal);
  assert.deepEqual(sent, [
    ["local.plugin.noteDocumentEdit", "outside", 1, undefined],
    ["local.plugin.runDocumentQuery", "outside", 1, undefined],
  ]);
});
