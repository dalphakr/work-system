import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  delegatedSessions,
  members,
  models,
  session,
  workspaces,
} from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  githubApps,
  githubInstallations,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../src/commands.ts";
import { hash } from "../src/modules/account/auth.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

const tip = "a".repeat(40);
const pull = "b".repeat(40);
const revision = "c".repeat(40);
const tree = "d".repeat(40);
const sample = Buffer.from([0, 1, 2, 3, 4, 5, 6, 128, 254, 255]);
const formats = {
  pdf: "application/pdf",
  mov: "video/quicktime",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
};

function githubFixture(t, origin) {
  const local = globalThis.fetch;
  const repo = "/repos/example/project";
  const upstream = {
    head: tip,
    root: tree,
    folder: "e".repeat(40),
    sha: revision,
    size: sample.length,
    repositoryId: 42,
    requests: [],
    blobs: [],
    open: () => new Response(sample),
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (target.origin === origin) return local(url, options);
    assert.equal(target.origin, "https://api.github.com");
    const path = target.pathname;
    upstream.requests.push(path);
    assert.equal(options.redirect, "error");
    if (path === "/app/installations/11/access_tokens") {
      assert.equal(options.method, "POST");
      return Response.json({
        token: "fixture-installation",
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      });
    }
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Bearer fixture-installation");
    if (path === repo)
      return Response.json({
        id: upstream.repositoryId,
        default_branch: "main",
      });
    if (path === `${repo}/git/ref/heads/main`)
      return Response.json({ object: { sha: upstream.head, type: "commit" } });
    if (path.startsWith(`${repo}/compare/`))
      return Response.json({
        status: "diverged",
        merge_base_commit: { sha: tree },
      });
    if (
      path === `${repo}/git/commits/${tip}` ||
      path === `${repo}/git/commits/${pull}`
    )
      return Response.json({
        sha: path.split("/").at(-1),
        tree: { sha: tree },
      });
    if (
      path === `${repo}/git/trees/main` ||
      path === `${repo}/git/trees/${tree}` ||
      path === `${repo}/git/trees/${upstream.folder}`
    ) {
      const file = (path) => ({
        path,
        type: "blob",
        mode: "100644",
        sha: upstream.sha,
        size: upstream.size,
      });
      return Response.json({
        truncated: false,
        sha: path.endsWith(upstream.folder) ? upstream.folder : upstream.root,
        tree: [
          ...Object.keys(formats).map((suffix) => file(`sample.${suffix}`)),
          file("sample.PDF"),
          ...([tree, tip].includes(upstream.root) && path.endsWith("/main")
            ? [
                {
                  path: "archive",
                  type: "tree",
                  mode: "040000",
                  sha: upstream.folder,
                },
              ]
            : []),
          ...(target.searchParams.get("recursive") === "1" &&
          [tree, tip].includes(upstream.root)
            ? [file("archive/sample.pdf")]
            : []),
          { ...file("linked.pdf"), mode: "120000" },
          { ...file("module.pdf"), type: "commit", mode: "160000" },
          {
            ...file("folder"),
            type: "tree",
            mode: "040000",
            sha: upstream.folder,
          },
        ],
      });
    }
    if (path === `${repo}/git/blobs/${revision}`) {
      assert.equal(headers.get("accept"), "application/vnd.github.raw+json");
      upstream.blobs.push(headers.get("range"));
      return upstream.open(headers, options.signal);
    }
    assert.fail(`Unexpected GitHub request: ${path}`);
  });
  return upstream;
}

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-project-media-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const host = await openDatabase(dir);
  t.after(async () => {
    await host.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host;
  const secret = randomBytes(32).toString("hex");
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Media" });
  const reader = await signup(host, "Reader", workspaceId, secret);
  const other = await signup(host, "Other", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, reader.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: other.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Media",
    identifier: "MEDIA",
    visibility: "private",
    repository: "example/project",
    repositoryId: "42",
    defaultBranch: "main",
    filesCommitSha: tip,
    filePathsIndexed: true,
  });
  const joinProject = (userId) =>
    db.insert(projectMembers).values({ projectId, userId, role: "member" });
  await joinProject(reader.id);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId,
    appId: "10",
    clientId: "fixture",
    clientSecret: "fixture",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    organization: "example",
    installationId: "11",
    callback: "https://example.test/callback",
  });
  await db.insert(githubInstallations).values({
    workspaceId,
    installationId: "11",
    accountLogin: "example",
  });
  const { origin, invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  const upstream = githubFixture(t, origin);
  const input = { projectId, path: "sample.pdf" };
  function post(body = input, headers = {}, who = reader, signal) {
    return fetch(`${origin}/api/project-media`, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        ...(who && { cookie: who.state.headers.get("cookie") }),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal,
    });
  }
  return {
    db,
    workspaceId,
    reader,
    other,
    input,
    post,
    invoke,
    upstream,
    joinProject,
  };
}

