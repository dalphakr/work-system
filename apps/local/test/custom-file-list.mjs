import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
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
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { LocalCustomFiles } from "../src/plugins/custom-file-list.ts";
import { PluginFileScope } from "../src/plugins/file-scope.ts";
import { PluginFiles } from "../src/plugins/files.ts";
import { Projects } from "../src/projects.ts";

test("Global scans one working tree for all declared files and rechecks reads by exact extension", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ws-declared-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = ["first.TS", "second.test.js", "js", "notes.md", "bundle.ts"];
  for (const path of names) await writeFile(join(root, path), path);
  await symlink(join(root, "notes.md"), join(root, "link.ts"));
  let scans = 0,
    statuses = 0;
  // Count the tree and status passes separately from the ignored-sidecar probe.
  const spawn = t.mock.method(childProcess, "spawn", (name, args) => {
    assert.equal(name, "git");
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      if (args.includes("--cached")) {
        scans++;
        child.stdout.write([...names, "link.ts", "missing.js", ""].join("\0"));
      }
      if (args.includes("status")) {
        statuses++;
        child.stdout.write("?? first.TS\0");
      }
      child.emit("close", 0);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  const project = {
    id: "p",
    identifier: "PR",
    name: "Project",
    repository: "test/project",
  };
  const requests = [];
  let grants = ["ts", "js"];
  const files = new LocalCustomFiles({
    member: "member",
    projects: { listMappings: async () => [{ projectId: project.id }] },
    workspaceFor: async () => "workspace",
    workingCopy: async () => ({ root, branch: "main", source: "checkout" }),
    check() {},
    async post(name, input) {
      assert.equal(name, "plugin.localFileScope");
      requests.push(input);
      const types = grants
        .filter(
          (ext) => input.extensions === "declared" || input.extension === ext,
        )
        .map((extension) => ({ extension, kind: "file", required: [] }));
      return {
        workspaceId: "workspace",
        memberId: "member",
        projects: [project],
        types,
      };
    },
  });
  const query = {
    viewId: "global",
    expectedMemberId: "member",
    kind: "file",
    extensions: "declared",
  };
  const { items, projectIds } = await files.list(query);
  assert.deepEqual(items.map((item) => item.path).sort(), [
    "bundle.ts",
    "first.TS",
    "second.test.js",
  ]);
  assert.deepEqual(projectIds, [project.id]);
  assert.equal(
    items.find((item) => item.path === "first.TS").changeKind,
    "added",
  );
  assert.equal(scans, 1);
  assert.equal(statuses, 1);
  assert.equal(requests.length, 2);
  const read = (name) =>
    files.readable({ viewId: query.viewId, uri: "ws-file://PR/" + name });
  assert.equal(await read("notes.md"), null);
  assert.equal((await read("first.TS")).target.grant.writable, false);
  assert.equal(requests.at(-1).extension, "ts");
  grants = ["ts"];
  await assert.rejects(read("second.test.js"), { code: "not_found" });
  assert.equal(requests.at(-1).extension, "js");
});

test("Global lists live custom files from authorized checkouts, including empty overlays, and rechecks each read", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ws local company ")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projects = new Projects(join(dir, "device"));
  const project = {
    id: randomUUID(),
    identifier: "PRA",
    name: "Customers",
    repository: "example/customers",
  };
  const root = join(dir, "A");
  await git(dir, "init", "-qb", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "https://github.com/example/customers.git",
  );
  await projects.command("local.connectFolder", {
    projectId: project.id,
    repository: project.repository,
    defaultBranch: "main",
    method: "existing",
    ...(await projects.grant(root)),
  });
  const customer = "Clients/Mira.COMPANY",
    folder = join(root, customer);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "profile.json"), '"Lead"');
  await writeFile(join(folder, "entity.json"), "{}");
  await writeFile(join(root, "Single.company"), "standalone");
  await writeFile(join(root, ".gitignore"), "*.private\n");
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.test",
    "commit",
    "-qm",
    "Customer",
  );
  await writeFile(join(folder, "profile.json"), '"Active"');
  await writeFile(join(folder, "ignored.private"), "ignored");
  await symlink(join(root, "Single.company"), join(folder, "link"));
  await git(root, "init", "-q", join(folder, "submodule"));
  await writeFile(join(folder, "submodule", "secret.json"), "excluded");
  await git(
    join(folder, "submodule"),
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.test",
    "add",
    ".",
  );
  await git(
    join(folder, "submodule"),
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.test",
    "commit",
    "-qm",
    "nested",
  );
  // Stage a gitlink to ensure its own children never become project files.
  await git(
    root,
    "-c",
    "advice.addEmbeddedRepo=false",
    "add",
    customer + "/submodule",
  );
  const memberId = randomUUID(),
    workspaceId = randomUUID(),
    viewId = "global";
  const query = { viewId, expectedMemberId: memberId, extension: "company" };
  let visible = true,
    documentUri,
    afterScope;
  const scope = new PluginFileScope(
    projects,
    memberId,
    async (name, input) => {
      if (name === "me.get")
        return { workspace: { id: workspaceId }, member: { id: memberId } };
      if (name !== "plugin.localFileScope" || input.viewId !== viewId)
        throw new LocalError("forbidden", "Wrong view", 403);
      const kind = input.kind ?? "folder";
      const types =
        input.extension === "company"
          ? [
              {
                extension: "company",
                kind,
                required:
                  kind === "folder" ? ["profile.json", "entity.json"] : [],
              },
            ]
          : ["md", "markdown"].includes(input.extension)
            ? [{ extension: input.extension, kind: "file", required: [] }]
            : [];
      const result = {
        workspaceId,
        memberId,
        types,
        documentUri,
        projects:
          types.length && visible && input.projectIds.includes(project.id)
            ? [project]
            : [],
      };
      afterScope?.();
      return result;
    },
    new AbortController().signal,
  );
  const files = new PluginFiles(scope),
    list = (extra = {}) => files.customFiles.list({ ...query, ...extra });
  const { items, projectIds } = await list();
  assert.deepEqual(projectIds, [project.id]);
  assert.deepEqual(
    items.map((x) => [x.path, x.kind, x.changeKind]),
    [[customer, "folder", "modified"]],
  );
  assert.deepEqual(items[0].location, {
    type: "file",
    projectId: project.id,
    path: customer,
    source: "local",
  });
  const read = (uri) => files.command("local.plugin.read", { viewId, uri });
  const uri = items[0].resourceUri;
  assert.deepEqual(
    JSON.parse((await read(uri)).contents[0].text).map((f) => f.path),
    ["entity.json", "profile.json"],
  );
  assert.equal(
    (await read(uri + "/profile.json")).contents[0].text,
    '"Active"',
  );
  for (const suffix of [
    "/link",
    "/submodule/secret.json",
    "/ignored.private",
    "/../Single.company",
    "/profile.json?ref=" + "1".repeat(40),
  ])
    await assert.rejects(read(uri + suffix), { code: "not_found" });
  assert.deepEqual(
    (await list({ kind: "file" })).items.map((x) => x.path),
    ["Single.company"],
  );
  assert.deepEqual(await list({ extension: "pdf" }), {
    items: [],
    projectIds: [],
  });
  await assert.rejects(list({ expectedMemberId: randomUUID() }), {
    code: "forbidden",
  });
  await assert.rejects(list({ viewId: "fixed-pr" }), { code: "forbidden" });
  await t.test(
    "concurrent Markdown lists keep sibling grants without replacing the document grant",
    async () => {
      const document = "Notes.md";
      const siblings = ["Brief.md", "Details.markdown"];
      for (const path of [document, ...siblings])
        await writeFile(join(root, path), path);
      documentUri = "ws-file://PRA/" + document;
      const [short, long] = await Promise.all([
        list({ extension: "md" }),
        list({ extension: "markdown" }),
      ]);
      assert.deepEqual(short.items.map(({ path }) => path).sort(), [
        siblings[0],
        document,
      ]);
      assert.deepEqual(
        long.items.map(({ path }) => path),
        [siblings[1]],
      );
      for (const path of siblings)
        assert.equal(
          (await read("ws-file://PRA/" + path)).contents[0].text,
          path,
        );
      assert.equal(
        await files.customFiles.readable({ viewId, uri: documentUri }),
        null,
      );
      documentUri = undefined;
    },
  );

  afterScope = () => {
    afterScope = undefined;
    visible = false;
  };
  assert.deepEqual(await list(), { items: [], projectIds: [] });
  await assert.rejects(read(uri + "/profile.json"), { code: "not_found" });
  visible = true;
  await git(root, "switch", "-qc", "different");
  await assert.rejects(read(uri + "/profile.json"), { code: "conflict" });
  await git(root, "switch", "-q", "main");
  await rm(join(folder, "entity.json"));
  assert.deepEqual(await list(), { items: [], projectIds: [project.id] });
  await assert.rejects(read(uri + "/profile.json"), { code: "not_found" });
  files.close(viewId);
  await assert.rejects(list(), { code: "forbidden" });
});
