import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { git, ignoredProjectPaths, lifetime } from "../src/lifetime.ts";
import { PluginFileScope } from "../src/plugins/file-scope.ts";
import { PluginFiles } from "../src/plugins/files.ts";
import { Projects } from "../src/projects.ts";

test("only a clean check-ignore exit 1 means no ignored files", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let exit;
  const spawn = t.mock.method(childProcess, "spawn", (cmd, args) => {
    assert.equal(cmd, "git");
    assert.deepEqual(args.slice(-4), [
      "check-ignore",
      "--no-index",
      "-z",
      "--stdin",
    ]);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      if (exit.timeout) t.mock.timers.tick(90001);
      if (exit.out) child.stdout.write(exit.out);
      if (exit.err) child.stderr.write(exit.err);
      if (exit.failure) child.emit("error", new Error("Unavailable"));
      child.emit("close", exit.code, exit.signal);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  const check = (result) => {
    exit = result;
    return ignoredProjectPaths("/project", ["a.png", "b.png"]);
  };
  assert.deepEqual(await check({ code: 1 }), new Set());
  assert.deepEqual(
    await check({ code: 0, out: "b.png\0" }),
    new Set(["b.png"]),
  );
  for (const result of [
    { code: 128 },
    { code: null },
    { code: undefined },
    { code: 1, signal: "SIGTERM" },
    { code: 1, err: "warning" },
    { code: 1, out: "a.png\0" },
    { code: 1, failure: true },
    { code: 1, timeout: true },
    { code: 0 },
  ])
    await assert.rejects(check(result));
  await assert.rejects(
    lifetime.run(AbortSignal.abort(), () => check({ code: 1 })),
  );
});

test("a folder query returns metadata only and selected reads recheck the exact checkout and regular path", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "folder-assets-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "project"),
    repository = "fixture/assets";
  const put = async (path, value) => {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), value);
  };
  await put(".git/HEAD", "ref: refs/heads/main\n");
  await put(
    ".git/config",
    '[core]\nrepositoryformatversion = 0\nbare = false\n[remote "origin"]\nurl = https://github.com/fixture/assets.git\n',
  );
  for (const part of ["objects", "refs/heads"])
    await mkdir(join(root, ".git", part), { recursive: true });
  const project = { id: "p", identifier: "IMG", repository, name: "Images" };
  const projects = new Projects(join(dir, "state"));
  await projects.command("local.connectFolder", {
    projectId: project.id,
    repository,
    method: "existing",
    defaultBranch: "main",
    ...(await projects.grant(root)),
  });
  const id = "folder",
    uri = "ws-file://IMG/Main.canvas",
    asset = "ws-file://IMG/Photo.png";
  const member = "Main.canvas/document.json";
  await put(member, "{}");
  for (const path of [
    "Photo.png",
    "Main.canvas/hidden.png",
    "Second.canvas/private.png",
    "Other.package/icon.png",
    ".private.png",
    "ignored.png",
    "node_modules/deps.png",
    "Image.app/icon.png",
    "twin.png",
  ])
    await put(path, path);
  await link(join(root, "twin.png"), join(root, "alias.png"));
  await symlink(join(root, "Photo.png"), join(root, "link.png"));
  await put("media/Take 1", "extensionless");
  await git(root, "add", "--", "ignored.png");
  await put(".gitignore", "ignored.png\n");
  const identity = { memberId: "m", workspaceId: "w" };
  const folderAsset = {
    path: "Main.canvas",
    uri,
    required: ["document.json"],
    extensions: ["canvas", "package"],
    projectId: "p",
    repository,
  };
  let selected = false,
    grant = true,
    duringRead;
  const scope = new PluginFileScope(
    projects,
    "m",
    async (name, input) => {
      if (name === "me.get")
        return { member: { id: "m" }, workspace: { id: "w" } };
      if (!grant) throw new Error("Revoked");
      assert.equal(input.viewId, id);
      if (name === "plugin.localFileScope")
        return {
          ...identity,
          documentUri: uri,
          types: [{ extension: "png", kind: "file", required: [] }],
          projects: [project],
          folderAsset,
        };
      assert.equal(name, "plugin.verifyView");
      const inside = input.uri === uri || input.uri.startsWith(`${uri}/`);
      if (
        !inside &&
        (!selected ||
          ![asset, "ws-file://IMG/media/Take%201"].includes(input.uri) ||
          input.operation === "write")
      )
        throw new Error("Not selected");
      if (!inside) await duringRead?.();
      return {
        ...identity,
        projectId: "p",
        resourceUri: input.uri,
        filePath: decodeURIComponent(input.uri.slice("ws-file://IMG/".length)),
        fileSource: "local",
        ref: null,
        writable: inside,
        ...(input.purpose === "folderAssets" && { folderAsset }),
        ...(inside ? { writeRoot: { kind: "folder", uri } } : { folderAsset }),
      };
    },
    new AbortController().signal,
  );
  const files = new PluginFiles(scope);
  const read = (uri) => files.command("local.plugin.read", { viewId: id, uri });
  const list = (extra = {}) =>
    files.customFiles.list({
      viewId: id,
      folderUri: uri,
      extension: "png",
      kind: "file",
      expectedMemberId: "m",
      ...extra,
    });
  const take = "ws-file://IMG/media/Take%201";
  const preflight = (uris, extra = {}) =>
    files.command("local.plugin.filterFolderAssets", {
      viewId: id,
      uri,
      expectedMemberId: "m",
      expectedWorkspaceId: "w",
      uris,
      ...extra,
    });
  await assert.rejects(preflight([take]));
  await assert.rejects(list());
  await read(uri);
  await assert.rejects(preflight([take], { expectedMemberId: "stranger" }));
  await assert.rejects(preflight(["ws-file://OTHER/media/Take%201"]));
  assert.deepEqual(
    await preflight([
      asset,
      take,
      "ws-file://IMG/ignored.png",
      "ws-file://IMG/alias.png",
      "ws-file://IMG/twin.png",
      "ws-file://IMG/link.png",
      uri,
    ]),
    { uris: [asset, take] },
  );
  await link(join(root, "Photo.png"), join(root, "double"));
  assert.deepEqual(await preflight([asset]), { uris: [] });
  await rm(join(root, "double"));
  await assert.rejects(list({ folderUri: "ws-file://IMG/Other.canvas" }));
  assert.deepEqual(
    (await list()).items.map((i) => i.path),
    ["Photo.png"],
  );
  assert.equal(
    await files.customFiles.readable({ viewId: id, uri: asset }),
    null,
  );
  await assert.rejects(read(asset), /Not selected/);
  selected = true;
  assert.equal((await read(take)).contents[0].text, "extensionless");
  assert.equal((await read(asset)).contents[0].text, "Photo.png");
  await assert.rejects(read(`${asset}/child`));
  await assert.rejects(
    files.command("local.plugin.write", {
      viewId: id,
      uri: asset,
      text: "bad",
      ifMatch: null,
    }),
  );
  await put(".gitignore", "Photo.png\n");
  await assert.rejects(read(asset));
  await put(".gitignore", "ignored.png\n");
  await put(".git/HEAD", "ref: refs/heads/changed\n");
  await assert.rejects(read(asset));
  await assert.rejects(list());
  await put(".git/HEAD", "ref: refs/heads/main\n");
  duringRead = () => {
    grant = false;
  };
  await assert.rejects(read(asset), /Revoked/);
  duringRead = undefined;
  grant = true;
  await rm(join(root, member));
  await assert.rejects(list());
  await assert.rejects(read(asset));
  files.close(id);
});
