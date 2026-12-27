import assert from "node:assert/strict";
import test from "node:test";
import { globalFileList } from "../src/features/plugins/global-files.ts";

const query = { extension: "company", kind: "folder" };
function company(projectId, name, source) {
  const path = "Clients/" + name + ".company";
  return {
    projectId,
    projectIdentifier: projectId,
    projectName: projectId,
    path,
    name: name + ".company",
    kind: "folder",
    modifiedAt: "2026-11-27T00:00:00Z",
    source,
    resourceUri: "ws-file://" + projectId + "/" + path,
    location: { type: "file", source, projectId, path },
  };
}
test("the connected project uses its working copy, including additions and deletions", async () => {
  const remoteB = company("B", "Hanbit", "remote"),
    remoteC = company("C", "Other", "remote");
  const removed = company("B", "Deleted", "remote"),
    added = company("A", "New", "local");
  const localB = company("B", "Hanbit", "local");
  let locals = { projectIds: ["A", "B"], items: [added, localB] };
  const host = globalFileList(
    async () => ({ items: [remoteB, remoteC, removed] }),
    async () => locals,
    new AbortController().signal,
  );
  assert.deepEqual((await host.list(query)).items, [remoteC, added, localB]);
  const read = (uri) =>
    host.read(
      uri,
      async () => "Active",
      async () => "Lead",
    );
  assert.equal(await read(localB.resourceUri + "/profile.json"), "Active");
  assert.equal(await read(remoteC.resourceUri + "/profile.json"), "Lead");
  assert.equal(
    await read(localB.resourceUri + "/profile.json?ref=" + "a".repeat(40)),
    "Lead",
  );
  await assert.rejects(read(removed.resourceUri + "/profile.json"), {
    code: "not_found",
  });
  locals = { projectIds: ["B"], items: [] };
  assert.deepEqual((await host.list(query)).items, [remoteC]);
  await assert.rejects(read(localB.resourceUri + "/profile.json"), {
    code: "not_found",
  });
});
test("a failed local lookup cannot serve old remote values, and a late read cannot outlive its listed source", async () => {
  const remote = company("B", "Hanbit", "remote"),
    local = company("B", "Hanbit", "local");
  let lookup = async () => ({ projectIds: ["B"], items: [local] });
  const host = globalFileList(
    async () => ({ items: [remote] }),
    () => lookup(),
    new AbortController().signal,
  );
  await host.list(query);
  const pending = Promise.withResolvers();
  const reading = host.read(
    local.resourceUri + "/notes.md",
    () => pending.promise,
    async () => assert.fail(),
  );
  lookup = async () => {
    throw Error("Disconnected");
  };
  await assert.rejects(host.list(query), /Disconnected/);
  pending.resolve("old draft");
  await assert.rejects(reading, { code: "not_found" });
  await assert.rejects(
    host.read(
      local.resourceUri,
      async () => assert.fail(),
      async () => assert.fail(),
    ),
    { code: "not_found" },
  );
  lookup = async () => ({ projectIds: [], items: [] });
  assert.deepEqual((await host.list(query)).items, [remote]);
});

test("Global requests all declared files once and overlays the connected project across extensions", async (t) => {
  const { viewGateway } = await import("../src/features/plugins/gateway.ts");
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:41525",
          token: "test",
        }),
      },
    },
  });
  const file = (projectId, path, source) => ({
    ...company(projectId, path, source),
    kind: "file",
    name: path,
    path,
    resourceUri: "ws-file://" + projectId + "/" + path,
    location: { type: "file", source, projectId, path },
  });
  const input = { kind: "file", extensions: "declared" };
  const request = { name: "customFile.list", input };
  const calls = [];
  const remote = file("B", "app.ts", "remote");
  const local = [file("A", "app.ts", "local"), file("A", "theme.css", "local")];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const name = String(path).split("/").at(-1);
    const body = JSON.parse(init.body);
    calls.push([name, body]);
    if (name === "plugin.hostCommand")
      return Response.json({
        items: [remote, file("A", "removed.txt", "remote")],
      });
    if (name === "local.customFile.listByExtension")
      return Response.json({ projectIds: ["A"], items: local });
    assert.fail(name);
  });
  const gateway = viewGateway(
    { source: "installed", entrypoint: "global", pluginId: "viewer" },
    { viewId: "view", hostContext: { member: { id: "reader" } } },
    new AbortController().signal,
  );
  assert.deepEqual((await gateway.command(request)).items, [remote, ...local]);
  assert.deepEqual(calls, [
    ["plugin.hostCommand", { viewId: "view", ...request }],
    [
      "local.customFile.listByExtension",
      { viewId: "view", expectedMemberId: "reader", ...input },
    ],
  ]);
  await assert.rejects(gateway.resource("ws-file://A/removed.txt"), {
    code: "not_found",
  });
  for (const invalid of [
    { kind: "folder" },
    { extensions: ["ts", "md"] },
    { projectId: "other" },
  ])
    await assert.rejects(
      gateway.command({ ...request, input: { ...input, ...invalid } }),
      { code: "invalid_input" },
    );
  assert.equal(calls.length, 2);
});