async function refusal(reply, status, code) {
  const response = await reply;
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  assert.equal(result.error.code, code);
  assert.ok(result.error.message);
  assert.ok(!JSON.stringify(result).includes("fixture-installation"));
  return response;
}

async function bytes(reply, status, expected, type = "application/pdf") {
  const response = await reply;
  const data = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, status, data.toString());
  assert.deepEqual(data, expected);
  const headers = response.headers;
  assert.equal(headers.get("content-type"), type);
  assert.equal(headers.get("content-disposition"), "attachment");
  assert.equal(headers.get("content-length"), String(expected.length));
  assert.equal(headers.get("x-work-system-revision"), revision);
  assert.equal(headers.get("etag"), `"${revision}"`);
  assert.equal(headers.get("accept-ranges"), "bytes");
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.match(headers.get("cache-control"), /no-store/);
  assert.ok(!JSON.stringify([...headers]).includes("fixture-installation"));
  return headers;
}

test("host project media over authenticated HTTP", {
  timeout: 60000,
}, async (t) => {
  const {
    db,
    workspaceId,
    input,
    reader,
    other,
    invoke,
    post,
    upstream,
    joinProject,
  } = await setup(t);
  const { projectId } = input;
  const atTip = { ...input, ref: tip, refOrigin: { kind: "project" } };
  const ordinary = upstream.open;
  const revoke = () =>
    db.delete(projectMembers).where(eq(projectMembers.userId, reader.id));

  await t.test(
    "only a cookie-authenticated member with project access and a relative path can read",
    async () => {
      await refusal(post(input, {}, null), 401, "unauthenticated");
      await refusal(post(input, {}, other), 404, "not_found");
      const foreign = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: foreign, name: "Elsewhere", singleton: false });
      await db
        .update(members)
        .set({ workspaceId: foreign })
        .where(eq(members.id, reader.id));
      await refusal(post(), 404, "not_found");
      await db
        .update(members)
        .set({ workspaceId })
        .where(eq(members.id, reader.id));
      const [login] = await db
        .select()
        .from(session)
        .where(eq(session.userId, reader.id));
      const delegated = randomUUID();
      await db.insert(delegatedSessions).values({
        sessionId: login.id,
        agentId: randomUUID(),
        tokenHash: hash(delegated),
        expiresAt: new Date(Date.now() + 60000),
      });
      await refusal(
        post(input, { authorization: `Bearer ${delegated}` }),
        403,
        "forbidden",
      );
      await refusal(
        post(input, { "content-type": "text/plain" }),
        415,
        "invalid_input",
      );
      await refusal(post("{"), 400, "invalid_input");
      await refusal(post(" ".repeat(33000)), 413, "payload_too_large");
      for (const path of [
        "/tmp/a.pdf",
        "../a.pdf",
        "C:/a.pdf",
        "~/a.pdf",
        "file:///tmp/a.pdf",
        "https://example.test/a.pdf",
        ".git/a.pdf",
        "a\\b.pdf",
      ])
        await refusal(post({ projectId, path }), 400, "invalid_input");
      for (const extra of [
        { url: "https://example.test/a.pdf" },
        { sha: revision },
        { viewId: randomUUID() },
        { ref: "main" },
        { refOrigin: { kind: "project" } },
        { ref: tip, refOrigin: { kind: "local-head" } },
        { ref: tip, refOrigin: { kind: "project", sha: revision } },
      ])
        await refusal(post({ ...input, ...extra }), 400, "invalid_input");
      for (const path of [
        "cover.png",
        "vector.svg",
        "readme.md",
        "file.html",
        "doc.docx",
        "clip.avi",
        "mp4",
      ])
        await refusal(post({ projectId, path }), 415, "unsupported_media_type");
      assert.deepEqual(upstream.requests, []);
      await db.update(githubInstallations).set({ suspended: true });
      await refusal(post(), 404, "not_found");
      await db.update(githubInstallations).set({ suspended: false });
      await db.update(projects).set({ repositoryInstalled: false });
      await refusal(post(), 409, "github_repo_not_accessible");
      await db.update(projects).set({ repositoryInstalled: true });
      assert.deepEqual(upstream.requests, []);
      for (const path of [
        "linked.pdf",
        "module.pdf",
        "missing.pdf",
        "linked.pdf/sample.pdf",
      ])
        await refusal(post({ projectId, path }), 404, "not_found");
      upstream.repositoryId++;
      await refusal(post(), 409, "repository_changed");
      upstream.repositoryId--;
      assert.deepEqual(upstream.blobs, []);
    },
  );

  await t.test(
    "raw Git blob bytes and exact built-in types, including a nested uppercase path",
    async () => {
      for (const [suffix, type] of Object.entries(formats))
        await bytes(
          post({ projectId, path: `sample.${suffix}` }),
          200,
          sample,
          type,
        );
      await bytes(post({ projectId, path: "folder/sample.PDF" }), 200, sample);
      assert.ok(upstream.blobs.every((range) => range === null));
    },
  );

  await t.test(
    "a cached document is reauthorized without another transfer and stale copies are refreshed",
    async () => {
      const cached = { ...input, knownRevision: revision };
      const before = upstream.blobs.length;
      await refusal(post(cached, {}, other), 404, "not_found");
      const response = await post(cached);
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("X-Work-System-Revision"), revision);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal((await response.arrayBuffer()).byteLength, 0);
      assert.equal(upstream.blobs.length, before);
      await bytes(post({ ...input, knownRevision: tip }), 200, sample);
      assert.equal(upstream.blobs.length, before + 1);
    },
  );

  await t.test(
    "a nested preview reuses only immutable directory entries and rechecks the branch and membership",
    async () => {
      const nested = { projectId, path: "folder/sample.PDF" };
      const start = upstream.requests.length;
      const before = upstream.blobs.length;
      // First encounter in this project, followed by a foreground refresh.
      upstream.folder = "f".repeat(40);
      await bytes(post(nested), 200, sample);
      const cached = { ...nested, knownRevision: revision };
      const refreshed = await post(cached);
      assert.equal(refreshed.status, 204);
      const calls = upstream.requests.slice(start);
      assert.equal(calls.filter((p) => p.endsWith("/trees/main")).length, 4);
      assert.equal(calls.filter((p) => p.endsWith(upstream.folder)).length, 1);
      assert.equal(upstream.blobs.length, before + 1);
      const checked = upstream.requests.length;
      await refusal(post(cached, {}, other), 404, "not_found");
      assert.equal(upstream.requests.length, checked);
      await refusal(
        post({ projectId, path: "folder/linked.pdf" }),
        404,
        "not_found",
      );
      upstream.open = () => {
        upstream.folder = "2".repeat(40);
        upstream.sha = "3".repeat(40);
        return ordinary();
      };
      try {
        await refusal(post(nested), 412, "revision_changed");
      } finally {
        upstream.open = ordinary;
        upstream.folder = "e".repeat(40);
        upstream.sha = revision;
      }
    },
  );

  await t.test(
    "opening a listed preview requires a fresh root but no second walk of an unchanged tree",
    async () => {
      const nested = { projectId, path: "archive/sample.pdf" };
      const listing = await invoke(reader, "projects.files.listTree", {
        projectId,
      });
      assert.ok(listing.paths.includes(nested.path));
      const before = upstream.requests.length;
      await bytes(post(nested), 200, sample);
      // GitHub also returns the resolved commit ID for /git/trees/main.
      upstream.root = tip;
      await bytes(post(nested), 200, sample);
      assert.deepEqual(
        upstream.requests.slice(before).filter((p) => p.includes("/trees/")),
        Array(4).fill("/repos/example/project/git/trees/main"),
      );
      const transferred = upstream.blobs.length;
      await refusal(post(nested, {}, other), 404, "not_found");
      // The default branch no longer has the archive folder.
      upstream.root = "4".repeat(40);
      try {
        await refusal(post(nested), 404, "not_found");
        assert.equal(upstream.blobs.length, transferred);
      } finally {
        upstream.root = tree;
      }
    },
  );

  await t.test(
    "one byte range is normalized for GitHub, with strong or bare If-Match",
    async () => {
      for (const [range, normalized, start, end] of [
        ["bytes=2-5", "bytes=2-5", 2, 5],
        ["bytes=-3", "bytes=7-9", 7, 9],
        ["bytes=6-", "bytes=6-9", 6, 9],
        ["bytes=9-99", "bytes=9-9", 9, 9],
      ]) {
        const headers = await bytes(
          post(input, { range, "if-match": revision }),
          206,
          sample.subarray(start, end + 1),
        );
        assert.equal(upstream.blobs.at(-1), normalized);
        assert.equal(headers.get("content-range"), `bytes ${start}-${end}/10`);
      }
      upstream.open = () =>
        new Response(sample.subarray(3, 6), {
          status: 206,
          headers: { "content-range": "bytes 3-5/10", "content-length": "3" },
        });
      await bytes(
        post(input, { range: "bytes=3-5", "if-match": `"${revision}"` }),
        206,
        sample.subarray(3, 6),
      );
      const count = upstream.blobs.length;
      for (const range of [
        "bytes=10-",
        "bytes=-0",
        "bytes=4-2",
        "bytes=0-2,5-6",
        "items=1-3",
      ]) {
        const error = await refusal(
          post(input, { range }),
          416,
          "invalid_range",
        );
        assert.equal(error.headers.get("content-range"), "bytes */10");
      }
      for (const tag of [tip, `W/"${revision}"`])
        await refusal(
          post(input, { "if-match": tag }),
          412,
          "revision_changed",
        );
      assert.equal(upstream.blobs.length, count);
      upstream.open = ordinary;
    },
  );

  await t.test(
    "size limits apply to the full source before any ranged read",
    async () => {
      const range = { range: "bytes=0-0" };
      for (const [path, mib] of [
        ["sample.pdf", 50],
        ["sample.mp3", 100],
        ["sample.webm", 100],
      ]) {
        upstream.size = mib * 1024 ** 2;
        upstream.open = () =>
          new Response(sample.subarray(0, 1), {
            status: 206,
            headers: { "content-range": `bytes 0-0/${upstream.size}` },
          });
        await bytes(
          post({ projectId, path }, range),
          206,
          sample.subarray(0, 1),
          formats[path.split(".")[1]],
        );
        const count = upstream.blobs.length;
        upstream.size++;
        await refusal(post({ projectId, path }, range), 413, "too_large");
        assert.equal(upstream.blobs.length, count);
      }
      upstream.size = undefined;
      await refusal(post(), 502, "media_metadata_unavailable");
      upstream.size = 0;
      await bytes(post(), 200, Buffer.alloc(0));
      await refusal(post(input, range), 416, "invalid_range");
      upstream.size = sample.length;
      upstream.open = ordinary;
    },
  );

  await t.test(
    "invalid upstream lengths and partial responses fail closed",
    async () => {
      for (const response of [
        new Response(sample, { headers: { "content-length": "11" } }),
        new Response(sample, { headers: { "content-encoding": "gzip" } }),
        new Response(sample, {
          status: 206,
          headers: { "content-range": "bytes 0-9/11" },
        }),
      ]) {
        upstream.open = () => response;
        await refusal(
          post(input, { range: "bytes=0-9" }),
          502,
          "invalid_media_response",
        );
      }
      upstream.open = () => new Response(null, { status: 416 });
      await refusal(post(input, { range: "bytes=2-5" }), 416, "invalid_range");
      upstream.open = () => {
        throw new TypeError("fixture-installation");
      };
      await refusal(post(), 502, "github_unreachable");
      upstream.open = ordinary;
    },
  );

  await t.test(
    "normal file commands and remote plugin previews still enforce FS-03",
    async () => {
      const before = upstream.blobs.length;
      for (const [command, body] of [
        ["projects.files.read", input],
        ["projects.files.readAtRef", atTip],
      ])
        await assert.rejects(invoke(reader, command, body), {
          code: "local_folder_required",
          status: 409,
        });
      const { viewId } = await invoke(reader, "plugin.bindDevView", {
        pluginId: "media",
        releaseId: "dev",
        deviceId: "test",
        entrypoint: "preview",
        fileSource: "remote",
        projectId,
        filePath: "sample.mp4",
      });
      await assert.rejects(
        invoke(reader, "plugin.mediaUrl", {
          viewId,
          uri: "ws-file://MEDIA/sample.mp4",
        }),
        { code: "local_folder_required", status: 409 },
      );
      assert.equal(upstream.blobs.length, before);
    },
  );

  await t.test(
    "default branch movement, mismatched origins and a lost ancestry check stop delivery",
    async () => {
      await bytes(post(atTip), 200, sample);
      const before = upstream.blobs.length;
      await refusal(post({ ...input, ref: revision }), 404, "not_found");
      await refusal(post({ ...atTip, ref: revision }), 404, "not_found");
      assert.equal(upstream.blobs.length, before);
      upstream.open = () => {
        upstream.head = pull;
        return ordinary();
      };
      await refusal(post(atTip), 404, "not_found");
      upstream.head = tip;
      upstream.open = () => {
        upstream.sha = tree;
        return ordinary();
      };
      await refusal(post(), 412, "revision_changed");
      upstream.sha = revision;
      upstream.open = ordinary;
    },
  );

  await t.test(
    "a private PR is bound to its exact visible thread, including legacy locations",
    async () => {
      const pullId = randomUUID(),
        issueId = randomUUID(),
        channelId = randomUUID();
      await db.insert(channels).values({
        id: channelId,
        workspaceId,
        type: "project",
        name: "files",
        projectId,
        creatorId: reader.id,
      });
      await db.insert(threads).values({
        id: pullId,
        channelId,
        rootId: pullId,
        path: [pullId],
        authorId: reader.id,
        body: "Private review",
        isPrivate: true,
        type: "pr",
      });
      await db
        .insert(projectIssues)
        .values({ threadId: issueId, projectId, number: 1, title: "Media" });
      await db.insert(projectPulls).values({
        threadId: pullId,
        issueId,
        projectId,
        number: 1,
        nodeId: "pull-1",
        title: "Review",
        url: "https://example.test/pull/1",
        state: "open",
        headSha: pull,
        headBranch: "feature",
        baseBranch: "main",
        mergeability: "clean",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
      });
      await joinProject(other.id);
      const pinned = {
        ...input,
        ref: pull,
        refOrigin: { kind: "pull", pullId },
      };
      await bytes(post(pinned), 200, sample);
      await bytes(post({ ...input, ref: pull }), 200, sample);
      const before = upstream.blobs.length;
      await refusal(post(pinned, {}, other), 404, "not_found");
      await refusal(
        post({ ...pinned, refOrigin: { kind: "project" } }),
        404,
        "not_found",
      );
      await refusal(
        post({ ...pinned, refOrigin: { kind: "pull", pullId: randomUUID() } }),
        404,
        "not_found",
      );
      assert.equal(upstream.blobs.length, before);
      upstream.open = async () => {
        await db
          .update(threads)
          .set({ deletedAt: new Date().toISOString() })
          .where(eq(threads.id, pullId));
        return ordinary();
      };
      await refusal(post(pinned), 404, "not_found");
      upstream.open = ordinary;
    },
  );

  await t.test(
    "access lost while opening cancels the GitHub body before delivery",
    async () => {
      let cancelled = false;
      upstream.open = async () => {
        await revoke();
        return new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        );
      };
      await refusal(post(), 404, "not_found");
      assert.equal(cancelled, true);
      await joinProject(reader.id);
      upstream.open = ordinary;
    },
  );

  await t.test(
    "an aborted client and a revoked login both stop in-flight bytes",
    async () => {
      for (const action of [
        "cancel",
        "project",
        "installation",
        "uninstall",
        "app",
        "member",
        "logout",
      ]) {
        const abort = new AbortController();
        const cancelled = Promise.withResolvers();
        let sender;
        upstream.open = () =>
          new Response(
            new ReadableStream({
              start(controller) {
                sender = controller;
                controller.enqueue(sample.subarray(0, 3));
              },
              cancel() {
                cancelled.resolve();
              },
            }),
          );
        const response = await post(input, {}, reader, abort.signal);
        assert.equal(response.status, 200);
        const stream = response.body.getReader();
        assert.deepEqual(
          Buffer.from((await stream.read()).value),
          sample.subarray(0, 3),
        );
        if (action === "cancel") abort.abort();
        else {
          if (action === "project") await revoke();
          if (action === "installation")
            await db.update(githubInstallations).set({ suspended: true });
          if (action === "uninstall") await db.delete(githubInstallations);
          if (action === "app")
            await db.update(githubApps).set({ appId: "12" });
          if (action === "member")
            await db
              .update(members)
              .set({ active: false })
              .where(eq(members.id, reader.id));
          if (action === "logout")
            await db.delete(session).where(eq(session.userId, reader.id));
          sender.enqueue(sample.subarray(3));
          await assert.rejects(stream.read());
        }
        await cancelled.promise;
        if (action === "project") await joinProject(reader.id);
        if (action === "installation")
          await db.update(githubInstallations).set({ suspended: false });
        if (action === "uninstall")
          await db.insert(githubInstallations).values({
            workspaceId,
            installationId: "11",
            accountLogin: "example",
          });
        if (action === "app") await db.update(githubApps).set({ appId: "10" });
        if (action === "member")
          await db
            .update(members)
            .set({ active: true })
            .where(eq(members.id, reader.id));
      }
      await refusal(post(), 401, "unauthenticated");
    },
  );
});
