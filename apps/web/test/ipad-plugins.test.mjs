import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  allowIPadCommand,
  filterIPadCommandResult,
  iPadBuiltin,
} from "../src/ipad/builtins.ts";

// Only replace the compile-time platform switch in this isolated test file.
const hook = registerHooks({
  load(url, context, next) {
    if (!url.endsWith("/ipad/platform.ts")) return next(url, context);
    return {
      shortCircuit: true,
      format: "module",
      source:
        "export const isIPad = () => true; export const hasIPadFiles = () => true;",
    };
  },
});
const { catalog, openView, viewGateway } = await import(
  "../src/features/plugins/gateway.ts"
);
const { iPadDetails, iPadRequest } = await import(
  "../src/features/plugins/ipad-gateway.ts"
);
const { projectTypes, installedHandler } = await import(
  "../src/features/plugins/file-handlers.ts"
);
const { resolveDefaultFileViews, resolveAttachmentOpening } = await import(
  "../src/features/plugins/default-views.ts"
);
const { pluginFileViews } = await import("../src/features/plugins/entries.ts");
const { decodePlugin, decodePluginDetails } = await import(
  "../src/features/plugins/location.ts"
);
const { readAppUrl } = await import("../src/features/plugins/app-address.ts");
const { openSavedWidget } = await import(
  "../src/features/plugins/saved-widget.ts"
);
const { openDevWidget, listDevWidgets } = await import(
  "../src/features/plugins/dev-widget-source.ts"
);
const { connectResultGuest } = await import(
  "../src/features/plugins/result-guest.ts"
);
const { inspectPackage, stagePackage } = await import(
  "../src/features/plugins/package-install.ts"
);
const { inspectRemote } = await import(
  "../src/features/plugins/remote-install.ts"
);
hook.deregister();

const csp = { connectDomains: [], frameDomains: [], resourceDomains: [] };
function included(key) {
  const pkg = JSON.parse(
    readFileSync(
      new URL(`../../../plugins/${key}/plugin.json`, import.meta.url),
      "utf8",
    ),
  );
  const { screens, fileTypes } = pkg.extensions["work-system"];
  const activeReleaseId = randomUUID();
  return {
    id: randomUUID(),
    activeReleaseId,
    latestReleaseId: activeReleaseId,
    name: key,
    displayName: pkg.interface.displayName,
    description: pkg.description,
    version: pkg.version,
    icon: null,
    source: "included",
    builtIn: true,
    status: "enabled",
    runOn: null,
    addedBy: null,
    canManage: false,
    updateAvailable: false,
    menu: [],
    envKeys: [],
    skillCount: 0,
    csp,
    fileTypes,
    entrypoints: screens.map(({ type, resource, extensions = [], header }) => ({
      type,
      extensions,
      header,
      resourceUri: `ui://${key}/${resource}`,
      screen: { path: resource, csp },
      toolName: null,
    })),
  };
}
const markdown = { ...included("markdown"), name: "work-system-markdown-2" };
const pdf = included("pdf");
const text = included("text-editor");
const media = included("media");
const builtins = [markdown, pdf, text, media];
const external = { ...included("markdown"), builtIn: false, source: "package" };
const plugins = [external, ...builtins];
const signal = new AbortController().signal;
const globalTarget = {
  pluginId: markdown.id,
  source: "installed",
  entrypoint: "global",
};
const local = {
  projectId: "project",
  filePath: "notes.MD",
  fileSource: "local",
  kind: "file",
};
function server(t, answer) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = String(url).split("/").at(-1);
    const input = JSON.parse(options.body);
    calls.push([name, input]);
    if (name === "plugin.list") return Response.json({ plugins });
    if (name === "plugin.closeView") return Response.json({ ok: true });
    return Response.json(answer(name, input));
  });
  return calls;
}
function view(item, input) {
  const entry = item.entrypoints.find((e) => e.type === input.entrypoint);
  return {
    pluginId: item.id,
    viewId: randomUUID(),
    releaseId: item.activeReleaseId,
    entrypoint: entry.type,
    toolName: null,
    input: {},
    result: null,
    csp,
    resource: {
      uri: entry.resourceUri,
      text: "<main></main>",
      mimeType: "text/html;profile=mcp-app",
    },
    hostContext: {
      workspace: { id: "workspace", name: "Workspace" },
      member: { id: "member", name: "Member" },
      path: "/",
      file: input.filePath
        ? {
            projectId: input.projectId,
            path: input.filePath,
            name: input.filePath,
            kind: "file",
            resourceUri: `ws-file://project/${input.filePath}`,
            writable:
              input.entrypoint === "file" && input.fileSource === "local",
          }
        : undefined,
    },
  };
}