test("the CRM Global bridge reads B's local profile and C's remote profile through their own grants", async (t) => {
  const { viewGateway } = await import("../src/features/plugins/gateway.ts");
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  const root = company("QA", "한빛", "remote");
  const uri = root.resourceUri + "/profile.json";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const name = String(path).split("/").pop();
    const body = JSON.parse(init.body);
    calls.push([name, body]);
    if (name === "plugin.hostCommand") return Response.json({ items: [root] });
    if (name === "local.customFile.listByExtension")
      return Response.json({
        projectIds: ["QA"],
        items: [company("QA", "한빛", "local")],
      });
    if (name === "local.plugin.read" || name === "plugin.readResource")
      return Response.json({
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({
              status: name === "local.plugin.read" ? "Active" : "Lead",
            }),
          },
        ],
      });
    throw Error("Unexpected command: " + name);
  });
  for (const [member, status] of [
    ["B", "Active"],
    ["C", "Lead"],
  ]) {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value:
        member === "B"
          ? {
              workSystemLocal: {
                discovery: async () => ({
                  baseUrl: "http://127.0.0.1:41525",
                  token: "test",
                }),
              },
            }
          : {},
    });
    const viewId = "view-" + member;
    const host = viewGateway(
      { source: "installed", entrypoint: "global", pluginId: "crm" },
      { viewId, hostContext: { member: { id: member } } },
      new AbortController().signal,
    );
    const listed = await host.command({
      name: "customFile.list",
      input: query,
    });
    assert.equal(listed.items[0].source, member === "B" ? "local" : "remote");
    const read = await host.resource(uri);
    assert.deepEqual(JSON.parse(read.contents[0].text), { status });
    assert.deepEqual(calls.at(-1), [
      member === "B" ? "local.plugin.read" : "plugin.readResource",
      { viewId, uri },
    ]);
  }
  assert.deepEqual(
    calls.filter(([name]) => name === "local.customFile.listByExtension"),
    [
      [
        "local.customFile.listByExtension",
        { ...query, viewId: "view-B", expectedMemberId: "B" },
      ],
    ],
  );
});

test("an installed File lists its working copy and reads media with the same host ticket", async (t) => {
  const { viewGateway } = await import("../src/features/plugins/gateway.ts");
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:41525",
          token: "test",
        }),
      },
    },
  });
  const file = {
    projectId: "QA",
    path: "Main.ecproj",
    resourceUri: "ws-file://QA/Main.ecproj",
    writable: true,
  };
  const row = {
    ...company("QA", "Photo", "local"),
    name: "Photo.png",
    path: "Assets/Photo.png",
    resourceUri: "ws-file://QA/Assets/Photo.png",
    kind: "file",
    location: {
      type: "file",
      source: "local",
      projectId: "QA",
      path: "Assets/Photo.png",
    },
  };
  const host = (overrides = {}, linked = file) =>
    viewGateway(
      {
        pluginId: "effectcraft",
        source: "installed",
        entrypoint: "file",
        fileSource: "local",
        filePath: file.path,
        projectId: file.projectId,
        ...overrides,
      },
      {
        viewId: "frame",
        hostViewId: "ticket",
        hostContext: { member: { id: "reader" }, file: linked },
      },
      new AbortController().signal,
    );
  const calls = [];
  let items = [row];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const name = String(path).split("/").at(-1);
    const body = JSON.parse(init.body);
    calls.push([name, body]);
    if (name === "local.customFile.listByExtension")
      return Response.json({ items, projectIds: ["QA"] });
    if (name === "plugin.hostCommand") return Response.json({ items: [] });
    if (name === "local.plugin.read")
      return Response.json({
        contents: [
          { uri: body.uri, blob: "AP8A", _meta: { etag: "ref", revision: 8 } },
        ],
      });
    assert.fail(name);
  });
  const request = {
    name: "customFile.list",
    input: { kind: "file", extension: "png", projectId: "other" },
  };
  const gateway = host();
  await assert.rejects(
    gateway.command({
      name: "customFile.list",
      input: { kind: "file", extensions: "declared" },
    }),
    { code: "invalid_input" },
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(await gateway.command(request), { items: [row] });
  assert.deepEqual(calls.pop(), [
    "local.customFile.listByExtension",
    {
      viewId: "ticket",
      expectedMemberId: "reader",
      extension: "png",
      kind: "file",
    },
  ]);
  const uri = row.resourceUri;
  assert.equal((await gateway.resource(uri)).contents[0].blob, "AP8A");
  assert.deepEqual(calls.pop(), [
    "local.plugin.read",
    { viewId: "ticket", uri },
  ]);
  assert.equal(gateway.fileVersion(), undefined);
  for (const mismatch of [
    { projectId: "other" },
    { resourceUri: "ws-file://OTHER/Assets/Photo.png" },
    { source: "remote" },
    { location: { ...row.location, ref: "b".repeat(40) } },
  ]) {
    items = [{ ...row, ...mismatch }];
    await assert.rejects(gateway.command(request), /mismatched file location/);
    assert.equal(calls.pop()[0], "local.customFile.listByExtension");
    assert.equal(calls.length, 0);
  }
  await assert.rejects(host({ projectId: "other" }).command(request), {
    code: "forbidden",
  });
  assert.equal(calls.length, 0);
  items = [];
  assert.deepEqual(await gateway.command(request), { items: [] });
  assert.equal(calls.pop()[0], "local.customFile.listByExtension");
  await host(
    {},
    { attachment: true, resourceUri: "attachment://sample" },
  ).command(request);
  assert.equal(calls.pop()[0], "plugin.hostCommand");
  for (const overrides of [
    { fileSource: "remote" },
    { entrypoint: "preview" },
    { ref: "a".repeat(40) },
    { source: "dev" },
  ]) {
    await host(overrides).command(request);
    assert.equal(calls.pop()[0], "plugin.hostCommand");
  }
});
