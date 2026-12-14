import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { inspectRuntime, prepare } from "@work-system/plugin-runtime";
import { eq } from "drizzle-orm";
import { catalogDevice } from "../src/modules/plugins/tool-catalog.fixture.mjs";

export async function exerciseDeviceRuntime({
  connection,
  anotherDevice,
  dir,
  origin,
  owner,
  member,
  get,
  fails,
}) {
  const root = join(dir, "device-package");
  await mkdir(root);
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "--quiet");
  // Registration and release updates must succeed without these per-member values.
  await writeFile(
    join(root, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        main: {
          command: "node",
          args: ["main.mjs"],
          env: { DEVICE_LABEL: "" },
        },
      },
    }),
  );
  await writeFile(
    join(root, "main.mjs"),
    `import {createInterface} from "node:readline";
if(!process.env.DEVICE_LABEL)process.exit(1);
for await(const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line); if(id===undefined)continue;
 let result={};
 if(method==="initialize")result={protocolVersion:"2025-11-25",serverInfo:{name:"device",version:"1"},capabilities:{tools:{},resources:{}}};
 if(method==="tools/list")result={tools:[{name:"home",inputSchema:{type:"object"},_meta:{ui:{resourceUri:"ui://device/home"},"openai/ui":{entrypoints:[{type:"global"},{type:"file",extensions:["devdoc"]}]},"work-system/ui":{entrypoints:[{type:"preview",extensions:["devdoc"]}]}}}]};
 if(method==="tools/list" && process.env.DEVICE_LABEL==="no-home")result.tools[0]._meta["openai/ui"].entrypoints.shift();
 if(method==="resources/read")result={contents:[{uri:params.uri,mimeType:"text/html;profile=mcp-app",text:"<p>Device</p>"}]};
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
}`,
  );
  const upload = async (version) => {
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({
        name: "device-fixture",
        version,
        extensions: {
          "work-system": {
            runOn: "device",
            ...(version === "1" && {
              menu: [{ title: "View", path: "/view", icon: null }],
            }),
            fileTypes: [
              { name: "Device document", kind: "file", extension: "devdoc" },
            ],
          },
        },
      }),
    );
    git("add", "-f", ".");
    const bytes = git(
      "archive",
      "--format=zip",
      git("write-tree").toString().trim(),
    );
    const id = randomUUID();
    assert.equal(
      (
        await get(owner, "attachment.upload", {
          id,
          data: bytes.toString("base64"),
          size: bytes.length,
          offset: 0,
          name: "device.zip",
        })
      ).ready,
      true,
    );
    return { source: "package", uploadId: id };
  };
  const input = await upload("1");
  assert.equal((await get(owner, "plugin.inspect", input)).runOn, "device");
  const p = await get(owner, "plugin.add", input),
    first = p.activeReleaseId;
  assert.equal(p.runOn, "device");
  assert.equal(p.globalStatus, "unverified");
  const identity = await get(member, "me.get");
  const projectId = randomUUID();
  await connection.insert(projects).values({
    id: projectId,
    workspaceId: identity.workspace.id,
    name: "Device grant",
    repository: "fixture/device",
    repositoryId: projectId,
    identifier: "DEVICE",
    visibility: "private",
    defaultBranch: "main",
  });
  await connection
    .insert(projectMembers)
    .values({ projectId, userId: identity.member.id, role: "member" });
  await connection.insert(repositoryGrants).values({
    projectId,
    memberId: identity.member.id,
    login: "device-member",
    state: "granted",
  });
  // 07 completion 3.8: before any member allows or starts the device server,
  // its declared file type already groups files for every member.
  const declared = (
    await get(member, "projects.files.customTypes", { projectId })
  ).types
    .filter((t) => t.pluginId === p.id)
    .map(({ extension, kind, releaseId }) => ({ extension, kind, releaseId }));
  assert.deepEqual(declared, [
    { extension: "devdoc", kind: "file", releaseId: first },
  ]);
  // 07 completion 3.13: a member pins the device app before any device has
  // reported whether it offers a Global screen.
  assert.deepEqual(
    (await get(member, "me.updatePreferences", { pinnedPlugins: [p.id] }))
      .pinnedPlugins,
    [p.id],
  );
  const a = catalogDevice(),
    b = catalogDevice();
  const current = (who, proof) =>
    get(who, "plugin.getDeviceRuntime", { pluginId: p.id, ...proof });
  const initial = await current(member, b);
  assert.equal(initial.globalStatus, "unverified");
  assert.deepEqual(initial.env, {});
  assert.deepEqual(initial.missingEnv, ["DEVICE_LABEL"]);
  await fails(
    member,
    "plugin.getDeviceRuntime",
    { pluginId: p.id, deviceId: b.deviceId, deviceKey: a.deviceKey },
    "forbidden",
  );
  for (const [who, value] of [
    [owner, "owner-fixture"],
    [member, "member-fixture"],
  ])
    await get(who, "plugin.setMemberSecrets", {
      pluginId: p.id,
      env: { DEVICE_LABEL: value },
    });
  const da = await current(owner, a),
    db = await current(member, b);
  assert.equal(da.env.DEVICE_LABEL, "owner-fixture");
  assert.equal(db.env.DEVICE_LABEL, "member-fixture");
  assert.equal(
    JSON.stringify(
      await get(member, "plugin.get", { pluginId: p.id }),
    ).includes("member-fixture"),
    false,
  );
  const download = (who, proof, url) =>
    fetch(new URL(url, origin), {
      headers: {
        cookie: who.cookie,
        "x-work-system-device-id": proof.deviceId,
        "x-work-system-device-key": proof.deviceKey,
      },
    });
  assert.equal((await download(owner, b, da.downloadUrl)).status, 403);
  assert.equal((await download(member, a, da.downloadUrl)).status, 403);
  assert.equal((await download(anotherDevice, a, da.downloadUrl)).status, 403);
  const browser = await owner.call(
    "plugin.getDeviceRuntime",
    { pluginId: p.id, ...a },
    { origin, "sec-fetch-site": "same-origin" },
  );
  assert.equal(browser.value.error.code, "forbidden");
  const pack = await download(owner, a, da.downloadUrl);
  assert.equal(pack.status, 200);
  assert.equal(pack.headers.get("cache-control"), "no-store");
  const { files } = await pack.json();
  const bundle = prepare(
    files.map(({ path, data }) => ({
      path,
      bytes: Buffer.from(data, "base64"),
    })),
  );
  const catalog = await inspectRuntime(bundle, {
    root: join(dir, "device-sandbox"),
    env: da.env,
  });
  const offers = async (who, proof) =>
    (await get(who, "plugin.getToolCatalog", proof)).tools.filter(
      (t) => t.pluginId === p.id,
    );
  assert.deepEqual(await offers(owner, a), []);
  const args = { pluginId: p.id, releaseId: first, ...a };
  const open = { ...args, entrypoint: "global" };
  await fails(owner, "plugin.bindDeviceView", open, "not_found");
  const error = {
    code: "invalid_plugin",
    message: "menu: A Global entrypoint is required.",
  };
  await assert.rejects(
    inspectRuntime(bundle, {
      root: join(dir, "device-sandbox"),
      env: { DEVICE_LABEL: "no-home" },
    }),
    error,
  );
  const noHomeTools = structuredClone(catalog.tools);
  noHomeTools[0]._meta["openai/ui"].entrypoints = noHomeTools[0]._meta[
    "openai/ui"
  ].entrypoints.filter((entry) => entry.type !== "global");
  const denied = await owner.call("plugin.reportDeviceCatalog", {
    ...args,
    tools: noHomeTools,
  });
  assert.equal(denied.status, 422);
  assert.deepEqual(denied.value.error, error);
  assert.equal((await current(owner, a)).globalStatus, "unverified");
  assert.equal(catalog.metadata.globalStatus, "present");
  const observed = await get(owner, "plugin.reportDeviceCatalog", {
    ...args,
    tools: catalog.tools,
  });
  assert.equal(observed.globalStatus, "present");
  assert.equal((await current(owner, a)).globalStatus, "present");
  assert.equal((await current(owner, b)).globalStatus, "unverified");
  assert.equal((await current(member, a)).globalStatus, "unverified");
  assert.equal(
    (await get(owner, "plugin.get", { pluginId: p.id })).globalStatus,
    "unverified",
  );
  assert.deepEqual(
    (await offers(owner, a)).map((t) => [t.toolName, t.runOn]),
    [["home", "device"]],
  );
  assert.deepEqual(await offers(member, a), []);
  assert.deepEqual(await offers(owner, b), []);
  await fails(member, "plugin.bindDeviceView", open, "not_found");
  await fails(owner, "plugin.bindDeviceView", { ...open, ...b }, "not_found");
  const grant = await get(owner, "plugin.bindDeviceView", open);
  assert.equal(
    (await get(owner, "plugin.viewStatus", { viewId: grant.viewId })).state,
    "active",
  );
  await fails(
    member,
    "plugin.viewStatus",
    { viewId: grant.viewId },
    "forbidden",
  );
  await fails(
    owner,
    "plugin.open",
    { pluginId: p.id, entrypoint: "global" },
    "not_found",
  );
  await fails(
    anotherDevice,
    "plugin.viewStatus",
    { viewId: grant.viewId },
    "forbidden",
  );
  const actual = { pluginId: p.id, releaseId: first, ...b };
  await get(member, "plugin.reportDeviceCatalog", {
    ...actual,
    tools: catalog.tools,
  });
  const file = {
    ...actual,
    projectId,
    filePath: "notes/a.devdoc",
    fileSource: "local",
    entrypoint: "file",
  };
  const parent = await get(member, "plugin.bindDeviceView", file);
  assert.equal(parent.hostContext.file.writable, true);
  const child = await get(member, "plugin.bindDeviceView", {
    ...file,
    entrypoint: "preview",
    filePath: "notes/b.devdoc",
    parentViewId: parent.viewId,
  });
  const sidecar = {
    viewId: child.viewId,
    uri: child.hostContext.file.resourceUri,
    operation: "read",
  };
  assert.equal(
    (await get(member, "plugin.verifyView", sidecar)).writable,
    false,
  );
  await fails(
    member,
    "plugin.verifyView",
    { ...sidecar, operation: "write" },
    "forbidden",
  );
  await connection
    .delete(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  await fails(member, "plugin.verifyView", sidecar, "not_found");
  await connection.delete(projects).where(eq(projects.id, projectId));
  const closed = await get(owner, "plugin.bindDeviceView", open);
  await get(owner, "plugin.closeView", { viewId: closed.viewId });
  await fails(
    owner,
    "plugin.viewStatus",
    { viewId: closed.viewId },
    "forbidden",
  );
  const next = await upload("2");
  const staged = await get(owner, "plugin.checkForUpdates", {
    pluginId: p.id,
    uploadId: next.uploadId,
  });
  await get(owner, "plugin.setActiveRelease", {
    pluginId: p.id,
    releaseId: staged.releaseId,
  });
  await fails(owner, "plugin.bindDeviceView", open, "not_found");
  await fails(
    owner,
    "plugin.viewStatus",
    { viewId: grant.viewId },
    "not_found",
  );
  await fails(
    owner,
    "plugin.reportDeviceCatalog",
    { ...args, tools: catalog.tools },
    "not_found",
  );
  assert.equal((await download(owner, a, da.downloadUrl)).status, 404);
  const replacement = await current(owner, a);
  assert.equal(replacement.releaseId, staged.releaseId);
  assert.deepEqual(replacement.env, da.env);
  assert.equal(replacement.globalStatus, "unverified");
  assert.deepEqual(await offers(owner, a), []);
  await get(owner, "plugin.setMemberSecrets", {
    pluginId: p.id,
    env: { DEVICE_LABEL: "no-home" },
  });
  const fileOnly = await current(owner, a);
  const updated = await (await download(owner, a, fileOnly.downloadUrl)).json();
  const checked = await inspectRuntime(
    prepare(
      updated.files.map(({ path, data }) => ({
        path,
        bytes: Buffer.from(data, "base64"),
      })),
    ),
    { root: join(dir, "device-sandbox"), env: fileOnly.env },
  );
  assert.equal(checked.metadata.globalStatus, "absent");
  assert.equal(
    (
      await get(owner, "plugin.reportDeviceCatalog", {
        ...a,
        pluginId: p.id,
        releaseId: fileOnly.releaseId,
        tools: checked.tools,
      })
    ).globalStatus,
    "absent",
  );
  assert.equal((await current(owner, a)).globalStatus, "absent");
  assert.equal((await current(member, b)).globalStatus, "unverified");
  await get(owner, "plugin.setEnabled", { pluginId: p.id, enabled: false });
  await fails(
    member,
    "plugin.getDeviceRuntime",
    { pluginId: p.id, ...b },
    "not_found",
  );
  assert.equal((await download(owner, a, replacement.downloadUrl)).status, 404);
  await get(owner, "plugin.remove", { pluginId: p.id });
}