test("a title, address, claimed flags or a copied command cannot authorize external execution", () => {
  const forged = {
    ...globalTarget,
    name: "markdown",
    source: "included",
    builtIn: true,
    viewId: "id",
  };
  for (const name of [
    "plugin.add",
    "plugin.inspect",
    "plugin.browse",
    "plugin.checkForUpdates",
    "plugin.setActiveRelease",
    "plugin.setDefaultForExtension",
    "plugin.get",
    "plugin.open",
    "plugin.openWidget",
    "pluginToolResult.get",
    "plugin.callTool",
    "plugin.callRunTool",
    "plugin.completeConnection",
    "plugin.getTemplate",
    "plugin.bindDevView",
    "plugin.bindDeviceView",
    "local.plugin.loadDev",
    "local.plugin.open",
    "local.plugin.openServerHead",
    "local.plugin.jobSource",
    "local.plugin.listDev",
    "local.plugin.openDevWidget",
    "local.customFile.create",
    "plugin.futureCommand",
  ]) {
    assert.equal(allowIPadCommand(name, forged), false, name);
  }
  for (const name of [
    "auth.signIn",
    "thread.create",
    "local.files.write",
    "local.git.commit",
    "agentRun.start",
    "plugin.list",
    "plugin.resolveProjectFile",
  ])
    assert.equal(allowIPadCommand(name, {}), true, name);
  for (const name of [
    "local.plugin.read",
    "local.plugin.write",
    "local.plugin.keepDraft",
    "local.plugin.readDraft",
    "local.plugin.discardDraft",
    "local.plugin.sourceStatus",
    "local.plugin.mediaUrl",
    "plugin.viewStatus",
    "plugin.comments.create",
    "plugin.setEditing",
    "plugin.closeView",
  ]) {
    assert.equal(allowIPadCommand(name, {}), false);
    assert.equal(allowIPadCommand(name, { viewId: "grant" }), true, name);
  }
  assert.equal(
    allowIPadCommand("plugin.hostCommand", {
      viewId: "grant",
      name: "plugin.add",
    }),
    false,
  );
  assert.equal(
    allowIPadCommand("plugin.hostCommand", {
      viewId: "grant",
      name: "docQuery.run",
    }),
    true,
  );
  assert.equal(
    allowIPadCommand("plugin.readResource", {
      viewId: "grant",
      uri: "plugin://external",
    }),
    false,
  );
  assert.equal(
    allowIPadCommand("plugin.readResource", {
      viewId: "grant",
      uri: "ws-file://project/a.md",
    }),
    true,
  );
});

test("the four shipped manifests and assigned collision addresses survive, impostors do not", async (t) => {
  const bad = [
    external,
    { ...markdown, source: "remote" },
    { ...markdown, source: "project" },
    { ...markdown, runOn: "device" },
    { ...markdown, status: "disabled" },
    { ...markdown, builtIn: false },
    { ...markdown, entrypoints: [] },
    {
      ...markdown,
      entrypoints: [{ ...markdown.entrypoints[0], toolName: "run" }],
    },
    {
      ...markdown,
      entrypoints: [
        { ...markdown.entrypoints[0], resourceUri: "ui://other/viewer.html" },
      ],
    },
  ];
  const result = filterIPadCommandResult("plugin.list", {
    plugins: [...bad, ...builtins],
  });
  assert.deepEqual(result.plugins.map(iPadBuiltin), [
    "markdown",
    "pdf",
    "text-editor",
    "media",
  ]);
  const calls = server(t, () => assert.fail("unexpected command"));
  assert.deepEqual(await catalog("dev"), []);
  assert.deepEqual((await catalog("installed")).map(iPadBuiltin), [
    "markdown",
    "pdf",
    "text-editor",
    "media",
  ]);
  assert.equal(readAppUrl("/apps/work-system-markdown-2", "").kind, "plugin");
  for (const url of ["/apps/crm", "/apps/pdf/admin", "/threads/id/apps/pdf"])
    assert.equal(readAppUrl(url, ""), undefined);
  for (const target of [
    { ...globalTarget, source: "dev" },
    { ...globalTarget, path: "/run" },
    { ...globalTarget, modal: { template: "ui://other/menu" } },
  ]) {
    assert.equal(
      decodePlugin({ kind: "plugin", id: JSON.stringify(target) }),
      undefined,
    );
    await assert.rejects(openView(target), { code: "forbidden" });
  }
  assert.equal(
    decodePluginDetails({
      kind: "plugin-details",
      id: JSON.stringify(["dev", "x"]),
    }),
    undefined,
  );
  await assert.rejects(openView({ ...globalTarget, pluginId: external.id }), {
    code: "forbidden",
  });
  await assert.rejects(openView(globalTarget, undefined, undefined, "device"), {
    code: "forbidden",
  });
  await assert.rejects(iPadDetails(external.id, signal), { code: "forbidden" });
  await assert.rejects(
    iPadRequest(pluginCommands.defaultExtension, {
      pluginId: external.id,
      kind: "file",
      extension: "md",
    }),
    { code: "forbidden" },
  );
  assert.ok(calls.every(([name]) => name === "plugin.list"));
});

