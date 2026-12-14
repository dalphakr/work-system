import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { git } from "../src/lifetime.ts";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwaFgAAAJkAWGkydkWAAAAAElFTkSuQmCC";
const gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const view = { viewId: "file-frame", uri: "ws-file://P/note.md" };
const image = { mimeType: "image/png", data: png, originalName: "diagram.png" };

test("PB-17 verifies input and selection, rolls back partial drops and recovers process death on both sides of document replacement", {
  timeout: 60000,
}, async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ws asset recovery ")),
  );
  const root = join(dir, "working copy"),
    file = join(root, "note.md"),
    assets = join(root, "assets");
  let sidecar;
  t.after(async () => {
    if (sidecar && sidecar.proc.exitCode === null && !sidecar.proc.signalCode) {
      sidecar.proc.kill();
      await sidecar.exit;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/assets.git",
  );
  await writeFile(file, "before");
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=a@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "fixture",
  );
  let onVerify;
  const phases = [];
  const server = createServer(async (req, res) => {
    const send = (status, value) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    if (req.headers.cookie !== "fixture=actor")
      return send(403, { error: { code: "forbidden", message: "fixture" } });
    if (req.url.endsWith("/me.get"))
      return send(200, {
        workspace: { id: "workspace" },
        member: { id: "actor" },
      });
    if (!req.url.endsWith("/plugin.verifyView"))
      return send(404, { error: { code: "not_found", message: "fixture" } });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = pluginCommands.verifyView.input.parse(
      JSON.parse(Buffer.concat(chunks)),
    );
    if (
      request.uri !== view.uri ||
      ![view.viewId, "sibling-frame"].includes(request.viewId)
    )
      return send(403, { error: { code: "forbidden", message: "fixture" } });
    if (request.asset) {
      assert.equal(request.purpose, "saveImage");
      assert.equal(request.operation, "write");
      phases.push(request.asset.phase);
      const error = await onVerify?.(request.asset);
      if (error)
        return send(error === "unavailable" ? 503 : 403, {
          error: { code: error, message: "fixture" },
        });
    }
    return send(200, {
      memberId: "actor",
      workspaceId: "workspace",
      projectId: "project",
      resourceUri: view.uri,
      fileSource: "local",
      filePath: "note.md",
      ref: null,
      writable: true,
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  // Only this fixture sidecar preloads the fault. The production binary has no crash switch.
  const hook = join(dir, "crash.mjs");
  await writeFile(
    hook,
    `import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const original=fs.rename;
fs.rename=async function(from,to) {
  if (to===process.env.FIXTURE_DOCUMENT && from.endsWith('/document')) {
    if(process.env.FIXTURE_STOP==='before')process.kill(process.pid,'SIGKILL');
    await original(from,to);
    process.kill(process.pid,'SIGKILL');
  } else return original(from,to);
};
syncBuiltinESMExports();`,
  );
  async function start(stop, interrupted = false) {
    const proc = spawn(
      process.execPath,
      [...(stop ? ["--import", hook] : []), "src/main.ts"],
      {
        env: {
          ...process.env,
          WORK_SYSTEM_LOCAL_ORIGIN: origin,
          WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "device"),
          FIXTURE_STOP: stop ?? "",
          FIXTURE_DOCUMENT: file,
        },
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
    const exit = once(proc, "exit");
    const lines = createInterface({ input: proc.stdout })[
      Symbol.asyncIterator
    ]();
    const line = async () => JSON.parse((await lines.next()).value);
    const ready = await line();
    async function parent(body, expectedError) {
      proc.stdin.write(
        JSON.stringify({ ...body, requestId: randomUUID() }) + "\n",
      );
      const r = await line();
      assert.equal(r.error?.code, expectedError);
      return r.result;
    }
    async function post(name, body) {
      const res = await fetch(ready.baseUrl + "/api/commands/" + name, {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer " + ready.token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok)
        throw Object.assign(new Error(result.error.message), result.error);
      return result;
    }
    sidecar = {
      proc,
      exit,
      post,
      plugin: (name, body) =>
        post("local.plugin." + name, { ...view, ...body }),
    };
    if (interrupted)
      await parent(
        {
          type: "removeIfUnchanged",
          key: { origin, workspaceId: "workspace", memberId: "actor" },
          expectedCounts: { agentThreads: 0, dataChanges: 0 },
        },
        "storage_busy",
      );
    await parent({
      type: "bind",
      accountId: "actor",
      workspaceId: "workspace",
      serverOrigin: origin,
      sessionCookie: "fixture=actor",
    });
    if (!stop && !(await git(root, "status", "--short")).trim()) {
      await post("local.connectFolder", {
        projectId: "project",
        repository: "fixture/assets",
        defaultBranch: "main",
        method: "existing",
        ...(await parent({ type: "folder", path: root })),
      });
    }
    return sidecar.plugin;
  }
  async function stop() {
    sidecar.proc.stdin.end();
    assert.deepEqual(await sidecar.exit, [0, null]);
  }
  let call = await start();
  const base = (await call("read")).contents[0]._meta;
  const drop = (images = [image, image]) => ({
    operationId: randomUUID(),
    kind: "drop",
    ifMatch: base.etag,
    revision: 5,
    images,
  });
  const commit = (op, paths) => ({
    ifMatch: op.ifMatch,
    revision: op.revision + 1,
    text: "before\n" + paths.map((p) => "![[" + p + "]]").join("\n"),
    assetOperationIds: [op.operationId],
  });
  const absent = async (path) =>
    assert.rejects(readdir(path), { code: "ENOENT" });
  const clean = async () => {
    assert.equal(await readFile(file, "utf8"), "before");
    assert.equal(await git(root, "status", "--porcelain"), "");
  };
  const canceled = drop();
  const prep = await call("prepareAssets", canceled);
  assert.deepEqual(prep.paths, ["assets/diagram.png", "assets/diagram 1.png"]);
  await clean();
  assert.deepEqual(await call("prepareAssets", canceled), prep);
  await assert.rejects(
    call("prepareAssets", {
      ...canceled,
      images: [
        { mimeType: "image/gif", data: gif, originalName: "diagram.gif" },
      ],
    }),
    { code: "forbidden" },
  );
  await assert.rejects(
    call("cancelAssets", {
      operationId: canceled.operationId,
      viewId: "sibling-frame",
    }),
    { code: "forbidden" },
  );
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      await call("cancelAssets", { operationId: canceled.operationId }),
      { ok: true },
    );
  await assert.rejects(call("write", commit(canceled, prep.paths)), {
    code: "conflict",
  });
  await assert.rejects(
    call("prepareAssets", drop([image, { ...image, data: "YWJj" }])),
    { code: "invalid_input" },
  );
  await assert.rejects(
    call(
      "prepareAssets",
      drop([
        { ...image, data: Buffer.alloc(20 * 1024 ** 2 + 1).toString("base64") },
      ]),
    ),
    { code: "too_large" },
  );
  const revoked = drop();
  const second = await call("prepareAssets", revoked);
  assert.deepEqual(second.paths, prep.paths);
  let checks = 0;
  onVerify = async (asset) => {
    if (asset.phase === "commit" && ++checks === 3) {
      assert.deepEqual((await readdir(assets)).sort(), [
        "diagram 1.png",
        "diagram.png",
      ]);
      assert.equal(await readFile(file, "utf8"), "before");
      return "forbidden";
    }
  };
  await assert.rejects(call("write", commit(revoked, second.paths)), {
    code: "forbidden",
  });
  onVerify = undefined;
  await absent(assets);
  await clean();
  // A server failure keeps the prepared images; the same retry reaches the
  // commit check again, and only a final refusal discards them.
  const unanswered = drop();
  const unansweredPaths = await call("prepareAssets", unanswered);
  for (const answer of ["unavailable", "forbidden"]) {
    onVerify = async (asset) => (asset.phase === "commit" ? answer : undefined);
    await assert.rejects(
      call("write", commit(unanswered, unansweredPaths.paths)),
      {
        code: answer,
      },
    );
    await clean();
  }
  onVerify = undefined;
  await assert.rejects(
    call("write", commit(unanswered, unansweredPaths.paths)),
    {
      code: "conflict",
    },
  );
  await absent(assets);
  const collision = drop();
  const collisionPaths = await call("prepareAssets", collision);
  await mkdir(assets);
  const occupied = join(root, collisionPaths.paths[1]);
  await writeFile(occupied, "independent");
  await assert.rejects(call("write", commit(collision, collisionPaths.paths)), {
    code: "conflict",
  });
  assert.deepEqual(await readdir(assets), ["diagram 1.png"]);
  assert.equal(await readFile(occupied, "utf8"), "independent");
  await rm(assets, { recursive: true });
  await clean();
  const mismatch = drop();
  const reserved = await call("prepareAssets", mismatch);
  await assert.rejects(
    call("write", {
      ...commit(mismatch, reserved.paths),
      text: "different document",
    }),
    { code: "conflict" },
  );
  await clean();
  const branch = drop();
  const branchPaths = await call("prepareAssets", branch);
  await git(root, "switch", "-c", "other");
  await assert.rejects(call("write", commit(branch, branchPaths.paths)), {
    code: "conflict",
  });
  await git(root, "switch", "main");
  await clean();
  await stop();
  let accepted, original, result;
  for (const boundary of ["before", "after"]) {
    call = await start(boundary);
    await call("read");
    original = drop();
    result = await call("prepareAssets", original);
    accepted = commit(original, result.paths);
    await assert.rejects(call("write", accepted), TypeError);
    assert.deepEqual(await sidecar.exit, [null, "SIGKILL"]);
    call = await start(undefined, true);
    assert.equal(
      (await readdir(root)).some((n) => n.startsWith(".ws-assets-")),
      false,
    );
    if (boundary === "before") {
      await clean();
      await assert.rejects(call("write", accepted), { code: "conflict" });
      await stop();
    }
  }
  assert.equal(await readFile(file, "utf8"), accepted.text);
  assert.equal((await readdir(assets)).length, 2);
  for (const path of result.paths)
    assert.equal((await readFile(join(root, path))).toString("base64"), png);
  const ack = await call("write", accepted);
  assert.equal(ack.revision, 6);
  assert.deepEqual((await call("read")).contents[0]._meta, {
    ...ack,
    editVersion: 6,
  });
  assert.deepEqual(await call("prepareAssets", original), result);
  assert.deepEqual(await call("write", accepted), ack);
  await assert.rejects(
    call("write", { ...accepted, text: accepted.text + "x" }),
    { code: "conflict" },
  );
  const jpegPath = join(dir, "fixture.jpg");
  execFileSync("/usr/bin/sips", [
    "-s",
    "format",
    "jpeg",
    join(root, result.paths[0]),
    "--out",
    jpegPath,
  ]);
  const webp = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  let current = ack,
    text = accepted.text;
  for (const [ext, mimeType, data] of [
    ["gif", "image/gif", gif],
    ["jpg", "image/jpeg", (await readFile(jpegPath)).toString("base64")],
    ["webp", "image/webp", webp],
  ]) {
    const paste = {
      kind: "paste",
      operationId: randomUUID(),
      images: [{ data, mimeType }],
      revision: current.revision,
      ifMatch: current.etag,
    };
    const pasted = await call("prepareAssets", paste);
    assert.match(
      pasted.paths[0],
      new RegExp("^assets/Pasted image \\d{14}\\." + ext + "$"),
    );
    text += "\n![](<" + pasted.paths[0] + ">)";
    current = await call("write", { ...commit(paste, pasted.paths), text });
    assert.equal(
      (await readFile(join(root, pasted.paths[0]))).toString("base64"),
      data,
    );
  }
  const group = [];
  for (let i = 0; i < 2; i++) {
    group.push(
      await call("prepareAssets", {
        ...drop([image]),
        ifMatch: current.etag,
        revision: current.revision,
      }),
    );
  }
  assert.notEqual(group[0].paths[0], group[1].paths[0]);
  const groupWrite = {
    ifMatch: current.etag,
    revision: current.revision + 1,
    text:
      text + "\n" + group.map((g) => "![](<" + g.paths[0] + ">)").join("\n"),
    assetOperationIds: group.map((g) => g.operationId),
  };
  current = await call("write", groupWrite);
  assert.deepEqual(
    await call("write", {
      ...groupWrite,
      assetOperationIds: [...groupWrite.assetOperationIds].reverse(),
    }),
    current,
  );
  // A new frame has an independent input limit. Replays and cancellations cannot extend it.
  const sibling = { viewId: "sibling-frame" };
  await call("read", sibling);
  let last;
  for (let i = 0; i < 30; i++) {
    last = { ...drop([image]), ...sibling, ifMatch: current.etag };
    await call("prepareAssets", last);
    if (i < 29)
      await call("cancelAssets", { ...sibling, operationId: last.operationId });
  }
  await call("prepareAssets", last);
  await assert.rejects(
    call("prepareAssets", { ...last, operationId: randomUUID() }),
    { code: "rate_limited" },
  );
  await sidecar.post("local.plugin.closeView", sibling);
  await assert.rejects(
    call("write", { ...commit(last, ["assets/diagram 2.png"]), ...sibling }),
    { code: "conflict" },
  );
  assert.deepEqual(new Set(phases), new Set(["prepare", "cancel", "commit"]));
  await stop();
});
