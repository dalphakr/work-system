import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { events } from "@work-system/db/schema/account";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { desc, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import {
  initializeServerPluginRuntime,
  resetServerPluginRuntime,
  stopAllPlugins,
} from "../src/modules/plugins/runtime.ts";
import { stageProjectRelease } from "../src/modules/plugins/releases.ts";
import { context } from "../src/context.ts";

function zipFiles(dir, files) {
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  for (const [relativePath, content] of Object.entries(files)) {
    const dest = join(dir, relativePath);
    execFileSync("mkdir", ["-p", dirname(dest)]);
    execFileSync("sh", ["-c", 'cat > "$1"', "sh", dest], { input: content });
  }
  execFileSync("git", ["add", "-f", "."], { cwd: dir });
  const tree = execFileSync("git", ["write-tree"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
  return execFileSync("git", ["archive", "--format=zip", tree], { cwd: dir });
}

function makePluginFiles({
  name,
  version = "1.0.0",
  toolName = "ping",
  requireSecret = false,
  envKeys = { API_TOKEN: "" },
  runOn,
}) {
  const serverScript = `import { createInterface } from "node:readline";
if (${JSON.stringify(requireSecret)} && process.env.API_TOKEN !== "expected-secret") {
  process.stderr.write("missing secret\\n");
  process.exit(1);
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: "2025-11-25", serverInfo: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)} } };
  } else if (method === "tools/list") {
    result = { tools: [{ name: ${JSON.stringify(toolName)}, inputSchema: { type: "object" }, _meta: { ui: { resourceUri: "ui://app/home.html", visibility: ["app", "model"] }, "openai/ui": { entrypoints: [{ type: "global" }] } } }] };
  } else if (method === "resources/read") {
    result = { contents: [{ uri: "ui://app/home.html", mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>ok</p>" }] };
  } else if (method === "tools/call") {
    result = { content: [], structuredContent: { secret: process.env.API_TOKEN ?? null } };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;
  const manifest = {
    name,
    version,
    description: `Fixture ${name}`,
    ...(runOn ? { extensions: { "work-system": { runOn } } } : {}),
    mcpServers: {
      main: {
        command: "node",
        args: ["server.mjs"],
        env: envKeys,
      },
    },
  };
  return {
    "plugin.json": JSON.stringify(manifest),
    "server.mjs": serverScript,
  };
}

test(
  "Spec 07 lifecycle: plugin.setRunOn, plugin.restart events/checks, stageProjectRelease env, and PA-04 tool name collisions",
  {
    timeout: 120000,
    skip: process.platform !== "darwin" && !process.env.WORK_SYSTEM_PLUGIN_IMAGE,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "ws-spec07-lifecycle-"));
    const oldDataDir = process.env.WORK_SYSTEM_DATA_DIR;
    process.env.WORK_SYSTEM_DATA_DIR = dir;
    t.after(async () => {
      await stopAllPlugins();
      resetServerPluginRuntime();
      if (oldDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
      else process.env.WORK_SYSTEM_DATA_DIR = oldDataDir;
      await rm(dir, { recursive: true, force: true });
    });

    const database = await openDatabase(dir);
    t.after(() => database.close());
    const registry = makeRegistry();
    const secret = "b".repeat(64);
    const setupCode = "SETUP777";

    function makeClient() {
      let cookie = "";
      return async (name, input = {}) => {
        const headers = new Headers();
        if (cookie) headers.set("cookie", cookie);
        const state = {
          origin: "http://127.0.0.1:3000",
          headers,
          responseHeaders: new Headers(),
          address: "127.0.0.1",
          secret,
          setupCode,
        };
        const result = await execute(database.db, registry, name, input, state);
        const setCookie = state.responseHeaders
          .getSetCookie()
          .find((value) => value.includes("session_token="));
        if (setCookie) cookie = setCookie.split(";")[0];
        return result;
      };
    }

    const owner = makeClient();
    const member = makeClient();

    await initializeServerPluginRuntime({ platform: "darwin", env: {} });
    const created = await owner("setup.createOwner", {
      workspaceName: "Spec 07 Lifecycle",
      name: "Owner",
      email: "owner@example.test",
      password: "password-1234",
    });

    const modelServer = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "stub-model" }] }));
    }).listen(0, "127.0.0.1");
    await once(modelServer, "listening");
    t.after(() => modelServer.close());
    await owner("aiModel.create", {
      provider: "compatible",
      method: "local_llm",
      scope: "workspace",
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      models: [{ modelId: "stub-model", alias: "Stub model" }],
    });

    // Invite a second (non-admin) member
    const invite = await owner("invitation.create", {
      email: "member@example.test",
      role: "member",
    });
    const inviteToken = invite.link.split("/").pop().split("?")[0];
    await member("invitation.accept", {
      token: inviteToken,
      name: "Member",
      password: "password-1234",
    });

    async function uploadZip(client, files, fileName) {
      const zipDir = await mkdtemp(join(dir, "zip-"));
      const bytes = zipFiles(zipDir, files);
      const id = randomUUID();
      for (let offset = 0; offset < bytes.length; offset += attachmentChunkBytes) {
        const chunk = bytes.subarray(offset, offset + attachmentChunkBytes);
        await client("attachment.upload", {
          id,
          offset,
          size: bytes.length,
          name: fileName,
          data: chunk.toString("base64"),
        });
      }
      return id;
    }

    // 1. Install plugin with default device runOn (omitted in manifest)
    const alphaUpload = await uploadZip(
      owner,
      makePluginFiles({ name: "a-b", toolName: "c", requireSecret: true }),
      "a-b.zip",
    );
    const alpha = await owner("plugin.add", {
      source: "package",
      uploadId: alphaUpload,
      runOn: "device",
      env: {},
    });
    assert.equal(alpha.runOn, "device");

    // Non-manager cannot call plugin.setRunOn
    await assert.rejects(
      member("plugin.setRunOn", {
        pluginId: alpha.id,
        runOn: "server",
        env: { API_TOKEN: "expected-secret" },
      }),
      (err) => err.code === "forbidden",
    );

    // Unavailable server runtime rejects plugin.setRunOn("server") with 503 plugin_unavailable
    const unavailable = await initializeServerPluginRuntime({
      platform: "linux",
      env: {},
      isExecutable: async () => false,
    });
    await assert.rejects(
      owner("plugin.setRunOn", {
        pluginId: alpha.id,
        runOn: "server",
        env: { API_TOKEN: "expected-secret" },
      }),
      (err) =>
        err.code === "plugin_unavailable" &&
        err.status === 503 &&
        err.message === unavailable.reason,
    );

    // Re-enable server runtime
    await initializeServerPluginRuntime({ platform: "darwin", env: {} });

    // Switching device -> server without env fails with setup_required
    await assert.rejects(
      owner("plugin.setRunOn", { pluginId: alpha.id, runOn: "server" }),
      (err) => err.code === "setup_required",
    );

    // Switching device -> server with wrong secret fails PA-14 operational check and leaves DB on device
    await assert.rejects(
      owner("plugin.setRunOn", {
        pluginId: alpha.id,
        runOn: "server",
        env: { API_TOKEN: "wrong" },
      }),
      (err) => err.code === "invalid_plugin" || err.code === "plugin_unavailable",
    );
    assert.equal((await owner("plugin.get", { pluginId: alpha.id })).runOn, "device");

    // Switching device -> server with valid secret succeeds & inspects tools
    const onServer = await owner("plugin.setRunOn", {
      pluginId: alpha.id,
      runOn: "server",
      env: { API_TOKEN: "expected-secret" },
    });
    assert.equal(onServer.runOn, "server");
    const detailsAfterServer = await owner("plugin.get", { pluginId: alpha.id });
    assert.equal(detailsAfterServer.tools.length, 1);
    assert.equal(detailsAfterServer.tools[0].name, "c");

    // 2. plugin.restart checks executionLocation (even though manifest had no runOn:"server") and emits plugin.changed
    const unavailableAgain = await initializeServerPluginRuntime({
      platform: "linux",
      env: {},
      isExecutable: async () => false,
    });
    await assert.rejects(
      owner("plugin.restart", { pluginId: alpha.id }),
      (err) =>
        err.code === "plugin_unavailable" &&
        err.status === 503 &&
        err.message === unavailableAgain.reason,
    );
    await initializeServerPluginRuntime({ platform: "darwin", env: {} });
    const beforeRestartEvents = await database.db
      .select({ seq: events.sequence })
      .from(events)
      .where(eq(events.workspaceId, created.workspace.id))
      .orderBy(desc(events.sequence))
      .limit(1);
    await owner("plugin.restart", { pluginId: alpha.id });
    const afterRestartEvents = await database.db
      .select({ seq: events.sequence, type: events.type, payload: events.payload })
      .from(events)
      .where(eq(events.workspaceId, created.workspace.id))
      .orderBy(desc(events.sequence))
      .limit(5);
    assert.ok(
      afterRestartEvents.some(
        (e) =>
          e.seq > (beforeRestartEvents[0]?.seq ?? 0) &&
          e.type === "plugin.changed" &&
          e.payload?.pluginId === alpha.id,
      ),
      "plugin.restart must emit plugin.changed",
    );

    // 3. Switching server -> device preserves encrypted server secrets so switching back works without re-passing env
    const backOnDevice = await owner("plugin.setRunOn", {
      pluginId: alpha.id,
      runOn: "device",
    });
    assert.equal(backOnDevice.runOn, "device");
    const backOnServer = await owner("plugin.setRunOn", {
      pluginId: alpha.id,
      runOn: "server",
    });
    assert.equal(backOnServer.runOn, "server");

    // 4. PA-04 / AG-01 tool name collision: a-b + c === a + b_c -> plugin_a_b_c
    const collidingUpload = await uploadZip(
      owner,
      makePluginFiles({ name: "a", toolName: "b_c", requireSecret: false }),
      "a.zip",
    );
    await assert.rejects(
      owner("plugin.add", {
        source: "package",
        uploadId: collidingUpload,
        runOn: "server",
        env: { API_TOKEN: "any" },
      }),
      (err) => err.code === "invalid_plugin" && err.status === 422,
    );

    // 5. stageProjectRelease passes saved server env for project-source server plugins
    const [proj] = await database.db
      .insert(projects)
      .values({
        id: randomUUID(),
        workspaceId: created.workspace.id,
        name: "Plugin Project",
        identifier: "PLG",
        repositoryId: "PLG",
        repository: "fixture/PLG",
        visibility: "public",
        defaultBranch: "main",
      })
      .returning();
    await database.db.insert(projectMembers).values({
      projectId: proj.id,
      userId: created.member.id,
      role: "owner",
    });
    const v1Files = makePluginFiles({
      name: "proj-srv",
      version: "1.0.0",
      toolName: "run",
      requireSecret: true,
    });
    const v2Files = makePluginFiles({
      name: "proj-srv",
      version: "2.0.0",
      toolName: "run",
      requireSecret: true,
    });
    // Insert project-source server plugin directly via addRelease-equivalent path
    const { addRelease } = await import("../src/modules/plugins/releases.ts");
    const ownerActor = {
      memberId: created.member.id,
      workspaceId: created.workspace.id,
      role: "owner",
    };
    const installedProj = await database.db.transaction((tx) =>
      addRelease(
        context(tx, ownerActor),
        {
          projectId: proj.id,
          path: "plugins/proj-srv",
          commitSha: "1".repeat(40),
          treeSha: "1".repeat(40),
          files: Object.entries(v1Files).map(([path, body]) => ({
            path,
            bytes: Buffer.from(body),
          })),
        },
        { API_TOKEN: "expected-secret" },
        undefined,
        "server",
      ),
    );
    assert.equal(installedProj.runOn, "server");
    const staged = await database.db.transaction((tx) =>
      stageProjectRelease(context(tx, ownerActor), installedProj.id, {
        projectId: proj.id,
        path: "plugins/proj-srv",
        commitSha: "2".repeat(40),
        treeSha: "2".repeat(40),
        files: Object.entries(v2Files).map(([path, body]) => ({
          path,
          bytes: Buffer.from(body),
        })),
      }),
    );
    assert.equal(staged.changed, true);
  },
);
