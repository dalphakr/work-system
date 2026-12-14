import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("Spec 07 CF-24 & CF-25: dev/device File views pass _meta['openai/resource'] (with path only when unpinned) and file writes/deletes reject SQLite files with invalid_input", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ws-spec07-cf24-25-")),
  );
  const root = join(dir, "repo");
  const pluginDir = join(root, "plugins", "board");
  const boardDir = join(root, "tasks.board");
  const sqliteFile = join(boardDir, "board.sqlite");
  const noteFile = join(boardDir, "note.txt");
  const beforeDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtimes = [];

  t.after(async () => {
    for (const r of runtimes) r.close();
    if (beforeDataDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = beforeDataDir;
    await rm(dir, { recursive: true, force: true });
  });

  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/board.git",
  );
  await mkdir(join(pluginDir, "templates", "board"), { recursive: true });
  await mkdir(boardDir, { recursive: true });

  const sqliteHeader = Buffer.concat([
    Buffer.from("SQLite format 3\0", "ascii"),
    Buffer.alloc(84, 0),
  ]);
  await writeFile(sqliteFile, sqliteHeader);
  await writeFile(
    join(pluginDir, "templates", "board", "board.sqlite"),
    sqliteHeader,
  );
  await writeFile(noteFile, "hello");

  const serverScript = `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: "2025-11-25", serverInfo: { name: "board", version: "1.0.0" }, capabilities: { tools: {}, resources: {} } };
  } else if (method === "tools/list") {
    result = {
      tools: [
        {
          name: "open_board",
          annotations: { readOnlyHint: true },
          inputSchema: { type: "object" },
          _meta: {
            ui: { resourceUri: "ui://board/file.html", visibility: ["app"] },
            "openai/ui": { entrypoints: [{ type: "file", extensions: [".board"] }] },
          },
        },
        {
          name: "inspect_meta",
          annotations: { readOnlyHint: true },
          inputSchema: { type: "object" },
          _meta: { ui: { visibility: ["app"] } },
        },
      ],
    };
  } else if (method === "resources/read") {
    result = { contents: [{ uri: params.uri, mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>Board</p>" }] };
  } else if (method === "tools/call") {
    result = { content: [], structuredContent: { meta: params._meta ?? null } };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;

  await writeFile(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      name: "board",
      version: "1.0.0",
      description: "Board fixture",
      extensions: {
        "work-system": {
          fileTypes: [
            {
              name: "Board",
              extension: "board",
              kind: "folder",
              template: "templates/board",
              required: ["board.sqlite"],
            },
          ],
        },
      },
      mcpServers: {
        board: { command: "node", args: ["server.mjs"] },
      },
    }),
  );
  await writeFile(join(pluginDir, "server.mjs"), serverScript);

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
    "Initial",
  );
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();

  const workspaceId = "11111111-1111-4111-8111-111111111111";
  const memberId = "22222222-2222-4222-8222-222222222222";
  const projectId = "33333333-3333-4333-8333-333333333333";
  const rootUri = "ws-file://BRD/tasks.board";
  const sqliteUri = `${rootUri}/board.sqlite`;
  const noteUri = `${rootUri}/note.txt`;
  const viewIds = new Map();

  const runtime = new Runtime("http://localhost");
  runtimes.push(runtime);
  await runtime.parent({
    type: "bind",
    serverOrigin: "http://localhost",
    sessionCookie: "member=owner",
    accountId: memberId,
  });

  runtime.sync.post = async (name, input) => {
    if (name === "me.get")
      return {
        workspace: { id: workspaceId, name: "Test" },
        member: {
          id: memberId,
          name: "Owner",
          email: "owner@example.test",
          role: "owner",
        },
      };
    if (name === "projects.get")
      return {
        id: projectId,
        repository: "fixture/board",
        role: "owner",
        archived: false,
        access: "granted",
      };
    if (name === pluginCommands.bindDevView.name) {
      if (input.refOrigin?.kind === "local-head") {
        assert.equal(input.headDevice.deviceId, input.deviceId);
        assert.match(input.headDevice.deviceKey, /^[a-f0-9]{64}$/);
      }
      const viewId = crypto.randomUUID();
      viewIds.set(viewId, input);
      return {
        viewId,
        hostContext: {
          path: "/",
          theme: "light",
          displayMode: "fullscreen",
          workspace: { id: workspaceId, name: "Test" },
          member: { id: memberId, name: "Owner", email: "owner@example.test" },
          file: {
            projectId,
            path: "tasks.board",
            name: "tasks.board",
            resourceUri: input.ref ? `${rootUri}?ref=${input.ref}` : rootUri,
            folder: true,
            writable: !input.ref,
          },
        },
      };
    }
    if (name === pluginCommands.viewStatus.name) {
      return {
        state: "active",
        writable: true,
        canComment: true,
        attachment: false,
      };
    }
    if (
      name === pluginCommands.closeView.name ||
      name === pluginCommands.finishWrite.name
    ) {
      return { ok: true };
    }
    if (name === pluginCommands.verifyView.name) {
      const opened = viewIds.get(input.viewId);
      if (opened?.refOrigin?.kind === "local-head") {
        if (input.operation !== "read")
          throw new LocalError("forbidden", "Read only.", 403);
        return {
          workspaceId,
          memberId,
          projectId,
          fileSource: "local",
          ref: opened.ref,
          localHeadRepository: "fixture/board",
          writable: false,
          resourceUri: input.uri,
          filePath: decodeURIComponent(new URL(input.uri).pathname.slice(1)),
        };
      }
      return {
        workspaceId,
        memberId,
        projectId,
        fileSource: "local",
        ref: null,
        writable: true,
        resourceUri: input.uri,
        filePath: decodeURIComponent(input.uri.slice("ws-file://BRD/".length)),
        writeRoot: { uri: rootUri, kind: "folder" },
      };
    }
    throw new LocalError("not_found", `Unexpected command ${name}`, 404);
  };

  await runtime.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/board",
    defaultBranch: "main",
    method: "existing",
    ...(await runtime.projects.grant(root)),
  });

  const loaded = await runtime.command("local.plugin.loadDev", {
    projectId,
    path: "plugins/board",
  });

  // 1. CF-24: unpinned local dev File view receives _meta["openai/resource"] with uri AND path
  // Each call also names itself so the plugin can ask the host for SQLite
  // access during that call (07 CF-23).
  const resourceOf = (result) => {
    const { callId, ...resource } =
      result.structuredContent.meta["openai/resource"];
    assert.match(callId, /^[0-9a-f-]{36}$/);
    return resource;
  };
  const opened = await runtime.command("local.plugin.open", {
    pluginId: loaded.id,
    entrypoint: "file",
    projectId,
    filePath: "tasks.board",
    fileSource: "local",
  });
  assert.deepEqual(resourceOf(opened.result), {
    uri: rootUri,
    path: boardDir,
  });

  const toolResult = await runtime.command("local.plugin.callTool", {
    viewId: opened.viewId,
    name: "inspect_meta",
    arguments: {},
  });
  assert.deepEqual(resourceOf(toolResult), {
    uri: rootUri,
    path: boardDir,
  });

  // 2. CF-24: pinned ref File view receives _meta["openai/resource"] with uri and NO path
  const pinnedOpened = await runtime.command("local.plugin.open", {
    pluginId: loaded.id,
    entrypoint: "file",
    projectId,
    filePath: "tasks.board",
    fileSource: "local",
    ref: headSha,
  });
  assert.deepEqual(resourceOf(pinnedOpened.result), {
    uri: `${rootUri}?ref=${headSha}`,
  });
  const pinnedToolResult = await runtime.command("local.plugin.callTool", {
    viewId: pinnedOpened.viewId,
    name: "inspect_meta",
    arguments: {},
  });
  assert.deepEqual(resourceOf(pinnedToolResult), {
    uri: `${rootUri}?ref=${headSha}`,
  });

  // CF-21: Before comes from this clone's last commit while After sees the edit.
  const localBase = {
    pluginId: loaded.id,
    projectId,
    filePath: "tasks.board",
    fileSource: "local",
    entrypoint: "file",
    ref: headSha,
    refOrigin: { kind: "local-head" },
  };
  const before = await runtime.command("local.plugin.open", localBase);
  await writeFile(noteFile, "working copy");
  const readVersion = async (viewId, uri) =>
    (await runtime.command("local.plugin.read", { viewId, uri })).contents[0]
      .text;
  const pinnedUri = `${noteUri}?ref=${headSha}`;
  assert.equal(await readVersion(before.viewId, pinnedUri), "hello");
  assert.equal(await readVersion(opened.viewId, noteUri), "working copy");
  await assert.rejects(
    runtime.command("local.plugin.open", { ...localBase, ref: "a".repeat(40) }),
    { code: "not_found" },
  );
  await git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-m",
    "Next HEAD",
  );
  await assert.rejects(readVersion(before.viewId, pinnedUri), {
    code: "not_found",
  });
  await assert.rejects(runtime.command("local.plugin.open", localBase), {
    code: "not_found",
  });
  await writeFile(noteFile, "hello");

  // 3. CF-25: write, writeBatch, and delete against SQLite file fail with invalid_input
  const readSqlite = await runtime.command("local.plugin.read", {
    viewId: opened.viewId,
    uri: sqliteUri,
  });
  const sqliteEtag = readSqlite.contents[0]._meta.etag;
  const readNote = await runtime.command("local.plugin.read", {
    viewId: opened.viewId,
    uri: noteUri,
  });
  const noteEtag = readNote.contents[0]._meta.etag;

  await assert.rejects(
    runtime.command("local.plugin.write", {
      viewId: opened.viewId,
      uri: sqliteUri,
      blob: Buffer.from("overwrite").toString("base64"),
      ifMatch: sqliteEtag,
      editVersion: 1,
    }),
    (err) => err.code === "invalid_input",
  );

  await assert.rejects(
    runtime.command("local.plugin.delete", {
      viewId: opened.viewId,
      uri: sqliteUri,
      ifMatch: sqliteEtag,
    }),
    (err) => err.code === "invalid_input",
  );

  await assert.rejects(
    runtime.command("local.plugin.writeBatch", {
      viewId: opened.viewId,
      operations: [
        {
          type: "write",
          uri: noteUri,
          text: "changed",
          ifMatch: noteEtag,
          editVersion: 1,
        },
        {
          type: "write",
          uri: sqliteUri,
          blob: Buffer.from("overwrite").toString("base64"),
          ifMatch: sqliteEtag,
          editVersion: 1,
        },
      ],
    }),
    (err) => err.code === "invalid_input",
  );

  // Writing a brand new file with SQLite header bytes via direct write is also rejected
  await assert.rejects(
    runtime.command("local.plugin.write", {
      viewId: opened.viewId,
      uri: `${rootUri}/new.sqlite`,
      blob: sqliteHeader.toString("base64"),
      ifMatch: null,
      editVersion: 1,
    }),
    (err) => err.code === "invalid_input",
  );

  // Ensure both files remained untouched on disk
  assert.deepEqual(await readFile(sqliteFile), sqliteHeader);
  assert.equal(await readFile(noteFile, "utf8"), "hello");
});
