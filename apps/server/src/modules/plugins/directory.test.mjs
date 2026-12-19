import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pluginCommands, pluginDirectory } from "@work-system/protocol/plugins";
import { browseDirectory, directorySource } from "./directory.ts";

test("the directory binds an install to a reviewed screen package from the release", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ws-plugin-directory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const make = async (name) => {
    const screens = ["file", "preview", "global"].map((type) => ({
      type,
      resource: "view.html",
      ...(type !== "global" && { extensions: ["sample"] }),
    }));
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        interface: { displayName: "Notebook" },
        extensions: {
          "work-system": {
            fileTypes: [{ name: "Sample", kind: "file", extension: "sample" }],
            screens,
          },
        },
      }),
    );
    await writeFile(join(root, "view.html"), "<main>Notebook</main>");
    return execFileSync("zip", ["-q", "-", "plugin.json", "view.html"], {
      cwd: root,
    });
  };
  const archive = await make("notebook");
  const wrong = await make("other");
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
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
  const base = "https://github.com/dalphakr/work-system-plugin/releases/";
  let phase = "redirect";
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers, undefined);
    if (target.href === base + "latest/download/catalog.json") {
      if (phase === "redirect")
        return Response.redirect("https://example.org/elsewhere");
      if (phase === "offline") return new Response("", { status: 503 });
      return Response.json(index);
    }
    if (target.href === base + "download/v2.1.0/second.zip")
      return new Response(wrong);
    if (target.href === base + "download/v2.1.0/notebook.zip")
      return Response.redirect(
        "https://release-assets.githubusercontent.com/blob",
      );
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
  phase = "offline";
  await assert.rejects(browseDirectory(), { code: "plugin_unavailable" });
  phase = "ready";
  assert.deepEqual(await browseDirectory(), index);
  await assert.rejects(
    directorySource({ ...request, packageHash: "b".repeat(64) }),
    { code: "revision_changed" },
  );
  assert.equal(downloads, 0);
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
  assert.equal(first.projectId, null);
  assert.equal(first.path, "notebook.zip");
  assert.deepEqual(await directorySource(request), first);
  assert.equal(downloads, 3);
});
