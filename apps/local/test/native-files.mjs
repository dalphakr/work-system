import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileSession } from "../../web/src/features/plugins/file-session.ts";
import { jobBinding } from "../../web/src/features/plugins/job-access.ts";
import { verifyProjectFileAccess } from "../src/file-access.ts";
import { listen, maxExportBodyBytes, maxExportBytes } from "../src/http.ts";
import { PluginFileScope } from "../src/plugins/file-scope.ts";
import { PluginFiles } from "../src/plugins/files.ts";
import { Projects } from "../src/projects.ts";
import { Runtime } from "../src/runtime.ts";

const projectId = "test-project";
const repository = "fixture/native";
const sourcePath = "Budget.xlsx";
const pluginId = randomUUID();
const releaseId = randomUUID();
const viewId =
  Buffer.from(JSON.stringify({ pluginId, releaseId })).toString("base64url") +
  ".ticket";
const uri = "ws-file://DEMO/Budget.xlsx";
const contents = Buffer.from([0, 1, 255, 224, 254]);
const output = {
  projectId,
  path: "Export.xlsx",
  sourcePath,
  viewId,
  uri,
  blob: contents.toString("base64"),
};

// Exercise the real Runtime queue, project mapping and grant checks. Never
// invoke Git or launch a process.
async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "native files ")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "repo", "project");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, sourcePath), "original");
  const state = {
    root,
    base,
    checks: 0,
    branch: "main",
    actor: "member",
    workspace: "workspace",
    role: "member",
    access: "granted",
    archived: false,
    repository,
    ignored: new Set(),
    calls: [],
    beforeAccess() {},
  };
  const runtime = new Runtime();
  runtime.workspaceId = "workspace";
  runtime.agents = { ownerId: "member" };
  const projects = new Projects(join(base, "state"), (mapping, write) => {
    assert.equal(write, true);
    return verifyProjectFileAccess(
      async (name) => {
        if (name === "me.get")
          return {
            member: { id: state.actor },
            workspace: { id: state.workspace },
          };
        assert.equal(name, "projects.get");
        await state.beforeAccess(++state.checks);
        return {
          id: projectId,
          repository,
          role: state.role,
          archived: state.archived,
          access: state.access,
        };
      },
      "member",
      "workspace",
      mapping,
      write,
    );
  });
  runtime.projects = projects;
  const identity = { memberId: "member", workspaceId: "workspace" };
  state.source = {
    ...identity,
    resourceUri: uri,
    filePath: sourcePath,
    projectId,
    ref: null,
    fileSource: "local",
    writable: true,
    writeRoot: { kind: "file", uri },
  };
  state.scope = {
    ...identity,
    documentUri: uri,
    types: [{ kind: "file", extension: "xlsx", required: [] }],
    projects: [{ id: projectId, identifier: "DEMO", name: "Demo", repository }],
  };
  state.installation = {
    id: pluginId,
    activeReleaseId: releaseId,
    name: "test-editor",
    version: "1.0.0",
    status: "enabled",
  };
  state.views = 0;
  runtime.exportScope = new PluginFileScope(
    projects,
    "member",
    async (name, input) => {
      if (name === "me.get")
        return {
          member: { id: state.actor },
          workspace: { id: state.workspace },
        };
      if (name === "plugin.verifyView") {
        if (input.viewId !== viewId || input.uri !== uri)
          throw Object.assign(new Error("Wrong view"), { code: "forbidden" });
        assert.deepEqual(input, { viewId, uri, operation: "read" });
        state.views++;
        return state.source;
      }
      if (name === "plugin.localFileScope") {
        assert.deepEqual(input, {
          viewId,
          extension: "xlsx",
          kind: "file",
          projectIds: [projectId],
        });
        return state.scope;
      }
      assert.equal(name, "plugin.get");
      assert.deepEqual(input, { pluginId });
      return state.installation;
    },
    runtime.controller.signal,
  );
  await mkdir(join(projects.dir, "projects"), { recursive: true });
  const mapping = {
    projectId,
    repository,
    root: join(base, "repo"),
    projectPath: "project",
    defaultBranch: "main",
  };
  state.map = (values) =>
    writeFile(
      projects.mappingFile(projectId),
      JSON.stringify({ ...mapping, ...values }),
    );
  await state.map({});
  const { spawn, execFile } = childProcess;
  const { accessSync } = fs;
  t.after(() => {
    Object.assign(childProcess, { spawn, execFile });
    fs.accessSync = accessSync;
    syncBuiltinESMExports();
  });
  childProcess.spawn = (command, args) => {
    assert.equal(command, "git");
    const proc = Object.assign(new EventEmitter(), {
      stdin: Object.assign(new EventEmitter(), { end() {} }),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    const request = args.slice(args.indexOf("protocol.ext.allow=never") + 1);
    let result = "";
    let status = 0;
    switch (request[0]) {
      case "rev-parse":
        result = mapping.root;
        break;
      case "remote":
        result = `https://github.com/${state.repository}`;
        break;
      case "branch":
        result = state.branch;
        break;
      case "ls-files":
        if (state.tracked === request.at(-1)) result = state.tracked;
        break;
      case "check-ignore":
        result = request
          .slice(request.indexOf("--") + 1)
          .find((name) => state.ignored.has(name));
        status = result ? 0 : 1;
        break;
      default:
        assert.fail(`Unexpected Git command: ${request[0]}`);
    }
    queueMicrotask(() => {
      if (result) proc.stdout.emit("data", Buffer.from(`${result}\n`));
      proc.emit("close", status);
    });
    return proc;
  };
  childProcess.execFile = (command) => {
    state.calls.push(command);
    assert.fail("Unexpected process launch");
  };
  fs.accessSync = (path, mode) => {
    if (
      state.readOnly &&
      path === join(root, sourcePath) &&
      mode & fs.constants.W_OK
    )
      throw Object.assign(new Error("Read only"), { code: "EACCES" });
    return accessSync(path, mode);
  };
  syncBuiltinESMExports();
  state.export = (values, options) =>
    runtime.command("local.files.export", { ...output, ...values }, options);
  state.runtime = runtime;
  return state;
}

test("authenticated export alone accepts large HTTP requests, preserves bytes and creates one new file", async (t) => {
  const f = await fixture(t);
  const origin = "tauri://localhost";
  const { server, discovery } = await listen(origin, (name, input, signal) =>
    f.runtime.command(name, input, { signal }),
  );
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const data = Buffer.alloc(1600001, 0xe7);
  const path = "Reports/여름 2026.xlsx";
  const body = JSON.stringify({
    ...output,
    path,
    blob: data.toString("base64"),
    expectedMemberId: "member",
    expectedWorkspaceId: "workspace",
  });
  const send = (name, token = discovery.token, payload = body) =>
    fetch(`${discovery.baseUrl}/api/commands/local.files.${name}`, {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: payload,
    });
  assert.equal((await send("export", "wrong")).status, 401);
  for (const name of ["openEditor", "create", "write"])
    assert.equal((await send(name)).status, 413);
  // A stale client cannot reach a launcher, even with a valid local token.
  const oldRequest = JSON.stringify({
    projectId,
    path: sourcePath,
    editor: "test-editor",
  });
  const retired = await send("openEditor", discovery.token, oldRequest);
  assert.equal(retired.status, 404);
  assert.equal((await retired.json()).error.code, "not_found");
  assert.equal(f.checks, 0);
  const response = await send("export");
  assert.deepEqual(await response.json(), { path });
  assert.equal(f.checks, 2);
  assert.deepEqual(await readFile(join(f.root, path)), data);
  assert.equal(fs.statSync(join(f.root, path)).mode & 0o111, 0);
  assert.equal(await readFile(join(f.root, sourcePath), "utf8"), "original");
  assert.equal(maxExportBytes, 104857600);
  assert.equal(maxExportBodyBytes, 139810136 + 65536);
  // Reject an oversized declaration before buffering a 100 MiB fixture.
  const rejected = await new Promise((resolve, reject) => {
    const req = request(
      `${discovery.baseUrl}/api/commands/local.files.export`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${discovery.token}`,
          "Content-Type": "application/json",
          "Content-Length": maxExportBodyBytes + 1,
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => {
          resolve(response.statusCode);
          req.destroy();
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(3000, () =>
      req.destroy(new Error("Missing size rejection")),
    );
    req.flushHeaders();
  });
  assert.equal(rejected, 413);
  assert.equal(f.checks, 2);
  assert.deepEqual(f.calls, []);
});

test("export only accepts a new file, never launch parameters", async (t) => {
  const f = await fixture(t);
  for (const extra of [
    { editor: "test-editor" },
    { app: "Test.app" },
    { args: ["a"] },
    { command: "open" },
  ])
    await assert.rejects(f.export(extra), { name: "ZodError" });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await readdir(f.root), [sourcePath]);
});

test("base64 is canonical across chunk boundaries and bounded before decoding", async (t) => {
  const f = await fixture(t);
  for (const blob of [
    "",
    "Zg",
    "Zh==",
    "YQ==Yg==",
    "YQ-_",
    " YQ=",
    "YY??",
    `${"AAAA".repeat(65535)}YQ==Yg==`,
  ]) {
    await assert.rejects(f.export({ blob, path: "new/file.pdf" }), {
      code: "invalid_input",
    });
  }
  await assert.rejects(
    f.export({ blob: "AAAA".repeat(Math.ceil(maxExportBytes / 3) + 1) }),
    { code: "too_large" },
  );
  assert.deepEqual(await readdir(f.root), [sourcePath]);
});

test("no overwrites, new active files, project escapes, symlinks, hardlinked sources or ignored files", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.base, "outside.xlsx"), "outside");
  await symlink(f.base, join(f.root, "shortcut"));
  await symlink(join(f.base, "outside.xlsx"), join(f.root, "link.xlsx"));
  for (const path of [
    sourcePath,
    "link.xlsx",
    "shortcut/saved.png",
    "../file.pdf",
    "/tmp/file.pdf",
    "x\\file.pdf",
    ".GiT/refs/x.pdf",
    ".github/workflows/test.pdf",
    "x.app/Contents/data.png",
    "a\u202egnp.js",
    "test:bad.pdf",
    "AGENTS.md",
    "scripts/SKILL.md",
    "lib/CMakeLists.txt",
    "test.ts",
    "run.sh",
    "page.html",
    "page.svg",
    "open.command",
    "data.xlsm",
    "package.json",
    "x.js ",
    "run",
    "a\n.xlsx",
  ]) {
    await assert.rejects(f.export({ path }), undefined, path);
  }
  for (const path of [
    "link.xlsx",
    "shortcut/outside.xlsx",
    "missing.xlsx",
    "../outside.xlsx",
    "shortcut",
  ]) {
    await assert.rejects(f.export({ sourcePath: path }));
  }
  f.readOnly = true;
  await assert.rejects(f.export(), { code: "permission_denied" });
  f.readOnly = false;
  f.tracked = output.path;
  await assert.rejects(f.export(), { code: "already_exists" });
  f.tracked = undefined;
  f.ignored.add(output.path);
  await assert.rejects(f.export(), { code: "ignored_file" });
  f.ignored.clear();
  f.ignored.add(sourcePath);
  await assert.rejects(f.export(), { code: "ignored_file" });
  f.ignored.clear();
  await link(join(f.root, sourcePath), join(f.base, "alias.xlsx"));
  await assert.rejects(f.export(), { code: "file_changed" });
  assert.equal(await readFile(join(f.base, "outside.xlsx"), "utf8"), "outside");
  assert.equal(fs.existsSync(join(f.base, "saved.png")), false);
  assert.equal(await readFile(join(f.root, sourcePath), "utf8"), "original");
  assert.deepEqual(f.calls, []);
});

test("export requires project and desktop write access", async (t) => {
  const f = await fixture(t);
  for (const input of [
    { ref: "fixed" },
    { refOrigin: "server" },
    { fileSource: "remote" },
  ])
    await assert.rejects(f.export(input), { code: "read_only" });
  await assert.rejects(f.export({ expectedMemberId: "other" }), {
    code: "wrong_account",
  });
  await assert.rejects(f.export({ expectedWorkspaceId: "other" }), {
    code: "wrong_account",
  });
  for (const [key, value, code] of [
    ["actor", "other", "wrong_account"],
    ["workspace", "other", "wrong_account"],
    ["access", "pending", "forbidden"],
    ["role", null, "forbidden"],
    ["archived", true, "forbidden"],
    ["repository", "fixture/changed", "repository_mismatch"],
  ]) {
    const prior = f[key];
    f[key] = value;
    await assert.rejects(f.export(), { code });
    f[key] = prior;
  }
  await assert.rejects(
    new Projects(f.base).command("local.files.export", output),
    { code: "account_required" },
  );
  assert.deepEqual(await readdir(f.root), [sourcePath]);
  assert.deepEqual(f.calls, []);
});

test("rechecks permission, source identity, branch, registration and cancellation before publishing", async (t) => {
  const f = await fixture(t);
  const path = "New/Report.xlsx";
  const abort = new AbortController();
  for (const [change, code] of [
    [
      () => {
        f.role = null;
      },
      "forbidden",
    ],
    [
      () => {
        f.branch = "other";
      },
      "file_changed",
    ],
    [() => f.map({ projectPath: "" }), "repository_mismatch"],
    [
      async () => {
        await rename(join(f.root, sourcePath), join(f.base, "first.xlsx"));
        await writeFile(join(f.root, sourcePath), "new");
      },
      "file_changed",
    ],
    [() => abort.abort(), undefined],
  ]) {
    f.checks = 0;
    f.beforeAccess = (n) => (n === 2 ? change() : undefined);
    await assert.rejects(
      f.export({ path }, { signal: abort.signal }),
      code ? { code } : { name: "AbortError" },
    );
    assert.deepEqual(await readdir(f.root), [sourcePath]);
    f.branch = "main";
    f.role = "member";
    await f.map({});
  }
});

test("nested repositories and a parent exchanged for a link cannot redirect output", async (t) => {
  const f = await fixture(t);
  const dir = join(f.root, "reports");
  await mkdir(dir);
  await writeFile(join(dir, ".git"), "fixture");
  const path = "reports/summary.pdf";
  await assert.rejects(f.export({ path }), { code: "invalid_path" });
  await rm(join(dir, ".git"));
  const before = f.checks;
  f.beforeAccess = async (n) => {
    if (n !== before + 2) return;
    await rename(dir, join(f.base, "moved"));
    await symlink(f.base, dir);
  };
  await assert.rejects(f.export({ path }));
  assert.equal(fs.existsSync(join(f.base, "summary.pdf")), false);
  assert.deepEqual(await readdir(join(f.base, "moved")), []);
  assert.deepEqual((await readdir(f.root)).sort(), [sourcePath, "reports"]);
});

test("a concurrent create wins without being replaced", async (t) => {
  const f = await fixture(t);
  f.beforeAccess = (n) =>
    n === 2 ? writeFile(join(f.root, output.path), "other") : undefined;
  await assert.rejects(f.export(), { code: "already_exists" });
  assert.equal(await readFile(join(f.root, output.path), "utf8"), "other");
  assert.deepEqual((await readdir(f.root)).sort(), [sourcePath, output.path]);
});

test("every format requires the current installed file view of this writable source", async (t) => {
  const f = await fixture(t);
  for (const values of [
    { uri: undefined },
    { viewId: undefined },
    { viewId: "different" },
    { uri: `${uri}?ref=other` },
  ])
    await assert.rejects(f.export(values));
  for (const [which, changes] of [
    [
      "source",
      [
        { writable: false },
        { ref: "1".repeat(40) },
        { projectId: "other" },
        { workspaceId: "other" },
        { memberId: "other" },
        { resourceUri: "ws-file://DEMO/Other.xlsx" },
        { filePath: "Another.xlsx" },
        { fileSource: "remote" },
        { writeRoot: undefined },
        { writeRoot: { kind: "folder", uri } },
        { writeRoot: { kind: "file", uri: "ws-file://DEMO/Other.xlsx" } },
      ],
    ],
    [
      "scope",
      [
        { memberId: "other" },
        { workspaceId: "other" },
        { documentUri: undefined },
        { documentUri: "ws-file://DEMO/Other.xlsx" },
        { projects: [] },
        {
          projects: [
            { ...f.scope.projects[0], repository: "fixture/different" },
          ],
        },
        { types: [{ kind: "folder", extension: "xlsx", required: [] }] },
        { types: [] },
      ],
    ],
  ]) {
    const original = f[which];
    for (const change of changes) {
      f[which] = { ...original, ...change };
      await assert.rejects(f.export(), { code: "forbidden" });
    }
    f[which] = original;
  }
  assert.deepEqual(await readdir(f.root), [sourcePath]);
  for (const path of ["Project.XMP", "Drawing.dxf", "Movie.MOV"])
    assert.deepEqual(await f.export({ path }), { path });
  f.runtime.exportScope.close(viewId);
  await assert.rejects(f.export(), { code: "forbidden" });
});

test("withdrawal of the view or write permission cleans up a staged export", async (t) => {
  const f = await fixture(t);
  for (const change of [
    () => {
      f.source.writable = false;
    },
    () => {
      delete f.scope.documentUri;
    },
  ]) {
    f.source.writable = true;
    f.checks = 0;
    f.beforeAccess = (n) => {
      if (n === 2) change();
    };
    await assert.rejects(f.export({ path: "Reports/New.pdf" }), {
      code: "forbidden",
    });
    assert.deepEqual(await readdir(f.root), [sourcePath]);
  }
  assert.equal(f.views, 4);
});

test("an unsigned or self-declared format never authorizes project output", async (t) => {
  const f = await fixture(t);
  const grant = {
    plugin: "test-editor",
    version: "1.0.0",
    extensions: ["custom"],
  };
  const policy = {
    schema: 1,
    capability: "work-system.project-file.create",
    grants: [grant],
    signature: Buffer.alloc(64).toString("base64"),
  };
  for (const formatPolicy of [
    undefined,
    null,
    {},
    policy,
    { ...policy, key: "guest" },
    { ...policy, signature: "bad" },
  ]) {
    await assert.rejects(f.export({ path: "New.custom", formatPolicy }), {
      code: "unsupported_file",
    });
  }
  assert.deepEqual(await readdir(f.root), [sourcePath]);
});

// Supply a public registry for cross-repository checks. The local app and its
// standard test run have no dependency on any distribution repository.
const registry = process.env.WORK_SYSTEM_TEST_FORMAT_POLICY;
if (registry)
  test("published approval is bound to the active plugin and version, including at publication", async (t) => {
    const f = await fixture(t);
    const policy = JSON.parse(await readFile(registry, "utf8"));
    let n = 0;
    for (const row of policy.grants) {
      Object.assign(f.installation, { name: row.plugin, version: row.version });
      for (const extension of row.extensions) {
        const path = `Export-${++n}.${extension.toUpperCase()}`;
        assert.deepEqual(await f.export({ path, formatPolicy: policy }), {
          path,
        });
        assert.deepEqual(await readFile(join(f.root, path)), contents);
      }
    }
    const [first] = policy.grants;
    const path = `Rejected/Document.${first.extensions[0]}`;
    const save = (formatPolicy = policy) => f.export({ path, formatPolicy });
    const active = {
      ...f.installation,
      name: first.plugin,
      version: first.version,
    };
    for (const change of [
      { name: "unapproved-app" },
      { version: "99.0.0" },
      { activeReleaseId: randomUUID() },
      { id: randomUUID() },
      { status: "disabled" },
    ]) {
      f.installation = { ...active, ...change };
      await assert.rejects(save());
    }
    f.installation = { ...active };
    for (const change of [
      { schema: 2 },
      { capability: "work-system.project-file.replace" },
      { signature: Buffer.alloc(64).toString("base64") },
      { grants: [{ ...first, extensions: [...first.extensions, "extra"] }] },
      { grants: policy.grants.slice(0, -1) },
      { key: "guest" },
    ])
      await assert.rejects(save({ ...policy, ...change }), {
        code: "unsupported_file",
      });
    for (const path of [
      "Run.command",
      "data.xlsm",
      "page.html",
      "package.json",
      "run.exe",
      "new.unknown",
      "other.svg",
      "AGENTS.md",
    ])
      await assert.rejects(f.export({ path, formatPolicy: policy }), {
        code: "unsupported_file",
      });
    f.checks = 0;
    f.beforeAccess = (n) => {
      if (n === 2) f.installation.activeReleaseId = randomUUID();
    };
    await assert.rejects(save(), { code: "forbidden" });
    assert.equal(fs.existsSync(join(f.root, "Rejected")), false);
    assert.equal(await readFile(join(f.root, sourcePath), "utf8"), "original");
  });

const jobAccount = {
  expectedMemberId: "member",
  expectedWorkspaceId: "workspace",
};

// Use the Web caller itself so a change to its request cannot silently
// diverge from the runtime's strict resource schema.
function bindJob(runtime, rootUri, source, view = viewId) {
  const target = {
    pluginId,
    projectId,
    source: "installed",
    entrypoint: "file",
    fileSource: "local",
  };
  return jobBinding(
    {
      pluginId,
      releaseId,
      viewId: view,
      hostContext: {
        member: { id: jobAccount.expectedMemberId },
        workspace: { id: jobAccount.expectedWorkspaceId },
        file: {
          projectId,
          resourceUri: rootUri,
          writable: true,
          kind: rootUri === uri ? "file" : "folder",
        },
      },
    },
    target,
    runtime.controller.signal,
    (name, input, signal) =>
      runtime.command(name, JSON.parse(JSON.stringify(input)), { signal }),
    source,
  );
}

test("background jobs stay pinned across a switch, relink or replacement at the same path", async (t) => {
  const f = await fixture(t);
  const files = new PluginFiles(f.runtime.exportScope);
  f.runtime.pluginFiles = files;
  const doc = { viewId, uri };
  const check = (expected) =>
    f.runtime.command("local.plugin.jobSource", {
      ...doc,
      ...jobAccount,
      rootUri: uri,
      expected,
    });
  await assert.rejects(check());
  await f.runtime.command("local.plugin.read", doc);
  const initial = await check();
  assert.deepEqual(Object.keys(initial), ["checkout"]);
  assert.match(initial.checkout, /^[a-f0-9]{64}$/);
  const original = initial.checkout;
  const binding = await bindJob(f.runtime, uri, { documentUri: uri });
  assert.equal(binding.checkout, original);
  assert.deepEqual(await bindJob(f.runtime, uri, { lease: binding }), binding);
  const request = { ...doc, rootUri: uri, ...jobAccount };
  for (const key of Object.keys(jobAccount)) {
    const wrong = { ...request, [key]: "other" };
    await assert.rejects(f.runtime.command("local.plugin.jobSource", wrong), {
      code: "wrong_account",
    });
    await assert.rejects(files.command("local.plugin.jobSource", wrong), {
      code: "forbidden",
    });
    await assert.rejects(
      f.runtime.command("local.plugin.jobSource", {
        ...request,
        [key]: undefined,
      }),
      { name: "ZodError" },
    );
  }
  await assert.rejects(
    f.runtime.command("local.plugin.jobSource", { ...request, extra: true }),
    { name: "ZodError" },
  );
  assert.deepEqual(await check(original), initial);
  const deny = async () => {
    await assert.rejects(check());
    await assert.rejects(check(original));
    await assert.rejects(f.export({ ...jobAccount, jobCheckout: original }));
  };
  f.branch = "review";
  await deny();
  // A newly opened view of the same document on this branch has its own
  // valid read. Neither that view nor a lease is the old checkout.
  const reopened = new PluginFiles(f.runtime.exportScope);
  await reopened.command("local.plugin.read", doc);
  const now = await reopened.command("local.plugin.jobSource", {
    ...doc,
    ...jobAccount,
    rootUri: uri,
  });
  assert.notEqual(now.checkout, original);
  await assert.rejects(
    reopened.command("local.plugin.jobSource", {
      ...doc,
      ...jobAccount,
      rootUri: uri,
      expected: original,
    }),
  );
  f.branch = "main";
  assert.deepEqual(await check(), initial);
  const other = join(f.base, "repo", "second");
  await mkdir(other);
  await writeFile(join(other, sourcePath), "original");
  await f.map({ projectPath: "second" });
  await deny();
  await f.map({});
  const saved = join(f.base, "saved");
  await rename(f.root, saved);
  await rename(other, f.root);
  await deny();
  assert.deepEqual(await readdir(f.root), [sourcePath]);
  await rename(f.root, other);
  await rename(saved, f.root);
  assert.deepEqual(await check(), initial);
  f.source.writable = false;
  await assert.rejects(check());
  await assert.rejects(check(original));
  f.source.writable = true;
  await f.export({ ...jobAccount, jobCheckout: original });
  assert.deepEqual(await readFile(join(f.root, output.path)), contents);
});

test("a folder job requires its observed document and a lease on that exact checkout", async (t) => {
  const f = await fixture(t);
  const dir = "Story.video",
    member = "timeline.fcproj";
  const rootUri = "ws-file://DEMO/Story.video",
    inner = `${rootUri}/${member}`;
  await mkdir(join(f.root, dir));
  await writeFile(join(f.root, dir, member), "initial");
  const scope = f.runtime.exportScope;
  const post = scope.post;
  scope.post = async (name, params) => {
    if (name !== "plugin.verifyView") return post(name, params);
    assert.ok([inner, rootUri].includes(params.uri));
    return {
      ...f.source,
      filePath: params.uri === inner ? `${dir}/${member}` : dir,
      resourceUri: params.uri,
      writeRoot: { kind: "folder", uri: rootUri },
    };
  };
  const files = new PluginFiles(scope);
  f.runtime.pluginFiles = files;
  const innerRead = { viewId, uri: inner };
  const request = { ...innerRead, rootUri, ...jobAccount };
  const check = () => f.runtime.command("local.plugin.jobSource", request);
  const session = fileSession(
    viewId,
    { uri: rootUri, kind: "folder", local: true, writable: true },
    (name, input) => f.runtime.command(name, input),
  );
  await session.read(rootUri);
  await assert.rejects(check());
  await session.read(inner);
  assert.equal(session.sourceUri(), inner);
  const binding = await bindJob(f.runtime, rootUri, {
    documentUri: session.sourceUri(),
  });
  const { checkout } = await check();
  await session.read(inner, true);
  assert.deepEqual(
    await bindJob(f.runtime, rootUri, { documentUri: session.sourceUri() }),
    binding,
  );
  assert.equal(binding.checkout, checkout);
  await assert.rejects(bindJob(f.runtime, rootUri, { documentUri: rootUri }));
  await assert.rejects(
    f.runtime.command("local.plugin.jobSource", { ...request, rootUri: inner }),
  );
  const lease = () =>
    f.runtime.command("local.plugin.jobSource", {
      ...jobAccount,
      viewId: "job",
      uri: rootUri,
      rootUri,
      expected: checkout,
    });
  assert.deepEqual(await lease(), { checkout });
  assert.deepEqual(
    await bindJob(f.runtime, rootUri, { lease: binding }, "job"),
    binding,
  );
  files.close(viewId);
  await assert.rejects(check());
  assert.deepEqual(await lease(), { checkout });
  f.branch = "review";
  await assert.rejects(bindJob(f.runtime, rootUri, { lease: binding }, "job"));
  await assert.rejects(lease());
  f.branch = "main";
  assert.deepEqual(
    await bindJob(f.runtime, rootUri, { lease: binding }, "job"),
    binding,
  );
  assert.deepEqual(await lease(), { checkout });
});
