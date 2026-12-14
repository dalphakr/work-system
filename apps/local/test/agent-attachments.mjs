import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  attachmentChunkBytes,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { LocalError } from "../src/http.ts";
import { Runtime } from "../src/runtime.ts";
import { PrivateSync } from "../src/sync.ts";

test("personal image turns use the original outside Git and persist the generated image before replaying its post", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "agent pictures ")));
  const repo = join(dir, "selected repo"),
    trace = join(dir, "input.json");
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP438DA0PCfAUIBACnyBf0IfZg1AAAAAElFTkSuQmCC";
  const original = Buffer.concat([
    Buffer.from(png, "base64"),
    Buffer.alloc(attachmentChunkBytes, 42),
  ]);
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "device-a"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_IMAGE_TRACE: trace,
    WS_FIXTURE_VIEW_IMAGE: join(repo, "private local original.png"),
    WS_FIXTURE_GENERATED_PNG: png,
    WS_FIXTURE_PERMISSION_CARD: "1",
  };
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const scope = {
    type: "bind",
    serverOrigin: "https://fixture.invalid",
    accountId: "a",
    workspaceId: "workspace",
  };
  let device = new Runtime();
  t.after(async () => {
    device.close();
    for (const key of Object.keys(env)) delete process.env[key];
    await rm(dir, { recursive: true, force: true });
  });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", [
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/pictures.git",
  ]);
  await writeFile(env.WS_FIXTURE_VIEW_IMAGE, Buffer.from(png, "base64"));
  await symlink(env.WS_FIXTURE_VIEW_IMAGE, env.WS_FIXTURE_VIEW_IMAGE + "-link");
  await device.parent(scope);
  await device.projects.command("local.connectFolder", {
    projectId: "project",
    repository: "fixture/pictures",
    defaultBranch: "main",
    method: "existing",
    ...(await device.projects.grant(repo)),
  });
  const local = (name, input) =>
    device.command("local.agent.attachment." + name, {
      expectedMemberId: "a",
      expectedWorkspaceId: "workspace",
      ...input,
    });
  const draft = {
    requestId: randomUUID(),
    name: "screenshot.png",
    size: original.length,
  };
  const { id } = await local("begin", draft);
  assert.equal((await local("begin", draft)).id, id);
  for (
    let offset = 0;
    offset < original.length;
    offset += attachmentChunkBytes
  ) {
    const part = {
      id,
      name: draft.name,
      size: draft.size,
      offset,
      data: original
        .subarray(offset, offset + attachmentChunkBytes)
        .toString("base64"),
    };
    await local("upload", part);
    await local("upload", part);
  }
  const prompt = "Explain ![screenshot](attachment://" + id + ")";
  const { runId, threadId } = await device.command("local.agent.start", {
    harness: "codex",
    connectionId: device.agents.connection("codex"),
    projectId: "project",
    channelId: "channel",
    model: "fixture-image",
    prompt,
  });
  async function completed() {
    for (let i = 0; i < 200; i++) {
      const run = (await device.command("local.agent.read", { threadId }))
        .runs[0];
      assert.notEqual(run.state, "failed", run.error);
      if (run.state === "completed") return run;
      await delay(25);
    }
    assert.fail("Timed out waiting for image turn");
  }
  const lookup = { runId, nativeThreadId: "fixture-session", itemId: "seen" };
  const run = await completed(),
    received = JSON.parse(await readFile(trace, "utf8"));
  const items = (
    await device.command("local.agent.getRun", {
      threadId,
      answerId: run.answerId,
    })
  ).items.map((r) => r.entry);
  const seen = await local("forLogImage", lookup);
  const logs = items.filter((e) => e.kind === "image");
  assert.deepEqual(
    logs.map((e) => e.itemId),
    ["seen", "input-original", "outside", "symlink", "picture"],
  );
  assert.deepEqual(logs[0].detail, { kind: "view" });
  assert.equal(seen.name, "Viewed image.png");
  assert.equal((await local("read", { id: seen.id, offset: 0 })).data, png);
  for (const itemId of ["outside", "symlink", "missing"])
    await assert.rejects(local("forLogImage", { ...lookup, itemId }), {
      code: "not_found",
    });
  await assert.rejects(
    local("forLogImage", { ...lookup, nativeThreadId: "another-thread" }),
    { code: "not_found" },
  );
  const materialized = await local("forLogImage", {
    ...lookup,
    itemId: "input-original",
  });
  assert.equal(materialized.size, original.length);
  const legacy = join(repo, "legacy-only.png");
  await writeFile(legacy, Buffer.from(png, "base64"));
  // Model an already completed journal from before imageView paths were masked.
  device.agents.store.db
    .prepare(`UPDATE run_events SET data=json_set(data,'$.payload.item.path',?)
    WHERE run_id=? AND json_extract(data,'$.itemId')='outside'`)
    .run(legacy, runId);
  const recovered = await local("forLogImage", {
    ...lookup,
    itemId: "outside",
  });
  assert.equal(
    (await local("read", { id: recovered.id, offset: 0 })).data,
    png,
  );
  await rm(legacy);
  await rm(env.WS_FIXTURE_VIEW_IMAGE);
  await rm(env.WS_FIXTURE_VIEW_IMAGE + "-link");
  assert.equal(received.cwd, await realpath(repo));
  assert.equal(received.type, "localImage");
  assert.ok(received.text.startsWith(prompt));
  assert.ok(
    received.path.startsWith(
      (await realpath(device.projects.dir)) + "/attachments/",
    ),
  );
  assert.equal(received.original, original.toString("base64"));
  assert.equal(
    execFileSync("git", ["-C", repo, "status", "--porcelain"], {
      encoding: "utf8",
    }),
    "",
  );
  const links = [...run.answer.matchAll(/attachment:\/\/([a-f0-9-]{36})/g)];
  assert.equal(links.length, 1);
  const generated = links[0][1];
  assert.deepEqual(logs.at(-1).detail, {
    kind: "generation",
    attachmentId: generated,
  });
  assert.equal(
    (await local("forLogImage", { ...lookup, itemId: "picture" })).id,
    generated,
  );
  assert.equal((await local("read", { id: generated, offset: 0 })).data, png);
  const events = JSON.stringify(
    await device.command("local.agent.events", { threadId, runId, limit: 200 }),
  );
  assert(!events.includes(received.path));
  assert(!events.includes(png));
  assert(!events.includes("private local original"));
  assert(!events.includes(seen.id));
  device.close();
  device = new Runtime();
  await device.parent(scope);
  assert.deepEqual(await local("forLogImage", lookup), seen);
  assert.equal((await local("get", { id: generated })).preview, "image/png");
  assert.equal((await local("read", { id: generated, offset: 0 })).data, png);
  await assert.rejects(
    local("read", { id: generated, offset: 0, expectedMemberId: "other" }),
    { code: "wrong_account" },
  );
  await assert.rejects(
    local("get", { id: generated, expectedWorkspaceId: "different" }),
    { code: "wrong_account" },
  );
  for (const [accountId, root] of [
    ["b", env.WORK_SYSTEM_LOCAL_DATA_DIR],
    ["a", join(dir, "device-b")],
  ]) {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = root;
    const other = new Runtime();
    try {
      await other.parent({ ...scope, accountId });
      await assert.rejects(
        other.command("local.agent.attachment.forLogImage", {
          ...lookup,
          expectedMemberId: accountId,
          expectedWorkspaceId: "workspace",
        }),
        { code: "not_found" },
      );
      await assert.rejects(
        other.command("local.agent.attachment.read", {
          id: generated,
          offset: 0,
        }),
        { code: "not_found" },
      );
    } finally {
      other.close();
    }
  }
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const uploads = new Map(),
    posts = [];
  let dropAck = true,
    currentWorkspace = "different";
  const sync = new PrivateSync(
    device.agents.store,
    scope.serverOrigin,
    "a",
    "fixture",
    "workspace",
  );
  t.after(() => sync.close());
  sync.post = async (name, body) => {
    if (name === "me.get")
      return { member: { id: "a" }, workspace: { id: currentWorkspace } };
    if (name === c.upload.name) {
      const part = c.upload.input.parse(body);
      assert.equal(part.expectedWorkspaceId, "workspace");
      assert.equal(part.expectedMemberId, "a");
      const prior = uploads.get(part.id) ?? Buffer.alloc(0),
        bytes = Buffer.from(part.data, "base64");
      if (part.offset === prior.length)
        uploads.set(part.id, Buffer.concat([prior, bytes]));
      else
        assert.deepEqual(
          prior.subarray(part.offset, part.offset + bytes.length),
          bytes,
        );
      if (dropAck) {
        dropAck = false;
        throw Error("lost upload acknowledgment");
      }
      const received = uploads.get(part.id).length;
      return { id: part.id, received, ready: received === part.size };
    }
    if (name === "thread.syncPrivate" || name === "agentRun.update") {
      for (const link of (body.body ?? "").matchAll(
        /attachment:\/\/([a-f0-9-]{36})/g,
      ))
        assert(uploads.has(link[1]));
      posts.push([name, body]);
    }
    if (name === "thread.syncPrivate")
      return { id: body.id, revision: body.revision };
    if (name.startsWith("aiThread."))
      return { ...body, ended: name === "aiThread.endSession" };
    return {
      runId: body.runId,
      state: body.state ?? "running",
      updateSeq: body.updateSeq ?? 0,
      lastSeq: 0,
      cursor: 0,
    };
  };
  await sync.flush();
  assert.equal(uploads.size, 0);
  currentWorkspace = "workspace";
  await sync.flush();
  assert.equal(posts.length, 0);
  for (let i = 0; i < 12; i++) await sync.flush();
  assert.equal(uploads.size, 2);
  assert.deepEqual(uploads.get(id), original);
  assert.deepEqual(uploads.get(generated), Buffer.from(png, "base64"));
  assert(
    posts.some(
      ([name, p]) => name === "agentRun.update" && p.body?.includes(generated),
    ),
  );
  const rows = posts
    .flatMap(([, p]) => p.workLog ?? [])
    .filter((e) => e.kind === "image");
  assert.deepEqual(rows, logs);
  for (const token of ["private local original", seen.id, png, received.path])
    assert(!JSON.stringify(rows).includes(token));
  sync.close();
});

