import assert from "node:assert/strict";
import childProcess from "node:child_process";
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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyProjectFileAccess } from "../src/file-access.ts";
import { listen, maxExportBodyBytes, maxExportBytes } from "../src/http.ts";
import { Projects } from "../src/projects.ts";
import { Runtime } from "../src/runtime.ts";

const projectId = "test-project";
const repository = "fixture/native";
const sourcePath = "Budget.xlsx";
const contents = Buffer.from([0, 1, 255, 224, 254]);
const output = {
  projectId,
  path: "Export.xlsx",
  sourcePath,
  blob: contents.toString("base64"),
};
const editor = { projectId, path: sourcePath, editor: "gridcraft" };

// Exercise the real Runtime queue, project mapping and grant checks. Never
// invoke Git, inspect the user's installed applications or launch a process.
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
  const { lstatSync, accessSync } = fs;
  const { native } = fs.realpathSync;
  t.after(() => {
    Object.assign(childProcess, { spawn, execFile });
    Object.assign(fs, { lstatSync, accessSync });
    fs.realpathSync.native = native;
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
  childProcess.execFile = (command, args, options, callback) => {
    state.calls.push({ command, args });
    assert.equal(options.shell, undefined);
    assert.ok(["/usr/bin/open", "/usr/bin/codesign"].includes(command));
    callback(state.fail === command ? Error("refused") : null, "", "");
  };
  const application = (path) =>
    ["/Applications/", join(homedir(), "Applications/")].some((dir) =>
      path.startsWith(dir),
    );
  fs.lstatSync = (path, options) => {
    if (!application(path)) return lstatSync(path, options);
    if (!state.app || !(path === state.app || path.startsWith(`${state.app}/`)))
      return;
    return {
      isFile: () => path !== state.app,
      isDirectory: () => path === state.app,
      dev: 1n,
      ino: state.ino ?? 2n,
      size: 123n,
      ctimeNs: 1n,
      mtimeNs: 1n,
      uid: 0n,
      mode: state.mode ?? 0o755n,
    };
  };
  fs.accessSync = (path, mode) => {
    if (
      state.readOnly &&
      path === join(root, sourcePath) &&
      mode & fs.constants.W_OK
    )
      throw Object.assign(new Error("Read only"), { code: "EACCES" });
    if (!application(path)) return accessSync(path, mode);
  };
  fs.realpathSync.native = (path) =>
    application(path) ? (state.redirect ?? path) : native(path);
  syncBuiltinESMExports();
  state.export = (values, options) =>
    runtime.command("local.files.export", { ...output, ...values }, options);
  state.open = (values) =>
    runtime.command("local.files.openEditor", { ...editor, ...values });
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
  const send = (name, token = discovery.token) =>
    fetch(`${discovery.baseUrl}/api/commands/local.files.${name}`, {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body,
    });
  assert.equal((await send("export", "wrong")).status, 401);
  for (const name of ["openEditor", "create", "write"])
    assert.equal((await send(name)).status, 413);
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
    await assert.rejects(f.open({ path }));
  }
  f.readOnly = true;
  await assert.rejects(f.export(), { code: "permission_denied" });
  await assert.rejects(f.open(), { code: "permission_denied" });
  f.readOnly = false;
  f.tracked = output.path;
  await assert.rejects(f.export(), { code: "already_exists" });
  f.tracked = undefined;
  f.ignored.add(output.path);
  await assert.rejects(f.export(), { code: "ignored_file" });
  f.ignored.clear();
  f.ignored.add(sourcePath);
  await assert.rejects(f.export(), { code: "ignored_file" });
  await assert.rejects(f.open(), { code: "ignored_file" });
  f.ignored.clear();
  await link(join(f.root, sourcePath), join(f.base, "alias.xlsx"));
  await assert.rejects(f.export(), { code: "file_changed" });
  await assert.rejects(f.open(), { code: "file_changed" });
  assert.equal(await readFile(join(f.base, "outside.xlsx"), "utf8"), "outside");
  assert.equal(fs.existsSync(join(f.base, "saved.png")), false);
  assert.equal(await readFile(join(f.root, sourcePath), "utf8"), "original");
  assert.deepEqual(f.calls, []);
});

