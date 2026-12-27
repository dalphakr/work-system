import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginCommands, pluginDirectory } from "@work-system/protocol/plugins";
import { browseDirectory, directorySource } from "./directory.ts";
import { declaredSource } from "./releases.ts";

const base = "https://github.com/dalphakr/work-system-plugin/releases/";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function zip(root, manifest, html = "<main>Notebook</main>", extra = []) {
  await writeFile(join(root, "plugin.json"), JSON.stringify(manifest));
  await writeFile(join(root, "view.html"), html);
  return execFileSync(
    "zip",
    ["-q", "-", "plugin.json", "view.html", ...extra],
    {
      cwd: root,
    },
  );
}

const globalEntry = {
  name: "standup",
  displayName: "Standup",
  description: "A team check-in.",
  category: "Team & Planning",
  version: "1.0.0",
  extensions: [],
  size: 512,
  sha256: "a".repeat(64),
};

test("the directory accepts new English categories and optional support details without file handlers", () => {
  const catalog = (fields) => ({
    schemaVersion: 1,
    release: "1.0.0",
    plugins: [{ ...globalEntry, ...fields }],
  });
  for (const category of ["A", "Team & Planning", "A".repeat(40)]) {
    const result = pluginCommands.browse.output.parse(
      catalog({
        category: `  ${category}  `,
        editable: [],
        conditional: [],
      }),
    );
    assert.equal(result.plugins[0].category, category);
    assert.deepEqual(result.plugins[0].extensions, []);
    assert.equal(result.plugins[0].icon, undefined);
  }
  for (const fields of [
    { category: "  " },
    { category: "A".repeat(41) },
    { category: "Team\nPlanning" },
    { category: "회의" },
    { url: "https://example.org/standup.zip" },
    { icon: "https://example.org/standup.png" },
    { extensions: ["doc", "doc"] },
    { editable: ["doc"] },
    { conditional: ["doc"] },
    { extensions: ["doc"], editable: ["doc"], conditional: ["doc"] },
  ]) {
    assert.equal(pluginDirectory.safeParse(catalog(fields)).success, false);
  }
});

test("the directory binds an install to a reviewed screen package from the release", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ws-plugin-directory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const make = async (name) => {
    const screens = ["file", "preview", "global"].map((type) => ({
      type,
      resource: "view.html",
      ...(type !== "global" && { extensions: ["sample"] }),
    }));
    return zip(
      root,
      {
        name,
        version: "1.0.0",
        interface: { displayName: "Notebook" },
        extensions: {
          "work-system": {
            fileTypes: [
              { name: "Sample", kind: "file", extension: "sample" },
              {
                name: "Sample folder",
                kind: "folder",
                extension: "sample",
                template: "template",
                required: ["content.txt"],
              },
            ],
            screens,
          },
        },
      },
      undefined,
      ["template/content.txt"],
    );
  };
  await mkdir(join(root, "template"));
  await writeFile(join(root, "template/content.txt"), "New document");
  const archive = await make("notebook");
  const wrong = await make("other");
  const row = {
    name: "notebook",
    version: "1.0.0",
    displayName: "Notebook",
    category: "Documents",
    extensions: ["sample"],
    size: archive.length,
    description: "A sample",
    sha256: hash(archive),
  };
  const index = {
    schemaVersion: 1,
    release: "2.1.0",
    plugins: [
      row,
      { ...row, name: "second", size: wrong.length, sha256: hash(wrong) },
    ],
  };
  const request = {
    source: "directory",
    name: row.name,
    packageHash: row.sha256,
  };
  assert.throws(() => pluginDirectory.parse({ ...index, plugins: [row, row] }));
  assert.throws(() => pluginDirectory.parse({ ...index, release: "../other" }));
  assert.throws(() =>
    pluginCommands.add.input.parse({ ...request, url: "https://example.org" }),
  );
  assert.throws(() =>
    pluginCommands.inspect.input.parse({ source: "directory", name: row.name }),
  );
  assert.equal(pluginCommands.add.input.parse(request).source, "directory");
  let phase = "redirect";
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers, undefined);
    if (target.href === `${base}latest/download/catalog.json`) {
      if (phase === "redirect")
        return Response.redirect("https://example.org/elsewhere");
      if (phase === "wrong-repo")
        return Response.redirect(
          "https://github.com/other/plugins/releases/download/v2.1.0/catalog.json",
        );
      if (phase === "offline") return new Response("", { status: 503 });
      return Response.redirect(`${base}download/v2.1.0/catalog.json`);
    }
    if (target.href === `${base}download/v2.1.0/catalog.json`) {
      return Response.json(index);
    }
    if (target.href === `${base}download/v2.1.0/second.zip`)
      return new Response(wrong);
    if (target.href === `${base}download/v2.1.0/notebook.zip`) {
      if (phase === "wrong-release")
        return Response.redirect(`${base}download/v3.0.0/notebook.zip`);
      return Response.redirect(
        "https://release-assets.githubusercontent.com/blob",
      );
    }
    assert.equal(
      target.href,
      "https://release-assets.githubusercontent.com/blob",
    );
    downloads++;
    if (phase === "oversize") return new Response(Buffer.alloc(row.size + 1));
    if (phase === "changed") return new Response(Buffer.alloc(row.size));
    return new Response(archive);
  });
  await assert.rejects(browseDirectory(), { code: "plugin_unavailable" });
  phase = "wrong-repo";
  await assert.rejects(browseDirectory(), { code: "plugin_unavailable" });
  assert.equal(globalThis.fetch.mock.callCount(), 2);
  phase = "offline";
  await assert.rejects(browseDirectory(), { code: "plugin_unavailable" });
  phase = "ready";
  assert.deepEqual(await browseDirectory(), index);
  await assert.rejects(
    directorySource({ ...request, packageHash: "b".repeat(64) }),
    { code: "revision_changed" },
  );
  assert.equal(downloads, 0);
  phase = "wrong-release";
  const before = globalThis.fetch.mock.callCount();
  await assert.rejects(directorySource(request), {
    code: "plugin_unavailable",
  });
  assert.equal(globalThis.fetch.mock.callCount(), before + 1);
  phase = "oversize";
  await assert.rejects(directorySource(request), {
    code: "plugin_unavailable",
  });
  phase = "changed";
  await assert.rejects(directorySource(request), { code: "revision_changed" });
  await assert.rejects(
    directorySource({ name: "second", packageHash: hash(wrong) }),
    { code: "invalid_plugin" },
  );
  phase = "ready";
  const first = await directorySource(request);
  assert.equal(first.treeSha, hash(archive));
  assert.deepEqual(
    declaredSource(first).metadata.fileTypes.map((t) => [
      t.kind,
      t.extension,
      t.required,
    ]),
    [
      ["file", "sample", []],
      ["folder", "sample", ["content.txt"]],
    ],
  );
  assert.equal(first.projectId, null);
  assert.equal(first.path, "notebook.zip");
  assert.deepEqual(await directorySource(request), first);
  assert.equal(downloads, 3);
});

