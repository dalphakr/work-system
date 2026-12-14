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
