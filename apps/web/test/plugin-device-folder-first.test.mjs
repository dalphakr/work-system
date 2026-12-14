import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { requestCommand } from "../src/api.ts";
import {
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
} from "../src/features/local/client.ts";
import { resolveDefaultFileViews } from "../src/features/plugins/default-views.ts";
import {
  defaultPreviewQueries,
  defaultPreviewStep,
  deviceFolderTreeState,
  needsDeviceFolderCheck,
  pluginSurfaceDeviceFolder,
} from "../src/features/plugins/device-folder-gate.ts";
import { reviewDevicePermission } from "../src/features/plugins/device-permission.ts";
import { catalog } from "../src/features/plugins/gateway.ts";

const crmId = "11111111-1111-4111-8111-111111111111";
const releaseId = "22222222-2222-4222-8222-222222222222";
const projectId = "project-a";
const companyPath = "거래처/한빛.company";
const session = {
  workspace: { id: "ws-1", name: "Workspace", slug: "ws" },
  member: { id: "member-c", name: "James", role: "member", active: true },
};

const crmItem = {
  id: crmId,
  name: "crm",
  displayName: "CRM",
  description: "CRM plugin",
  version: "0.1.0",
  icon: null,
  fileTypes: [
    { extension: "company", name: "Company", kind: "folder", isDefault: true },
  ],
  menu: [],
  entrypoints: [
    {
      type: "file",
      header: true,
      toolName: "view",
      resourceUri: "ui://crm/file",
      extensions: ["company"],
    },
    {
      type: "preview",
      header: true,
      toolName: "preview",
      resourceUri: "ui://crm/preview",
      extensions: ["company"],
    },
  ],
  runOn: "device",
  envKeys: [],
  skillCount: 0,
  csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
  activeReleaseId: releaseId,
  latestReleaseId: releaseId,
  status: "enabled",
  addedBy: "owner-1",
  source: "project",
  canManage: false,
  updateAvailable: false,
  tools: [],
  skills: [],
  releases: [],
  builtIn: false,
};

function setupWindow(t, withLocalRuntime = true) {
  const previous = globalThis.window;
  globalThis.window = {
    location: new URL("https://workspace.test/"),
    ...(withLocalRuntime && {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:43210",
          token: "fixture",
        }),
      },
    }),
  };
  t.after(() => {
    globalThis.window = previous;
  });
}

function mockBackend(t, config) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (rawUrl, init) => {
    const url = typeof rawUrl === "string" ? rawUrl : rawUrl.href;
    const name = decodeURIComponent(url.split("/").at(-1) ?? "");
    const input = init?.body ? JSON.parse(init.body) : {};
    calls.push({ name, input });
    if (name === "plugin.list") {
      return Response.json({
        plugins: [{ ...crmItem, runOn: config.runOn ?? "device" }],
      });
    }
    if (name === "plugin.get") {
      return Response.json({ ...crmItem, runOn: config.runOn ?? "device" });
    }
    if (name === "plugin.resolveProjectFile") {
      return Response.json({
        viewer: {
          pluginId: crmId,
          releaseId,
          preview: config.preview === false ? null : { header: true },
        },
      });
    }
    if (name === "projects.files.customTypes") {
      return Response.json({
        types: [
          {
            pluginId: crmId,
            pluginName: "crm",
            releaseId,
            kind: "folder",
            name: "Company",
            extension: "company",
            required: ["profile.json"],
            isDefault: true,
          },
        ],
      });
    }
    if (name === "local.files.listTree") {
      if (config.tree === "error") {
        return Response.json(
          { error: { code: "internal", message: "Tree lookup failed" } },
          { status: 500 },
        );
      }
      if (config.tree === "local") {
        return Response.json({
          branch: "main",
          paths: [`${companyPath}/profile.json`],
          changes: [],
        });
      }
      return Response.json(
        { error: { code: "not_connected", message: "Not connected" } },
        { status: 409 },
      );
    }
    if (name === "projects.files.listTree") {
      if (config.tree === "error") {
        return Response.json(
          { error: { code: "internal", message: "Remote tree failed" } },
          { status: 500 },
        );
      }
      return Response.json({
        paths: [`${companyPath}/profile.json`],
        changes: [],
      });
    }
    if (name === "local.plugin.deviceStatus") {
      return Response.json({
        pluginId: crmId,
        releaseId,
        pluginName: "crm",
        command: "node",
        args: ["server.mjs"],
        cwd: "",
        source: "Project A · plugins/crm",
        addedBy: "Jinsu Choi",
        globalStatus: "present",
        allowed: config.allowed ?? false,
        missingEnv: [],
      });
    }
    throw new Error(`Unexpected command: ${name}`);
  });
  return calls;
}

