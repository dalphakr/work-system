import assert from "node:assert/strict";
import test from "node:test";
import { fileLoc } from "../../../web/src/features/local/file-navigation.ts";
import {
  eligibleViews,
  fileViewer,
  newFileLocation,
  projectResource,
} from "../../../web/src/features/local/file-opening.ts";

test("attachment chooses the server-selected File once; no registration and lookup failure are different locations", async (t) => {
  const attachmentId = crypto.randomUUID(),
    pluginId = crypto.randomUUID(),
    releaseId = crypto.randomUUID();
  const resource = { attachmentId, name: "sample.pdf" },
    fallback = {
      kind: "file",
      title: resource.name,
      id: JSON.stringify({ attachmentId }),
    };
  let calls = 0,
    body = { viewer: { pluginId, releaseId, preview: null } };
  const request = t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    assert.deepEqual(JSON.parse(options.body), { attachmentId });
    return Response.json(body);
  });
  const selected = await newFileLocation(resource, fallback);
  assert.equal(selected.kind, "plugin");
  assert.equal(JSON.parse(selected.id).attachmentId, attachmentId);
  assert.equal(calls, 1);
  body = { viewer: null };
  assert.equal(
    fileViewer(await newFileLocation(resource, fallback)),
    "builtin",
  );
  request.mock.mockImplementation(
    async () => new Response(null, { status: 503 }),
  );
  assert.equal(fileViewer(await newFileLocation(resource, fallback)), "retry");
});
test("a commit keeps its remote source and line range; folder candidates require every template path", () => {
  const ref = "a".repeat(40);
  assert.deepEqual(
    projectResource("p", "docs/readme.md", true, {
      ref,
      line: 3,
      endLine: 8,
      page: 2,
    }),
    {
      projectId: "p",
      filePath: "docs/readme.md",
      kind: "file",
      fileSource: "remote",
      ref,
      page: 2,
      lines: { start: 3, end: 8 },
    },
  );
  const r = projectResource("p", "CRM/test.company", true, {}, "folder");
  const types = [
    {
      pluginId: "wrong-default",
      extension: "company",
      isDefault: true,
      kind: "folder",
      required: ["fields", "note.md"],
    },
    {
      pluginId: "eligible",
      extension: "company",
      isDefault: false,
      kind: "folder",
      required: ["fields"],
    },
  ];
  const matches = eligibleViews(r, types, [
    "CRM/test.company/fields/name.json",
  ]);
  assert.deepEqual(
    matches.map((t) => t.pluginId),
    ["eligible"],
  );
  assert.deepEqual(
    eligibleViews(r, types, ["CRM/other.company/fields/name.json"]),
    [],
  );
  assert.equal(fileViewer(fileLoc("p", "file.txt")), undefined);
});

test("explicit project and PR origins survive local addresses and resources; a legacy ref stays unqualified", () => {
  const ref = "a".repeat(40);
  for (const refOrigin of [
    undefined,
    { kind: "project" },
    { kind: "pull", pullId: "pull-one" },
  ]) {
    const address = JSON.parse(
      fileLoc("p", "docs/test.md", { ref, refOrigin, line: 3, endLine: 7 }).id,
    );
    assert.deepEqual(address.refOrigin, refOrigin);
    const resource = projectResource(
      address.projectId,
      address.path,
      true,
      address,
    );
    assert.deepEqual(resource.refOrigin, refOrigin);
    assert.equal(resource.fileSource, "remote");
    assert.deepEqual(resource.lines, { start: 3, end: 7 });
    if (!refOrigin) assert.ok(!Object.hasOwn(resource, "refOrigin"));
  }
});

test("a registered Dev file opens on its own device without changing the installed template", async (t) => {
  const { mergeFileTypes } = await import(
    "../../../web/src/features/local/dev-file-types.ts"
  );
  const stored = {
    pluginId: "installed",
    pluginName: "crm",
    extension: "company",
    kind: "folder",
    name: "Company",
    required: ["company.json"],
    isDefault: true,
    releaseId: "release",
  };
  const item = {
    id: "device",
    name: "crm",
    status: "enabled",
    displayName: "CRM",
    activeReleaseId: "local-release",
    fileTypes: [
      {
        extension: "company",
        kind: "folder",
        name: "Local Company",
        required: ["local.json"],
      },
    ],
    entrypoints: [{ type: "file", extensions: ["company"] }],
  };
  const project = projectResource("p", "A.company", true, {}, "folder");
  const choices = mergeFileTypes([stored], [item], new Set());
  assert.equal(choices.find((t) => t.isDefault).pluginId, "device");
  assert.equal(stored.isDefault, true);
  assert.deepEqual(
    eligibleViews(project, choices, ["A.company/local.json"]).map(
      (t) => t.pluginId,
    ),
    ["device"],
  );
  assert.deepEqual(
    eligibleViews(project, choices, ["A.company/company.json"]).map(
      (t) => t.pluginId,
    ),
    ["installed"],
  );
  assert.equal(mergeFileTypes([stored], [], new Set())[0].isDefault, true);
  assert.equal(
    mergeFileTypes([stored], [item], new Set(["installed"])).find(
      (t) => t.isDefault,
    ).pluginId,
    "installed",
  );
});