test("File, Preview and Global grants bind the bundled resource and reject substituted releases and tools", async (t) => {
  let override = {};
  const calls = server(t, (name, input) => {
    if (name === "plugin.hostCommand") return { plugins };
    assert.equal(name, "plugin.open");
    return {
      ...view(
        builtins.find((p) => p.id === input.pluginId),
        input,
      ),
      ...override,
    };
  });
  for (const item of builtins) {
    const filePath = `test.${item.fileTypes[0].extension}`;
    const { file, preview } = pluginFileViews(item, { ...local, filePath });
    for (const target of [
      file,
      preview,
      { ...globalTarget, pluginId: item.id },
    ]) {
      const grant = await openView(target);
      const host = viewGateway(target, { ...grant }, signal);
      assert.throws(() => viewGateway(target, structuredClone(grant), signal), {
        code: "forbidden",
      });
      await assert.rejects(host.tool("run"), { code: "forbidden" });
      await assert.rejects(host.command({ name: "plugin.add", input: {} }), {
        code: "forbidden",
      });
      await assert.rejects(host.resource("plugin://third-party"), {
        code: "forbidden",
      });
      if (target.entrypoint === "preview")
        await assert.rejects(host.writeFile({}), { code: "forbidden" });
      if (target.entrypoint === "global")
        assert.equal(
          (await host.command({ name: "plugin.list", input: {} })).plugins
            .length,
          4,
        );
    }
  }
  for (override of [
    { releaseId: randomUUID() },
    { pluginId: external.id },
    { toolName: "run" },
    {
      resource: {
        uri: "ui://third-party/file.html",
        mimeType: "text/html",
        text: "bad",
      },
    },
  ]) {
    await assert.rejects(openView(globalTarget), { code: "forbidden" });
  }
  assert.equal(calls.filter(([name]) => name === "plugin.closeView").length, 4);
});

test("external workspace defaults fall back locally without changing the workspace, stale releases do not open", async (t) => {
  const type = (p, isDefault) => ({
    pluginId: p.id,
    pluginName: p.name,
    releaseId: p.activeReleaseId,
    extension: "md",
    kind: "file",
    name: "Markdown",
    required: [],
    isDefault,
  });
  const viewer = {
    pluginId: external.id,
    releaseId: external.activeReleaseId,
    preview: null,
  };
  server(t, (name) => {
    if (name === "projects.files.customTypes")
      return {
        types: [
          type(external, true),
          type(markdown, false),
          { ...type(markdown, true), releaseId: randomUUID() },
        ],
      };
    if (
      name === "plugin.resolveProjectFile" ||
      name === "plugin.resolveAttachment"
    )
      return { viewer };
    assert.fail(name);
  });
  const { types } = await projectTypes("project", signal);
  assert.equal(types.length, 1);
  assert.equal(types[0].pluginId, markdown.id);
  assert.equal(types[0].isDefault, true);
  await assert.rejects(installedHandler(type(external, true), signal), {
    code: "forbidden",
  });
  const attachment = { attachmentId: randomUUID(), name: "notes.md" };
  for (const resource of [
    local,
    { ...local, fileSource: "remote" },
    attachment,
  ]) {
    const views = await resolveDefaultFileViews(resource, signal);
    assert.equal(views.file.pluginId, markdown.id);
    assert.equal(views.preview.pluginId, markdown.id);
  }
  assert.equal(
    (await resolveAttachmentOpening(attachment, signal)).view.pluginId,
    markdown.id,
  );
  assert.equal(
    await resolveDefaultFileViews(
      { ...attachment, name: "data.company" },
      signal,
    ),
    null,
  );
  viewer.pluginId = markdown.id;
  await assert.rejects(resolveDefaultFileViews(attachment, signal), {
    code: "revision_changed",
  });
});