// Mirrors apps/web/src/features/local/file-data.ts (`fileTreeQuery`) without
// pulling Vite-only @work-system/ui imports into Node's test runner.
function listKey(s, id) {
  return ["file-tree", s.workspace.id, s.member.id, id];
}

function fileTreeQuery(s, id) {
  return {
    queryKey: listKey(s, id),
    enabled: !!id,
    queryFn: async () => {
      if (hasLocalRuntime()) {
        try {
          return {
            ...(await localCommand("local.files.listTree", { projectId: id })),
            local: true,
          };
        } catch (e) {
          if (!(e instanceof LocalCommandError) || e.code !== "not_connected")
            throw e;
        }
      }
      return {
        ...(await requestCommand("projects.files.listTree", { projectId: id })),
        local: false,
      };
    },
  };
}

async function fetchTreeState(client, project) {
  try {
    const data = await client.fetchQuery(fileTreeQuery(session, project));
    return { isPending: false, isSuccess: true, local: data.local };
  } catch {
    return { isPending: false, isSuccess: false, local: undefined };
  }
}

async function awaitFirstPrompt(pluginId, memberId) {
  const controller = new AbortController();
  let shown;
  const ready = reviewDevicePermission(
    pluginId,
    controller.signal,
    (prompt) => {
      if (prompt) {
        shown = prompt;
        controller.abort();
      }
    },
    memberId,
  );
  await assert.rejects(ready, { name: "AbortError" });
  return shown;
}

// ---------------------------------------------------------------------------
// Path 1: PluginSurface direct file tab (07 CF-26)
// ---------------------------------------------------------------------------

test("PluginSurface direct file tab: no local folder and no permission shows CF-26 link-folder notice before permission", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());

  for (const allowed of [false, true]) {
    client.clear();
    const calls = mockBackend(t, { tree: "remote", allowed });

    // While fileTreeQuery is still pending, permission must not run yet.
    const pending = pluginSurfaceDeviceFolder({
      device: true,
      projectFile: true,
      localRuntime: true,
      existing: false,
      missing: false,
      unavailable: false,
      tree: { isPending: true, isSuccess: false },
      viewFolderRequired: false,
    });
    assert.equal(pending.checkFolder, true);
    assert.equal(pending.folderGate, "checking");
    assert.equal(pending.checkPermission, false);
    assert.equal(pending.folderRequired, false);

    const tree = await fetchTreeState(client, projectId);
    const settled = pluginSurfaceDeviceFolder({
      device: true,
      projectFile: true,
      localRuntime: true,
      existing: false,
      missing: false,
      unavailable: false,
      tree,
      viewFolderRequired: false,
    });
    assert.equal(settled.folderGate, "link-folder");
    assert.equal(settled.folderRequired, true);
    assert.equal(settled.checkPermission, false);
    assert.equal(
      calls.some((c) => c.name === "local.plugin.deviceStatus"),
      false,
    );
  }
});

test("PluginSurface direct file tab: linked local folder and no permission runs device permission prompt", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());
  const calls = mockBackend(t, { tree: "local", allowed: false });

  const tree = await fetchTreeState(client, projectId);
  assert.equal(tree.local, true);

  const settled = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: true,
    localRuntime: true,
    existing: false,
    missing: false,
    unavailable: false,
    tree,
    viewFolderRequired: false,
  });
  assert.equal(settled.folderGate, "allow");
  assert.equal(settled.folderRequired, false);
  assert.equal(settled.checkPermission, true);

  const prompt = await awaitFirstPrompt(crmId, session.member.id);
  assert.ok(prompt);
  assert.equal(prompt.status.pluginName, "crm");
  assert.equal(prompt.status.allowed, false);
  assert.equal(
    calls.some((c) => c.name === "local.plugin.deviceStatus"),
    true,
  );
});

test("PluginSurface direct file tab: linking folder transitions from link-folder to permission check", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());
  const state = { tree: "remote", allowed: false };
  mockBackend(t, state);

  const before = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: true,
    localRuntime: true,
    existing: false,
    missing: false,
    unavailable: false,
    tree: await fetchTreeState(client, projectId),
    viewFolderRequired: false,
  });
  assert.equal(before.folderRequired, true);
  assert.equal(before.checkPermission, false);

  // User links the local folder and useLinkFolder invalidates listKey.
  state.tree = "local";
  await client.invalidateQueries({ queryKey: listKey(session, projectId) });

  const after = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: true,
    localRuntime: true,
    existing: false,
    missing: false,
    unavailable: false,
    tree: await fetchTreeState(client, projectId),
    viewFolderRequired: false,
  });
  assert.equal(after.folderRequired, false);
  assert.equal(after.checkPermission, true);
});

