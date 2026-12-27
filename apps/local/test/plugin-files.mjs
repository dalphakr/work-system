import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("file edits verify the requesting account and source, roll back batches, and restore branch-local drafts", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "plugin file edits ")),
  );
  const root = join(dir, "working copy"),
    path = join(root, "fixture.company", "note.md");
  const before = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes) runtime.close();
    if (before === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = before;
    await rm(dir, { force: true, recursive: true });
  });
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/files.git",
  );
  await mkdir(join(root, "fixture.company"));
  await writeFile(path, "original");
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Fixture",
  );
  const uri = "ws-file://P/fixture.company",
    note = uri + "/note.md",
    image = uri + "/sub/bytes.bin";
  let failAtCommit,
    readOnly = false,
    grace = false;
  const finished = [];
  const verify = async (actor, name, input) => {
    if (name === pluginCommands.finishWrite.name) {
      finished.push(pluginCommands.finishWrite.input.parse(input));
      return { ok: true };
    }
    if (name === "me.get")
      return { workspace: { id: "workspace" }, member: { id: actor } };
    if (name === "projects.files.verifyAccess")
      return {
        id: input.projectId,
        repository: "fixture/files",
        workspaceId: "workspace",
        memberId: actor,
      };
    if (name === "projects.get")
      return {
        id: input.projectId,
        repository: "fixture/files",
        role: "member",
        archived: false,
        access: "granted",
      };
    assert.equal(name, pluginCommands.verifyView.name);
    const request = pluginCommands.verifyView.input.parse(input);
    if (
      !request.viewId.startsWith(actor + "-") ||
      (grace && request.operation !== "write")
    )
      throw new LocalError("forbidden", "View unavailable.", 403);
    if (
      request.purpose === "saveImage" &&
      (grace || request.viewId !== actor + "-document" || request.uri !== note)
    )
      throw new LocalError(
        "forbidden",
        "Only active documents may insert images.",
        403,
      );
    if (failAtCommit) await failAtCommit(request);
    if (request.uri !== uri && !request.uri.startsWith(uri + "/"))
      throw new LocalError("forbidden", "Outside scope.", 403);
    return {
      workspaceId: "workspace",
      memberId: actor,
      projectId: "project",
      fileSource: "local",
      ref: null,
      writable: !readOnly && !request.viewId.endsWith("-preview"),
      resourceUri: request.uri,
      filePath: decodeURIComponent(request.uri.slice("ws-file://P/".length)),
      ...(!readOnly &&
        request.viewId.startsWith("reader-folder-") && {
          writeRoot: { uri, kind: "folder" },
        }),
      ...(request.viewId === "reader-legacy" && {
        writeRoot: { uri: `${uri}/single.company`, kind: "file" },
      }),
      ...(request.viewId === "reader-file-proof" && {
        writeRoot: { uri: note, kind: "file" },
      }),
    };
  };
  async function bind(member) {
    const runtime = new Runtime("http://localhost");
    runtimes.push(runtime);
    await runtime.parent({
      type: "bind",
      serverOrigin: "http://localhost",
      sessionCookie: "member=" + member,
      accountId: member,
    });
    runtime.sync.post = (name, input) => verify(member, name, input);
    await runtime.projects.command("local.connectFolder", {
      projectId: "project",
      repository: "fixture/files",
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(root)),
    });
    return (name, args) =>
      runtime.command("local.plugin." + name, {
        viewId: member + "-file",
        ...args,
      });
  }
  const a = await bind("author"),
    b = await bind("reader");
  const read = async (call, extra = {}) =>
    (await call("read", { uri: note, ...extra })).contents[0];
  const status = (call = a, extra = {}) =>
    call("sourceStatus", { uri: note, ...extra });
  const hidden = {
    status: 404,
    code: "not_found",
    message: "Resource not found.",
  };
  const uninitialized = { status: 409, code: "source_uninitialized" };
  const present = (etag, writable = true) => ({
    sameSource: true,
    state: "present",
    etag,
    writable,
  });
  const changed = { sameSource: false, state: "sourceChanged" };
  await assert.rejects(status(), uninitialized);
  await assert.rejects(status(b, { viewId: "author-file" }), hidden);
  const { text, _meta } = await read(a);
  assert.equal(text, "original");
  assert.equal(_meta.editVersion, 0);
  assert.deepEqual(await status(), present(_meta.etag));
  await writeFile(path, "external");
  const updated = await status();
  assert.notEqual(updated.etag, _meta.etag);
  assert.deepEqual(updated, present((await read(a))._meta.etag));
  await rm(path);
  assert.deepEqual(await status(), {
    sameSource: true,
    state: "deleted",
    writable: true,
  });
  await writeFile(path, "original");
  assert.deepEqual(await status(), present(_meta.etag));
  await assert.rejects(status(a, { uri: image }), uninitialized);
  await rename(join(root, "fixture.company"), join(root, "saved folder"));
  await symlink(join(root, "saved folder"), join(root, "fixture.company"));
  await assert.rejects(status(), hidden);
  await rm(join(root, "fixture.company"));
  await rename(join(root, "saved folder"), join(root, "fixture.company"));
  await rename(root, root + " disconnected");
  assert.deepEqual(await status(), changed);
  await rename(root + " disconnected", root);
  assert.deepEqual(await status(), present(_meta.etag));
  const preview = { viewId: "author-preview" };
  const previewRead = await read(a, preview);
  assert.deepEqual(
    await status(a, preview),
    present(previewRead._meta.etag, false),
  );
  let reads = 0;
  failAtCommit = ({ operation }) => {
    if (operation === "read" && ++reads === 2)
      throw new LocalError("forbidden", "Revoked", 403);
  };
  await assert.rejects(status(), hidden);
  failAtCommit = undefined;
  const readB = await read(b);
  assert.notEqual(readB._meta.etag, _meta.etag);
  const denied = (error) => error.code === "forbidden";
  const conflict = (error) => error.code === "conflict";
  const write = {
    uri: note,
    text: "saved",
    ifMatch: _meta.etag,
    editVersion: 4,
  };
  await assert.rejects(b("write", { ...write, viewId: "author-file" }), denied);
  await assert.rejects(b("write", write), conflict);
  await assert.rejects(
    a("write", { ...write, viewId: "author-preview", writable: true }),
    denied,
  );
  await chmod(path, 0o444);
  try {
    await assert.rejects(a("write", write), { code: "permission_denied" });
    assert.equal(await readFile(path, "utf8"), "original");
  } finally {
    await chmod(path, 0o644);
  }
  grace = true;
  const saved = await a("write", write);
  assert.equal(saved.editVersion, 4);
  await assert.rejects(status(), hidden);
  grace = false;
  assert.deepEqual(await status(), present(saved.etag));
  assert.equal((await read(a))._meta.etag, saved.etag);
  await assert.rejects(
    a("write", { ...write, ifMatch: saved.etag, editVersion: 3 }),
    conflict,
  );
  const create = { type: "write", uri: image, blob: "AP8A" };
  const update = {
    type: "write",
    uri: note,
    text: "batch",
    ifMatch: saved.etag,
  };
  await assert.rejects(
    a("writeBatch", { operations: [create, { ...update, ifMatch: "stale" }] }),
    conflict,
  );
  await assert.rejects(readFile(join(root, "fixture.company/sub/bytes.bin")), {
    code: "ENOENT",
  });
  let checks = 0;
  failAtCommit = ({ operation, uri }) => {
    if (operation === "write" && uri === image && ++checks === 2)
      throw new LocalError("forbidden", "Revoked before replacement.", 403);
  };
  await assert.rejects(
    a("writeBatch", { operations: [update, create] }),
    denied,
  );
  failAtCommit = undefined;
  assert.equal(await readFile(path, "utf8"), "saved");
  await assert.rejects(readFile(join(root, "fixture.company/sub/bytes.bin")), {
    code: "ENOENT",
  });
  const result = await a("writeBatch", { operations: [update, create] });
  assert.equal(result.items.length, 2);
  assert.equal((await read(a, { uri: image })).blob, "AP8A");
  const list = JSON.parse((await read(a, { uri })).text);
  assert.deepEqual(
    list.map((x) => x.path),
    ["note.md", "sub/bytes.bin"],
  );
  await a("delete", { uri: image, ifMatch: result.items[1].etag });
  await assert.rejects(a("write", { ...create, uri: note }), conflict);
  await symlink(path, join(root, "fixture.company", "aliased.md"));
  await assert.rejects(
    a("write", { uri: uri + "/aliased.md", text: "wrong" }),
    (e) => e.code === "not_found",
  );
  const doc = { viewId: "author-document", uri: note };
  await read(a, doc);
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/R7sAAAAASUVORK5CYII=";
  const imageArgs = { ...doc, mimeType: "image/png", data: png };
  const gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const converted = await a("saveImage", {
    ...doc,
    mimeType: "image/gif",
    data: gif,
  });
  assert.equal(
    (await readFile(join(root, "fixture.company", converted.relativePath)))
      .subarray(0, 8)
      .toString("hex"),
    "89504e470d0a1a0a",
  );
  const nativeRef = {
    projectId: "project",
    path: "fixture.company/note.md",
    expectedMemberId: "author",
  };
  const nativeRead = await runtimes[0].command("local.files.read", nativeRef);
  const nativeImage = {
    ...nativeRef,
    source: nativeRead.source,
    mimeType: "image/png",
    data: png,
    originalName: "image.png",
  };
  await assert.rejects(b("saveImage", imageArgs), denied);
  await assert.rejects(
    a("saveImage", { ...imageArgs, viewId: "author-file" }),
    denied,
  );
  grace = true;
  await assert.rejects(a("saveImage", imageArgs), denied);
  grace = false;
  const pasted = await a("saveImage", imageArgs);
  assert.match(
    pasted.relativePath,
    /^assets\/Pasted image \d{14}(?: \d+)?\.png$/,
  );
  assert.equal(
    (
      await readFile(join(root, "fixture.company", pasted.relativePath))
    ).toString("base64"),
    png,
  );
  assert.deepEqual(await runtimes[0].command("local.saveImage", nativeImage), {
    relativePath: "assets/image.png",
  });
  assert.deepEqual(
    await a("saveImage", { ...imageArgs, originalName: "image.png" }),
    { relativePath: "assets/image 1.png" },
  );
  await assert.rejects(
    a("saveImage", { ...imageArgs, originalName: "../image.png" }),
    (e) => e.code === "invalid_image",
  );
  await assert.rejects(
    a("saveImage", {
      ...imageArgs,
      data: Buffer.from("wrong bytes").toString("base64"),
    }),
    (e) => e.code === "invalid_image",
  );
  await assert.rejects(
    runtimes[0].command("local.saveImage", {
      ...nativeImage,
      ref: "a".repeat(40),
    }),
    (e) => e.code === "read_only",
  );
  const base = (await read(a))._meta.etag;
  await git(root, "switch", "-c", "elsewhere");
  assert.deepEqual(await status(), changed);
  await rm(path);
  assert.deepEqual(await status(), changed);
  await writeFile(path, "batch");
  await assert.rejects(a("saveImage", imageArgs), conflict);
  await assert.rejects(
    runtimes[0].command("local.saveImage", nativeImage),
    conflict,
  );
  await assert.rejects(
    runtimes[0].command("local.files.write", {
      ...nativeRef,
      source: nativeRead.source,
      revision: nativeRead.revision,
      content: "wrong branch",
    }),
    (e) => e.code === "file_changed",
  );
  assert.equal(await readFile(path, "utf8"), "batch");
  await assert.rejects(
    a("write", {
      uri: note,
      text: "wrong branch",
      ifMatch: base,
      editVersion: 11,
    }),
    conflict,
  );
  await a("keepDraft", {
    uri: note,
    ifMatch: base,
    text: "unsaved draft",
    editVersion: 11,
  });
  assert.equal((await a("readDraft", { uri: note })).draft, null);
  await git(root, "switch", "main");
  assert.deepEqual(await status(), present(base));
  assert.equal((await b("readDraft", { uri: note })).draft, null);
  const restored = await a("readDraft", {
    viewId: "author-reopened",
    uri: note,
  });
  assert.deepEqual(restored.draft, {
    ifMatch: base,
    text: "unsaved draft",
    editVersion: 11,
  });
  await assert.rejects(
    a("readDraft", { viewId: "author-preview", uri: note }),
    denied,
  );
  await t.test(
    "document and draft share only one read's checks and never cross views or checkouts",
    async () => {
      const open = (extra = {}, call = a) =>
        call("readDraft", {
          uri: note,
          viewId: "author-combined",
          includeResource: true,
          ...extra,
        });
      let checks = 0;
      failAtCommit = () => {
        checks++;
      };
      const combined = await open();
      assert.equal(checks, 2);
      assert.equal(combined.sourceVerified, true);
      assert.equal(combined.contents[0].text, "batch");
      assert.equal(combined.contents[0]._meta.etag, base);
      assert.deepEqual(combined.draft, restored.draft);
      failAtCommit = () => {
        if (++checks === 4)
          throw new LocalError("forbidden", "Access revoked.", 403);
      };
      await assert.rejects(open(), denied);
      assert.equal(checks, 4);
      failAtCommit = undefined;
      assert.equal(
        (await open({ viewId: "reader-file-proof" }, b)).draft,
        null,
      );
      await assert.rejects(open({ viewId: "reader-folder-proof" }, b), denied);
      await assert.rejects(open({ viewId: "author-preview" }), denied);
      checks = 0;
      failAtCommit = async () => {
        if (++checks === 2) await writeFile(path, "external");
      };
      await assert.rejects(open(), conflict);
      failAtCommit = undefined;
      const changed = await open();
      assert.notEqual(changed.contents[0]._meta.etag, base);
      assert.deepEqual(changed.draft, restored.draft);
      await rm(path);
      assert.deepEqual(await open(), {
        contents: [],
        deleted: true,
        draft: restored.draft,
      });
      await writeFile(path, "batch");
      checks = 0;
      failAtCommit = async () => {
        if (++checks === 2) await git(root, "switch", "elsewhere");
      };
      await assert.rejects(open(), conflict);
      failAtCommit = undefined;
      await assert.rejects(open(), conflict);
      assert.equal((await open({ viewId: "author-other-branch" })).draft, null);
      await git(root, "switch", "main");
      assert.deepEqual((await open()).draft, restored.draft);
    },
  );
  await assert.rejects(
    a("discardDraft", { uri: note, ifMatch: base, editVersion: 8 }),
    conflict,
  );
  await a("discardDraft", { uri: note, ifMatch: base, editVersion: 11 });
  assert.equal((await a("readDraft", { uri: note })).draft, null);
  await a("closeView", {});
  await assert.rejects(status(), hidden);
  await assert.rejects(
    a("write", { uri: note, ifMatch: base, text: "closed" }),
    denied,
  );
  assert.equal(await readFile(path, "utf8"), "batch");
  await t.test(
    "folder recovery follows one listed member, its source and the current grant",
    async () => {
      const filePath = join(root, "fixture.company", "art work.company");
      const entry = `${uri}/art%20work.company`;
      const original = Buffer.from([0, 1, 2]);
      await writeFile(filePath, original);
      const editor =
        (viewId) =>
        (method, params = {}) =>
          b(method, { viewId, uri: entry, ...params });
      const first = editor("reader-folder-first");
      await assert.rejects(first("readDraft"), denied);
      const listing = (await first("read", { uri })).contents[0];
      assert.equal(listing._meta, undefined);
      const item = JSON.parse(listing.text).find((row) => row.uri === entry);
      assert.equal(item.path, "art work.company");
      await assert.rejects(first("readDraft", { uri }), denied);
      await assert.rejects(
        first("readDraft", { uri: `${uri}/unlisted` }),
        denied,
      );
      assert.equal((await first("readDraft")).draft, null);
      await assert.rejects(first("readDraft", { uri: note }), denied);
      const data = (await first("read")).contents[0];
      assert.equal(data._meta.etag, item.etag);
      assert.equal(data.blob, original.toString("base64"));
      const draft = { text: "AP8C", ifMatch: item.etag, revision: 4 };
      await assert.rejects(
        first("keepDraft", { ...draft, ifMatch: "other" }),
        conflict,
      );
      await git(root, "switch", "elsewhere");
      assert.deepEqual(await first("sourceStatus"), changed);
      assert.equal((await first("keepDraft", draft)).kept, true);
      await assert.rejects(first("readDraft"), conflict);
      await assert.rejects(first("read"), conflict);
      await assert.rejects(first("write", draft), conflict);
      await git(root, "switch", "main");
      const next = editor("reader-folder-next");
      await next("read", { uri });
      const restored = await next("readDraft", { includeResource: true });
      assert.equal(restored.draft.text, draft.text);
      assert.equal(restored.draft.editVersion, draft.revision);
      readOnly = true;
      assert.deepEqual(await next("sourceStatus"), present(item.etag, false));
      await assert.rejects(next("readDraft"), denied);
      await assert.rejects(next("keepDraft", draft), denied);
      await assert.rejects(next("discardDraft", draft), denied);
      await assert.rejects(next("write", draft), denied);
      readOnly = false;
      assert.deepEqual(await next("sourceStatus"), present(item.etag));
      assert.equal(restored.contents[0]._meta.etag, draft.ifMatch);
      await assert.rejects(
        next("discardDraft", { ...draft, revision: 3 }),
        conflict,
      );
      let checks = 0;
      failAtCommit = () => {
        if (++checks === 2) throw new LocalError("forbidden", "Revoked", 403);
      };
      await assert.rejects(next("readDraft"), denied);
      checks = 0;
      await assert.rejects(
        next("write", { blob: draft.text, ifMatch: item.etag, revision: 4 }),
        denied,
      );
      failAtCommit = undefined;
      assert.deepEqual(await readFile(filePath), original);
      await writeFile(filePath, "external");
      const external = await next("sourceStatus");
      assert.notEqual(external.etag, item.etag);
      await assert.rejects(
        next("write", { blob: draft.text, ifMatch: item.etag, revision: 4 }),
        conflict,
      );
      assert.equal(await readFile(filePath, "utf8"), "external");
      const saved = await next("write", {
        blob: draft.text,
        ifMatch: external.etag,
        revision: 4,
      });
      assert.equal(saved.revision, 4);
      assert.deepEqual(await next("sourceStatus"), present(saved.etag));
      await next("discardDraft", draft);
      assert.equal((await next("readDraft")).draft, null);
      assert.equal((await next("read")).contents[0].blob, draft.text);
      await b("closeView", { viewId: "reader-folder-next" });
      await assert.rejects(next("readDraft"), denied);
      await rm(filePath);

      const legacy = editor("reader-legacy");
      const single = `${uri}/single.company`;
      const plain = join(root, "fixture.company", "single.company");
      await writeFile(plain, "legacy");
      const standalone = (await legacy("read", { uri: single })).contents[0];
      await legacy("write", {
        uri: single,
        text: "updated",
        ifMatch: standalone._meta.etag,
        revision: 1,
      });
      assert.equal(await readFile(plain, "utf8"), "updated");
      await assert.rejects(
        legacy("write", { uri: `${single}/child`, text: "new", revision: 2 }),
        denied,
      );
      await rm(plain);
    },
  );
  await t.test(
    "a received save keeps its content and source across Disable and rechecks project access",
    async () => {
      const viewId = "reader-folder-proof";
      const { etag } = (await read(b, { viewId }))._meta; // Read only the child before saving.
      const digest = (bytes) =>
        createHash("sha256").update(bytes).digest("hex");
      const sourceKey = digest(
        JSON.stringify([
          "workspace",
          "reader",
          "project",
          "fixture/files",
          root,
          "main",
        ]),
      );
      const requests = [];
      let disabled = false;
      failAtCommit = (check) => {
        if (check.operation === "read") return;
        assert.ok(check.save);
        if (disabled && check.save.writeId !== requests[0]?.save.writeId)
          throw new LocalError("plugin_unavailable", "No received write.", 409);
        requests.push(check);
        disabled = true;
      };
      const value = "Owner B";
      const saved = await b("write", {
        viewId,
        uri: note,
        text: value,
        ifMatch: etag,
      });
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[0].save, requests[1].save);
      assert.equal(requests[0].save.sourceKey, sourceKey);
      assert.deepEqual(requests[0].save.pending, [
        {
          action: "write",
          path: "note.md",
          ifMatch: etag,
          contentHash: digest(value),
        },
      ]);
      assert.deepEqual(finished.at(-1), {
        viewId,
        writeId: requests[0].save.writeId,
      });
      assert.equal(await readFile(path, "utf8"), value);
      await assert.rejects(
        b("write", { viewId, uri: note, text: "again", ifMatch: saved.etag }),
        { code: "plugin_unavailable" },
      );

      const documentView = "reader-file-proof";
      const documentChecks = [];
      failAtCommit = (check) => {
        if (check.operation === "read") return;
        documentChecks.push(check.save);
        if (documentChecks.length === 2)
          throw new LocalError("not_found", "Project access revoked.", 404);
      };
      await assert.rejects(
        b("write", {
          viewId: documentView,
          uri: note,
          text: "revoked",
          ifMatch: saved.etag,
          revision: 6,
        }),
        { code: "not_found" },
      );
      assert.deepEqual(documentChecks[0], documentChecks[1]);
      assert.deepEqual(documentChecks[0].pending, {
        revision: 6,
        ifMatch: saved.etag,
        contentHash: digest("revoked"),
      });
      assert.deepEqual(finished.at(-1), {
        viewId: documentView,
        writeId: documentChecks[0].writeId,
      });
      assert.equal(await readFile(path, "utf8"), value);
      failAtCommit = undefined;
    },
  );
});
