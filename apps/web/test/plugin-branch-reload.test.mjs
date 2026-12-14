import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { LocalError } from "../../local/src/http.ts";
import { git } from "../../local/src/lifetime.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { fileSession } from "../src/features/plugins/file-session.ts";
import { sourceObserver } from "../src/features/plugins/source-observer.ts";
import { prepareSourceReload } from "../src/features/plugins/source-reload.ts";

test("branch reload binds a new view to the current checkout; Keep editing preserves the original draft", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "web plugin checkout ")),
  );
  const oldDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtime = new Runtime("http://localhost");
  t.after(async () => {
    runtime.close();
    if (oldDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldDir;
    await rm(dir, { recursive: true, force: true });
  });
  const root = join(dir, "project"),
    filePath = join(root, "note.md");
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/project.git",
  );
  await writeFile(filePath, "original");
  await git(root, "add", "note.md");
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
    "Initial document",
  );
  const uri = "ws-file://PROJECT/note.md";
  const memberId = "viewer",
    workspaceId = "workspace",
    projectId = "project";
  await runtime.parent({
    type: "bind",
    serverOrigin: "http://localhost",
    sessionCookie: "member=viewer",
    accountId: memberId,
  });
  const granted = new Set(["original", "new", "restored"]);
  runtime.sync.post = async (command, input) => {
    if (command === "me.get")
      return { workspace: { id: workspaceId }, member: { id: memberId } };
    assert.equal(command, pluginCommands.verifyView.name);
    const request = pluginCommands.verifyView.input.parse(input);
    if (!granted.has(request.viewId) || request.uri !== uri)
      throw new LocalError("not_found", "Unavailable.", 404);
    return {
      workspaceId,
      memberId,
      projectId,
      fileSource: "local",
      ref: null,
      writable: true,
      resourceUri: uri,
      filePath: "note.md",
    };
  };
  await runtime.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/project",
    defaultBranch: "main",
    method: "existing",
    ...(await runtime.projects.grant(root)),
  });
  const grant = (viewId) => ({
    viewId,
    hostContext: { file: { resourceUri: uri } },
  });
  const session = (viewId) =>
    fileSession(viewId, { uri, local: true, writable: true }, (name, input) =>
      runtime.command(name, input),
    );
  const old = session("original"),
    next = session("new");
  const source = (await old.read(uri)).contents[0]._meta;
  const signal = new AbortController().signal;
  const watch = sourceObserver(
    () =>
      runtime.command("local.plugin.sourceStatus", { viewId: "original", uri }),
    async () => {},
    signal,
  );
  watch.record(source.etag);
  await git(root, "switch", "-c", "other");
  await writeFile(filePath, "second checkout");
  assert.deepEqual(await watch.check(), {
    sameSource: false,
    state: "sourceChanged",
  });
  const draft = {
    uri,
    text: "pending from main",
    ifMatch: source.etag,
    revision: source.revision + 1,
  };
  await old.draft("keepDraft", draft);
  await assert.rejects(old.write(draft), { code: "conflict" });
  await assert.rejects(
    prepareSourceReload(
      grant("original"),
      grant("denied"),
      session("denied").read,
      signal,
    ),
  );
  assert.equal(await readFile(filePath, "utf8"), "second checkout");

  const version = await prepareSourceReload(
    grant("original"),
    grant("new"),
    next.read,
    signal,
  );
  assert.notEqual(version.etag, source.etag);
  const update = {
    uri,
    text: "new branch edit",
    ifMatch: version.etag,
    revision: version.revision + 1,
  };
  await assert.rejects(old.write(update), { code: "conflict" });
  await next.write(update);
  assert.equal(await readFile(filePath, "utf8"), "new branch edit");
  assert.equal((await next.draft("readDraft", { uri })).draft, null);
  await git(root, "restore", "note.md");
  await git(root, "switch", "main");
  assert.equal((await watch.check()).state, "present");
  assert.deepEqual(
    (await session("restored").draft("readDraft", { uri })).draft,
    { text: draft.text, ifMatch: draft.ifMatch, revision: draft.revision },
  );
});