test("PluginSurface direct file tab: folder lookup failure falls through to device permission", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());
  mockBackend(t, { tree: "error", allowed: false });

  const tree = await fetchTreeState(client, projectId);
  assert.equal(tree.isSuccess, false);

  const settled = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: true,
    localRuntime: true,
    existing: false,
    missing: false,
    unavailable: false,
    tree,
    viewFolderRequired: false,
  });
  assert.equal(settled.folderGate, "allow");
  assert.equal(settled.folderRequired, false);
  assert.equal(settled.checkPermission, true);

  const prompt = await awaitFirstPrompt(crmId, session.member.id);
  assert.ok(prompt);
  assert.equal(prompt.status.pluginName, "crm");
});

test("PluginSurface skips folder gate for non-project screens, non-device plugins, and disconnected runtime", () => {
  // Global screen on a device without a linked folder still prompts Allow (07 3.13).
  const globalScreen = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: false,
    localRuntime: true,
    existing: false,
    missing: false,
    unavailable: false,
    tree: { isPending: false, isSuccess: true, local: false },
    viewFolderRequired: false,
  });
  assert.equal(globalScreen.checkFolder, false);
  assert.equal(globalScreen.folderGate, "skip");
  assert.equal(globalScreen.folderRequired, false);
  assert.equal(globalScreen.checkPermission, true);

  // Without local runtime, keep runtime-disconnected instead of link-folder.
  const disconnected = pluginSurfaceDeviceFolder({
    device: true,
    projectFile: true,
    localRuntime: false,
    existing: false,
    missing: false,
    unavailable: true,
    tree: { isPending: false, isSuccess: true, local: false },
    viewFolderRequired: false,
  });
  assert.equal(disconnected.checkFolder, false);
  assert.equal(disconnected.folderGate, "skip");
  assert.equal(disconnected.folderRequired, false);
  assert.equal(disconnected.checkPermission, false);

  // Server plugin skips the pre-permission device folder check.
  assert.equal(
    needsDeviceFolderCheck({
      device: false,
      projectFile: true,
      localRuntime: true,
    }),
    false,
  );
});

// ---------------------------------------------------------------------------
// Path 2: DefaultPluginPreview thread body embed (06 FM-10, 07 CF-26)
// ---------------------------------------------------------------------------

test("DefaultPluginPreview thread embed: no local folder and no permission shows file chip before permission", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());

  for (const allowed of [false, true]) {
    client.clear();
    const calls = mockBackend(t, { tree: "remote", allowed });
    const views = await resolveDefaultFileViews({
      projectId,
      filePath: companyPath,
      fileSource: "remote",
      kind: "folder",
    });
    assert.ok(views?.preview);
    assert.equal(views.device, undefined);

    // Before catalog resolves, DefaultPluginPreview waits in loading instead of mounting PluginSurface.
    const beforeCatalog = defaultPreviewStep({
      resolution: { views },
      projectFile: true,
      localRuntime: true,
      catalog: { isPending: true, isSuccess: false },
      tree: { isPending: true, isSuccess: false },
    });
    assert.equal(beforeCatalog.needsCatalog, true);
    assert.equal(beforeCatalog.mode, "loading");

    const installed = await catalog("installed");
    const plugin = installed.find((row) => row.id === views.preview.pluginId);
    const catalogState = {
      isPending: false,
      isSuccess: true,
      runOn: plugin?.runOn,
    };
    const queries = defaultPreviewQueries({
      views,
      projectFile: true,
      localRuntime: true,
      catalog: catalogState,
    });
    assert.equal(queries.checkFolder, true);

    // While fileTreeQuery is pending, still loading (never mounts PluginSurface).
    const pendingTree = defaultPreviewStep({
      resolution: { views },
      projectFile: true,
      localRuntime: true,
      catalog: catalogState,
      tree: { isPending: true, isSuccess: false },
    });
    assert.equal(pendingTree.mode, "loading");

    const tree = await fetchTreeState(client, projectId);
    const settled = defaultPreviewStep({
      resolution: { views },
      projectFile: true,
      localRuntime: true,
      catalog: catalogState,
      tree,
    });
    assert.equal(settled.folderGate, "link-folder");
    assert.equal(settled.mode, "chip");
    assert.equal(
      calls.some((c) => c.name === "local.plugin.deviceStatus"),
      false,
    );
  }
});

