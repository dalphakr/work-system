import assert from "node:assert/strict";
import test from "node:test";
import { chooseFile } from "../src/features/local/file-opening.ts";
import {
  decodePlugin,
  pluginLocation,
} from "../src/features/plugins/location.ts";
import { withLinkedFolder } from "../src/pinned-file.ts";

const ref = "a".repeat(40),
  releaseId = "33333333-3333-4333-8333-333333333333",
  pdfId = "44444444-4444-4444-8444-444444444444",
  crmId = "55555555-5555-4555-8555-555555555555";
const plugins = {
  [pdfId]: { name: "pdf", kind: "file", extension: "pdf" },
  [crmId]: { name: "crm", kind: "folder", extension: "company" },
};
const types = Object.entries(plugins).map(([pluginId, p]) => ({
  pluginId,
  pluginName: p.name,
  releaseId,
  kind: p.kind,
  name: p.name,
  extension: p.extension,
  required: p.kind === "folder" ? ["profile.json"] : [],
  isDefault: true,
}));
function item(id) {
  const p = plugins[id];
  return {
    name: p.name,
    displayName: p.name.toUpperCase(),
    description: "",
    version: "0.1.0",
    icon: null,
    fileTypes: [
      { extension: p.extension, name: p.name, kind: p.kind, isDefault: true },
    ],
    menu: [],
    entrypoints: ["file", "preview"].map((type) => ({
      type,
      header: false,
      toolName: null,
      resourceUri: "ui://" + p.name + "/view",
      extensions: [p.extension],
    })),
    runOn: null,
    envKeys: [],
    skillCount: 0,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
    id,
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    status: "enabled",
    addedBy: "owner",
    source: "project",
    canManage: false,
    updateAvailable: false,
    tools: [],
    skills: [],
    releases: [],
  };
}
// A linked device whose working tree has none of the commit's files. Paths
// listed in `commit` exist at the pinned commit: true for a regular file and
// false for a folder.
function linkedDevice(t, commit) {
  const calls = [];
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture",
      }),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const input = JSON.parse(options.body);
    const name = String(url).split("/api/commands/").at(-1);
    calls.push(name);
    if (name === "local.plugin.listDev") return Response.json({ plugins: [] });
    if (name === "local.files.info") {
      assert.equal(input.ref, ref);
      if (!(input.path in commit))
        return Response.json(
          { error: { code: "not_found", message: "File not found." } },
          { status: 404 },
        );
      return Response.json({
        size: 10,
        stamp: "object",
        regular: commit[input.path],
        tooLarge: false,
      });
    }
    if (name === "projects.files.customTypes") return Response.json({ types });
    if (name === "plugin.get") return Response.json(item(input.pluginId));
    assert.fail("Unexpected command " + name);
  });
  return calls;
}
const pinned = (filePath, kind = "file") => ({
  projectId: "project",
  filePath,
  kind,
  fileSource: "local",
  ref,
  refOrigin: { kind: "pull", pullId: "pr-1" },
});
const workingTree = ["docs/notes.md"];

test("a linked device opens PR files outside its working tree with the installed view of the commit", async (t) => {
  const calls = linkedDevice(t, {
    "pr-media/안내서.pdf": true,
    "거래처/한빛.company": false,
    "거래처/한빛.company/profile.json": true,
  });
  const pdf = await chooseFile(
    pinned("pr-media/안내서.pdf"),
    undefined,
    workingTree,
  );
  assert.equal(pdf?.pluginId, pdfId);
  assert.equal(pdf.fileSource, "local");
  assert.equal(pdf.ref, ref);
  assert.deepEqual(pdf.refOrigin, { kind: "pull", pullId: "pr-1" });
  // A pinned file that the working tree also has is decided the same way.
  const both = await chooseFile(pinned("pr-media/안내서.pdf"), undefined, [
    "pr-media/안내서.pdf",
  ]);
  assert.equal(both?.pluginId, pdfId);
  // The File tab of a pinned path starts as a file, and Git shows a folder.
  const crm = await chooseFile(pinned("거래처/한빛.company"));
  assert.equal(crm?.pluginId, crmId);
  assert.equal(crm.filePath, "거래처/한빛.company");
  assert.equal(crm.fileSource, "local");
  assert.ok(!calls.some((name) => name.startsWith("projects.files.read")));
});

test("a pinned path the commit doesn't have, or a folder without its required file, keeps the built-in view", async (t) => {
  linkedDevice(t, { "거래처/빈.company": false });
  assert.equal(await chooseFile(pinned("pr-media/없는.pdf")), null);
  assert.equal(await chooseFile(pinned("거래처/빈.company")), null);
});

test("working files keep choosing from the working tree", async (t) => {
  const calls = linkedDevice(t, {});
  const resource = { ...pinned("pr-media/안내서.pdf"), ref: undefined };
  delete resource.refOrigin;
  assert.equal(await chooseFile(resource, undefined, workingTree), null);
  const view = await chooseFile(resource, undefined, ["pr-media/안내서.pdf"]);
  assert.equal(view?.pluginId, pdfId);
  assert.equal(view.ref, undefined);
  assert.ok(!calls.includes("local.files.info"));
});

test("a pinned tab saved as remote by an earlier version opens locally only on a linked device", () => {
  const saved = pluginLocation(
    {
      source: "installed",
      pluginId: pdfId,
      entrypoint: "file",
      projectId: "project",
      filePath: "pr-media/안내서.pdf",
      fileSource: "remote",
      ref,
    },
    "안내서.pdf",
  );
  const target = decodePlugin(saved);
  assert.equal(target.fileSource, "remote");
  assert.deepEqual(withLinkedFolder(target, true), {
    ...target,
    fileSource: "local",
  });
  assert.equal(withLinkedFolder(target, false), target);
  const working = { ...target, ref: undefined };
  assert.equal(withLinkedFolder(working, true), working);
});
