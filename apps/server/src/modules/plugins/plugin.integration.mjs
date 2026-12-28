import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  pluginReleases,
  plugins,
  pluginToolResults,
} from "@work-system/db/schema/plugins";
import {
  githubApps,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
  pullActivities,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { builtinExtensions } from "@work-system/plugin-runtime";
import { pluginCommands } from "@work-system/protocol/plugins";
import { fileCommands } from "@work-system/protocol/projects";
import { isCustomFilePath } from "@work-system/protocol/server-preview";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { principal } from "../account/auth.ts";
import { registerMembers } from "../account/members.ts";
import { checkLocations } from "../account/navigation.ts";
import { requests } from "../account/request.ts";
import { register as agentRunsModule } from "../agent-runs/index.ts";
import { register as conversations } from "../conversations/index.ts";
import { register as fileComments } from "../file-comments/index.ts";
import { requireProject } from "../projects/access.ts";
import { register as search } from "../search/index.ts";
import { exerciseAttachmentMedia } from "./attachment-media.fixture.mjs";
import { projectFileIndex } from "./file-index.ts";
import { exerciseFileTypeIcons } from "./file-type-icon.fixture.mjs";
import { fileUri, listCustomFiles } from "./files.ts";
import { exerciseFolderViewers } from "./folder-viewers.fixture.mjs";
import { exerciseGlobalStatus } from "./global-status.fixture.mjs";
import { readIncluded } from "./included.ts";
import { register } from "./index.ts";
import { exerciseLocalFileScope } from "./local-file-scope.fixture.mjs";
import { collectRemovedData } from "./maintenance.ts";
import { issueMediaUrl, mediaResponse } from "./media.ts";
import { appVisible, entrypoints, resourceCsp } from "./package.ts";
import { exercisePackageUpload } from "./package-upload.fixture.mjs";
import { provisionExistingWorkspaces } from "./provision.ts";
import {
  declaredSource,
  listActiveFileTypes,
  listProjectPluginSources,
  validateBundle,
} from "./releases.ts";
import { exerciseRemote } from "./remote.fixture.mjs";
import { runToolFixture } from "./run-tool.fixture.mjs";
import { stopAllPlugins } from "./runtime.ts";
import { catalogDevice, exerciseCatalog } from "./tool-catalog.fixture.mjs";
import { bindPluginWidgetResults, checkRunAnswer } from "./widget-results.ts";

test("tool visibility and resource metadata prefer MCP Apps fields", () => {
  const visibility = (meta) =>
    appVisible({ name: "action", inputSchema: {}, _meta: meta });
  assert.equal(visibility({}), true);
  assert.equal(visibility({ "openai/widgetAccessible": false }), false);
  assert.equal(
    visibility({
      ui: { visibility: ["model"] },
      "openai/widgetAccessible": true,
    }),
    false,
  );
  assert.equal(
    visibility({
      ui: { visibility: ["app"] },
      "openai/widgetAccessible": false,
    }),
    true,
  );
  assert.deepEqual(
    resourceCsp({
      ui: { csp: {} },
      "openai/widgetCSP": { connect_domains: ["https://old.example.test"] },
    }).connectDomains,
    [],
  );
  const rows = entrypoints([
    {
      name: "open",
      inputSchema: {},
      _meta: {
        ui: { resourceUri: "ui://new" },
        "openai/outputTemplate": "ui://old",
        "openai/ui": { entrypoints: [{ type: "global" }] },
      },
    },
  ]);
  assert.equal(rows[0].resourceUri, "ui://new");
});
function source(projectId, version = "1", required = ["profile.json"]) {
  const script = `import fs from "node:fs";
import {createInterface} from "node:readline";
const tools=[{name:"open",inputSchema:{type:"object"},_meta:{ui:{resourceUri:"ui://crm/main",visibility:["app"]},"openai/ui":{entrypoints:[{type:"global"},{type:"thread"},{type:"file",extensions:[".company"]}]}}},{name:"check",inputSchema:{type:"object"},_meta:{ui:{visibility:["app"]}}},{name:"agent",annotations:{destructiveHint:true,openWorldHint:null},inputSchema:{type:"object"},_meta:{ui:{visibility:["model"],resourceUri:"ui://crm/main"}}}];
tools.push({name:"changed",inputSchema:{type:"object",properties:{value:{type:"${version === "1" ? "string" : "number"}"}}}});
if ("${version}" === "1") tools.push({name:"removed",inputSchema:{type:"object"}});
const data=process.env.WORK_SYSTEM_PLUGIN_DATA_DIR;
for await(const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line);if(id===undefined)continue;let result;
 if(method==="initialize")result={protocolVersion:"2025-11-25",serverInfo:{name:"CRM",version:"${version}"},capabilities:{tools:{},resources:{}}};
 else if(method==="tools/list")result={tools};
 else if(method==="resources/read")result={contents:[{uri:params.uri,mimeType:"text/html;profile=mcp-app",text:"<p>CRM ${version}</p>",_meta:{ui:{csp:{resourceDomains:["https://assets.example.test"]}}}}]};
 else if(method==="tools/call"){
 let deniedRead=false,deniedWrite=false;
 if(params.arguments.sentinel){
 try{fs.readFileSync(params.arguments.sentinel);}catch{deniedRead=true;}
 try{fs.writeFileSync("./change","x");}catch{deniedWrite=true;}
 fs.writeFileSync(data+"/saved","persisted");
 }
 result={content:[],structuredContent:{caller:params._meta["work-system/caller"],version:"${version}",deniedRead,deniedWrite,data:fs.existsSync(data+"/saved"),hostEnv:process.env.DATABASE_URL??null,secretPresent:process.env.CRM_TOKEN==="fixture-only"}};
 }
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
}`;
  const entries = {
    "plugin.json": JSON.stringify({
      name: "crm",
      version,
      description: "Controlled fixture",
      extensions: {
        "com.openai": { interface: { displayName: "CRM" } },
        "work-system": {
          fileTypes: [
            {
              name: "Company",
              extension: "company",
              kind: "folder",
              template: "templates/company",
              required,
            },
          ],
        },
      },
    }),
    "mcp.json": JSON.stringify({
      mcpServers: {
        crm: { command: "node", args: ["server.mjs"], env: { CRM_TOKEN: "" } },
      },
    }),
    "server.mjs": script,
    "templates/company/profile.json": "{}",
    "templates/company/notes.md": "",
    "templates/company/nested/icon.bin": Buffer.from([0, 255, 128]),
    "templates/company-copy/private.txt": "not part of the template",
    "skills/crm/SKILL.md": "# CRM",
  };
  return {
    projectId,
    path: "plugins/crm",
    treeSha: version.repeat(40),
    commitSha: version.repeat(40),
    files: Object.entries(entries).map(([path, body]) => ({
      path,
      bytes: Buffer.from(body),
    })),
  };
}
test("immutable releases, real sandbox and caller-scoped MCP bridge", {
  timeout: 120000,
  skip: process.platform !== "darwin" && !process.env.WORK_SYSTEM_PLUGIN_IMAGE,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws plugins "));
  const env = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const connection = await openDatabase(dir),
    db = connection.db,
    reg = new Registry();
  t.after(async () => {
    await stopAllPlugins();
    await connection.close();
    await rm(dir, { recursive: true, force: true });
    if (env === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = env;
  });
  // The release probe starts with no owner and still must validate the candidate.
  await assert.rejects(
    provisionExistingWorkspaces(db, join(dir, "absent catalog")),
    { code: "invalid_plugin" },
  );
  const [ws] = await db
    .insert(workspaces)
    .values({ name: "Plugin test" })
    .returning();
  const actor = (role) => ({
    memberId: randomUUID(),
    workspaceId: ws.id,
    role,
  });
  const owner = actor("owner"),
    member = actor("member"),
    guest = actor("member"),
    admin = actor("admin");
  for (const a of [owner, member, guest, admin]) {
    await db.insert(user).values({
      id: a.memberId,
      name: a.role,
      email: `${a.memberId}@example.test`,
    });
    await db
      .insert(members)
      .values({ id: a.memberId, workspaceId: ws.id, role: a.role });
  }
  const project = async (identifier, visibility) => {
    const [p] = await db
      .insert(projects)
      .values({
        id: randomUUID(),
        workspaceId: ws.id,
        name: `Project ${identifier}`,
        identifier,
        repositoryId: identifier,
        repository: `fixture/${identifier}`,
        visibility,
        defaultBranch: "main",
      })
      .returning();
    await db
      .insert(projectMembers)
      .values({ projectId: p.id, userId: owner.memberId, role: "owner" });
    return p;
  };
  const pub = await project("PRA", "public"),
    priv = await project("PRB", "private");
  let revision = source(pub.id);
  let defaultContent = '{"status":"Lead"}';
  conversations(reg);
  registerMembers(reg);
  agentRunsModule(reg);
  search(reg);
  fileComments(reg);
  let previewPaths = [];
  reg.register(fileCommands.listTree, async ({ projectId }, ctx) => {
    await requireProject(ctx, projectId);
    return {
      revision: "1".repeat(40),
      paths:
        projectId === pub.id
          ? [
              "거래처/한빛.company/profile.json",
              "거래처/한빛.company/notes.md",
              "거래처/Incomplete.company/notes.md",
              "images/test.mp4",
              "images/test.png",
              ...previewPaths,
            ]
          : ["계정/비밀.company/profile.json", ...previewPaths],
    };
  });
  reg.register(fileCommands.read, async ({ projectId, path }, ctx) => {
    await requireProject(ctx, projectId);
    return {
      revision: "1".repeat(40),
      path,
      encoding: "utf8",
      content: defaultContent,
    };
  });
  const includedDir = join(dir, "bundled");
  let afterHistory;
  register(reg, {
    includedDirectory: includedDir,
    fileIndex: async (ctx, projectId, ref) => {
      await requireProject(ctx, projectId);
      if (ref) return projectFileIndex(ctx, projectId, ref);
      const tree = (
        await reg.commands
          .get(fileCommands.listTree.name)
          .run({ projectId }, ctx)
      ).paths;
      const paths = [...tree, "docs/guide.md", "docs/plain.company"];
      return {
        paths,
        async modifiedAt(path) {
          if (afterHistory) await afterHistory(projectId);
          if (path === "docs/guide.md") return "2026-11-28T02:00:00.000Z";
          return "2026-11-28T01:00:00.000Z";
        },
      };
    },
    candidates: async (ctx, p) => {
      await requireProject(ctx, p);
      return ["plugins/crm"];
    },
    read: async (ctx, input) => {
      await requireProject(ctx, input.projectId);
      return revision;
    },
  });
  const call = (a, name, input) =>
    db.transaction((tx) => reg.commands.get(name).run(input, context(tx, a)));
  await exerciseRemote(t, call, member, guest, db, reg);
  await exercisePackageUpload({ dir, call, member, guest, source });
  // These cases exercise the server runtime, so the installer chooses it (P-152).
  const add = {
    projectId: pub.id,
    path: "plugins/crm",
    env: { CRM_TOKEN: "fixture-only" },
    runOn: "server",
  };
  await assert.rejects(
    call(guest, "plugin.inspect", { projectId: priv.id, path: "plugins/crm" }),
    (e) => e.code === "not_found",
  );
  assert.deepEqual(
    (await call(owner, "plugin.listCandidates", { projectId: pub.id })).paths,
    ["plugins/crm"],
  );
  for (const kind of ["file", "both", "preview"]) {
    const variant = source(pub.id);
    const server = variant.files.find((f) => f.path === "server.mjs");
    const script = Buffer.from(server.bytes).toString();
    const file = '{type:"file",extensions:[".company"]}',
      preview = '{type:"preview",extensions:[".company"]}';
    const metadata =
      kind === "file"
        ? script
        : script
            .replace(file, kind === "both" ? file : '{type:"global-unused"}')
            .replace(
              '"openai/ui":{entrypoints:',
              `"work-system/ui":{entrypoints:[${preview}]},"openai/ui":{entrypoints:`,
            );
    server.bytes = Buffer.from(metadata);
    if (kind === "preview")
      await assert.rejects(
        validateBundle(declaredSource(variant)),
        (e) => e.code === "invalid_plugin" && e.message.includes(".company"),
      );
    else {
      const { inspected } = await validateBundle(declaredSource(variant));
      assert.equal(
        inspected.metadata.entrypoints.some((e) => e.type === "preview"),
        kind === "both",
      );
    }
  }
  const legacy = source(pub.id);
  const manifest = legacy.files.find((f) => f.path === "plugin.json");
  const config = legacy.files.find((f) => f.path === "mcp.json");
  const worker = legacy.files.find((f) => f.path === "server.mjs");
  manifest.path = ".codex-plugin/plugin.json";
  manifest.bytes = Buffer.from(
    JSON.stringify({
      ...JSON.parse(Buffer.from(manifest.bytes)),
      mcpServers: "./config/mcp.json",
    }),
  );
  config.path = "config/mcp.json";
  worker.bytes = Buffer.from(
    Buffer.from(worker.bytes)
      .toString()
      .replace(
        'ui:{resourceUri:"ui://crm/main",visibility:["app"]}',
        '"openai/outputTemplate":"ui://crm/main","openai/widgetAccessible":true',
      )
      .replace("text/html;profile=mcp-app", "text/html+skybridge")
      .replace(
        'ui:{csp:{resourceDomains:["https://assets.example.test"]}}',
        '"openai/widgetCSP":{resource_domains:["https://assets.example.test"]}',
      ),
  );
  const { inspected: legacyCatalog } = await validateBundle(
    declaredSource(legacy),
  );
  assert.equal(
    legacyCatalog.metadata.entrypoints[0].resourceUri,
    "ui://crm/main",
  );
  assert.deepEqual(legacyCatalog.metadata.csp.resourceDomains, [
    "https://assets.example.test",
  ]);
  // Inspect works even when the declared server cannot start. Add checks that server.
  const originalRevision = revision;
  revision = source(pub.id);
  revision.files.find((f) => f.path === "server.mjs").bytes =
    Buffer.from("process.exit(9)");
  const preview = await call(owner, "plugin.inspect", {
    projectId: pub.id,
    path: "plugins/crm",
  });
  assert.deepEqual(preview.envKeys, ["CRM_TOKEN"]);
  // Plugin server code runs on devices unless the installer chooses the server.
  assert.equal(preview.runOn, "device");
  assert.equal(preview.entrypoints.length, 0);
  await assert.rejects(
    call(member, "plugin.add", add),
    (e) => e.code === "plugin_unavailable",
  );
  assert.deepEqual((await call(member, "plugin.list", {})).plugins, []);
  await exerciseGlobalStatus({
    call,
    owner,
    member,
    source,
    projectId: pub.id,
    use: (next) => {
      revision = next;
    },
  });
  revision = originalRevision;
  function folderSource(name, required, version = "1", alsoFile = false) {
    revision = source(pub.id, version, required);
    const manifest = revision.files.find((f) => f.path === "plugin.json");
    const pkg = JSON.parse(Buffer.from(manifest.bytes));
    pkg.name = name;
    if (alsoFile)
      pkg.extensions["work-system"].fileTypes.push({
        name: "Company file",
        extension: "company",
        kind: "file",
      });
    manifest.bytes = Buffer.from(JSON.stringify(pkg));
    revision.files.push({
      path: "templates/company/terms.txt",
      bytes: Buffer.from("fixture"),
    });
    const server = revision.files.find((f) => f.path === "server.mjs");
    server.bytes = Buffer.from(
      Buffer.from(server.bytes)
        .toString()
        .replace(
          '"openai/ui":{entrypoints:',
          '"work-system/ui":{entrypoints:[{type:"preview",extensions:[".company"]}]},"openai/ui":{entrypoints:',
        )
        .replace("<p>CRM ", `<p>${name} `),
    );
  }
  await exerciseFolderViewers({
    db,
    call,
    owner,
    admin,
    member,
    guest,
    publicId: pub.id,
    privateId: priv.id,
    paths: previewPaths,
    folderSource,
    async installSource(name, required, alsoFile = false) {
      folderSource(name, required, "1", alsoFile);
      return call(owner, "plugin.add", { ...add, path: `plugins/${name}` });
    },
  });
  revision = originalRevision;
  const p = await call(member, "plugin.add", add);
  assert.equal(p.entrypoints.length, 3);
  await assert.rejects(
    call(member, "plugin.inspect", { projectId: pub.id, path: add.path }),
    (e) => e.code === "name_taken",
  );
  assert.deepEqual(
    (await call(guest, "plugin.list", {})).plugins.map((p) => p.name),
    ["crm"],
  );
  assert.ok(
    !JSON.stringify(
      await call(guest, "plugin.get", { pluginId: p.id }),
    ).includes("fixture-only"),
  );
  assert.ok(
    !(await db.select().from(plugins))[0].encryptedEnv.includes("fixture-only"),
  );
  await assert.rejects(
    call(member, "plugin.add", add),
    (e) => e.code === "name_taken",
  );
  const old = await call(member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "global",
    path: "/pipeline",
  });
  assert.equal(old.resource.text, "<p>CRM 1</p>");
  assert.deepEqual(old.csp.resourceDomains, ["https://assets.example.test"]);
  // 07 PB-08: requestModal opens a template the plugin's tools declare.
  const modal = await call(member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "global",
    path: "/pipeline",
    modal: { params: { id: 7 } },
  });
  assert.equal(modal.resource.text, "<p>CRM 1</p>");
  assert.equal(modal.input.id, 7);
  await assert.rejects(
    call(member, "plugin.open", {
      pluginId: p.id,
      entrypoint: "global",
      modal: { template: "ui://undeclared/view" },
    }),
    (e) => e.code === "not_found",
  );
  const sentinel = join(dir, "host-only");
  await writeFile(sentinel, "controlled private file");
  const result = await call(member, "plugin.callTool", {
    viewId: old.viewId,
    name: "check",
    arguments: {
      sentinel,
      _meta: { "work-system/caller": { id: owner.memberId } },
    },
  });
  assert.deepEqual(
    [
      result.structuredContent.deniedRead,
      result.structuredContent.deniedWrite,
      result.structuredContent.data,
      result.structuredContent.secretPresent,
      result.structuredContent.hostEnv,
    ],
    [true, true, true, true, null],
  );
  assert.equal(result.structuredContent.caller.id, member.memberId);
  await assert.rejects(
    call(guest, "plugin.callTool", { viewId: old.viewId, name: "check" }),
    (e) => e.code === "forbidden",
  );
  await assert.rejects(
    call(member, "plugin.callTool", { viewId: old.viewId, name: "agent" }),
    (e) => e.code === "forbidden",
  );
  await assert.rejects(
    call(guest, "plugin.setEnabled", { pluginId: p.id, enabled: false }),
    (e) => e.code === "forbidden",
  );
  const host = (a, v, name, input) =>
    call(a, "plugin.hostCommand", { viewId: v.viewId, name, input });
  await assert.rejects(
    host(member, old, "thread.create", { body: "no write" }),
    (e) => e.code === "forbidden",
  );
  const pin = (actor, ids) =>
    call(actor, "me.updatePreferences", { pinnedPlugins: ids });
  await pin(member, [p.id]);
  assert.deepEqual(
    (await call(member, "me.get", {})).preferences.pinnedPlugins,
    [p.id],
  );
  assert.deepEqual(
    (await call(guest, "me.get", {})).preferences.pinnedPlugins,
    [],
  );
  await assert.rejects(
    pin(guest, [randomUUID()]),
    (e) => e.code === "not_found",
  );
  const list = await host(member, old, "customFile.list", {
    extension: "company",
  });
  const bothKinds = [
    { extension: "company", kind: "file", required: [] },
    { extension: "company", kind: "folder", required: ["profile.json"] },
  ];
  const catalog = (kind) =>
    db.transaction((tx) =>
      listCustomFiles(
        context(tx, member),
        { extension: "company", kind },
        async () => ({
          paths: [
            "one.company",
            "two.company/profile.json",
            "incomplete.company/readme.txt",
          ],
          modifiedAt: async () => "2026-11-28T01:00:00.000Z",
        }),
        bothKinds,
      ),
    );
  assert.deepEqual(
    (await catalog("file")).items.map((i) => i.path),
    ["one.company"],
  );
  assert.deepEqual(
    (await catalog()).items.map((i) => i.path),
    ["two.company"],
  );
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].projectIdentifier, "PRA");
  assert.ok(list.items[0].resourceUri.includes("%"));
  // CF-26: without a local folder the server never returns a custom file's
  // item list or inner bytes.
  for (const uri of [
    list.items[0].resourceUri,
    `${list.items[0].resourceUri}/profile.json`,
  ])
    await assert.rejects(
      call(member, "plugin.readResource", { viewId: old.viewId, uri }),
      (e) => e.code === "local_folder_required" && e.status === 409,
    );
  await assert.rejects(
    call(member, "plugin.readResource", {
      viewId: old.viewId,
      uri: "ws-file://PRB/secret",
    }),
    (e) => e.code === "not_found",
  );
  await assert.rejects(
    call(member, "plugin.readResource", {
      viewId: old.viewId,
      uri: "ws-file://PRA/one/%2e%2e/private",
    }),
    (e) => e.code === "not_found",
  );
  const ch = await call(member, "channel.create", { name: "Activity" });
  const publicPost = await call(member, "thread.create", {
    channelId: ch.id,
    body: "public fixture",
  });
  const hidden = await call(member, "thread.create", {
    parentThreadId: publicPost.id,
    body: "private fixture",
    visibility: "private",
  });
  await assert.rejects(
    host(member, old, "thread.get", { threadId: hidden.id }),
    (e) => e.code === "not_found",
  );
  const visible = await host(member, old, "thread.get", {
    threadId: publicPost.id,
  });
  assert.equal(visible.thread.replyCount, 0);
  const searched = await host(member, old, "search.threads", {
    query: "private fixture",
  });
  assert.equal(searched.count, 0);
  const bound = await call(member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "thread",
    threadId: hidden.id,
  });
  assert.equal(
    (await host(member, bound, "thread.get", { threadId: hidden.id })).thread
      .body,
    "private fixture",
  );
  const resolve = (actor, view, targets) =>
    call(actor, "plugin.resolveLinks", { viewId: view.viewId, targets });
  const sharedId = randomUUID(),
    aiRoot = randomUUID(),
    original = randomUUID(),
    reuse = randomUUID(),
    sibling = randomUUID();
  const sharedUri = `[Original](attachment://${sharedId})`;
  await call(member, "attachment.upload", {
    id: sharedId,
    name: "evidence.pdf",
    size: 3,
    offset: 0,
    data: "YWJj",
  });
  await assert.rejects(
    call(member, "plugin.resolveAttachment", { attachmentId: sharedId }),
    (e) => e.code === "not_found",
  );
  // 07 PB-08: a file sent with window.openai.uploadFile stays unposted and
  // only its uploader reads it.
  const uploaded = { viewId: old.viewId, uri: `attachment://${sharedId}` };
  assert.equal(
    (await call(member, "plugin.readResource", uploaded)).contents[0].blob,
    "YWJj",
  );
  const ownerView = await call(owner, "plugin.open", {
    pluginId: p.id,
    entrypoint: "global",
  });
  await assert.rejects(
    call(owner, "plugin.readResource", {
      ...uploaded,
      viewId: ownerView.viewId,
    }),
    (e) => e.code === "not_found",
  );
  const attachmentChannel = await call(member, "channel.create", {
    name: "Widget reference scope",
  });
  const sync = (id, kind, body, parentThreadId) =>
    call(member, "thread.syncPrivate", {
      id,
      kind,
      body,
      parentThreadId,
      channelId: attachmentChannel.id,
      revision: 1,
    });
  await sync(aiRoot, "thread", "Session");
  await sync(original, "prompt", sharedUri, aiRoot);
  await sync(reuse, "answer", sharedUri, aiRoot);
  await sync(sibling, "prompt", "Unrelated prompt", aiRoot);
  const openAt = (actor, threadId) =>
    call(actor, "plugin.open", {
      pluginId: p.id,
      entrypoint: "thread",
      threadId,
    });
  const scoped = await openAt(member, reuse),
    outside = await openAt(member, sibling);
  const reference = [{ kind: "attachment", id: sharedId }];
  assert.equal(
    (await resolve(member, scoped, reference)).items[0].name,
    "evidence.pdf",
  );
  assert.deepEqual((await resolve(member, outside, reference)).items, [
    { found: false },
  ]);
  await call(member, "thread.publish", { threadId: aiRoot });
  await assert.rejects(
    call(guest, "plugin.resolveAttachment", { attachmentId: sharedId }),
    (e) => e.code === "not_found",
  );
  await call(member, "thread.publish", { threadId: reuse });
  const sharedView = await openAt(guest, reuse);
  assert.equal(
    (await resolve(guest, sharedView, reference)).items[0].name,
    "evidence.pdf",
  );
  await call(member, "thread.update", {
    threadId: reuse,
    body: "Reference removed",
  });
  assert.deepEqual((await resolve(guest, sharedView, reference)).items, [
    { found: false },
  ]);
  await assert.rejects(
    call(guest, "plugin.resolveAttachment", { attachmentId: sharedId }),
    (e) => e.code === "not_found",
  );
  const hiddenLink = { kind: "thread", id: hidden.id };
  const batch = [
    hiddenLink,
    { kind: "thread", id: randomUUID() },
    { kind: "thread", id: publicPost.id },
    { kind: "member", id: member.memberId },
    { kind: "app", id: "crm" },
    hiddenLink,
  ];
  const resolved = (await resolve(member, old, batch)).items;
  assert.deepEqual(resolved.slice(0, 2), [
    { found: false, conversation: true },
    { found: false, conversation: true },
  ]);
  assert.deepEqual(resolved[5], resolved[0]);
  assert.deepEqual(
    resolved.slice(2, 5).map((r) => r.name),
    ["public fixture", "member", "CRM"],
  );
  assert.deepEqual((await resolve(member, bound, [hiddenLink])).items, [
    {
      found: true,
      kind: "thread",
      name: "private fixture",
      icon: "message-square",
    },
  ]);
  await assert.rejects(
    resolve(guest, bound, [hiddenLink]),
    (e) => e.code === "forbidden",
  );
  const catalogDeviceA = catalogDevice();
  const olderTools = await call(
    member,
    "plugin.getToolCatalog",
    catalogDeviceA,
  );
  revision = source(pub.id, "2");
  const staged = await call(member, "plugin.checkForUpdates", {
    pluginId: p.id,
  });
  assert.ok(staged.changed);
  await call(member, "plugin.setActiveRelease", {
    pluginId: p.id,
    releaseId: staged.releaseId,
  });
  // The new release omits runOn, and the installation keeps its chosen location.
  assert.equal(
    (await call(member, "plugin.get", { pluginId: p.id })).runOn,
    "server",
  );
  const activeResult = await call(member, "plugin.callTool", {
    viewId: old.viewId,
    name: "check",
  });
  assert.equal(activeResult.structuredContent.version, "2");
  for (const name of ["changed", "removed"])
    await assert.rejects(
      call(member, "plugin.callTool", { viewId: old.viewId, name }),
      (e) => e.code === "release_changed",
    );
  const fresh = await call(member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "file",
    projectId: pub.id,
    filePath: list.items[0].path,
  });
  await db
    .insert(projectMembers)
    .values({ projectId: pub.id, userId: member.memberId, role: "member" });
  const pendingView = await call(member, "plugin.open", {
    entrypoint: "file",
    pluginId: p.id,
    projectId: pub.id,
    filePath: list.items[0].path,
    fileSource: "local",
  });
  assert.equal(pendingView.hostContext.file.writable, false);
  const template = (actor, input = {}) =>
    call(actor, "plugin.getTemplate", {
      projectId: pub.id,
      kind: "folder",
      extension: "company",
      ...input,
    });
  await assert.rejects(
    template(member),
    (e) => e.code === "repository_access_pending",
  );
  await db.insert(repositoryGrants).values({
    projectId: pub.id,
    memberId: member.memberId,
    login: "fixture-member",
    state: "granted",
  });
  const expectedTemplate = {
    pluginId: p.id,
    releaseId: staged.releaseId,
    files: [
      { path: "nested/icon.bin", data: "AP+A" },
      { path: "notes.md", data: "" },
      { path: "profile.json", data: "e30=" },
    ],
  };
  assert.deepEqual(await template(member), expectedTemplate);
  assert.deepEqual(
    await template(member, { pluginId: p.id, releaseId: staged.releaseId }),
    expectedTemplate,
  );
  await assert.rejects(template(guest), (e) => e.code === "forbidden");
  await assert.rejects(
    template(guest, { projectId: priv.id }),
    (e) => e.code === "not_found",
  );
  await assert.rejects(
    template(member, { releaseId: p.activeReleaseId }),
    (e) => e.code === "revision_changed",
  );
  await assert.rejects(
    template(member, { pluginId: randomUUID() }),
    (e) => e.code === "not_found",
  );
  await assert.rejects(
    template(member, { template: "../skills" }),
    (e) => e.code === "invalid_input",
  );
  assert.equal(
    reg.commands.get("plugin.getTemplate").definition.agentReadable,
    undefined,
  );
  // A private PR and the default branch contain different versions of the same file.
  const ref = "a".repeat(40),
    other = "b".repeat(40);
  const mergeRef = "d".repeat(40);
  let defaultTip = "c".repeat(40);
  const projectOrigin = { kind: "project" };
  const pullOrigin = { kind: "pull", pullId: hidden.id };
  const filePath = list.items[0].path;
  await db.insert(projectIssues).values({
    threadId: publicPost.id,
    projectId: pub.id,
    number: 1,
    title: "Fixture issue",
    assigneeId: member.memberId,
  });
  await db.insert(projectPulls).values({
    threadId: hidden.id,
    issueId: publicPost.id,
    projectId: pub.id,
    number: 1,
    authorId: member.memberId,
    nodeId: "pull-1",
    title: "Private fixture PR",
    url: "https://example.test/pr/1",
    state: "open",
    headSha: ref,
    headBranch: "feature",
    baseBranch: "main",
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
  });
  await db.insert(pullActivities).values({
    id: randomUUID(),
    pullId: hidden.id,
    kind: "opened",
    headSha: ref,
  });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId: ws.id,
    appId: "1",
    clientId: "test",
    clientSecret: "fixture",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    organization: "fixture",
    installationId: "1",
    callback: "https://example.test/callback",
  });
  const treeSha = "1".repeat(40),
    customersSha = "2".repeat(40),
    folderSha = "3".repeat(40);
  const content = "PR version";
  const blobSha = createHash("sha1")
    .update(`blob ${Buffer.byteLength(content)}\0${content}`)
    .digest("hex");
  const gitFile = (path) => ({
    path,
    type: "blob",
    mode: "100644",
    sha: blobSha,
    size: Buffer.byteLength(content),
  });
  const gitDir = (path, sha) => ({ path, type: "tree", mode: "040000", sha });
  const trees = new Map([
    [treeSha, [gitDir("거래처", customersSha)]],
    [customersSha, [gitDir("한빛.company", folderSha)]],
    [folderSha, [gitFile("profile.json")]],
  ]);
  const mergedRoot = "4".repeat(40),
    mergedFolder = "5".repeat(40),
    mergedCustomers = "6".repeat(40),
    mergedDocs = "7".repeat(40);
  const picture =
    '<picture><source srcset="first.png 1x, second.png 2x"><img src="first.png"></picture>';
  const quotedPicture = '<picture><img src="second.png"></picture>';
  const mergedContent =
    "Document at the merge commit: [[Ledger]] [[X]] [[Latest]] [[missing.md]] [[거래처/한빛.company]] ![[Embed only]] ![[X#page=3]]" +
    "\n\n" +
    picture +
    "\n\n```html\n" +
    quotedPicture +
    "\n```";
  const mergedBlob = createHash("sha1")
    .update(`blob ${Buffer.byteLength(mergedContent)}\0${mergedContent}`)
    .digest("hex");
  const mergedFile = (path) => ({
    ...gitFile(path),
    sha: mergedBlob,
    size: Buffer.byteLength(mergedContent),
  });
  trees.set(mergedRoot, [
    gitDir("거래처", mergedCustomers),
    gitDir("docs", mergedDocs),
  ]);
  trees.set(mergedCustomers, [gitDir("한빛.company", mergedFolder)]);
  trees.set(mergedFolder, [mergedFile("profile.json")]);
  // Documents outside the custom root stay readable without a local folder.
  trees.set(mergedDocs, [mergedFile("guide.md")]);
  const wikiBlobs = new Map();
  function wikiFile(path, alias) {
    const source = "---\naliases: [" + alias + "]\n---\n";
    const bytes = Buffer.from(source);
    const sha = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    wikiBlobs.set(sha, bytes);
    return { ...gitFile(path), sha, size: bytes.length };
  }
  const pictureBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const pictureBlob = createHash("sha1")
    .update(`blob ${pictureBytes.length}\0`)
    .update(pictureBytes)
    .digest("hex");
  wikiBlobs.set(pictureBlob, pictureBytes);
  for (const path of ["first.png", "second.png"])
    trees
      .get(mergedDocs)
      .push({ ...gitFile(path), sha: pictureBlob, size: pictureBytes.length });
  const defaultRoot = "8".repeat(40),
    defaultDocs = "9".repeat(40);
  trees
    .get(mergedDocs)
    .push(wikiFile("target.md", "Ledger, X"), mergedFile("X.pdf"));
  const unrelated = wikiFile("long-unrelated.md", "Unused");
  trees.get(mergedDocs).push(unrelated);
  trees.get(mergedRoot).push(mergedFile("Ledger.md"), mergedFile("X.md"));
  let unrelatedUnavailable = false;
  trees.set(defaultRoot, [
    gitDir("거래처", mergedCustomers),
    gitDir("docs", defaultDocs),
  ]);
  trees.set(defaultDocs, [
    mergedFile("guide.md"),
    wikiFile("target.md", "Latest"),
  ]);
  const flatten = (sha, prefix = "") =>
    trees
      .get(sha)
      .flatMap((item) =>
        item.type === "tree"
          ? flatten(item.sha, `${prefix}${item.path}/`)
          : [{ ...item, path: `${prefix}${item.path}` }],
      );
  const remote = t.mock.method(globalThis, "fetch", async (address) => {
    const url = new URL(address);
    assert.equal(url.hostname, "api.github.com");
    if (url.pathname === "/app/installations/1/access_tokens")
      return Response.json({ token: "fixture" });
    if (url.pathname === "/repos/fixture/PRA/commits") {
      assert.ok(
        [ref, mergeRef, defaultTip].includes(url.searchParams.get("sha")),
      );
      assert.equal(url.searchParams.get("path"), filePath);
      assert.equal(url.searchParams.get("per_page"), "1");
      return Response.json([
        { commit: { committer: { date: "2026-11-27T22:30:00-05:00" } } },
      ]);
    }
    if (url.pathname.startsWith("/repos/fixture/PRA/compare/")) {
      const isAncestor = url.pathname.endsWith(`/${mergeRef}...${defaultTip}`);
      return Response.json({
        status: isAncestor ? "ahead" : "diverged",
        merge_base_commit: { sha: isAncestor ? mergeRef : "0".repeat(40) },
      });
    }
    const prefix = "/repos/fixture/PRA/git/";
    assert.ok(url.pathname.startsWith(prefix));
    const path = url.pathname.slice(prefix.length);
    if (path === "ref/heads/main")
      return Response.json({ object: { sha: defaultTip } });
    if (path === `commits/${defaultTip}` || path === `commits/${mergeRef}`)
      return Response.json({
        sha: path.slice(8),
        tree: {
          sha: path === `commits/${mergeRef}` ? mergedRoot : defaultRoot,
        },
      });
    if (path === `trees/${mergedRoot}` && url.search === "?recursive=1")
      return Response.json({
        truncated: false,
        sha: mergedRoot,
        tree: flatten(mergedRoot),
      });
    if (path === `trees/${defaultRoot}` && url.search === "?recursive=1")
      return Response.json({
        truncated: false,
        sha: defaultRoot,
        tree: flatten(defaultRoot),
      });
    if (path.startsWith("blobs/") && wikiBlobs.has(path.slice(6))) {
      if (unrelatedUnavailable && path === `blobs/${unrelated.sha}`)
        return Response.json({}, { status: 503 });
      const bytes = wikiBlobs.get(path.slice(6));
      return Response.json({
        sha: path.slice(6),
        encoding: "base64",
        size: bytes.length,
        content: bytes.toString("base64"),
      });
    }
    if (path === `blobs/${mergedBlob}`)
      return Response.json({
        encoding: "base64",
        size: Buffer.byteLength(mergedContent),
        sha: mergedBlob,
        content: Buffer.from(mergedContent).toString("base64"),
      });
    if (path === `commits/${ref}`)
      return Response.json({ sha: ref, tree: { sha: treeSha } });
    if (path === `trees/${treeSha}` && url.search === "?recursive=1")
      return Response.json({
        truncated: false,
        sha: treeSha,
        tree: [gitFile(`${filePath}/profile.json`), gitFile("elsewhere.txt")],
      });
    if (path.startsWith("trees/") && trees.has(path.slice(6)))
      return Response.json({
        truncated: false,
        sha: path.slice(6),
        tree: trees.get(path.slice(6)),
      });
    if (path === `blobs/${blobSha}`)
      return Response.json({
        encoding: "base64",
        size: Buffer.byteLength(content),
        sha: blobSha,
        content: Buffer.from(content).toString("base64"),
      });
    throw Error(`Unexpected fixture path: ${path}`);
  });
  const openPR = {
    pluginId: p.id,
    entrypoint: "file",
    filePath,
    projectId: pub.id,
    ref,
    fileSource: "remote",
  };
  assert.ok(
    await db.transaction((tx) => requireProject(context(tx, guest), pub.id)),
  );
  const notFound = (e) => e.code === "not_found";
  const denied = (e) => e.code === "forbidden";
  // CF-26: custom files are read only from a linked local folder.
  const folderRequired = (e) => e.code === "local_folder_required";
  await assert.rejects(call(guest, "plugin.open", openPR), notFound);
  await assert.rejects(
    call(member, "plugin.open", { ...openPR, ref: other }),
    notFound,
  );
  await assert.rejects(
    call(member, "plugin.open", { ...openPR, projectId: priv.id }),
    notFound,
  );
  await assert.rejects(
    call(member, "plugin.open", { ...openPR, filePath: "missing.company" }),
    notFound,
  );
  const pr = await call(member, "plugin.open", openPR);
  assert.equal(pr.hostContext.file.writable, false);
  assert.equal(pr.hostContext.file.ref, ref);
  const rootUri = list.items[0].resourceUri;
  assert.equal(pr.hostContext.file.resourceUri, `${rootUri}?ref=${ref}`);
  assert.deepEqual(pr.hostContext.file.refOrigin, pullOrigin);
  await assert.rejects(
    call(guest, "plugin.open", { ...openPR, refOrigin: pullOrigin }),
    notFound,
  );
  await assert.rejects(
    call(guest, "plugin.open", { ...openPR, refOrigin: projectOrigin }),
    notFound,
  );
  await assert.rejects(
    call(member, "plugin.open", {
      ...openPR,
      ref: other,
      refOrigin: projectOrigin,
    }),
    notFound,
  );
  // This SHA belongs to both the project history and a private PR.
  await db.insert(pullActivities).values({
    id: randomUUID(),
    pullId: hidden.id,
    kind: "commit",
    headSha: mergeRef,
  });
  const checkedCalls = remote.mock.callCount();
  await assert.rejects(
    call(guest, "plugin.open", {
      ...openPR,
      ref: mergeRef,
      refOrigin: pullOrigin,
    }),
    notFound,
  );
  assert.equal(remote.mock.callCount(), checkedCalls);
  const branchView = await call(member, "plugin.open", {
    ...openPR,
    refOrigin: projectOrigin,
  });
  assert.deepEqual(branchView.hostContext.file.refOrigin, pullOrigin);

  const mergedInput = {
    ...openPR,
    ref: mergeRef,
    refOrigin: projectOrigin,
    fileSource: "remote",
  };
  const merged = await call(guest, "plugin.open", mergedInput);
  assert.deepEqual(merged.hostContext.file.refOrigin, projectOrigin);
  assert.equal(merged.hostContext.file.writable, false);
  const mergedList = await host(guest, merged, "customFile.list", {
    extension: "company",
    kind: "folder",
  });
  const location = mergedList.items[0].location;
  assert.deepEqual(location, {
    type: "file",
    projectId: pub.id,
    path: filePath,
    source: "remote",
    ref: mergeRef,
    refOrigin: projectOrigin,
  });
  defaultTip = "e".repeat(40);
  const restored = await call(guest, "plugin.open", {
    pluginId: p.id,
    entrypoint: "file",
    projectId: location.projectId,
    filePath: location.path,
    fileSource: location.source,
    ref: location.ref,
    refOrigin: location.refOrigin,
  });
  const docPath = "docs/guide.md";
  const readMerged = () =>
    host(guest, restored, "file.read", {
      projectId: pub.id,
      path: `${filePath}/profile.json`,
    });
  await assert.rejects(readMerged(), folderRequired);
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, pub.id));
  await assert.rejects(readMerged(), notFound);
  await assert.rejects(call(guest, "plugin.open", mergedInput), notFound);
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, pub.id));
  const beforeMetadata = remote.mock.callCount();
  const prList = await host(member, pr, "customFile.list", {
    extension: "company",
    kind: "folder",
  });
  assert.equal(prList.items[0].modifiedAt, "2026-11-28T03:30:00.000Z");
  assert.deepEqual(prList.items[0].location, {
    type: "file",
    projectId: pub.id,
    path: filePath,
    source: "remote",
    ref,
    refOrigin: pullOrigin,
  });
  const prLinks = await resolve(member, pr, [
    { kind: "file", id: `${rootUri}/profile.json?ref=${ref}` },
    { kind: "file", id: `${rootUri}/profile.json?ref=${other}` },
    { kind: "file", id: `ws-file://PRA/elsewhere.txt?ref=${ref}` },
  ]);
  assert.deepEqual(
    prLinks.items.map((i) => i.found),
    [true, false, false],
  );
  await db.transaction(async (tx) => {
    const head = await projectFileIndex(context(tx, member), pub.id);
    assert.ok(head.paths.includes(`${filePath}/profile.json`));
    assert.equal(await head.modifiedAt(filePath), "2026-11-28T03:30:00.000Z");
  });
  assert.ok(
    !remote.mock.calls
      .slice(beforeMetadata)
      .some((c) => String(c.arguments[0]).includes("/blobs/")),
  );
  const readPr = (uri) =>
    call(member, "plugin.readResource", { viewId: pr.viewId, uri });
  defaultContent = "default branch after update";
  await db
    .update(projectPulls)
    .set({ headSha: other })
    .where(eq(projectPulls.threadId, hidden.id));
  for (const origin of [undefined, pullOrigin, projectOrigin]) {
    const historic = await call(member, "plugin.open", {
      ...openPR,
      refOrigin: origin,
    });
    assert.deepEqual(historic.hostContext.file.refOrigin, pullOrigin);
    await assert.rejects(
      call(guest, "plugin.open", { ...openPR, refOrigin: origin }),
      notFound,
    );
  }
  const beforeCustomReads = remote.mock.callCount();
  const items = [{ uri: `${rootUri}/profile.json?ref=${ref}` }];
  for (const uri of [
    pr.hostContext.file.resourceUri,
    items[0].uri,
    `${rootUri}/profile.json`,
  ])
    await assert.rejects(readPr(uri), folderRequired);
  for (const uri of [
    `${rootUri}?ref=${other}`,
    `ws-file://PRA/elsewhere.txt?ref=${ref}`,
    `ws-file://PRB/${filePath}?ref=${ref}`,
    `${rootUri}/%2e%2e/elsewhere.txt?ref=${ref}`,
  ]) {
    await assert.rejects(readPr(uri), notFound);
  }
  await assert.rejects(
    call(member, "plugin.readResource", {
      viewId: fresh.viewId,
      uri: items[0].uri,
    }),
    notFound,
  );
  await assert.rejects(
    host(member, pr, "file.read", {
      projectId: pub.id,
      path: `${filePath}/profile.json`,
    }),
    folderRequired,
  );
  assert.ok(
    !remote.mock.calls
      .slice(beforeCustomReads)
      .some((c) => String(c.arguments[0]).includes("/blobs/")),
  );
  assert.deepEqual(
    (await host(member, pr, "projects.files.listTree", { projectId: pub.id }))
      .paths,
    [`${filePath}/profile.json`],
  );
  await assert.rejects(
    host(member, pr, "projects.files.read", {
      projectId: pub.id,
      path: "elsewhere.txt",
    }),
    notFound,
  );
  for (const name of [
    "openai/resources/write",
    "work-system/resources/delete",
    "work-system/resources/writeBatch",
  ])
    await assert.rejects(host(member, pr, name, {}), denied);
  await assert.rejects(
    call(member, "plugin.callTool", { viewId: pr.viewId, name: "check" }),
    denied,
  );
  await assert.rejects(
    call(member, "plugin.comments.create", {
      viewId: pr.viewId,
      body: "readonly",
    }),
    denied,
  );
  await assert.rejects(
    call(guest, "plugin.readResource", {
      viewId: pr.viewId,
      uri: items[0].uri,
    }),
    denied,
  );
  await assert.rejects(
    call(member, "plugin.readResource", {
      viewId: fresh.viewId,
      uri: `${rootUri}/profile.json`,
    }),
    folderRequired,
  );
  await db
    .update(projectPulls)
    .set({ headSha: ref })
    .where(eq(projectPulls.threadId, hidden.id));
  for (const id of ["PR-device", "session-a", "session-b"])
    await db.insert(session).values({
      id,
      userId: member.memberId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86400000),
    });
  // CF-21: only the device can bind its own HEAD, and this source never reads GitHub.
  const localCommit = {
    ...openPR,
    fileSource: "local",
    ref: "7".repeat(40),
    refOrigin: { kind: "local-head" },
  };
  const onDevice = (actor, method, body, headers = new Headers()) =>
    requests.run({ sessionId: "PR-device", headers }, () =>
      call(actor, method, body),
    );
  const localGitCalls = remote.mock.callCount();
  await assert.rejects(onDevice(member, "plugin.open", localCommit), denied);
  await assert.rejects(
    onDevice(
      member,
      "plugin.open",
      { ...localCommit, headDevice: catalogDeviceA },
      new Headers({ origin: "http://localhost" }),
    ),
    denied,
  );
  await assert.rejects(
    onDevice(member, "plugin.open", {
      ...localCommit,
      headDevice: catalogDeviceA,
      fileSource: "remote",
    }),
    denied,
  );
  const localBefore = await onDevice(member, "plugin.open", {
    ...localCommit,
    headDevice: catalogDeviceA,
  });
  assert.deepEqual(
    localBefore.hostContext.file.refOrigin,
    localCommit.refOrigin,
  );
  assert.equal(localBefore.hostContext.file.writable, false);
  const verifyBefore = (operation = "read", actor = member) =>
    onDevice(actor, "plugin.verifyView", {
      viewId: localBefore.viewId,
      operation,
      uri: `${rootUri}/profile.json?ref=${localCommit.ref}`,
    });
  const localRead = await verifyBefore();
  assert.equal(localRead.ref, localCommit.ref);
  assert.equal(localRead.localHeadRepository, pub.repository);
  assert.equal(localRead.writable, false);
  await assert.rejects(verifyBefore("write"), denied);
  await assert.rejects(verifyBefore("read", guest), denied);
  await assert.rejects(
    onDevice(member, "plugin.hostCommand", {
      viewId: localBefore.viewId,
      name: "file.listTree",
      input: { projectId: pub.id },
    }),
    notFound,
  );
  const grantFilter = and(
    eq(repositoryGrants.memberId, member.memberId),
    eq(repositoryGrants.projectId, pub.id),
  );
  await db.update(repositoryGrants).set({ state: "revoke" }).where(grantFilter);
  await assert.rejects(verifyBefore(), denied);
  await db
    .update(repositoryGrants)
    .set({ state: "granted" })
    .where(grantFilter);
  await onDevice(member, "plugin.closeView", { viewId: localBefore.viewId });
  await assert.rejects(verifyBefore(), denied);
  assert.equal(remote.mock.callCount(), localGitCalls);
  const mergedDoc = await requests.run({ sessionId: "PR-device" }, () =>
    call(member, "plugin.bindDevView", {
      ...mergedInput,
      deviceId: "alpha",
      releaseId: "local",
      filePath: docPath,
    }),
  );
  assert.deepEqual(mergedDoc.hostContext.file.refOrigin, projectOrigin);
  await assert.rejects(
    requests.run({ sessionId: "PR-device" }, () =>
      call(member, "plugin.localFileScope", {
        viewId: mergedDoc.viewId,
        extension: "md",
        projectIds: [pub.id],
      }),
    ),
    denied,
  );
  assert.equal(
    (
      await requests.run({ sessionId: "PR-device" }, () =>
        call(member, "plugin.readResource", {
          viewId: mergedDoc.viewId,
          uri: mergedDoc.hostContext.file.resourceUri,
        }),
      )
    ).contents[0].text,
    mergedContent,
  );
  // A pinned document may resolve another declared file at that commit, but
  // cannot read its bytes until a separate, read-only child is authorized.
  trees.get(mergedDocs).push(mergedFile("details.md"));
  const pinnedView = (name, input) =>
    requests.run({ sessionId: "PR-device" }, () => call(member, name, input));
  const pinnedArgs = {
    ...mergedInput,
    pluginId: "pinned-notes",
    releaseId: "device-release",
    deviceId: "alpha",
    entrypoint: "preview",
    filePath: docPath,
    fileTypes: [{ extension: "md", name: "Notes", kind: "file" }],
  };
  const pinnedParent = await pinnedView("plugin.bindDevView", pinnedArgs);
  const siblingPath = "docs/details.md",
    siblingUri = fileUri(pub.identifier, siblingPath, mergeRef);
  const documentLink = (markdown) =>
    pinnedView("plugin.resolveDocumentLink", {
      viewId: pinnedParent.viewId,
      markdown,
    });
  const priorRevision = revision;
  revision = staticSource({
    name: "wiki-pdf",
    version: "1",
    extensions: {
      "work-system": {
        fileTypes: [
          { name: "PDF", kind: "file", extension: "pdf" },
          { name: "PNG", kind: "file", extension: "png" },
        ],
        screens: ["file", "preview"].map((type) => ({
          type,
          extensions: ["pdf", "png"],
          resource: "views/file.html",
        })),
      },
    },
  });
  const previewAsset = "A".repeat(1024 * 1024);
  revision.files.find((file) => file.path === "views/file.html").bytes =
    Buffer.from(
      `<article>Preview</article><script type="application/octet-stream" data-work-system-defer="viewer">${previewAsset}</script>`,
    );
  const previewViewer = await call(owner, "plugin.add", {
    projectId: pub.id,
    path: "plugins/wiki-pdf",
  });
  revision = priorRevision;
  unrelatedUnavailable = true;
  const beforeResolution = remote.mock.callCount();
  const embedMarkup = "![[X#page=3]]";
  const [link, embed] = await Promise.allSettled([
    documentLink("[[Ledger]]"),
    pinnedView("plugin.resolveRemoteFileEmbed", {
      viewId: pinnedParent.viewId,
      markdown: embedMarkup,
    }),
  ]);
  assert.deepEqual(
    [link, embed].map((r) =>
      r.status === "rejected" ? r.reason.code : r.status,
    ),
    ["fulfilled", "fulfilled"],
  );
  assert.deepEqual(link.value, {
    found: true,
    filePath: "docs/target.md",
    name: "target.md",
    kind: "file",
    uri: fileUri(pub.identifier, "docs/target.md", mergeRef),
  });
  assert.equal(embed.value.filePath, "docs/X.pdf");
  assert.equal(embed.value.page, 3);
  assert.equal(
    embed.value.resourceUri,
    fileUri(pub.identifier, "docs/X.pdf", mergeRef),
  );
  assert.equal(embed.value.remoteFileEmbed.markdown, embedMarkup);
  assert.equal(embed.value.viewer.pluginId, previewViewer.id);
  assert.equal(
    embed.value.remoteFileEmbed.releaseId,
    previewViewer.activeReleaseId,
  );
  const pdfChild = await pinnedView("plugin.open", {
    entrypoint: "preview",
    fileSource: "remote",
    pluginId: embed.value.viewer.pluginId,
    projectId: pub.id,
    filePath: embed.value.filePath,
    page: embed.value.page,
    ref: mergeRef,
    refOrigin: projectOrigin,
    parentViewId: pinnedParent.viewId,
    remoteFileEmbed: embed.value.remoteFileEmbed,
  });
  assert.equal(pdfChild.hostContext.file.resourceUri, embed.value.resourceUri);
  assert.deepEqual(pdfChild.hostContext.file.refOrigin, projectOrigin);
  assert.equal(pdfChild.input.file.page, 3);
  assert.deepEqual(pdfChild.resource.deferred, ["viewer"]);
  assert.ok(pdfChild.resource.text.length < 256);
  const inline = (name) =>
    pinnedView("plugin.readResource", {
      viewId: pdfChild.viewId,
      uri: `ws-inline-data://${name}`,
    });
  assert.equal((await inline("viewer")).contents[0].text, previewAsset);
  await assert.rejects(inline("other"), { code: "not_found" });
  await assert.rejects(inline("../plugin.json"), { code: "not_found" });
  assert.equal(pdfChild.hostContext.file.writable, false);
  assert.equal(
    (await pinnedView("plugin.viewStatus", { viewId: pdfChild.viewId })).state,
    "active",
  );
  assert.ok(
    !remote.mock.calls
      .slice(beforeResolution)
      .some((c) => String(c.arguments[0]).endsWith("/blobs/" + unrelated.sha)),
  );
  const resolvePicture = (markdown) =>
    pinnedView("plugin.resolveRemoteFileEmbed", {
      viewId: pinnedParent.viewId,
      markdown,
    });
  // Candidate 0 is the fallback img; 1 and 2 are the source srcset entries.
  const pictureMarkup = `picture:2\n${picture}`;
  const image = await resolvePicture(pictureMarkup);
  assert.equal(image.filePath, "docs/second.png");
  assert.equal(
    image.resourceUri,
    fileUri(pub.identifier, image.filePath, mergeRef),
  );
  assert.equal(image.remoteFileEmbed.revision, mergedBlob);
  assert.equal(
    (await resolvePicture(`picture:1\n${picture}`)).filePath,
    "docs/first.png",
  );
  for (const markdown of [
    `picture:3\n${picture}`,
    `picture:0\n${quotedPicture}`,
    pictureMarkup.replace("second.png", "first.png"),
  ])
    await assert.rejects(resolvePicture(markdown), notFound);
  await assert.rejects(documentLink(pictureMarkup), notFound);
  const openImage = {
    entrypoint: "preview",
    fileSource: "remote",
    pluginId: image.viewer.pluginId,
    projectId: pub.id,
    filePath: image.filePath,
    ref: mergeRef,
    refOrigin: projectOrigin,
    parentViewId: pinnedParent.viewId,
    remoteFileEmbed: image.remoteFileEmbed,
  };
  await assert.rejects(
    pinnedView("plugin.open", { ...openImage, filePath: "docs/first.png" }),
    notFound,
  );
  await assert.rejects(
    pinnedView("plugin.open", {
      ...openImage,
      remoteFileEmbed: {
        ...image.remoteFileEmbed,
        revision: ref,
      },
    }),
    notFound,
  );
  const imageChild = await pinnedView("plugin.open", openImage);
  assert.deepEqual(imageChild.hostContext.file.refOrigin, projectOrigin);
  assert.equal(imageChild.hostContext.file.writable, false);
  const imageBytes = await pinnedView("plugin.readResource", {
    viewId: imageChild.viewId,
    uri: image.resourceUri,
  });
  assert.equal(imageBytes.contents[0].blob, pictureBytes.toString("base64"));
  const imageTicket = (viewId, uri = image.resourceUri) =>
    requests.run({ sessionId: "PR-device", origin: "http://localhost" }, () =>
      call(member, "plugin.mediaUrl", { viewId, uri }),
    );
  assert.match(
    (await imageTicket(imageChild.viewId)).url,
    /\/api\/plugin-media\//,
  );
  await assert.rejects(imageTicket(pinnedParent.viewId), notFound);
  await assert.rejects(
    imageTicket(
      imageChild.viewId,
      fileUri(pub.identifier, "docs/first.png", mergeRef),
    ),
    notFound,
  );
  unrelatedUnavailable = false;

  assert.deepEqual(await documentLink("[[거래처/한빛.company]]"), {
    found: true,
    filePath,
    kind: "folder",
    name: "한빛.company",
    uri: fileUri(pub.identifier, filePath, mergeRef),
  });
  for (const markdown of ["[[Latest]]", "[[missing.md]]"])
    assert.deepEqual(await documentLink(markdown), { found: false });
  for (const markdown of [
    "[[Embed only]]",
    "![[Embed only]]",
    "[[undeclared]]",
  ])
    await assert.rejects(documentLink(markdown), notFound);
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, pub.id));
  const removed = await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, pub.id),
        eq(projectMembers.userId, member.memberId),
      ),
    )
    .returning();
  try {
    await assert.rejects(resolvePicture(pictureMarkup), notFound);
    await assert.rejects(imageTicket(imageChild.viewId), notFound);
    await assert.rejects(documentLink("[[Ledger]]"), notFound);
  } finally {
    await db.insert(projectMembers).values(removed);
    await db
      .update(projects)
      .set({ visibility: "public" })
      .where(eq(projects.id, pub.id));
  }
  const pinResolve = async (uri) =>
    (
      await pinnedView("plugin.resolveLinks", {
        viewId: pinnedParent.viewId,
        targets: [{ kind: "file", id: uri }],
      })
    ).items[0];
  assert.equal((await pinResolve(siblingUri)).name, "details.md");
  assert.deepEqual(
    await pinResolve(fileUri(pub.identifier, siblingPath, "f".repeat(40))),
    { found: false },
  );
  await assert.rejects(
    pinnedView("plugin.readResource", {
      viewId: pinnedParent.viewId,
      uri: siblingUri,
    }),
    notFound,
  );
  const childArgs = {
    ...pinnedArgs,
    filePath: siblingPath,
    parentViewId: pinnedParent.viewId,
  };
  const pinnedChild = await pinnedView("plugin.bindDevView", childArgs);
  // The nested Markdown file has the same declaration, but its outer scope
  // only grants Markdown references and cannot authorize this PNG.
  await assert.rejects(
    pinnedView("plugin.resolveRemoteFileEmbed", {
      viewId: pinnedChild.viewId,
      markdown: pictureMarkup,
    }),
    notFound,
  );
  await call(owner, "plugin.remove", { pluginId: previewViewer.id });
  const aliasBlob = trees
    .get(mergedDocs)
    .find((e) => e.path === "target.md").sha;
  const aliasReads = () =>
    remote.mock.calls.filter((c) =>
      String(c.arguments[0]).endsWith("/blobs/" + aliasBlob),
    ).length;
  const readsBefore = aliasReads();
  for (let i = 0; i < 2; i++) {
    const result = await pinnedView("plugin.resolveDocumentLink", {
      viewId: pinnedChild.viewId,
      markdown: "[[X]]",
    });
    assert.equal(result.filePath, "docs/target.md");
    assert.equal(
      result.uri,
      fileUri(pub.identifier, "docs/target.md", mergeRef),
    );
  }
  assert.equal(
    aliasReads(),
    readsBefore,
    "reopening a known alias fetched its blob again",
  );
  for (const markdown of ["[[거래처/한빛.company]]", "[[missing.md]]"]) {
    assert.deepEqual(
      await pinnedView("plugin.resolveDocumentLink", {
        viewId: pinnedChild.viewId,
        markdown,
      }),
      { found: false },
    );
  }
  assert.deepEqual(pinnedChild.hostContext.file.refOrigin, projectOrigin);
  assert.equal(pinnedChild.hostContext.file.resourceUri, siblingUri);
  assert.equal(
    (
      await pinnedView("plugin.readResource", {
        viewId: pinnedChild.viewId,
        uri: siblingUri,
      })
    ).contents[0].text,
    mergedContent,
  );
  await assert.rejects(
    pinnedView("plugin.bindDevView", {
      ...childArgs,
      ref: undefined,
      refOrigin: undefined,
    }),
    notFound,
  );
  // 06 FS-03: a desktop view of a pinned commit stays local and the device
  // reads that commit from its own Git. The server only grants the view.
  const localPinned = await pinnedView("plugin.open", {
    ...openPR,
    fileSource: "local",
  });
  assert.equal(localPinned.hostContext.file.writable, false);
  assert.equal(localPinned.hostContext.file.ref, ref);
  assert.equal(
    localPinned.hostContext.file.resourceUri,
    `${rootUri}?ref=${ref}`,
  );
  const localGrant = (uri, operation, viewId = localPinned.viewId) =>
    pinnedView("plugin.verifyView", { viewId, uri, operation });
  for (const operation of ["read", "media"]) {
    const grant = await localGrant(items[0].uri, operation);
    assert.equal(grant.ref, ref);
    assert.equal(grant.fileSource, "local");
    assert.equal(grant.writable, false);
    assert.equal(grant.filePath, `${filePath}/profile.json`);
  }
  for (const operation of ["write", "delete"])
    await assert.rejects(localGrant(items[0].uri, operation), denied);
  await assert.rejects(
    localGrant(`${rootUri}/profile.json?ref=${other}`, "read"),
    notFound,
  );
  for (const name of ["plugin.readResource", "plugin.mediaUrl"])
    await assert.rejects(
      pinnedView(name, { viewId: localPinned.viewId, uri: items[0].uri }),
      denied,
    );
  const localArgs = { ...pinnedArgs, entrypoint: "file", fileSource: "local" };
  const localParent = await pinnedView("plugin.bindDevView", localArgs);
  assert.equal(localParent.hostContext.file.writable, false);
  const localChildArgs = {
    ...localArgs,
    entrypoint: "preview",
    filePath: siblingPath,
    parentViewId: localParent.viewId,
  };
  const localChild = await pinnedView("plugin.bindDevView", localChildArgs);
  assert.equal(localChild.hostContext.file.resourceUri, siblingUri);
  assert.equal(localChild.hostContext.file.ref, mergeRef);
  const childGrant = await localGrant(siblingUri, "read", localChild.viewId);
  assert.equal(childGrant.ref, mergeRef);
  assert.equal(childGrant.writable, false);
  // A child inherits both the commit and the local source of its parent.
  for (const changed of [
    { ref: undefined, refOrigin: undefined },
    { fileSource: "remote" },
  ])
    await assert.rejects(
      pinnedView("plugin.bindDevView", { ...localChildArgs, ...changed }),
      notFound,
    );
  trees.get(mergedDocs).pop();
  const runTool = await runToolFixture({
    db,
    registry: reg,
    call,
    member,
    guest,
    pluginId: p.id,
    toolName: "agent",
    sessionId: "session-a",
  });
  assert.equal(runTool.p.requiresApproval, true);
  // The catalog passes the plugin's annotations to devices that ask, and the
  // approval card learns the tool is destructive (04 9-16, 15-2). A malformed
  // hint is dropped without losing the others.
  assert.deepEqual(runTool.annotated.annotations, { destructiveHint: true });
  assert.equal(runTool.p.effect.destructive, true);
  assert.equal(runTool.first.structuredContent.caller.id, member.memberId);
  // The plugin sees the Agent's post name kept on the run's answer (04 1-6).
  assert.equal(
    runTool.first.structuredContent.caller.agent,
    "Codex Tool fixture",
  );
  await runTool.close();
  const deniedCatalog = await exerciseCatalog({
    db,
    call,
    member,
    guest,
    p,
    old: olderTools,
    device: catalogDeviceA,
    root: hidden.id,
    channelId: hidden.channelId,
  });
  const exposed = [
    { pluginId: p.id, releaseId: staged.releaseId, toolName: "agent" },
    { pluginId: p.id, releaseId: staged.releaseId, toolName: "changed" },
  ];
  const widgetRun = {
    id: randomUUID(),
    threadId: hidden.id,
    answerId: randomUUID(),
    tools: exposed,
  };
  const delegate = (run) =>
    requests.run({ sessionId: "session-a" }, () =>
      call(member, "auth.delegate", { agentId: "fixture-harness", run }),
    );
  const token = await delegate(widgetRun),
    renew = await delegate(widgetRun);
  assert.notEqual(token.token, renew.token);
  await assert.rejects(
    delegate({ ...widgetRun, answerId: randomUUID() }),
    (e) => e.code === "invalid_widget",
  );
  const actorFor = async (token) =>
    (
      await db.transaction((tx) =>
        principal(tx, {
          headers: new Headers({ authorization: `Bearer ${token}` }),
        }),
      )
    ).actor;
  const agent = await actorFor(token.token);
  assert.equal(agent.runId, widgetRun.id);
  // 07 AG-04: the device that starts this member's runs downloads each enabled
  // plugin's skills once per release. Browsers, Agents and other devices can't.
  const getSkills = (actor, input, headers = new Headers()) =>
    requests.run({ sessionId: "session-a", headers }, () =>
      call(actor, "plugin.getSkills", {
        ...catalogDeviceA,
        cachedReleaseIds: [],
        ...input,
      }),
    );
  const crmSkills = (listing) =>
    listing.plugins.find((plugin) => plugin.pluginId === p.id);
  const firstSkills = crmSkills(await getSkills(member, {}));
  assert.deepEqual(firstSkills.skills, [
    { path: "skills/crm/SKILL.md", name: "crm", description: "" },
  ]);
  assert.deepEqual(firstSkills.files, [
    {
      path: "skills/crm/SKILL.md",
      data: Buffer.from("# CRM").toString("base64"),
    },
  ]);
  const cachedSkills = crmSkills(
    await getSkills(member, { cachedReleaseIds: [firstSkills.releaseId] }),
  );
  assert.deepEqual(cachedSkills.skills, firstSkills.skills);
  assert.equal(cachedSkills.files, undefined);
  for (const denied of [
    () => getSkills(member, {}, new Headers({ origin: "http://localhost" })),
    () =>
      getSkills(member, {}, new Headers({ "sec-fetch-site": "same-origin" })),
    () => getSkills(member, { deviceKey: catalogDevice().deviceKey }),
    () => getSkills(agent, {}),
  ])
    await assert.rejects(denied(), { code: "forbidden" });
  const resultInput = {
    id: randomUUID(),
    pluginId: p.id,
    toolName: "agent",
    input: { item: "test" },
    result: {
      content: [{ type: "text", text: "reply" }],
      _meta: { host: "only" },
    },
  };
  await assert.rejects(
    call(member, "pluginToolResult.create", resultInput),
    denied,
  );
  await assert.rejects(
    call(agent, "pluginToolResult.create", {
      ...resultInput,
      toolName: "changed",
    }),
    (e) => e.code === "invalid_input",
  );
  const renewedActor = await actorFor(renew.token);
  const retries = await Promise.all(
    [agent, renewedActor].map((a) =>
      call(a, "pluginToolResult.create", resultInput),
    ),
  );
  assert.deepEqual(retries, [{ id: resultInput.id }, { id: resultInput.id }]);
  for (const replacement of [
    { input: { item: "another" } },
    { result: { content: [] } },
    { result: { ...resultInput.result, _meta: { host: "another" } } },
  ])
    await assert.rejects(
      call(renewedActor, "pluginToolResult.create", {
        ...resultInput,
        ...replacement,
      }),
      (e) => e.code === "invalid_input",
    );
  const otherRun = await delegate({
    ...widgetRun,
    id: randomUUID(),
    answerId: randomUUID(),
  });
  await assert.rejects(
    call(
      await actorFor(otherRun.token),
      "pluginToolResult.create",
      resultInput,
    ),
    (e) => e.code === "invalid_input",
  );
  const widgetRef = {
    plugin: "crm",
    resource: "ui://crm/main",
    result: resultInput.id,
  };
  const originalResult = await call(member, "pluginToolResult.get", widgetRef);
  assert.deepEqual(originalResult.result.content, resultInput.result.content);
  assert.equal(originalResult.result._meta, undefined);
  await assert.rejects(
    call(guest, "pluginToolResult.get", widgetRef),
    notFound,
  );
  const documentRef = { ...widgetRef, parentViewId: fresh.viewId };
  const copiedWidget = await call(member, "plugin.openWidget", documentRef);
  assert.deepEqual(copiedWidget.result, resultInput.result);
  const [created] = await db
    .select({ at: pluginToolResults.createdAt })
    .from(pluginToolResults)
    .where(eq(pluginToolResults.id, resultInput.id));
  assert.equal(
    Date.parse(copiedWidget.unboundExpiresAt),
    created.at.getTime() + 168 * 60 * 60 * 1000,
  );
  assert.equal("unboundExpiresAt" in originalResult, false);
  await assert.rejects(
    call(member, "pluginToolResult.get", documentRef),
    notFound,
  );
  await assert.rejects(
    host(member, fresh, "pluginToolResult.get", widgetRef),
    notFound,
  );
  const answer = {
    id: widgetRun.answerId,
    channelId: hidden.channelId,
    parentThreadId: hidden.id,
    revision: 1,
    kind: "answer",
    body: `{% ws_widget plugin="crm" resource="ui://crm/main" result="${resultInput.id}" /%}`,
  };
  await db.transaction((tx) => checkRunAnswer(context(tx, agent), answer));
  await assert.rejects(
    db.transaction((tx) =>
      checkRunAnswer(context(tx, agent), { ...answer, id: randomUUID() }),
    ),
    denied,
  );
  await call(agent, "thread.syncPrivate", answer);
  const [answerRow] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, answer.id));
  await assert.rejects(
    db.transaction((tx) =>
      bindPluginWidgetResults(context(tx, agent), {
        ...answerRow,
        body: answer.body.replace('plugin="crm"', 'plugin="other"'),
      }),
    ),
    (e) => e.code === "invalid_widget",
  );
  await db.transaction((tx) =>
    bindPluginWidgetResults(context(tx, agent), answerRow),
  );
  await db.transaction((tx) =>
    bindPluginWidgetResults(context(tx, agent), answerRow),
  );
  const openedWidget = await call(member, "plugin.openWidget", {
    ...widgetRef,
    parentViewId: bound.viewId,
  });
  for (const ref of [widgetRef, documentRef])
    assert.deepEqual(
      (await call(member, "plugin.openWidget", ref)).result,
      resultInput.result,
    );
  await assert.rejects(
    host(member, fresh, "pluginToolResult.get", widgetRef),
    notFound,
  );
  await assert.rejects(call(guest, "plugin.openWidget", widgetRef), notFound);
  await assert.rejects(call(guest, "plugin.openWidget", documentRef), notFound);
  await assert.rejects(
    host(member, fresh, "plugin.openWidget", widgetRef),
    denied,
  );
  assert.deepEqual(openedWidget.result._meta, resultInput.result._meta);
  assert.equal("unboundExpiresAt" in openedWidget, false);
  for (const ref of [
    { ...widgetRef, plugin: "other" },
    { ...widgetRef, resource: "ui://other" },
    { ...widgetRef, result: "unknown" },
  ])
    await assert.rejects(call(member, "pluginToolResult.get", ref), notFound);
  await assert.rejects(
    call(guest, "pluginToolResult.get", widgetRef),
    notFound,
  );
  await db
    .update(threads)
    .set({ isPrivate: false })
    .where(eq(threads.id, hidden.id));
  await assert.rejects(
    call(guest, "pluginToolResult.get", widgetRef),
    notFound,
  );
  await db
    .update(threads)
    .set({ isPrivate: false })
    .where(eq(threads.id, answer.id));
  assert.equal(
    (await call(guest, "pluginToolResult.get", widgetRef)).id,
    resultInput.id,
  );
  await db
    .update(threads)
    .set({ isPrivate: true })
    .where(eq(threads.id, hidden.id));
  await db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, answer.id));
  await assert.rejects(call(member, "plugin.openWidget", widgetRef), notFound);
  const stale = { ...resultInput, id: randomUUID() };
  await call(agent, "pluginToolResult.create", stale);
  await db
    .update(pluginToolResults)
    .set({ createdAt: new Date(Date.now() - 8 * 86400000) })
    .where(eq(pluginToolResults.id, stale.id));
  await assert.rejects(
    call(member, "pluginToolResult.get", { ...widgetRef, result: stale.id }),
    notFound,
  );
  await collectRemovedData(db);
  assert.equal(
    (
      await db
        .select()
        .from(pluginToolResults)
        .where(eq(pluginToolResults.id, stale.id))
    ).length,
    0,
  );
  await assert.rejects(call(agent, "pluginToolResult.create", stale), {
    code: "invalid_input",
  });
  const pinnedDev = await requests.run({ sessionId: "PR-device" }, () =>
    call(member, "plugin.bindDevView", {
      ...openPR,
      deviceId: "alpha",
      releaseId: "local-release",
      fileTypes: [
        {
          name: "Company",
          extension: "company",
          kind: "folder",
          required: ["profile.json"],
        },
      ],
    }),
  );
  const devRead = () =>
    requests.run({ sessionId: "PR-device" }, () =>
      call(member, "plugin.readResource", {
        viewId: pinnedDev.viewId,
        uri: items[0].uri,
      }),
    );
  await assert.rejects(devRead(), folderRequired);
  const historyLocation = {
    kind: "file",
    projectId: pub.id,
    path: `${filePath}/profile.json`,
    ref,
    refOrigin: pullOrigin,
  };
  const mainLocation = {
    ...historyLocation,
    ref: mergeRef,
    refOrigin: projectOrigin,
  };
  const visitList = [
    { kind: "project-files", projectId: pub.id, path: "" },
    historyLocation,
    mainLocation,
    { ...historyLocation, kind: "fileComments" },
    { ...mainLocation, path: "missing.txt" },
    { ...mainLocation, refOrigin: pullOrigin },
    historyLocation,
  ];
  const pinnedViewer = (actor, origin) =>
    call(actor, "plugin.resolveProjectFile", {
      projectId: pub.id,
      filePath,
      kind: "folder",
      ref: mergeRef,
      refOrigin: origin,
    });
  assert.equal((await pinnedViewer(member, pullOrigin)).viewer.pluginId, p.id);
  assert.equal(
    (await pinnedViewer(guest, projectOrigin)).viewer.pluginId,
    p.id,
  );
  await assert.rejects(pinnedViewer(guest, pullOrigin), notFound);
  const historyFor = (actor) =>
    db.transaction((tx) => checkLocations(context(tx, actor), visitList));
  // Both the private PR history and the public branch contain the merge commit.
  const beforeVisits = remote.mock.callCount();
  assert.deepEqual((await historyFor(member)).readable, [
    true,
    true,
    true,
    true,
    false,
    true,
    true,
  ]);
  assert.deepEqual((await historyFor(guest)).readable, [
    true,
    false,
    true,
    false,
    false,
    false,
    false,
  ]);
  assert.ok(
    !remote.mock.calls
      .slice(beforeVisits)
      .some((c) => new URL(c.arguments[0]).pathname.includes("/blobs/")),
  );
  // The PR still exists and the project remains readable after its thread becomes inaccessible.
  await db
    .update(threads)
    .set({ authorId: owner.memberId })
    .where(eq(threads.id, hidden.id));
  await assert.rejects(readPr(items[0].uri), notFound);
  await assert.rejects(devRead(), notFound);
  await assert.rejects(
    host(member, pr, "file.listTree", { projectId: pub.id }),
    notFound,
  );
  assert.deepEqual((await historyFor(member)).readable, [
    true,
    false,
    true,
    false,
    false,
    false,
    false,
  ]);
  remote.mock.restore();
  const localTarget = {
    pluginId: "local-crm",
    fileTypes: [
      {
        name: "Company",
        extension: "company",
        kind: "folder",
        required: ["profile.json"],
      },
    ],
    deviceId: "alpha",
    releaseId: "local-revision",
    entrypoint: "file",
    fileSource: "local",
    projectId: pub.id,
    filePath: "거래처/한빛.company",
  };
  const sessionCall = (device, a, name, input) =>
    requests.run({ sessionId: device }, () => call(a, name, input));
  const dev = await sessionCall(
    "session-a",
    member,
    "plugin.bindDevView",
    localTarget,
  );
  const formal = await sessionCall("session-a", member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "file",
    fileSource: "local",
    projectId: pub.id,
    filePath: localTarget.filePath,
  });
  assert.deepEqual(dev.hostContext, formal.hostContext);
  await sessionCall("session-a", member, "plugin.closeView", {
    viewId: formal.viewId,
  });
  await assert.rejects(
    sessionCall("session-a", guest, "plugin.bindDevView", {
      ...localTarget,
      projectId: priv.id,
    }),
    notFound,
  );
  await assert.rejects(
    sessionCall("session-a", member, "plugin.bindDevView", {
      ...localTarget,
      fileSource: "remote",
      filePath: "missing.company",
    }),
    notFound,
  );
  const globalDev = await sessionCall(
    "session-a",
    member,
    "plugin.bindDevView",
    {
      pluginId: "local-global",
      releaseId: "dev",
      deviceId: "alpha",
      entrypoint: "global",
    },
  );
  assert.equal(globalDev.hostContext.member.id, member.memberId);
  assert.equal(globalDev.hostContext.file, undefined);
  await sessionCall("session-a", member, "plugin.closeView", {
    viewId: globalDev.viewId,
  });
  await assert.rejects(
    sessionCall("session-a", member, "plugin.viewStatus", {
      viewId: globalDev.viewId,
    }),
    denied,
  );
  await assert.rejects(
    sessionCall("session-b", member, "plugin.hostCommand", {
      viewId: dev.viewId,
      name: "customFile.list",
      input: { extension: "company" },
    }),
    (e) => e.code === "forbidden",
  );
  const devCall = (name, input = {}) =>
    sessionCall("session-a", member, name, { viewId: dev.viewId, ...input });
  await assert.rejects(
    devCall("plugin.callTool", { name: "check" }),
    (e) => e.code === "forbidden",
  );
  assert.equal(
    (
      await devCall("plugin.hostCommand", {
        name: "customFile.list",
        input: { extension: "company" },
      })
    ).items.length,
    1,
  );
  const commentInput = {
    requestId: randomUUID(),
    body: "Compare [[notes.md]] with [[notes.md]]",
    file_mentions: [
      { ordinal: 0, projectId: pub.id, path: "drafts/notes.md", line: 7 },
      { ordinal: 1, projectId: pub.id, path: "archive/notes.md", line: 23 },
    ],
    anchor: {
      plugin: "claimed-other",
      data: { field: "owner" },
      label: "Owner · Jinsu Choi",
    },
  };
  const posted = await call(member, "plugin.comments.create", {
    viewId: fresh.viewId,
    ...commentInput,
  });
  assert.equal(posted.viaPlugin, "CRM");
  assert.equal(posted.anchor.plugin, "crm");
  assert.equal(
    (
      await call(member, "plugin.comments.create", {
        viewId: fresh.viewId,
        ...commentInput,
      })
    ).id,
    posted.id,
  );
  const listedComment = (await devCall("plugin.comments.list")).comments[0];
  assert.equal(listedComment.id, posted.id);
  assert.equal(posted.authorName, "member");
  assert.equal(listedComment.authorName, "member");
  assert.ok(
    z.iso.datetime({ offset: true }).safeParse(posted.createdAt).success,
  );
  assert.equal(listedComment.createdAt, posted.createdAt);
  const changedSelection = commentInput.file_mentions.map((item) => ({
    ...item,
    line: item.line + 1,
  }));
  await assert.rejects(
    call(member, "plugin.comments.create", {
      viewId: fresh.viewId,
      ...commentInput,
      file_mentions: changedSelection,
    }),
    { code: "conflict" },
  );
  assert.deepEqual(
    (await call(owner, "thread.get", { threadId: posted.id })).thread
      .file_mentions,
    commentInput.file_mentions,
  );
  await assert.rejects(
    call(member, "plugin.comments.create", {
      viewId: old.viewId,
      ...commentInput,
    }),
    (e) => e.code === "forbidden",
  );
  const targetUri = `${rootUri}/profile.json`;
  const sidecarRequest = { uri: targetUri, operation: "write" };
  await assert.rejects(
    devCall("plugin.verifyView", { ...sidecarRequest, purpose: "saveImage" }),
    denied,
  );
  const proof = await devCall("plugin.verifyView", sidecarRequest);
  assert.deepEqual(proof, {
    workspaceId: member.workspaceId,
    memberId: member.memberId,
    projectId: pub.id,
    filePath: `${filePath}/profile.json`,
    resourceUri: targetUri,
    writeRoot: { uri: rootUri, kind: "folder" },
    ref: null,
    writable: true,
    fileSource: "local",
  });
  for (const operation of ["read", "media", "write", "delete"]) {
    await assert.rejects(
      sessionCall("session-b", member, "plugin.verifyView", {
        viewId: dev.viewId,
        uri: targetUri,
        operation,
      }),
      denied,
    );
    await assert.rejects(
      devCall("plugin.verifyView", {
        uri: rootUri.replace(/\/[^/]+$/, "/outside.txt"),
        operation,
      }),
      operation === "read" || operation === "media" ? notFound : denied,
    );
  }
  const pv = await sessionCall("session-a", member, "plugin.bindDevView", {
    ...localTarget,
    entrypoint: "preview",
  });
  let nested = dev.viewId,
    nestedPath = localTarget.filePath;
  for (let depth = 0; depth < 5; depth++) {
    nestedPath += "/nested.company";
    nested = (
      await sessionCall("session-a", member, "plugin.bindDevView", {
        ...localTarget,
        filePath: nestedPath,
        entrypoint: "preview",
        parentViewId: nested,
      })
    ).viewId;
  }
  await assert.rejects(
    sessionCall("session-a", member, "plugin.bindDevView", {
      ...localTarget,
      filePath: nestedPath,
      entrypoint: "preview",
      parentViewId: nested,
    }),
    denied,
  );
  assert.equal(
    (
      await sessionCall("session-a", member, "plugin.viewStatus", {
        viewId: nested,
      })
    ).writable,
    false,
  );
  const pvCall = (name, args = {}) =>
    sessionCall("session-a", member, name, { viewId: pv.viewId, ...args });
  assert.deepEqual(await pvCall("plugin.comments.list"), { comments: [] });
  await assert.rejects(pvCall("plugin.comments.create", commentInput), denied);
  await assert.rejects(pvCall("plugin.verifyView", sidecarRequest), denied);
  const previewGrant = await pvCall("plugin.verifyView", {
    uri: targetUri,
    operation: "media",
  });
  assert.equal(previewGrant.writable, false);
  assert.equal(Object.hasOwn(previewGrant, "writeRoot"), false);
  await assert.rejects(
    call(guest, "plugin.closeView", { viewId: fresh.viewId }),
    denied,
  );
  await assert.rejects(
    call(member, "plugin.verifyView", {
      viewId: fresh.viewId,
      ...sidecarRequest,
    }),
    denied,
  );
  await devCall("plugin.closeView");
  await devCall("plugin.closeView");
  await assert.rejects(devCall("plugin.verifyView", sidecarRequest), denied);
  await assert.rejects(devCall("plugin.comments.list"), denied);
  const dirty = await sessionCall("session-a", member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "file",
    projectId: pub.id,
    filePath,
    fileSource: "local",
  });
  const dirtyCall = (name, input = {}) =>
    sessionCall("session-a", member, name, { viewId: dirty.viewId, ...input });
  const childRead = await dirtyCall("plugin.verifyView", {
    uri: targetUri,
    operation: "read",
  });
  assert.equal(childRead.resourceUri, targetUri);
  assert.deepEqual(childRead.writeRoot, { uri: rootUri, kind: "folder" });
  await assert.rejects(
    sessionCall("session-b", member, "plugin.closeView", {
      viewId: dirty.viewId,
    }),
    denied,
  );
  await assert.rejects(
    sessionCall("session-b", member, "plugin.verifyView", {
      viewId: dirty.viewId,
      ...sidecarRequest,
    }),
    denied,
  );
  assert.deepEqual(await dirtyCall("plugin.viewStatus"), {
    state: "active",
    writable: true,
    canComment: true,
    attachment: false,
  });
  const pending = [
    {
      path: "profile.json",
      action: "write",
      ifMatch: "original-etag",
      contentHash: "c".repeat(64),
    },
    { path: "removed.md", action: "delete", ifMatch: "old" },
  ];
  const sourceKey = "d".repeat(64);
  const editing = { dirty: true, revision: 4, pending, sourceKey };
  await dirtyCall("plugin.setEditing", editing);
  await assert.rejects(
    dirtyCall("plugin.setEditing", { ...editing, revision: 3 }),
    (e) => e.code === "conflict",
  );
  const frozen = { writeId: randomUUID(), sourceKey, pending };
  const received = {
    writeId: randomUUID(),
    sourceKey,
    pending: [{ ...pending[0], contentHash: "e".repeat(64) }],
  };
  await dirtyCall("plugin.verifyView", { ...sidecarRequest, save: received });
  const localDisplay = await call(member, "plugin.open", {
    pluginId: p.id,
    entrypoint: "file",
    projectId: pub.id,
    filePath: "거래처/작업본.company",
    fileSource: "local",
  });
  assert.equal(localDisplay.hostContext.file.writable, true);
  await assert.rejects(
    call(member, "plugin.open", {
      pluginId: p.id,
      entrypoint: "file",
      projectId: pub.id,
      filePath: "거래처/없는파일.company",
    }),
    (e) => e.code === "not_found",
  );
  assert.equal(fresh.resource.text, "<p>CRM 2</p>");
  assert.equal(fresh.hostContext.file.writable, false);
  assert.equal(fresh.result.structuredContent.data, true);
  assert.equal(
    (
      await call(member, "plugin.readResource", {
        viewId: old.viewId,
        uri: "ui://crm/main",
      })
    ).contents[0].text,
    "<p>CRM 1</p>",
  );
  await call(member, "plugin.setActiveRelease", {
    pluginId: p.id,
    releaseId: p.activeReleaseId,
  });
  revision = source(pub.id, "3", ["profile.json", "notes.md"]);
  await assert.rejects(
    call(member, "plugin.checkForUpdates", { pluginId: p.id }),
    (e) => e.code === "invalid_plugin",
  );
  assert.equal(
    (await db.transaction((tx) => listActiveFileTypes(context(tx, member))))[0]
      .isDefault,
    true,
  );
  assert.equal(
    (
      await db.transaction((tx) =>
        listProjectPluginSources(context(tx, member), pub.id),
      )
    )[0].treeSha,
    "2".repeat(40),
  );
  await call(member, "plugin.setEnabled", { pluginId: p.id, enabled: false });
  await deniedCatalog();
  await assert.rejects(
    template(member, { pluginId: p.id }),
    (e) => e.code === "not_found",
  );
  assert.deepEqual((await call(guest, "plugin.list", {})).plugins, []);
  await assert.rejects(
    host(member, old, "customFile.list", { extension: "company" }),
    denied,
  );
  assert.deepEqual(
    (await call(member, "me.get", {})).preferences.pinnedPlugins,
    [p.id],
  );
  await assert.rejects(pin(guest, [p.id]), (e) => e.code === "not_found");
  await call(member, "plugin.remove", { pluginId: p.id });
  assert.deepEqual(
    (await call(member, "me.get", {})).preferences.pinnedPlugins,
    [],
  );
  assert.equal(
    (await dirtyCall("plugin.verifyView", { ...sidecarRequest, save: frozen }))
      .writable,
    true,
  );
  const expired = (e) => e.code === "plugin_unavailable";
  await assert.rejects(dirtyCall("plugin.verifyView", sidecarRequest), expired);
  await assert.rejects(
    dirtyCall("plugin.verifyView", {
      ...sidecarRequest,
      save: { ...frozen, writeId: randomUUID(), sourceKey: "3".repeat(64) },
    }),
    expired,
  );
  await assert.rejects(
    dirtyCall("plugin.verifyView", {
      ...sidecarRequest,
      save: { ...frozen, writeId: randomUUID(), pending: [pending[0]] },
    }),
    expired,
  );
  await dirtyCall("plugin.verifyView", { ...sidecarRequest, save: received });
  await dirtyCall("plugin.finishWrite", { writeId: received.writeId });
  await assert.rejects(
    dirtyCall("plugin.verifyView", { ...sidecarRequest, save: received }),
    expired,
  );
  await dirtyCall("plugin.verifyView", {
    uri: rootUri + "/removed.md",
    operation: "delete",
    save: frozen,
  });
  for (const operation of ["read", "media"])
    await assert.rejects(
      dirtyCall("plugin.verifyView", { uri: targetUri, operation }),
      expired,
    );
  assert.deepEqual(await dirtyCall("plugin.viewStatus"), {
    state: "save_only",
    writable: true,
    canComment: false,
    attachment: false,
  });
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, pub.id));
  await db
    .delete(projectMembers)
    .where(eq(projectMembers.userId, member.memberId));
  await assert.rejects(dirtyCall("plugin.viewStatus"), notFound);
  await assert.rejects(dirtyCall("plugin.comments.list"), notFound);
  await assert.rejects(
    dirtyCall("plugin.verifyView", sidecarRequest),
    notFound,
  );
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, pub.id));
  await db
    .insert(projectMembers)
    .values({ projectId: pub.id, userId: member.memberId, role: "member" });
  await assert.rejects(dirtyCall("plugin.comments.list"), expired);
  await dirtyCall("plugin.setEditing", { dirty: false });
  await assert.rejects(dirtyCall("plugin.verifyView", sidecarRequest), denied);
  await collectRemovedData(db);
  await assert.rejects(access(join(dir, "plugin-runtime", "data", p.id)));
  const staticManifest = {
    name: "viewer",
    version: "1",
    extensions: {
      "work-system": {
        fileTypes: [{ name: "Notes", kind: "file", extension: "md" }],
        screens: [
          {
            type: "file",
            extensions: ["md"],
            resource: "views/file.html",
            csp: { resourceDomains: ["https://assets.example.test"] },
          },
        ],
      },
    },
  };
  function staticSource(manifest) {
    return {
      ...source(pub.id, "4"),
      files: [
        { path: "plugin.json", bytes: Buffer.from(JSON.stringify(manifest)) },
        {
          path: "views/file.html",
          bytes: Buffer.from("<article>Release HTML</article>"),
        },
      ],
    };
  }
  for (const change of [
    { resource: "missing.html" },
    { extensions: ["pdf"] },
    { resource: "../x.html" },
  ]) {
    const manifest = structuredClone(staticManifest);
    Object.assign(manifest.extensions["work-system"].screens[0], change);
    revision = staticSource(manifest);
    await assert.rejects(
      call(member, "plugin.inspect", { projectId: pub.id, path: add.path }),
      (e) => e.code === "invalid_plugin",
    );
  }
  const globalOnly = staticSource({
    name: "global-only-icons",
    version: "1",
    interface: { composerIcon: "./icon.png" },
    extensions: {
      "work-system": {
        screens: [{ type: "global", resource: "views/file.html" }],
      },
    },
  });
  const pixel = await readFile(
    new URL(
      "../../../../../packages/ui/src/screens/plugin/samples/flow.png",
      import.meta.url,
    ),
  );
  globalOnly.files.push({ path: "icon.png", bytes: pixel });
  revision = globalOnly;
  const globalApp = await call(member, "plugin.add", {
    projectId: pub.id,
    path: "plugins/global-only-icons",
  });
  const globalRef = {
    pluginId: globalApp.id,
    releaseId: globalApp.activeReleaseId,
  };
  assert.deepEqual(globalApp.fileTypes, []);
  assert.deepEqual(await call(guest, "plugin.installationIcon", globalRef), {
    mimeType: "image/png",
    data: pixel.toString("base64"),
  });
  await assert.rejects(
    call(guest, "plugin.fileTypeIcon", {
      ...globalRef,
      extension: "png",
      kind: "file",
    }),
    notFound,
  );
  await call(member, "plugin.remove", { pluginId: globalApp.id });
  await assert.rejects(
    call(guest, "plugin.installationIcon", globalRef),
    notFound,
  );
  revision = staticSource(staticManifest);
  const installedScreen = await call(member, "plugin.add", {
    projectId: pub.id,
    path: add.path,
  });
  await assert.rejects(
    pin(member, [installedScreen.id]),
    (e) => e.code === "not_found",
  );
  assert.equal(installedScreen.runOn, null);
  assert.equal(installedScreen.entrypoints[0].toolName, null);
  // Source changes must not change the already installed document.
  revision.files[1].bytes = Buffer.from("<article>New source</article>");
  const screen = await call(member, "plugin.open", {
    pluginId: installedScreen.id,
    entrypoint: "file",
    projectId: pub.id,
    filePath: `${filePath}/notes.md`,
  });
  const listDocs = () =>
    host(member, screen, "customFile.list", { extension: "md", kind: "file" });
  const docs = (await listDocs()).items;
  assert.deepEqual(
    docs.map((row) => row.projectId),
    docs.map(() => pub.id),
  );
  assert.equal(docs[0].projectName, "Project PRA");
  assert.equal(docs[0].modifiedAt, "2026-11-28T02:00:00.000Z");
  assert.deepEqual(docs[0].location, {
    type: "file",
    projectId: pub.id,
    path: "docs/guide.md",
    source: "remote",
  });
  assert.deepEqual(
    (await host(member, screen, "customFile.list", { extension: "md" })).items,
    docs,
  );
  assert.deepEqual(
    (
      await host(member, screen, "customFile.list", {
        extension: "md",
        kind: "folder",
      })
    ).items,
    [],
  );
  assert.deepEqual(
    (
      await host(member, screen, "customFile.list", {
        extension: "company",
        kind: "file",
      })
    ).items,
    [],
  );
  const targets = [
    "ws-file://PRA/docs/guide.md",
    "ws-file://PRB/docs/guide.md",
    "ws-file://PRA/unknown.md",
    "ws-file://PRA/file.png",
  ].map((id) => ({ kind: "file", id }));
  assert.deepEqual(
    (await resolve(member, screen, targets)).items.map((i) => i.found),
    [true, false, false, false],
  );
  await db
    .insert(projectMembers)
    .values({ projectId: priv.id, userId: member.memberId, role: "member" });
  const remoteDocs = (await listDocs()).items.filter(
    (i) => i.path === "docs/guide.md",
  );
  assert.deepEqual(
    new Set(remoteDocs.map((i) => i.projectId)),
    new Set([pub.id, priv.id]),
  );
  assert.notEqual(remoteDocs[0].resourceUri, remoteDocs[1].resourceUri);
  assert.equal(
    (await resolve(member, screen, [targets[1]])).items[0].found,
    true,
  );
  afterHistory = async (projectId) => {
    if (projectId !== priv.id) return;
    afterHistory = undefined;
    await db
      .delete(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, priv.id),
          eq(projectMembers.userId, member.memberId),
        ),
      );
  };
  assert.deepEqual((await listDocs()).items, docs);
  assert.equal(
    (await resolve(member, screen, [targets[1]])).items[0].found,
    false,
  );
  assert.equal(screen.result, null);
  assert.equal(screen.resource.text, "<article>Release HTML</article>");
  assert.deepEqual(screen.csp.resourceDomains, ["https://assets.example.test"]);
  assert.equal(
    screen.input.file.resourceUri,
    screen.hostContext.file.resourceUri,
  );
  assert.equal(
    (
      await call(member, "plugin.readResource", {
        viewId: screen.viewId,
        uri: screen.input.file.resourceUri,
      })
    ).contents[0].text,
    defaultContent,
  );
  await assert.rejects(
    call(member, "plugin.callTool", { viewId: screen.viewId, name: "ignored" }),
    (e) => e.code === "method_not_found",
  );
  await assert.rejects(
    call(member, "plugin.readResource", {
      viewId: screen.viewId,
      uri: "ui://viewer/other",
    }),
    (e) => e.code === "method_not_found",
  );
  await assert.rejects(
    access(join(dir, "plugin-runtime", "data", installedScreen.id)),
  );
  // Use Git's own tree hash over the real package as an independent catalog fixture.
  const mediaSource = fileURLToPath(
    new URL("../../../../../plugins/media/", import.meta.url),
  );
  const folder = join(includedDir, "media");
  await mkdir(includedDir);
  await cp(mediaSource, folder, { recursive: true });
  const mediaManifest = join(folder, "plugin.json");
  const bundledMedia = JSON.parse(await readFile(mediaManifest, "utf8"));
  const screens = bundledMedia.extensions["work-system"].screens;
  if (!screens.some((s) => s.type === "global"))
    screens.push({ type: "global", resource: screens[0].resource });
  await writeFile(mediaManifest, JSON.stringify(bundledMedia));
  const catalogGit = join(dir, "catalog-git");
  execFileSync("git", ["init", "-q", "--bare", catalogGit]);
  const git = (root, args) =>
    execFileSync(
      "git",
      ["--git-dir", catalogGit, "--work-tree", root, ...args],
      { cwd: root, encoding: "utf8" },
    ).trim();
  for (const name of ["markdown", "pdf", "text-editor"]) {
    const root = join(includedDir, name);
    const fixture = structuredClone(staticManifest);
    fixture.name = name;
    const settings = fixture.extensions["work-system"];
    settings.fileTypes = builtinExtensions[name].map((extension) => ({
      ...settings.fileTypes[0],
      extension,
    }));
    settings.screens[0].extensions = [...builtinExtensions[name]];
    const views = fixture.extensions["work-system"].screens;
    views.push(
      { ...views[0], type: "preview" },
      { type: "global", resource: views[0].resource },
    );
    for (const file of staticSource(fixture).files) {
      const path = join(root, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.bytes);
    }
  }
  async function pack(commit, names = Object.keys(builtinExtensions)) {
    const packages = [];
    for (const name of names) {
      const root = join(includedDir, name);
      git(root, ["read-tree", "--empty"]);
      git(root, ["add", "-A"]);
      const { version } = JSON.parse(
        await readFile(join(root, "plugin.json"), "utf8"),
      );
      packages.push({ name, version, treeSha: git(root, ["write-tree"]) });
    }
    await writeFile(
      join(includedDir, "index.json"),
      JSON.stringify({ commit, packages }),
    );
  }
  const builtins = async () =>
    (await call(owner, "plugin.list", {})).plugins.filter((p) => p.builtIn);
  await pack("a".repeat(40), ["media"]);
  await assert.rejects(
    provisionExistingWorkspaces(db, includedDir),
    (e) => e.code === "invalid_plugin",
  );
  assert.deepEqual(await builtins(), []);
  await pack("a".repeat(40));
  const [external] = await db
    .select()
    .from(plugins)
    .where(eq(plugins.id, installedScreen.id));
  const [copy] = await db
    .select()
    .from(pluginReleases)
    .where(eq(pluginReleases.id, external.activeReleaseId));
  async function previousInstall(name, sourceType, packageInput) {
    const pluginId = randomUUID(),
      releaseId = randomUUID();
    await db.insert(plugins).values({
      ...external,
      id: pluginId,
      name,
      path: "pdf",
      sourceType,
      projectId: sourceType === "project" ? pub.id : null,
      enabled: true,
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
    });
    await db
      .insert(pluginReleases)
      .values({ ...copy, ...packageInput, id: releaseId, pluginId });
    return pluginId;
  }
  const existingPdf = await previousInstall("pdf", "project");
  const copiedPdf = await previousInstall("work-system-pdf", null);
  const suppliedPdf = await readIncluded("pdf", includedDir);
  const provenMd = await readIncluded("markdown", includedDir);
  const mdId = await previousInstall("old-markdown", "included", {
    commitSha: provenMd.commitSha,
    treeSha: provenMd.treeSha,
    files: Object.fromEntries(
      provenMd.files.map((f) => [
        f.path,
        Buffer.from(f.bytes).toString("base64"),
      ]),
    ),
  });
  await db
    .update(plugins)
    .set({ path: "markdown", enabled: false })
    .where(eq(plugins.id, mdId));
  // Matching a trusted package's bytes does not establish that a member's copy is official.
  await db
    .update(pluginReleases)
    .set({
      commitSha: suppliedPdf.commitSha,
      treeSha: suppliedPdf.treeSha,
      files: Object.fromEntries(
        suppliedPdf.files.map((f) => [
          f.path,
          Buffer.from(f.bytes).toString("base64"),
        ]),
      ),
    })
    .where(eq(pluginReleases.pluginId, copiedPdf));
  const ownerSignup = () =>
    db.transaction(async (tx) => {
      for (const joined of reg.memberJoined) await joined(context(tx, owner));
    });
  await Promise.all([
    ownerSignup(),
    provisionExistingWorkspaces(db, includedDir),
  ]);
  assert.deepEqual(
    (await builtins()).map((p) => p.name),
    ["media", "old-markdown", "text-editor", "work-system-pdf-2"],
  );
  assert.equal(
    (await call(owner, "plugin.get", { pluginId: mdId })).builtIn,
    true,
  );
  const markdown = await call(guest, "plugin.get", { pluginId: mdId });
  assert.equal(
    await call(guest, "plugin.installationIcon", {
      pluginId: markdown.id,
      releaseId: markdown.activeReleaseId,
    }),
    null,
  );
  for (const [id, source] of [
    [existingPdf, "project"],
    [copiedPdf, "package"],
  ]) {
    const row = await call(owner, "plugin.get", { pluginId: id });
    assert.equal(row.builtIn, false);
    assert.equal(row.source, source);
  }
  const officialPdf = (await builtins()).find(
    (p) => p.name === "work-system-pdf-2",
  );
  assert.deepEqual(
    [officialPdf.source, officialPdf.addedBy],
    ["included", null],
  );
  const media = await call(owner, "plugin.get", { pluginId: "media" });
  const pdfApp = await call(owner, "plugin.get", {
    pluginId: "work-system-pdf-2",
  });
  await pin(owner, [media.id, pdfApp.id]);
  await pin(owner, [pdfApp.id, media.id]);
  assert.deepEqual(
    (await call(owner, "me.get", {})).preferences.pinnedPlugins,
    [pdfApp.id, media.id],
  );
  assert.equal(media.canManage, false);
  assert.equal(reg.commands.has("plugin.listIncluded"), false);
  assert.equal(
    pluginCommands.add.input.safeParse({ source: "included", name: "media" })
      .success,
    false,
  );
  assert.equal(
    (await call(guest, "plugin.get", { pluginId: media.id })).releases[0]
      .source,
    "included",
  );
  previewPaths = [
    "notes/readme.md",
    "notes/details.md",
    "notes/preview.md",
    "notes/hidden.txt",
  ];
  const viewCommand = (name, input) =>
    sessionCall("session-a", member, name, input);
  const mdArgs = {
    pluginId: mdId,
    projectId: pub.id,
    fileSource: "remote",
    filePath: previewPaths[0],
  };
  const pickerView = await viewCommand("plugin.open", {
    ...mdArgs,
    entrypoint: "file",
  });
  const pick = (path, fileSource = "remote") =>
    viewCommand("plugin.selectFile", {
      viewId: pickerView.viewId,
      uri: `ws-file://PRA/${path}`,
      fileSource,
    });
  assert.deepEqual(await pick("notes/hidden.txt"), {
    ok: true,
    mimeType: "text/plain",
  });
  await assert.rejects(pick("notes"), notFound);
  await assert.rejects(pick("notes/missing.txt"), notFound);
  await assert.rejects(pick("notes/hidden.txt", "local"), notFound);
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, pub.id));
  try {
    await assert.rejects(
      viewCommand("plugin.comments.create", {
        viewId: pickerView.viewId,
        body: "No new comments after archiving",
      }),
      denied,
    );
  } finally {
    await db
      .update(projects)
      .set({ archived: false })
      .where(eq(projects.id, pub.id));
  }
  await viewCommand("plugin.closeView", { viewId: pickerView.viewId });
  for (const entrypoint of ["file", "preview"]) {
    const parent = await viewCommand("plugin.open", { ...mdArgs, entrypoint });
    const uri = fileUri(pub.identifier, previewPaths[2]);
    const targets = [
      previewPaths[1],
      previewPaths[2],
      previewPaths[3],
      "notes/absent.md",
    ].map((path) => ({ kind: "file", id: fileUri(pub.identifier, path) }));
    const resolved = await viewCommand("plugin.resolveLinks", {
      viewId: parent.viewId,
      targets,
    });
    assert.deepEqual(
      resolved.items.map((item) => item.name),
      ["details.md", "preview.md", undefined, undefined],
    );
    assert.deepEqual(resolved.items[2], { found: false });
    assert.deepEqual(resolved.items[3], { found: false });
    const asChild = {
      ...mdArgs,
      entrypoint: "preview",
      filePath: previewPaths[2],
      parentViewId: parent.viewId,
    };
    const child = await viewCommand("plugin.open", asChild);
    assert.equal(child.hostContext.file.writable, false);
    assert.equal(child.hostContext.file.canComment, false);
    assert.equal(child.hostContext.file.resourceUri, uri);
    assert.equal(
      (await viewCommand("plugin.readResource", { viewId: child.viewId, uri }))
        .contents[0].text,
      defaultContent,
    );
    assert.deepEqual(
      await viewCommand("plugin.comments.list", { viewId: child.viewId }),
      { comments: [] },
    );
    await assert.rejects(
      viewCommand("plugin.comments.create", {
        ...commentInput,
        viewId: child.viewId,
      }),
      denied,
    );
    await assert.rejects(
      viewCommand("plugin.verifyView", {
        viewId: child.viewId,
        uri,
        operation: "write",
      }),
      denied,
    );
    if (entrypoint === "preview") {
      await assert.rejects(
        viewCommand("plugin.readResource", { viewId: parent.viewId, uri }),
        notFound,
      );
      await assert.rejects(
        viewCommand("plugin.open", { ...asChild, fileSource: "local" }),
        notFound,
      );
      await assert.rejects(
        viewCommand("plugin.open", { ...asChild, filePath: previewPaths[3] }),
        notFound,
      );
    }
    await viewCommand("plugin.closeView", { viewId: parent.viewId });
    await assert.rejects(
      viewCommand("plugin.readResource", { viewId: child.viewId, uri }),
      denied,
    );
  }
  await db.insert(projectMembers).values({
    projectId: priv.id,
    userId: member.memberId,
    role: "member",
  });
  const privateArgs = { ...mdArgs, projectId: priv.id, entrypoint: "preview" };
  const privatePreview = await viewCommand("plugin.open", privateArgs);
  const privateUri = fileUri(priv.identifier, previewPaths[1]);
  const privateTargets = {
    viewId: privatePreview.viewId,
    targets: [{ kind: "file", id: privateUri }],
  };
  assert.equal(
    (await viewCommand("plugin.resolveLinks", privateTargets)).items[0].found,
    true,
  );
  const privateChildArgs = {
    ...privateArgs,
    filePath: previewPaths[1],
    parentViewId: privatePreview.viewId,
  };
  const privateChild = await viewCommand("plugin.open", privateChildArgs);
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, priv.id),
        eq(projectMembers.userId, member.memberId),
      ),
    );
  await assert.rejects(
    viewCommand("plugin.resolveLinks", privateTargets),
    notFound,
  );
  await assert.rejects(viewCommand("plugin.open", privateChildArgs), notFound);
  await assert.rejects(
    viewCommand("plugin.readResource", {
      viewId: privateChild.viewId,
      uri: privateUri,
    }),
    notFound,
  );
  previewPaths = [];
  const attachmentId = randomUUID();
  const attachmentViewer = (actor) =>
    call(actor, "plugin.resolveAttachment", { attachmentId });
  const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
  await call(member, "attachment.upload", {
    id: attachmentId,
    name: "diagram.SVG",
    size: svg.length,
    offset: 0,
    data: svg.toString("base64"),
  });
  await assert.rejects(attachmentViewer(guest), notFound);
  const dm = await call(member, "dm.open", { memberId: owner.memberId });
  await call(member, "thread.create", {
    channelId: dm.id,
    body: `![diagram](attachment://${attachmentId})`,
  });
  const textId = randomUUID();
  const plain = { attachmentId: textId, includeSmallText: true };
  await call(member, "attachment.upload", {
    id: textId,
    name: "note.TXT",
    size: 3,
    offset: 0,
    data: "YWJj",
  });
  await assert.rejects(
    call(member, "plugin.resolveAttachment", plain),
    notFound,
  );
  const textPost = await call(member, "thread.create", {
    channelId: dm.id,
    body: "[text](attachment://" + textId + ")",
  });
  const textEditor = (await builtins()).find((p) => p.name === "text-editor");
  assert.ok(textEditor);
  // Only a server-bundled registration is transparent to GitHub text preview.
  // A package with the very same name, path, types and release remains custom.
  await db.transaction(async (tx) => {
    const ctx = context(tx, member);
    const check = async (custom) => {
      const types = await listActiveFileTypes(ctx, { forProjectPreview: true });
      for (const path of ["src/main.ts", "video/intro.VTT", "notes.txt"])
        assert.equal(isCustomFilePath(types, path), custom, path);
    };
    await check(false);
    const setType = (sourceType) =>
      tx
        .update(plugins)
        .set({ sourceType })
        .where(eq(plugins.id, textEditor.id));
    await setType("package");
    await check(true);
    await setType("bundled");
    assert.equal(
      isCustomFilePath(await listActiveFileTypes(ctx), "video/intro.vtt"),
      true,
    );
  });
  for (const args of [{ attachmentId: textId }, plain]) {
    assert.deepEqual(await call(owner, "plugin.resolveAttachment", args), {
      viewer: {
        pluginId: textEditor.id,
        releaseId: textEditor.activeReleaseId,
        preview: { header: true },
      },
    });
  }
  // Keep exercising the small-text fallback on hosts without a text handler.
  const textEnabled = (enabled) =>
    db.update(plugins).set({ enabled }).where(eq(plugins.id, textEditor.id));
  await textEnabled(false);
  assert.deepEqual(
    await call(owner, "plugin.resolveAttachment", { attachmentId: textId }),
    { viewer: null },
  );
  const { viewer, opening } = await call(
    owner,
    "plugin.resolveAttachment",
    plain,
  );
  assert.equal(viewer, null);
  assert.equal(opening.text, "abc");
  assert.equal(opening.file.id, textId);
  await textEnabled(true);
  await call(member, "thread.update", {
    threadId: textPost.id,
    body: "Attachment removed",
  });
  await assert.rejects(
    call(owner, "plugin.resolveAttachment", plain),
    notFound,
  );
  await exerciseAttachmentMedia({
    db,
    reg,
    call,
    owner,
    member,
    channelId: dm.id,
    pluginId: media.id,
  });
  const mediaViewer = {
    viewer: {
      pluginId: media.id,
      releaseId: media.activeReleaseId,
      preview: { header: false },
    },
  };
  assert.deepEqual(await attachmentViewer(owner), mediaViewer);
  assert.deepEqual(
    await call(owner, "plugin.resolveAttachment", {
      attachmentId,
      includeSmallText: true,
    }),
    mediaViewer,
  );
  await assert.rejects(attachmentViewer(guest), notFound);
  const localDeniedPreview = await sessionCall(
    "session-a",
    member,
    "plugin.open",
    { pluginId: media.id, entrypoint: "preview", attachmentId },
  );
  await assert.rejects(
    sessionCall("session-a", member, "plugin.localFileScope", {
      viewId: localDeniedPreview.viewId,
      extension: "svg",
      projectIds: [pub.id],
    }),
    denied,
  );
  const attachedPreview = await call(member, "plugin.open", {
    pluginId: media.id,
    entrypoint: "preview",
    attachmentId,
  });
  const attachmentTargets = [
    { kind: "attachment", id: attachmentId },
    { kind: "attachment", id: randomUUID() },
  ];
  assert.deepEqual(
    (await resolve(member, attachedPreview, attachmentTargets)).items,
    [
      { found: true, kind: "file", name: "diagram.SVG", icon: "file-image" },
      { found: false },
    ],
  );
  await call(member, "plugin.closeView", { viewId: attachedPreview.viewId });
  await assert.rejects(
    resolve(member, attachedPreview, attachmentTargets),
    (e) => e.code === "forbidden",
  );
  const alt = structuredClone(staticManifest);
  alt.name = "aaa-picture";
  const altWork = alt.extensions["work-system"];
  altWork.fileTypes[0].extension = "svg";
  altWork.screens[0].extensions = ["svg"];
  const onlyPreview = structuredClone(alt);
  onlyPreview.extensions["work-system"].screens[0].type = "preview";
  revision = staticSource(onlyPreview);
  await assert.rejects(
    call(owner, "plugin.inspect", { projectId: pub.id, path: add.path }),
    (e) => e.code === "invalid_plugin",
  );
  revision = staticSource(alt);
  const alternative = await call(owner, "plugin.add", {
    projectId: pub.id,
    path: add.path,
  });
  assert.deepEqual(await attachmentViewer(member), mediaViewer);
  await call(owner, "plugin.setDefaultForExtension", {
    extension: "svg",
    kind: "file",
    pluginId: alternative.id,
  });
  const changed = {
    viewer: {
      pluginId: alternative.id,
      releaseId: alternative.activeReleaseId,
      preview: null,
    },
  };
  assert.deepEqual(await attachmentViewer(member), changed);
  const svgView = await sessionCall("session-a", member, "plugin.open", {
    pluginId: alternative.id,
    entrypoint: "file",
    projectId: pub.id,
    filePath: "images/edit.svg",
    fileSource: "local",
  });
  const svgCall = (name, args) =>
    sessionCall("session-a", member, name, { viewId: svgView.viewId, ...args });
  const plainPending = {
    revision: 7,
    ifMatch: "unchanged",
    contentHash: "2".repeat(64),
  };
  assert.deepEqual(
    (
      await svgCall("plugin.verifyView", {
        uri: svgView.hostContext.file.resourceUri,
        operation: "read",
      })
    ).writeRoot,
    { uri: svgView.hostContext.file.resourceUri, kind: "file" },
  );
  await svgCall("plugin.setEditing", {
    dirty: true,
    revision: 7,
    sourceKey,
    pending: plainPending,
  });
  await call(owner, "plugin.setEnabled", {
    pluginId: alternative.id,
    enabled: false,
  });
  const svgSave = {
    uri: svgView.hostContext.file.resourceUri,
    operation: "write",
    save: { sourceKey, writeId: randomUUID(), pending: plainPending },
  };
  await svgCall("plugin.verifyView", svgSave);
  for (const patch of [
    { ifMatch: "other" },
    { revision: 8 },
    { contentHash: "3".repeat(64) },
  ]) {
    await assert.rejects(
      svgCall("plugin.verifyView", {
        ...svgSave,
        save: {
          ...svgSave.save,
          writeId: randomUUID(),
          pending: { ...plainPending, ...patch },
        },
      }),
      (e) => e.code === "plugin_unavailable",
    );
  }
  await svgCall("plugin.finishWrite", { writeId: svgSave.save.writeId });
  await svgCall("plugin.setEditing", { dirty: false });

  assert.deepEqual(await attachmentViewer(member), mediaViewer);
  await call(owner, "plugin.setEnabled", {
    pluginId: alternative.id,
    enabled: true,
  });
  assert.deepEqual(await attachmentViewer(member), changed);
  await call(owner, "plugin.remove", { pluginId: alternative.id });
  assert.deepEqual(await attachmentViewer(member), mediaViewer);
  const openedMedia = await call(guest, "plugin.open", {
    pluginId: media.id,
    entrypoint: "preview",
    lines: { start: 2, end: 3 },
    heading: "Diagram",
    block: "section",
    page: 2,
    size: { width: 320, height: 160 },
    fileSource: "local",
    projectId: pub.id,
    filePath: "images/demo.png",
  });
  assert.equal(openedMedia.header, false);
  assert.deepEqual(
    (await resolve(guest, openedMedia, attachmentTargets)).items,
    [{ found: false }, { found: false }],
  );
  assert.deepEqual(openedMedia.input.size, { width: 320, height: 160 });
  assert.deepEqual(openedMedia.hostContext.file.lines, { start: 2, end: 3 });
  assert.deepEqual(
    [
      openedMedia.input.file.heading,
      openedMedia.input.file.block,
      openedMedia.input.file.page,
    ],
    ["Diagram", "section", 2],
  );
  assert.equal(openedMedia.hostContext.canComment, false);
  const imageAuthor = await sessionCall("session-a", member, "plugin.open", {
    pluginId: media.id,
    entrypoint: "file",
    fileSource: "local",
    projectId: pub.id,
    filePath: "images/demo.png",
  });
  const prepared = {
    phase: "prepare",
    operationId: randomUUID(),
    revision: 3,
    ifMatch: "etag",
    sourceKey: "a".repeat(64),
    contentHash: "b".repeat(64),
  };
  const assetInput = {
    viewId: imageAuthor.viewId,
    uri: imageAuthor.hostContext.file.resourceUri,
    operation: "write",
    purpose: "saveImage",
    asset: prepared,
  };
  const assetCall = (asset, overrides = {}) =>
    sessionCall("session-a", member, "plugin.verifyView", {
      ...assetInput,
      asset,
      ...overrides,
    });
  assert.ok((await assetCall(prepared)).writable);
  assert.ok((await assetCall(prepared)).writable);
  await assert.rejects(
    assetCall({ ...prepared, contentHash: "c".repeat(64) }),
    denied,
  );
  await assert.rejects(
    assetCall(prepared, { uri: "ws-file://PRA/images/assets/demo.png" }),
    denied,
  );
  await assert.rejects(assetCall(prepared, { purpose: undefined }), denied);
  await assert.rejects(assetCall(undefined), denied);
  await assert.rejects(
    sessionCall("session-b", member, "plugin.verifyView", assetInput),
    denied,
  );
  await assert.rejects(
    sessionCall("session-a", guest, "plugin.verifyView", assetInput),
    denied,
  );
  const commit = {
    phase: "commit",
    operationIds: [prepared.operationId],
    revision: 4,
    ifMatch: "etag",
    sourceKey: prepared.sourceKey,
    documentHash: "f".repeat(64),
  };
  const conflicted = (e) => e.code === "conflict";
  for (const delta of [
    { revision: 5 },
    { ifMatch: "other" },
    { sourceKey: "d".repeat(64) },
  ])
    await assert.rejects(assetCall({ ...commit, ...delta }), conflicted);
  const secondOp = { ...prepared, operationId: randomUUID() };
  await assetCall(secondOp);
  const group = {
    ...commit,
    operationIds: [prepared.operationId, secondOp.operationId],
  };
  await assetCall(group);
  await assetCall(group);
  await assert.rejects(assetCall(commit), conflicted);
  await assert.rejects(
    assetCall({ ...group, documentHash: "c".repeat(64) }),
    conflicted,
  );
  const late = randomUUID();
  await assetCall({ phase: "cancel", operationId: late });
  await assert.rejects(assetCall({ ...prepared, operationId: late }), denied);
  const canceled = randomUUID();
  await assetCall({ ...prepared, operationId: canceled });
  await assetCall({ phase: "cancel", operationId: canceled });
  await assetCall({ phase: "cancel", operationId: canceled });
  await assert.rejects(
    assetCall({ ...commit, operationIds: [canceled] }),
    conflicted,
  );
  const otherView = await sessionCall("session-a", member, "plugin.open", {
    pluginId: media.id,
    entrypoint: "file",
    fileSource: "local",
    projectId: pub.id,
    filePath: "images/demo.png",
  });
  await assert.rejects(assetCall(group, { viewId: otherView.viewId }), denied);
  await sessionCall("session-a", member, "plugin.closeView", {
    viewId: otherView.viewId,
  });
  const parentId = imageAuthor.viewId;
  const selected = "ws-file://PRA/images/local-movie.mp4";
  const childRequest = {
    pluginId: media.id,
    entrypoint: "preview",
    projectId: pub.id,
    fileSource: "local",
    filePath: "images/local-movie.mp4",
    parentViewId: parentId,
  };
  const parentCall = (name, input) =>
    sessionCall("session-a", member, name, { viewId: parentId, ...input });
  const mdParent = await sessionCall("session-a", member, "plugin.open", {
    pluginId: installedScreen.id,
    entrypoint: "file",
    fileSource: "local",
    projectId: pub.id,
    filePath: "notes/readme.md",
  });
  await assert.rejects(
    sessionCall("session-a", member, "plugin.open", {
      ...childRequest,
      parentViewId: mdParent.viewId,
    }),
    notFound,
  );
  await sessionCall("session-a", member, "plugin.selectFile", {
    viewId: mdParent.viewId,
    uri: selected,
    fileSource: "local",
  });
  const chosenChild = await sessionCall("session-a", member, "plugin.open", {
    ...childRequest,
    parentViewId: mdParent.viewId,
  });
  assert.equal(chosenChild.hostContext.file.resourceUri, selected);
  const child = await sessionCall(
    "session-a",
    member,
    "plugin.open",
    childRequest,
  );
  assert.equal(child.hostContext.file.writable, false);
  const childCall = (name, input = {}) =>
    sessionCall("session-a", member, name, { viewId: child.viewId, ...input });
  assert.equal(
    (
      await childCall("plugin.verifyView", {
        uri: selected,
        operation: "media",
      })
    ).writable,
    false,
  );
  await assert.rejects(
    childCall("plugin.verifyView", {
      uri: imageAuthor.hostContext.file.resourceUri,
      operation: "media",
    }),
    notFound,
  );
  await assert.rejects(
    sessionCall("session-a", member, "plugin.open", {
      ...childRequest,
      filePath: "images/demo.png",
    }),
    denied,
  );
  await assert.rejects(
    sessionCall("session-b", member, "plugin.open", childRequest),
    denied,
  );
  const pickedUri = "ws-file://PRA/images/transcript.txt";
  await assert.rejects(
    parentCall("plugin.verifyView", { uri: pickedUri, operation: "read" }),
    notFound,
  );
  await parentCall("plugin.selectFile", {
    uri: pickedUri,
    fileSource: "local",
  });
  assert.equal(
    (
      await parentCall("plugin.verifyView", {
        uri: pickedUri,
        operation: "read",
      })
    ).writable,
    false,
  );
  await assert.rejects(
    parentCall("plugin.verifyView", { uri: pickedUri, operation: "delete" }),
    denied,
  );
  await assert.rejects(
    childCall("plugin.selectFile", { uri: pickedUri, fileSource: "local" }),
    denied,
  );
  await parentCall("plugin.closeView", {});
  await assert.rejects(
    childCall("plugin.verifyView", { uri: selected, operation: "read" }),
    denied,
  );
  const sample = Buffer.from("0123456789");
  let bytesRead = 0,
    size = sample.length,
    mediaRevision = "fixture-version",
    status = 200;
  let largeBody = false;
  const provider = async () => ({
    sha: mediaRevision,
    size,
    open: async (range) => {
      bytesRead++;
      return new Response(
        largeBody
          ? Buffer.alloc(size, 1)
          : status === 416
            ? null
            : status === 206
              ? sample.subarray(range.start, range.end + 1)
              : sample,
        { status },
      );
    },
  });
  const at = (sessionId, callback) =>
    requests.run({ sessionId, origin: "http://fixture.test" }, () =>
      db.transaction((tx) => callback(context(tx, member))),
    );
  const bindRemoteMedia = (filePath) =>
    sessionCall("session-a", member, "plugin.bindDevView", {
      pluginId: "media",
      releaseId: "dev",
      deviceId: "alpha",
      entrypoint: "preview",
      projectId: pub.id,
      filePath,
      fileSource: "remote",
    });
  // CF-26: a device without a linked folder only gets server media URLs for images.
  const remoteVideo = await bindRemoteMedia("images/test.mp4");
  await assert.rejects(
    at("session-a", (ctx) =>
      issueMediaUrl(
        reg,
        ctx,
        remoteVideo.viewId,
        "ws-file://PRA/images/test.mp4",
        provider,
      ),
    ),
    folderRequired,
  );
  assert.equal(bytesRead, 0);
  const sourcePath = "images/test.png",
    uri = `ws-file://PRA/${sourcePath}`;
  const boundMedia = await bindRemoteMedia(sourcePath);
  const issue = () =>
    at("session-a", (ctx) =>
      issueMediaUrl(reg, ctx, boundMedia.viewId, uri, provider),
    );
  const grant = await issue();
  const request = (sessionId, method, range) =>
    at(sessionId, (ctx) =>
      mediaResponse(
        db,
        reg,
        ctx,
        new URL(grant.url).pathname.split("/").at(-1),
        new Request(grant.url, { method, headers: range ? { range } : {} }),
        provider,
      ),
    );
  assert.equal((await request("session-a", "HEAD")).status, 200);
  assert.equal(bytesRead, 0);
  for (status of [200, 206]) {
    const partial = await request("session-a", "GET", "bytes=2-5");
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), "2345");
  }
  status = 416;
  assert.equal((await request("session-a", "GET", "bytes=1-2")).status, 416);
  await assert.rejects(request("session-b", "HEAD"), denied);
  size = 5 * 1024 * 1024 + 1;
  await assert.rejects(request("session-a", "HEAD"), folderRequired);
  size = sample.length;
  mediaRevision = "changed";
  await assert.rejects(request("session-a", "GET"), denied);
  mediaRevision = "fixture-version";
  status = 200;
  largeBody = true;
  size = 256 * 1024;
  const inFlight = (await request("session-a", "GET")).body.getReader();
  assert.equal((await inFlight.read()).value.length, 96 * 1024);
  await db
    .update(projects)
    .set({ visibility: "private" })
    .where(eq(projects.id, pub.id));
  await db
    .delete(projectMembers)
    .where(eq(projectMembers.userId, member.memberId));
  await assert.rejects(inFlight.read(), notFound);
  largeBody = false;
  size = sample.length;
  await assert.rejects(request("session-a", "HEAD"), notFound);
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, pub.id));
  await db
    .insert(projectMembers)
    .values({ projectId: pub.id, userId: member.memberId, role: "member" });
  const html = join(folder, "viewer.html");
  await writeFile(
    html,
    `${await readFile(html, "utf8")}<!-- updated fixture -->`,
  );
  await assert.rejects(
    readIncluded("media", includedDir),
    (e) => e.code === "invalid_plugin",
  );
  await pack("c".repeat(40));
  await call(owner, "plugin.setDefaultForExtension", {
    kind: "file",
    extension: "md",
    pluginId: installedScreen.id,
  });
  // Simulate a disabled Included installation from an earlier server release.
  await db
    .update(plugins)
    .set({ enabled: false })
    .where(eq(plugins.id, media.id));
  await provisionExistingWorkspaces(db, includedDir);
  const updated = await call(guest, "plugin.get", { pluginId: media.id });
  assert.equal(updated.status, "enabled");
  assert.equal(updated.updateAvailable, false);
  assert.notEqual(updated.activeReleaseId, media.activeReleaseId);
  assert.equal(updated.activeReleaseId, updated.latestReleaseId);
  const typesAfterUpgrade = await db.transaction((tx) =>
    listActiveFileTypes(context(tx, owner)),
  );
  assert.equal(
    typesAfterUpgrade.find(
      (f) => f.kind === "file" && f.extension === "md" && f.isDefault,
    )?.pluginId,
    installedScreen.id,
  );
  const beforeRepeat = await builtins();
  const baselineTypes = typesAfterUpgrade;
  const originalManifest = await readFile(mediaManifest);
  for (const damage of ["extension", "preview", "global", "bytes"]) {
    const candidate = JSON.parse(originalManifest);
    const ws = candidate.extensions["work-system"];
    if (damage === "extension") {
      ws.fileTypes = ws.fileTypes.filter((f) => f.extension !== "flac");
      for (const screen of ws.screens)
        if (screen.extensions)
          screen.extensions = screen.extensions.filter((x) => x !== "flac");
    }
    if (damage === "preview")
      for (const screen of ws.screens)
        if (screen.type === "preview")
          screen.extensions = screen.extensions.filter((x) => x !== "wav");
    if (damage === "global")
      ws.screens = ws.screens.filter((x) => x.type !== "global");
    await writeFile(mediaManifest, JSON.stringify(candidate));
    await pack("d".repeat(40));
    if (damage === "bytes")
      await writeFile(
        mediaManifest,
        Buffer.concat([originalManifest, Buffer.from(" ")]),
      );
    await assert.rejects(provisionExistingWorkspaces(db, includedDir), {
      code: "invalid_plugin",
    });
    assert.deepEqual(await builtins(), beforeRepeat);
    assert.deepEqual(
      await db.transaction((tx) => listActiveFileTypes(context(tx, owner))),
      baselineTypes,
    );
  }
  await writeFile(mediaManifest, originalManifest);
  await pack("c".repeat(40));

  await provisionExistingWorkspaces(db, includedDir);
  assert.deepEqual(await builtins(), beforeRepeat);
  for (const actor of [owner, guest]) {
    for (const [command, input] of [
      ["plugin.setActiveRelease", { releaseId: media.activeReleaseId }],
      ["plugin.checkForUpdates", {}],
      ["plugin.setEnabled", { enabled: false }],
      ["plugin.remove", {}],
    ])
      await assert.rejects(
        call(actor, command, { pluginId: media.id, ...input }),
        denied,
      );
  }
  await symlink(html, join(folder, "linked.html"));
  await assert.rejects(
    readIncluded("media", includedDir),
    (e) => e.code === "invalid_plugin",
  );
  revision = staticSource({ ...staticManifest, name: "media" });
  await assert.rejects(
    call(owner, "plugin.add", { projectId: pub.id, path: add.path }),
    (e) => e.code === "name_taken",
  );
  // Each plugin records every tools/call in its own live runtime, including automatic opens.
  for (const hint of [false, undefined, true]) {
    revision = source(pub.id);
    const manifest = revision.files.find((f) => f.path === "plugin.json");
    const pkg = JSON.parse(manifest.bytes.toString());
    pkg.name = "preview-" + String(hint);
    manifest.bytes = Buffer.from(JSON.stringify(pkg));
    const worker = revision.files.find((f) => f.path === "server.mjs");
    worker.bytes = Buffer.from(
      worker.bytes
        .toString()
        .replace("const tools=[", "let calls=0;const tools=[")
        .replace(
          '{name:"open",inputSchema:',
          '{name:"open",annotations:' +
            JSON.stringify(hint === undefined ? {} : { readOnlyHint: hint }) +
            ",inputSchema:",
        )
        .replace(
          '"openai/ui":{entrypoints:',
          '"work-system/ui":{entrypoints:[{type:"preview",extensions:[".company"]}]},"openai/ui":{entrypoints:',
        )
        .replace(
          'else if(method==="tools/call"){',
          'else if(method==="tools/call"){calls++;',
        )
        .replace('text:"<p>CRM 1</p>"', 'text:"<p>Calls: "+calls+"</p>"'),
    );
    const installed = await call(member, "plugin.add", add);
    const request = {
      entrypoint: "preview",
      pluginId: installed.id,
      projectId: pub.id,
      filePath: "거래처/한빛.company",
      fileSource: "local",
      size: { width: 420 },
      heading: "History",
    };
    for (const opening of [1, 2]) {
      const opened = await call(member, "plugin.open", request);
      assert.deepEqual(opened.input, {
        file: {
          name: "한빛.company",
          resourceUri: fileUri("PRA", request.filePath),
          heading: "History",
        },
        size: { width: 420 },
      });
      assert.equal(opened.resource.uri, "ui://crm/main");
      assert.equal(
        opened.resource.text,
        "<p>Calls: " + (hint ? opening : 0) + "</p>",
      );
      assert.equal(opened.hostContext.file.writable, false);
      if (hint)
        assert.equal(
          opened.result.structuredContent.caller.id,
          member.memberId,
        );
      else {
        assert.equal(opened.result, null);
        await assert.rejects(
          call(member, "plugin.callTool", {
            viewId: opened.viewId,
            name: "open",
          }),
          denied,
        );
      }
    }
    await call(member, "plugin.remove", { pluginId: installed.id });
  }
  const crmPath = fileURLToPath(
    new URL(
      "../../../../local/skills/work-system-plugin/examples/crm/",
      import.meta.url,
    ),
  );
  const entries = await readdir(crmPath, {
    recursive: true,
    withFileTypes: true,
  });
  revision = {
    ...source(pub.id, "4"),
    files: await Promise.all(
      entries
        .filter((e) => e.isFile())
        .map(async (e) => {
          const absolute = join(e.parentPath, e.name);
          return {
            path: absolute.slice(crmPath.length),
            bytes: await readFile(absolute),
          };
        }),
    ),
  };
  const deviceCrm = await call(member, "plugin.add", {
    projectId: pub.id,
    path: "plugins/crm",
  });
  assert.equal(deviceCrm.runOn, "device");
  await call(member, "plugin.remove", { pluginId: deviceCrm.id });
  const crm = await call(member, "plugin.add", {
    projectId: pub.id,
    path: "plugins/crm",
    runOn: "server",
  });
  for (const entrypoint of ["file", "preview"]) {
    const opened = await call(member, "plugin.open", {
      entrypoint,
      pluginId: crm.id,
      projectId: pub.id,
      filePath: "거래처/한빛.company",
      fileSource: "local",
    });
    assert.equal(opened.hostContext.file.writable, entrypoint === "file");
    assert.ok(opened.resource.text.length > 0);
  }
  await exerciseFileTypeIcons({
    db,
    call,
    owner,
    member,
    guest,
    publicId: pub.id,
    privateId: priv.id,
    crm,
    source: revision,
    useSource: (next) => {
      revision = next;
    },
    paths: previewPaths,
  });
  await exerciseLocalFileScope({
    db,
    call,
    member,
    guest,
    publicProject: pub,
    privateProject: priv,
    crm,
    source: revision,
    useSource: (next) => {
      revision = next;
    },
  });
});