test("DefaultPluginPreview thread embed: linked local folder and no permission mounts PluginSurface for permission", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());

  for (const resource of [
    {
      projectId,
      filePath: companyPath,
      fileSource: "local",
      kind: "folder",
    },
    {
      projectId,
      filePath: companyPath,
      fileSource: "local",
      kind: "folder",
      ref: "a".repeat(40),
    },
  ]) {
    client.clear();
    const calls = mockBackend(t, { tree: "local", allowed: false });
    const views = await resolveDefaultFileViews(resource);
    assert.ok(views?.preview);

    const { needsCatalog } = defaultPreviewQueries({
      views,
      projectFile: true,
      localRuntime: true,
    });
    const catalogState = needsCatalog
      ? {
          isPending: false,
          isSuccess: true,
          runOn: (await catalog("installed")).find(
            (row) => row.id === views.preview.pluginId,
          )?.runOn,
        }
      : { isPending: false, isSuccess: false, runOn: undefined };

    const tree = await fetchTreeState(client, projectId);
    assert.equal(tree.local, true);

    const settled = defaultPreviewStep({
      resolution: { views },
      projectFile: true,
      localRuntime: true,
      catalog: catalogState,
      tree,
    });
    assert.equal(settled.folderGate, "allow");
    assert.equal(settled.mode, "surface");

    // PluginSurface then enters device permission review.
    const surface = pluginSurfaceDeviceFolder({
      device: true,
      projectFile: true,
      localRuntime: true,
      existing: false,
      missing: false,
      unavailable: false,
      tree,
      viewFolderRequired: false,
    });
    assert.equal(surface.checkPermission, true);
    const prompt = await awaitFirstPrompt(crmId, session.member.id);
    assert.ok(prompt);
    assert.equal(prompt.status.pluginName, "crm");
    assert.equal(
      calls.some((c) => c.name === "local.plugin.deviceStatus"),
      true,
    );
  }
});

test("DefaultPluginPreview thread embed: folder lookup failure falls through to surface permission check", async (t) => {
  setupWindow(t, true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  t.after(() => client.clear());
  mockBackend(t, { tree: "error", allowed: false });

  const views = await resolveDefaultFileViews({
    projectId,
    filePath: companyPath,
    fileSource: "remote",
    kind: "folder",
  });
  assert.ok(views?.preview);
  const installed = await catalog("installed");
  const plugin = installed.find((row) => row.id === views.preview.pluginId);
  const tree = await fetchTreeState(client, projectId);
  assert.equal(tree.isSuccess, false);

  const settled = defaultPreviewStep({
    resolution: { views },
    projectFile: true,
    localRuntime: true,
    catalog: { isPending: false, isSuccess: true, runOn: plugin?.runOn },
    tree,
  });
  assert.equal(settled.folderGate, "allow");
  assert.equal(settled.mode, "surface");

  // A child QueryObserver refetching an errored fileTreeQuery must not bounce
  // DefaultPluginPreview back to loading.
  const observer = new QueryObserver(client, fileTreeQuery(session, projectId));
  const states = [];
  const unsubscribe = observer.subscribe((result) => {
    states.push(
      defaultPreviewStep({
        resolution: { views },
        projectFile: true,
        localRuntime: true,
        catalog: { isPending: false, isSuccess: true, runOn: plugin?.runOn },
        tree: deviceFolderTreeState(result),
      }).mode,
    );
  });
  t.after(unsubscribe);
  await observer.refetch();
  assert.ok(states.length > 0);
  assert.equal(states.includes("loading"), false);
  assert.equal(states.at(-1), "surface");
});

test("DefaultPluginPreview keeps attachment, disconnected runtime, and server local_folder_required behaviors", async (t) => {
  setupWindow(t, true);
  mockBackend(t, { tree: "remote", runOn: "server" });
  const views = await resolveDefaultFileViews({
    projectId,
    filePath: companyPath,
    fileSource: "remote",
    kind: "folder",
  });
  assert.ok(views?.preview);

  // Without local runtime, keep PluginSurface so it renders runtime-disconnected.
  const noRuntime = defaultPreviewStep({
    resolution: { views },
    projectFile: true,
    localRuntime: false,
    catalog: { isPending: false, isSuccess: true, runOn: "device" },
    tree: { isPending: false, isSuccess: true, local: false },
  });
  assert.equal(noRuntime.checkFolder, false);
  assert.equal(noRuntime.mode, "surface");

  // Attachments never require a project folder.
  const attachment = defaultPreviewStep({
    resolution: { views },
    projectFile: false,
    localRuntime: true,
    catalog: { isPending: false, isSuccess: true, runOn: "device" },
    tree: { isPending: false, isSuccess: true, local: false },
  });
  assert.equal(attachment.needsCatalog, false);
  assert.equal(attachment.checkFolder, false);
  assert.equal(attachment.mode, "surface");

  // Non-device plugin that reports local_folder_required via onFolderRequired becomes a chip.
  const serverFolderRequired = defaultPreviewStep({
    resolution: { views },
    projectFile: true,
    localRuntime: true,
    catalog: { isPending: false, isSuccess: true, runOn: "server" },
    tree: { isPending: true, isSuccess: false },
    folderRequired: true,
  });
  assert.equal(serverFolderRequired.mode, "chip");
});