test("project and desktop write access are required for both commands", async (t) => {
  const f = await fixture(t);
  for (const call of [f.export, f.open]) {
    for (const input of [
      { ref: "fixed" },
      { refOrigin: "server" },
      { fileSource: "remote" },
    ])
      await assert.rejects(call(input), { code: "read_only" });
    await assert.rejects(call({ expectedMemberId: "other" }), {
      code: "wrong_account",
    });
    await assert.rejects(call({ expectedWorkspaceId: "other" }), {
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
      await assert.rejects(call(), { code });
      f[key] = prior;
    }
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

test("openEditor never falls back to a file association or accepts an app path or command", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.open(), { opened: false });
  for (const value of [
    "GridCraft",
    "/Applications/GridCraft.app",
    "gridcraft;open",
    "__proto__",
    "pdfcraft",
  ]) {
    await assert.rejects(f.open({ editor: value }));
  }
  for (const extra of [
    { app: "/Applications/Test.app" },
    { args: ["a"] },
    { command: "open" },
  ])
    await assert.rejects(f.open(extra));
  assert.deepEqual(f.calls, []);
});

test("launches only a verified stable bundle for the requested editor and the exact file", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const f = await fixture(t);
  for (const [name, ext] of Object.entries({
    CADCraft: "dxf",
    DeckCraft: "pptx",
    EffectCraft: "ecproj",
    FigCraft: "figcraft",
    FilmCraft: "fcproj",
    GridCraft: "xlsx",
    LightCraft: "lcpreset",
    PdfCraft: "pdf",
    PhotoCraft: "pcraft",
    VectorCraft: "vectorcraft",
    WordCraft: "docx",
  })) {
    const path = `- note ; test.${ext}`;
    await writeFile(join(f.root, path), contents);
    f.app = join(
      name === "WordCraft" ? join(homedir(), "Applications") : "/Applications",
      `${name}.app`,
    );
    assert.deepEqual(await f.open({ path, editor: name.toLowerCase() }), {
      opened: true,
    });
    const [verify, open] = f.calls.splice(0);
    assert.equal(verify.command, "/usr/bin/codesign");
    assert.equal(verify.args.at(-1), f.app);
    assert.ok(verify.args.includes("--strict"));
    assert.ok(
      verify.args
        .at(-2)
        .includes(`identifier "ai.storyteller.${name.toLowerCase()}"`),
    );
    assert.match(
      verify.args.at(-2),
      /anchor apple generic.*subject\.OU\] = "DJ6XS33FX8"/,
    );
    assert.deepEqual(open, {
      command: "/usr/bin/open",
      args: ["-a", f.app, join(f.root, path)],
    });
  }
});

test("untrusted, redirected or changed apps, changed grants and failed opens have no fallback", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const f = await fixture(t);
  f.app = "/Applications/GridCraft.app";
  f.redirect = "/tmp/wrong.app";
  await assert.rejects(f.open(), { code: "untrusted_editor" });
  f.redirect = undefined;
  f.mode = 0o777n;
  await assert.rejects(f.open(), { code: "untrusted_editor" });
  f.mode = undefined;
  assert.equal(f.calls.length, 0);
  f.fail = "/usr/bin/codesign";
  await assert.rejects(f.open(), { code: "untrusted_editor" });
  f.fail = undefined;
  f.checks = 0;
  f.beforeAccess = (n) => {
    if (n === 2) f.ino = 3n;
  };
  await assert.rejects(f.open(), { code: "untrusted_editor" });
  f.beforeAccess = (n) => {
    if (n === 4) f.role = null;
  };
  await assert.rejects(f.open(), { code: "forbidden" });
  assert.equal(f.calls.filter((c) => c.command === "/usr/bin/open").length, 0);
  f.role = "member";
  f.fail = "/usr/bin/open";
  await assert.rejects(f.open(), { code: "open_failed" });
  assert.equal(f.calls.filter((c) => c.command === "/usr/bin/open").length, 1);
});