test("Project Files resolves a Dev-only template to the local File and stops offering it after Unload", async (t) => {
  const id = crypto.randomUUID(),
    releaseId = crypto.randomUUID(),
    projectId = crypto.randomUUID();
  const item = {
    id,
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    name: "crm",
    displayName: "CRM",
    description: "",
    version: "0.1.0",
    icon: null,
    fileTypes: [
      {
        extension: "company",
        kind: "folder",
        name: "Company",
        required: ["local.json"],
      },
    ],
    menu: [],
    runOn: "device",
    envKeys: [],
    skillCount: 0,
    entrypoints: [
      {
        type: "file",
        toolName: "open",
        resourceUri: "ui://crm/file",
        extensions: ["company"],
      },
    ],
    csp: { connectDomains: [], frameDomains: [], resourceDomains: [] },
    status: "enabled",
    addedBy: "alice",
    source: "project",
    canManage: true,
    updateAvailable: false,
  };
  let plugins = [item];
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:1234",
        token: "fixture",
      }),
    },
  };
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/local.plugin.listDev")) {
      assert.deepEqual(JSON.parse(init.body), { expectedMemberId: "alice" });
      return Response.json({ plugins });
    }
    assert.equal(url, "/api/commands/projects.files.customTypes");
    return Response.json({ types: [] });
  });
  const address = projectResource(projectId, "A.company", true, {}, "folder"),
    fallback = fileLoc(projectId, "A.company");
  const resolve = () =>
    newFileLocation(
      address,
      fallback,
      undefined,
      ["A.company/local.json"],
      "alice",
    );
  const target = JSON.parse((await resolve()).id);
  assert.equal(target.source, "dev");
  assert.equal(target.entrypoint, "file");
  assert.equal(target.pluginId, id);
  plugins = [];
  assert.equal(fileViewer(await resolve()), "builtin");
});

test("Copy link reopens the original PR file and line range, and preserves the clipboard for an unresolved legacy ref", async (t) => {
  const { handleFileAction } = await import(
    "../../../web/src/features/local/file-navigation.ts"
  );
  const { resolveFileLink } = await import("../../../web/src/file-route.ts");
  const { fileTargets } = await import(
    "../../../web/src/features/plugins/entries.ts"
  );
  const origin = "https://workspace.test",
    ref = "a".repeat(40),
    refOrigin = { kind: "pull", pullId: "private-pr" };
  const file = {
    projectId: "project-1",
    path: "docs/a b.md",
    ref,
    refOrigin,
    line: 2,
    endLine: 5,
  };
  const text = [];
  globalThis.window = { location: { origin } };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (s) => text.push(s) },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(navigator, "clipboard");
  });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      projects: [
        {
          id: file.projectId,
          identifier: "WS",
          name: "QA",
          repository: "fixture/work",
          archived: false,
          defaultBranch: "main",
          visibility: "private",
          role: "member",
          memberCount: 1,
          defaultChannelId: null,
        },
      ],
    }),
  );
  await handleFileAction(() => {}, "WS", file, "copy-link");
  assert.deepEqual(text, [
    origin +
      "/projects/WS/files/docs/a%20b.md?ref=" +
      ref +
      "&pullId=private-pr#L2-L5",
  ]);
  const restored = JSON.parse(
    (await resolveFileLink(new URL(text[0]), new AbortController().signal))
      .location.id,
  );
  const resource = projectResource(
    restored.projectId,
    restored.path,
    true,
    restored,
  );
  const targets = fileTargets("plugin-1", resource, true);
  for (const view of [targets.file, targets.preview]) {
    assert.deepEqual(view.refOrigin, refOrigin);
    assert.equal(view.fileSource, "remote");
  }
  assert.deepEqual(targets.file.lines, { start: 2, end: 5 });
  await assert.rejects(
    handleFileAction(
      () => {},
      "WS",
      { ...file, refOrigin: undefined },
      "copy-link",
    ),
    /verified location/,
  );
  assert.equal(text.length, 1);
});

test("the open installation follows the frame's source while defaults and eligible paths can change", async () => {
  const {currentFilePlugin} = await import("../../../web/src/features/local/file-opening.ts");
  const {pluginLocation} = await import("../../../web/src/features/plugins/location.ts");
  const resource = projectResource("project","clients/A.company",true,{},"folder");
  const location = pluginLocation({projectId:"project",filePath:resource.filePath,fileSource:"local",source:"installed",pluginId:"second",entrypoint:"file"});
  const types = ["first","second"].map((pluginId,index)=>({pluginId,kind:"folder",extension:"company",required:[index?"card.json":"profile.json"],isDefault:index===0}));
  const paths = ["card.json","profile.json"].map(p=>resource.filePath+"/"+p);
  assert.deepEqual(eligibleViews(resource,types,paths).map(t=>t.pluginId),["first","second"]);
  assert.deepEqual(eligibleViews(resource,types,paths.slice(0,1)).map(t=>t.pluginId),["second"]);
  assert.equal(currentFilePlugin(resource,location),"second");
  assert.equal(currentFilePlugin({...resource,fileSource:"remote"},location),undefined);
  assert.equal(currentFilePlugin({...resource,filePath:"clients/B.company"},location),undefined);
  assert.equal(currentFilePlugin({...resource,ref:"f".repeat(40)},location),undefined);
  assert.deepEqual(eligibleViews({...resource,kind:"file"},types,paths),[]);
});