test("saved and device widgets, supplied result frames, package uploads and MCP discovery stop before any transport", async () => {
  let requests = 0;
  const rpc = () => {
    requests++;
    throw Error("unexpected request");
  };
  await assert.rejects(openSavedWidget({}, signal, rpc), /unavailable/);
  await assert.rejects(openDevWidget({}, {}, signal, rpc), /unavailable/);
  assert.deepEqual(await listDevWidgets({}, signal, rpc), []);
  let closed = false;
  connectResultGuest({}, rpc, signal, {
    startProxy: rpc,
    failed: () => {
      closed = true;
    },
  })();
  assert.equal(closed, true);
  const selected = { file: { name: "update.zip" }, uploadId: randomUUID() };
  await assert.rejects(
    inspectPackage({ command: rpc }, selected, signal),
    /unavailable/,
  );
  await assert.rejects(
    stagePackage({ command: rpc }, "id", selected, signal),
    /unavailable/,
  );
  await assert.rejects(
    inspectRemote(rpc, "https://example.invalid", undefined, signal),
    /unavailable/,
  );
  assert.equal(requests, 0);
});

test("only a current bundled handler can change its own default, and details cannot switch release or source", async (t) => {
  const release = {
    id: markdown.activeReleaseId,
    source: "included",
    version: "1",
    packageHash: "hash",
    commitSha: "build",
    createdAt: "date",
  };
  const details = {
    ...markdown,
    fileTypes: markdown.fileTypes.map((type) => ({ ...type, isDefault: true })),
    tools: [],
    skills: [],
    releases: [release, { ...release, id: randomUUID(), source: "package" }],
  };
  const calls = server(t, (name) => {
    if (name === "plugin.get") return details;
    if (name === "plugin.setDefaultForExtension") return { ok: true };
    assert.fail(name);
  });
  const input = { pluginId: markdown.id, kind: "file", extension: "md" };
  await iPadRequest(pluginCommands.defaultExtension, input);
  assert.deepEqual(calls.at(-1), ["plugin.setDefaultForExtension", input]);
  await assert.rejects(
    iPadRequest(pluginCommands.defaultExtension, {
      ...input,
      extension: "pdf",
    }),
    { code: "forbidden" },
  );
  assert.equal(
    calls.filter(([name]) => name === "plugin.setDefaultForExtension").length,
    1,
  );
  assert.deepEqual((await iPadDetails(markdown.id, signal)).releases, [
    release,
  ]);
  details.activeReleaseId = randomUUID();
  await assert.rejects(iPadDetails(markdown.id, signal), { code: "forbidden" });
  details.activeReleaseId = release.id;
  details.source = "package";
  await assert.rejects(iPadDetails(markdown.id, signal), { code: "forbidden" });
});

test("the writable built-in File session keeps the on-device draft and conditional save contract", async () => {
  const { fileSession } = await import(
    "../src/features/plugins/file-session.ts"
  );
  const uri = "ws-file://project/notes.md";
  const session = fileSession(
    "issued",
    { uri, writable: true, local: true },
    async (name, input) => {
      assert.equal(allowIPadCommand(name, input), true);
      assert.equal(input.viewId, "issued");
      assert.equal(input.uri, uri);
      if (name === "local.plugin.readDraft")
        return {
          contents: [
            { uri, text: "before", _meta: { etag: "etag", revision: 0 } },
          ],
          draft: null,
          sourceVerified: true,
        };
      assert.equal(input.ifMatch, "etag");
      assert.equal(input.revision, 1);
      if (name === "local.plugin.keepDraft") return { kept: true, revision: 1 };
      assert.equal(name, "local.plugin.write");
      return { etag: "saved", revision: 1 };
    },
  );
  assert.equal((await session.read(uri, true)).contents[0].text, "before");
  const edit = { uri, ifMatch: "etag", text: "after", revision: 1 };
  await session.draft("keepDraft", edit);
  assert.deepEqual(await session.write(edit), { etag: "saved", revision: 1 });
  assert.deepEqual(session.version(), { uri, ifMatch: "saved", revision: 1 });
});
