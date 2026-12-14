import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";

export async function exercisePackageUpload({
  dir,
  call,
  member,
  guest,
  source,
}) {
  const root = join(dir, "uploaded-package");
  await mkdir(root);
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "--quiet");
  async function archive(version, wrapper = "", name = "archive-demo") {
    const files = source(randomUUID(), version).files;
    for (const file of files) {
      let path = file.path,
        bytes = file.bytes;
      if (path === "plugin.json") {
        const manifest = JSON.parse(bytes);
        manifest.name = name;
        delete manifest.extensions["work-system"].fileTypes;
        path = ".codex-plugin/plugin.json";
        bytes = JSON.stringify(manifest);
      }
      const dest = join(root, path);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes);
    }
    git("add", "-f", ".");
    return git(
      "archive",
      "--format=zip",
      `--prefix=${wrapper}`,
      git("write-tree").toString().trim(),
    );
  }
  async function upload(bytes, name = "demo.zip") {
    const id = randomUUID();
    for (
      let offset = 0;
      offset < bytes.length;
      offset += attachmentChunkBytes
    ) {
      const chunk = bytes.subarray(offset, offset + attachmentChunkBytes);
      const result = await call(member, "attachment.upload", {
        id,
        offset,
        size: bytes.length,
        name,
        data: chunk.toString("base64"),
      });
      assert.equal(result.ready, offset + chunk.length === bytes.length);
    }
    return { source: "package", uploadId: id };
  }
  await writeFile(
    join(root, "asset.bin"),
    randomBytes(attachmentChunkBytes + 1024),
  );
  const first = await archive("1", "Example/");
  const input = await upload(first);
  await assert.rejects(call(guest, "plugin.inspect", input), {
    code: "not_found",
  });
  await assert.rejects(call(guest, "plugin.add", input), { code: "not_found" });
  const inspection = await call(member, "plugin.inspect", input);
  assert.equal(inspection.source, "package");
  assert.equal(inspection.projectId, null);
  assert.equal(inspection.fileTypes.length, 0);
  assert.equal(inspection.name, "archive-demo");
  assert.equal(
    inspection.packageHash,
    createHash("sha256").update(first).digest("hex"),
  );
  await assert.rejects(
    call(member, "plugin.add", { ...input, packageHash: "0".repeat(64) }),
    { code: "revision_changed" },
  );
  // The server runtime is the installer's choice (P-152).
  await assert.rejects(
    call(member, "plugin.add", { ...input, runOn: "server" }),
    { code: "setup_required" },
  );
  const installed = await call(member, "plugin.add", {
    ...input,
    packageHash: inspection.packageHash,
    env: { CRM_TOKEN: "fixture-only" },
    runOn: "server",
  });
  assert.equal(installed.source, "package");
  assert.equal(installed.builtIn, false);
  assert.equal(installed.addedBy, member.memberId);
  await assert.rejects(call(member, "plugin.add", input), {
    code: "name_taken",
  });
  const open = await call(member, "plugin.open", {
    pluginId: installed.id,
    entrypoint: "global",
  });
  assert.match(open.resource.text, /CRM 1/);

  const second = await upload(await archive("2"), "renamed.zip");
  const change = { pluginId: installed.id, uploadId: second.uploadId };
  await assert.rejects(call(guest, "plugin.checkForUpdates", change), {
    code: "forbidden",
  });
  const next = await call(member, "plugin.checkForUpdates", change);
  assert.equal(next.changed, true);
  assert.deepEqual(await call(member, "plugin.checkForUpdates", change), {
    ...next,
    changed: false,
  });
  const before = await call(member, "plugin.get", { pluginId: installed.id });
  assert.equal(before.activeReleaseId, installed.activeReleaseId);
  for (const releaseId of [next.releaseId, installed.activeReleaseId]) {
    await call(member, "plugin.setActiveRelease", {
      pluginId: installed.id,
      releaseId,
    });
    assert.equal(
      (await call(member, "plugin.get", { pluginId: installed.id }))
        .activeReleaseId,
      releaseId,
    );
  }
  const bad = await upload(Buffer.from("not a zip archive"));
  await assert.rejects(call(member, "plugin.inspect", bad), {
    code: "invalid_plugin",
  });
  await assert.rejects(
    call(member, "plugin.checkForUpdates", {
      pluginId: installed.id,
      uploadId: bad.uploadId,
    }),
    { code: "invalid_plugin" },
  );
  assert.equal(
    (await call(member, "plugin.get", { pluginId: installed.id })).releases
      .length,
    2,
  );
  const incompleteId = randomUUID();
  await call(member, "attachment.upload", {
    id: incompleteId,
    name: "partial.zip",
    size: first.length,
    offset: 0,
    data: first.subarray(0, attachmentChunkBytes).toString("base64"),
  });
  await assert.rejects(
    call(member, "plugin.inspect", {
      source: "package",
      uploadId: incompleteId,
    }),
    { code: "invalid_plugin" },
  );
  const reserved = await upload(await archive("3", "", "media"));
  for (const command of ["plugin.inspect", "plugin.add"])
    await assert.rejects(call(member, command, reserved), {
      code: "name_taken",
    });
  await symlink("asset.bin", join(root, "asset-link"));
  const withLink = await upload(await archive("4"));
  await assert.rejects(call(member, "plugin.inspect", withLink), {
    code: "invalid_plugin",
  });
  await call(member, "plugin.remove", { pluginId: installed.id });
}