// 04 13-18: the downloaded copy outlives the run and is removed when the
// session cache correction finds the attachment unreadable.
test("a server original requires authorized reads and its copy stays until access ends", async (t) => {
  const { PrivateStore } = await import("../src/private-store.ts");
  const dir = await mkdtemp(join(tmpdir(), "remote original "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const id = randomUUID(),
    runId = randomUUID(),
    body = "[note](attachment://" + id + ")",
    bytes = Buffer.from("fixture");
  const calls = [];
  const fetchOriginal = async (name, p) => {
    calls.push(name);
    assert.equal(p.id, id);
    return name === "attachment.get"
      ? { id, name: "note.txt", size: bytes.length, preview: null, ready: true }
      : { data: bytes.toString("base64") };
  };
  const inputs = await store.attachments.inputs(
    body,
    body,
    {},
    undefined,
    runId,
    fetchOriginal,
    () => true,
  );
  const path = JSON.parse(inputs[0].text.split("\n").at(-1)).path;
  assert.deepEqual(calls, ["attachment.get", "attachment.read"]);
  assert.deepEqual(await readFile(path), bytes);
  assert.throws(() => store.attachments.get(id), { code: "not_found" });
  store.attachments.releaseRun(runId);
  assert.deepEqual(await readFile(path), bytes);
  // A later turn of the same AI thread reads the same path again.
  const later = await store.attachments.inputs(
    body,
    body,
    {},
    undefined,
    randomUUID(),
    fetchOriginal,
    () => true,
  );
  assert.equal(JSON.parse(later[0].text.split("\n").at(-1)).path, path);
  const pruned = [];
  await store.attachments.pruneDownloads(async (name, p) => {
    pruned.push([name, p.id]);
    return {};
  });
  assert.deepEqual(pruned, [["attachment.get", id]]);
  assert.deepEqual(await readFile(path), bytes);
  // A server that cannot be reached keeps the copy.
  await store.attachments.pruneDownloads(async () => {
    throw new LocalError("server_unreachable", "Can't reach the server.", 502);
  });
  assert.deepEqual(await readFile(path), bytes);
  await store.attachments.pruneDownloads(async () => {
    throw new LocalError("not_found", "Not found.", 404);
  });
  await assert.rejects(readFile(path), { code: "ENOENT" });
  await assert.rejects(
    store.attachments.inputs(
      body,
      body,
      {},
      undefined,
      runId,
      async () => {
        throw Error("Access removed");
      },
      () => true,
    ),
    /Access removed/,
  );
});
