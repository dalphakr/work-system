import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git, Projects } from "../src/projects.ts";

// A github.com double: HTTPS with Basic auth in front of git http-backend,
// reached through a CONNECT proxy so Git still talks to https://github.com.
async function githubDouble(dir, token) {
  const tls = join(dir, "tls");
  await mkdir(tls);
  const ssl = (...args) =>
    execFileSync("openssl", args, { cwd: tls, stdio: "ignore" });
  ssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Fixture CA",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
  );
  await writeFile(join(tls, "san.cnf"), "subjectAltName=DNS:github.com\n");
  ssl(
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=github.com",
    "-keyout",
    "site.key",
    "-out",
    "site.csr",
  );
  ssl(
    "x509",
    "-req",
    "-in",
    "site.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-days",
    "1",
    "-extfile",
    "san.cnf",
    "-out",
    "site.pem",
  );
  const backend = join(
    execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
    "git-http-backend",
  );
  const repos = join(dir, "github");
  const accepted =
    "Basic " + Buffer.from("x-access-token:" + token).toString("base64");
  const site = createHttps(
    {
      key: await readFile(join(tls, "site.key")),
      cert: await readFile(join(tls, "site.pem")),
    },
    (req, res) => {
      if (req.headers.authorization !== accepted) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' });
        res.end();
        return;
      }
      const url = new URL(req.url, "https://github.com");
      const cgi = spawn(backend, [], {
        env: {
          GIT_PROJECT_ROOT: repos,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: req.method,
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
          GIT_PROTOCOL: req.headers["git-protocol"] ?? "",
          REMOTE_USER: "x-access-token",
          REMOTE_ADDR: "127.0.0.1",
        },
      });
      req.pipe(cgi.stdin);
      let head = Buffer.alloc(0),
        started = false;
      cgi.stdout.on("data", (chunk) => {
        if (started) return void res.write(chunk);
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        started = true;
        let status = 200;
        const headers = {};
        for (const line of head.subarray(0, end).toString().split("\r\n")) {
          const [name, ...value] = line.split(":");
          if (name.toLowerCase() === "status")
            status = Number.parseInt(value.join(":"), 10);
          else headers[name] = value.join(":").trim();
        }
        res.writeHead(status, headers);
        res.write(head.subarray(end + 4));
      });
      cgi.on("close", () => res.end());
    },
  );
  const proxy = createHttp();
  proxy.on("connect", (req, socket, head) => {
    const upstream = connect(site.address().port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    repos,
    ca: join(tls, "ca.pem"),
    proxy: "http://127.0.0.1:" + proxy.address().port,
    close: () => {
      proxy.close();
      site.close();
      proxy.closeAllConnections?.();
      site.closeAllConnections?.();
    },
  };
}

async function filesUnder(dir) {
  const out = [];
  for (const entry of await readdir(dir, {
    withFileTypes: true,
    recursive: true,
  }))
    if (entry.isFile())
      out.push(join(entry.parentPath ?? entry.path, entry.name));
  return out;
}

test("03 GH-10: app Git commands authenticate with the member's GitHub account on a Mac without Git credentials", async (t) => {
  const token = "ghs_fixtureMemberToken0123456789";
  const dir = await realpath(await mkdtemp(join(tmpdir(), "git credential ")));
  const github = await githubDouble(dir, token);
  t.after(async () => {
    github.close();
    await rm(dir, { recursive: true, force: true });
  });
  // The member's repository on the double.
  const bare = join(github.repos, "owner", "sample.git");
  await mkdir(join(github.repos, "owner"), { recursive: true });
  await git(dir, "init", "--bare", "--initial-branch", "main", bare);
  const seed = join(dir, "seed");
  await git(dir, "init", "--initial-branch", "main", seed);
  await writeFile(join(seed, "notes.md"), "first\n");
  await git(seed, "add", ".");
  await git(
    seed,
    "-c",
    "user.name=Seed",
    "-c",
    "user.email=seed@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial",
  );
  await git(seed, "push", bare, "main");

  // An empty HOME whose only Git setting is a stored credential of another account.
  const home = join(dir, "home");
  await mkdir(home);
  const stored = "https://x-access-token:ghp_otherAccount@github.com\n";
  await writeFile(join(home, ".git-credentials"), stored);
  await writeFile(join(home, ".gitconfig"), "[credential]\n\thelper = store\n");
  const shim = join(dir, "bin");
  const argv = join(dir, "git-argv.log");
  await mkdir(shim);
  const realGit = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await writeFile(
    join(shim, "git"),
    "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '" +
      argv +
      "'\nexec '" +
      realGit +
      '\' "$@"\n',
    { mode: 0o700 },
  );
  const overrides = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_SSL_CAINFO: github.ca,
    HTTPS_PROXY: github.proxy,
    https_proxy: github.proxy,
    PATH: shim + ":" + process.env.PATH,
  };
  const cleared = [
    "NO_PROXY",
    "no_proxy",
    "ALL_PROXY",
    "all_proxy",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_GLOBAL",
    "GIT_ASKPASS",
    "SSH_ASKPASS",
  ];
  const prior = Object.fromEntries(
    [...Object.keys(overrides), ...cleared].map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, overrides);
  for (const k of cleared) delete process.env[k];
  t.after(() => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const parent = join(dir, "chosen parent");
  await mkdir(parent);
  const input = {
    projectId: "0193a0a4-1c1d-7000-8000-000000000001",
    repository: "owner/sample",
    defaultBranch: "main",
    method: "clone",
  };
  // Before GH-10: Git falls back to this Mac's credentials and fails.
  const before = new Projects(join(dir, "before"));
  await assert.rejects(
    before.command("local.connectFolder", {
      ...input,
      ...(await before.grant(parent)),
    }),
    (e) => /Authentication failed|could not read Username/.test(e.message),
  );

  // Plain Git erased the refused stored credential. Put it back to check that
  // app commands neither read nor change it.
  await writeFile(join(home, ".git-credentials"), stored);
  const issued = [];
  let password = "ghs_revoked";
  const projects = new Projects(
    join(dir, "cache"),
    undefined,
    undefined,
    undefined,
    async (projectId, author) => {
      issued.push({ projectId, author });
      return {
        repository: "owner/sample",
        password,
        ...(author
          ? {
              author: {
                name: "Member Name",
                email: "42+member@users.noreply.github.com",
              },
            }
          : {}),
      };
    },
  );
  const grant = await projects.grant(parent);
  // A refused token asks the member to reconnect, and the same choice works again.
  await assert.rejects(
    projects.command("local.connectFolder", { ...input, ...grant }),
    (e) =>
      e.code === "github_authorization_failed" && !e.message.includes("ghs_"),
  );
  password = token;
  await projects.command("local.connectFolder", { ...input, ...grant });
  const root = join(parent, "sample");
  assert.equal(await readFile(join(root, "notes.md"), "utf8"), "first\n");

  const command = (name, extra = {}) =>
    projects.command(name, { projectId: input.projectId, ...extra });
  // Set as current issue fetches origin with the same account.
  // The server creates the Issue branch on GitHub when it assigns it.
  await git(bare, "branch", "demo-1-retry", "main");
  assert.equal(
    (
      await command("local.setCurrentIssue", {
        issueKey: "DEMO-1",
        branch: "demo-1-retry",
      })
    ).branch,
    "demo-1-retry",
  );
  // Sending files commits with the account's noreply identity and pushes.
  await writeFile(join(root, "notes.md"), "edited\n");
  await command("local.commitAndPush", {
    paths: ["notes.md"],
    branch: "demo-1-retry",
    message: "Edit notes",
  });
  assert.equal(await git(bare, "show", "demo-1-retry:notes.md"), "edited\n");
  assert.equal(
    await git(bare, "log", "-1", "--format=%an <%ae>", "demo-1-retry"),
    "Member Name <42+member@users.noreply.github.com>\n",
  );
  assert(issued.some((call) => call.author));
  assert(issued.every((call) => call.projectId === input.projectId));

  // The token is never written: not in arguments, Git configuration, the
  // stored credentials of this Mac or any file in HOME or the clone.
  const log = await readFile(argv, "utf8");
  assert.match(log, /clone/);
  assert.match(log, /push/);
  assert(!log.includes(token));
  assert.equal(await readFile(join(home, ".git-credentials"), "utf8"), stored);
  for (const file of [
    ...(await filesUnder(home)),
    ...(await filesUnder(join(root, ".git"))),
    ...(await filesUnder(join(dir, "cache"))),
  ])
    assert(!(await readFile(file)).includes(token), file);
});
