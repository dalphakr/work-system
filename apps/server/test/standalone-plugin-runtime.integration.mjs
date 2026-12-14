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
import { accountCommands } from "@work-system/protocol";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { execute, makeRegistry } from "../src/commands.ts";
import {
  initializeServerPluginRuntime,
  resetServerPluginRuntime,
} from "../src/modules/plugins/runtime.ts";

function zipFiles(dir, files) {
  execFileSync("git", ["init", "--quiet"], { cwd: dir });
  for (const [relativePath, content] of Object.entries(files)) {
    const dest = join(dir, relativePath);
    execFileSync("mkdir", ["-p", dirname(dest)]);
    execFileSync("sh", ["-c", 'cat > "$1"', "sh", dest], {
      input: content,
    });
  }
  execFileSync("git", ["add", "-f", "."], { cwd: dir });
  const tree = execFileSync("git", ["write-tree"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
  return execFileSync("git", ["archive", "--format=zip", tree], { cwd: dir });
}

function serverPluginArchive(dir, name = "server-demo", version = "1.0.0") {
  const serverScript = `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: "2025-11-25", serverInfo: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)} } };
  } else if (method === "tools/list") {
    result = { tools: [{ name: "home", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: "ui://app/home.html", visibility: ["app"] }, "openai/ui": { entrypoints: [{ type: "global" }] } } }] };
  } else if (method === "resources/read") {
    result = { contents: [{ uri: "ui://app/home.html", mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>ok</p>" }] };
  } else if (method === "tools/call") {
    result = { content: [], structuredContent: { ok: true } };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
`;
  return zipFiles(dir, {
    "plugin.json": JSON.stringify({
      name,
      version,
      description: "Server runtime test plugin",
      mcpServers: {
        demo: {
          command: "node",
          args: ["server.mjs"],
          env: { API_TOKEN: "" },
        },
      },
    }),
    "server.mjs": serverScript,
  });
}

function screenOnlyArchive(dir, name = "screen-only-demo") {
  return zipFiles(dir, {
    "plugin.json": JSON.stringify({
      name,
      version: "1.0.0",
      description: "Screen-only plugin",
      extensions: {
        "work-system": {
          screens: [{ type: "global", resource: "home.html" }],
        },
      },
    }),
    "home.html": "<!doctype html><p>Screen only</p>",
  });
}

test("server plugin runtime availability is detected once, exposed optionally, and cleanly rejects server-run plugins when unavailable", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-standalone-plugin-"));
  const oldDataDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(async () => {
    resetServerPluginRuntime();
    if (oldDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = oldDataDir;
    await rm(dir, { recursive: true, force: true });
  });

  const database = await openDatabase(dir);
  t.after(() => database.close());
  const registry = makeRegistry();
  const secret = "a".repeat(64);
  const setupCode = "SETUP123";
  let sessionCookie = "";

  async function run(name, input = {}) {
    const headers = new Headers();
    if (sessionCookie) headers.set("cookie", sessionCookie);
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
    if (setCookie) sessionCookie = setCookie.split(";")[0];
    return result;
  }

  async function uploadZip(bytes, fileName = "plugin.zip") {
    const id = randomUUID();
    for (
      let offset = 0;
      offset < bytes.length;
      offset += attachmentChunkBytes
    ) {
      const chunk = bytes.subarray(offset, offset + attachmentChunkBytes);
      await run("attachment.upload", {
        id,
        offset,
        size: bytes.length,
        name: fileName,
        data: chunk.toString("base64"),
      });
    }
    return id;
  }

  // Detect standalone Linux environment (no OCI runtime) once at startup.
  let probeCount = 0;
  const detected = await initializeServerPluginRuntime({
    platform: "linux",
    env: {},
    isExecutable: async () => {
      probeCount++;
      return false;
    },
  });
  assert.equal(detected.available, false);
  assert.ok(detected.reason.length > 0);

  // server.getInfo exposes optional serverPlugins capability before setup.
  const preSetupInfo = await run("server.getInfo", {});
  assert.deepEqual(preSetupInfo.serverPlugins, {
    available: false,
    reason: detected.reason,
  });

  // Backward compatibility: older non-strict schema strips serverPlugins, and
  // current schema accepts responses without serverPlugins.
  const oldGetInfoSchema = z.object({
    setupRequired: z.boolean(),
    setup_state: z.enum(["owner_required", "model_required", "ready"]),
    workspaceModelRequired: z.boolean(),
    setupCodeRequired: z.boolean(),
    version: z.string(),
    build: z.string().nullable().default(null),
    desktop: z.object({ version: z.string(), build: z.string() }).nullable().default(null),
    minClientVersion: z.string().default("0.1.0"),
    emailEnabled: z.boolean(),
    workspace: z.object({ id: z.string(), name: z.string() }).nullable(),
  });
  assert.equal(oldGetInfoSchema.parse(preSetupInfo).setupRequired, true);
  const { serverPlugins: _omitted, ...legacyInfo } = preSetupInfo;
  assert.equal(
    accountCommands.getInfo.output.parse(legacyInfo).serverPlugins,
    undefined,
  );

  // Initialize workspace owner and add a synthetic local model to reach ready state.
  await run("setup.createOwner", {
    workspaceName: "Standalone Test",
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
  await run("aiModel.create", {
    provider: "compatible",
    method: "local_llm",
    scope: "workspace",
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    models: [{ modelId: "stub-model", alias: "Stub model" }],
  });

  // plugin.list also exposes serverPlugins as an optional field.
  const listResult = await run("plugin.list", {});
  assert.deepEqual(listResult.serverPlugins, {
    available: false,
    reason: detected.reason,
  });
  const { serverPlugins: _omittedList, ...legacyList } = listResult;
  assert.equal(
    pluginCommands.list.output.parse(legacyList).serverPlugins,
    undefined,
  );

  const serverZipDir = join(dir, "zip-server");
  const screenZipDir = join(dir, "zip-screen");
  await mkdir(serverZipDir);
  await mkdir(screenZipDir);
  const serverBytes = serverPluginArchive(serverZipDir);
  const screenBytes = screenOnlyArchive(screenZipDir);
  const serverUploadId = await uploadZip(serverBytes, "server-demo.zip");
  const screenUploadId = await uploadZip(screenBytes, "screen-only.zip");

  // Installing a server-run plugin with an MCP server is rejected cleanly with
  // plugin_unavailable (503) and the human-readable reason (even before env check).
  await assert.rejects(
    run("plugin.add", {
      source: "package",
      uploadId: serverUploadId,
      runOn: "server",
      env: {},
    }),
    (error) => {
      assert.equal(error.code, "plugin_unavailable");
      assert.equal(error.status, 503);
      assert.equal(error.message, detected.reason);
      return true;
    },
  );

  // Installing the same plugin for device execution succeeds.
  const deviceInstalled = await run("plugin.add", {
    source: "package",
    uploadId: serverUploadId,
    runOn: "device",
    env: {},
  });
  assert.equal(deviceInstalled.runOn, "device");

  // Installing a screen-only plugin (no MCP server) succeeds.
  const screenInstalled = await run("plugin.add", {
    source: "package",
    uploadId: screenUploadId,
    env: {},
  });
  assert.equal(screenInstalled.runOn, null);

  // If a server-run plugin was already installed in a migrated database (or
  // previously available environment), starting, updating, or restarting it on
  // a standalone server is rejected cleanly without marking it crashed.
  if (process.platform === "darwin") {
    await initializeServerPluginRuntime({
      platform: "darwin",
      env: {},
    });
    const availableInfo = await run("server.getInfo", {});
    assert.deepEqual(availableInfo.serverPlugins, {
      available: true,
      reason: null,
    });

    const migratedZipDir = join(dir, "zip-migrated");
    await mkdir(migratedZipDir);
    const migratedBytes = serverPluginArchive(migratedZipDir, "migrated-demo");
    const migratedUploadId = await uploadZip(migratedBytes, "migrated-demo.zip");
    const migrated = await run("plugin.add", {
      source: "package",
      uploadId: migratedUploadId,
      runOn: "server",
      env: { API_TOKEN: "test-secret" },
    });
    assert.equal(migrated.runOn, "server");

    // Switch back to standalone Linux (no OCI runtime).
    await initializeServerPluginRuntime({
      platform: "linux",
      env: {},
      isExecutable: async () => false,
    });

    // Repeated open attempts fail cleanly with plugin_unavailable and do not
    // trip the 3-crash error state.
    for (let i = 0; i < 4; i++) {
      await assert.rejects(
        run("plugin.open", {
          pluginId: migrated.id,
          entrypoint: "global",
        }),
        (error) => {
          assert.equal(error.code, "plugin_unavailable");
          assert.equal(error.status, 503);
          assert.equal(error.message, detected.reason);
          return true;
        },
      );
    }
    const afterOpen = await run("plugin.get", { pluginId: migrated.id });
    assert.equal(afterOpen.status, "enabled");

    // Restarting an unavailable server-run plugin is rejected cleanly.
    await assert.rejects(
      run("plugin.restart", { pluginId: migrated.id }),
      (error) => {
        assert.equal(error.code, "plugin_unavailable");
        assert.equal(error.status, 503);
        assert.equal(error.message, detected.reason);
        return true;
      },
    );

    // Staging an uploaded update for an unavailable server-run plugin fails cleanly.
    const updateZipDir = join(dir, "zip-migrated-v2");
    await mkdir(updateZipDir);
    const updateBytes = serverPluginArchive(
      updateZipDir,
      "migrated-demo",
      "2.0.0",
    );
    const updateUploadId = await uploadZip(updateBytes, "migrated-demo-v2.zip");
    await assert.rejects(
      run("plugin.checkForUpdates", {
        pluginId: migrated.id,
        uploadId: updateUploadId,
      }),
      (error) => {
        assert.equal(error.code, "plugin_unavailable");
        assert.equal(error.status, 503);
        assert.equal(error.message, detected.reason);
        return true;
      },
    );
  }

  // Ensure initial detection didn't re-probe per call.
  assert.equal(probeCount, 0);
});