test("only verified screens can be reviewed and added from a directory with no extensions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ws-plugin-directory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = {
    name: globalEntry.name,
    interface: { displayName: globalEntry.displayName },
    version: globalEntry.version,
    extensions: {
      "work-system": { screens: [{ type: "global", resource: "view.html" }] },
    },
  };
  const mcpServers = { sample: { command: "node", args: ["server.js"] } };
  const archive = await zip(root, manifest);
  const service = await zip(root, {
    ...manifest,
    extensions: undefined,
    mcpServers,
  });
  const mixed = await zip(root, { ...manifest, mcpServers });
  const empty = await zip(root, manifest, "");
  await mkdir(join(root, ".codex-plugin"));
  const other = ".codex-plugin/plugin.json";
  await writeFile(
    join(root, other),
    JSON.stringify({ ...manifest, mcpServers }),
  );
  const duplicate = await zip(root, manifest, undefined, [other]);
  const noHome = await zip(root, {
    ...manifest,
    extensions: {
      "work-system": {
        screens: [{ type: "thread", resource: "view.html" }],
        menu: [{ title: "Home", path: "/", icon: null }],
      },
    },
  });
  const missing = await zip(root, {
    ...manifest,
    extensions: {
      "work-system": {
        screens: [{ type: "global", resource: "missing.html" }],
      },
    },
  });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let row;
  let bytes;
  let downloads = 0;
  const publish = (file, overrides = {}) => {
    now += 61_000;
    bytes = file;
    row = {
      ...globalEntry,
      size: file.length,
      sha256: hash(file),
      ...overrides,
    };
    return { source: "directory", name: row.name, packageHash: row.sha256 };
  };
  t.mock.method(globalThis, "fetch", async (target) => {
    if (target.href === `${base}latest/download/catalog.json`)
      return Response.json({
        schemaVersion: 1,
        release: "3.0.0",
        plugins: [row],
      });
    assert.equal(target.href, `${base}download/v3.0.0/standup.zip`);
    downloads++;
    return new Response(bytes);
  });
  for (const file of [service, mixed, missing, empty, duplicate, noHome]) {
    await assert.rejects(directorySource(publish(file)), {
      code: "invalid_plugin",
    });
  }
  for (const mismatch of [
    { extensions: ["sample"] },
    { version: "2.0.0" },
    { displayName: "Other" },
  ]) {
    await assert.rejects(directorySource(publish(archive, mismatch)), {
      code: "invalid_plugin",
    });
  }
  const request = publish(archive);
  const review = await directorySource(
    pluginCommands.inspect.input.parse(request),
  );
  const { metadata, server } = declaredSource(review);
  assert.equal(server, null);
  assert.equal(metadata.icon, null);
  assert.deepEqual(metadata.fileTypes, []);
  assert.deepEqual(
    metadata.entrypoints.map((entry) => entry.type),
    ["global"],
  );
  const checked = downloads;
  assert.deepEqual(
    await directorySource(pluginCommands.add.input.parse(request)),
    review,
  );
  assert.equal(downloads, checked);
  publish(archive, { size: archive.length + 1 });
  await assert.rejects(directorySource(request), { code: "revision_changed" });
  // The size conflict invalidated the index, so a refresh sees the replacement immediately.
  row = { ...row, sha256: "b".repeat(64) };
  assert.deepEqual((await browseDirectory()).plugins, [row]);
  await assert.rejects(directorySource(request), { code: "revision_changed" });
  assert.equal(downloads, checked);
});
