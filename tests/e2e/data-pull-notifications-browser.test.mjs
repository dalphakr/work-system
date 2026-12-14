import { fixtureConnection } from "../../apps/server/test/model-connection.fixture.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { postId } from "../../apps/local/src/post-id.ts";
import { git } from "../../apps/local/src/projects.ts";
import { makeRegistry } from "../../apps/server/src/commands.js";
import { auth } from "../../apps/server/src/modules/account/auth.ts";
import { QueryRuntime } from "../../apps/server/src/modules/structured-data/query.ts";
import { attachEvents } from "../../apps/server/src/realtime.ts";
import { webClient } from "../../apps/server/src/web-client.ts";
import { listenToCommands } from "../../apps/server/test/command-http.fixture.mjs";
import { openDatabase } from "../../packages/db/src/connection.ts";
import {
  members,
  models,
  workspaces,
} from "../../packages/db/src/schema/account.ts";
import { builtinRdbMembers } from "../../packages/db/src/schema/builtin-rdb.ts";
import {
  channelMembers,
  channels,
  threadFollows,
  threads,
} from "../../packages/db/src/schema/conversations.ts";
import {
  githubAccounts,
  githubApps,
  projectIssues,
  projectMembers,
  projects,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { openWriteOverlay } from "../../packages/db/src/write-overlay.ts";
import { startGithub } from "./project-flow/github.ts";
import { createRepository, repositoryName } from "./project-flow/repository.ts";

async function registerUser(host, name, workspaceId, secret, role = "member") {
  const email = `${name.toLowerCase()}@example.test`;
  const password = randomBytes(16).toString("hex");
  const state = {
    origin: "http://127.0.0.1:3210",
    address: "127.0.0.1",
    headers: new Headers(),
    responseHeaders: new Headers(),
    secret,
    setupCode: "",
  };
  const result = await host.db.transaction(async (db) =>
    auth(db, state).api.signUpEmail({
      headers: state.headers,
      body: { email, name, password },
      returnHeaders: true,
    }),
  );
  const cookie = result.headers
    .getSetCookie()
    .find((c) => c.includes("session_token="));
  assert.ok(cookie);
  state.headers.set("cookie", cookie.split(";")[0]);
  const id = result.response.user.id;
  await host.db.insert(members).values({ id, workspaceId, role });
  return { id, email, password, state };
}

async function signInBrowser(browser, origin, email, password) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1424, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  const signIn = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/commands/auth.signIn" &&
      res.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await signIn).status()).toBe(200);
  await expect(
    page.getByRole("button", { name: /^Notifications/ }),
  ).toBeVisible({ timeout: 15_000 });
  return { context, page };
}

async function openNotificationsMenu(page) {
  const menu = page.locator('[data-slot="notifications-menu"]');
  if (await menu.isVisible()) return menu;
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(menu).toBeVisible();
  return menu;
}

async function maybeShot(page, filename) {
  const dir = process.env.WORK_SYSTEM_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, filename) });
}

async function expectReviewTarget(page, id, filename) {
  const row = page.locator(`[data-reply-id="${id}"]`);
  await expect(row).toBeInViewport({ ratio: 0.75, timeout: 15_000 });
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(row).toHaveAttribute("data-notification-highlight", "true");
  await maybeShot(page, filename);
  await expect(row).not.toHaveAttribute("data-notification-highlight", "true");
  await expect(row).not.toHaveAttribute("aria-current", "true");
  await expect(row).toBeInViewport({ ratio: 0.75 });
}

test("real browser PR notifications: data-only PR, review_requested, pr_reviewed, UR-03 read, and RDB isolation/revocation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "p281-browser-e2e-"));
  const webTempDir = await mkdtemp(join(tmpdir(), "p281-browser-web-"));
  let host, overlay, runtime, github, repository, stopEvents, browser;
  const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(() => {
    if (previousDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previousDataDir;
  });
  t.after(async () => {
    stopEvents?.();
    await browser?.close();
    try {
      await runtime?.drainForMaintenance();
    } finally {
      try {
        await github?.close();
      } finally {
        try {
          await overlay?.close();
        } finally {
          try {
            await host?.close();
          } finally {
            await rm(dir, { recursive: true, force: true });
            await rm(webTempDir, { recursive: true, force: true });
          }
        }
      }
    }
  });

  host = await openDatabase(dir, undefined, { release: "c".repeat(40) });
  overlay = await openWriteOverlay();
  const { db } = host;

  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const channelId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "PR Notifications QA" });

  const author = await registerUser(
    host,
    "Author",
    workspaceId,
    secret,
    "owner",
  );
  const reviewer = await registerUser(
    host,
    "Reviewer",
    workspaceId,
    secret,
    "member",
  );
  const outsider = await registerUser(
    host,
    "Outsider",
    workspaceId,
    secret,
    "member",
  );
  const all = [author, reviewer, outsider];

  await db.insert(models).values({
    workspaceId,
    creatorId: author.id,
    modelId: "fixture",
    alias: "QA model",
    ...(await fixtureConnection(dir)),
  });

  // Disposable local Git repository & mock GitHub API (zero live GitHub calls).
  repository = await createRepository(dir);
  github = await startGithub(repository);
  const originalSha = await repository.ref("main");
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "api.github.com" || url.hostname === "github.com")
      return originalFetch(
        new URL(url.pathname + url.search, github.url),
        init,
      );
    return originalFetch(input, init);
  });
  const tokenFor = async (who) => {
    const verifier = "v".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = github.code(who, challenge);
    const response = await fetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: github.config.clientId,
          client_secret: github.config.clientSecret,
          code,
          code_verifier: verifier,
        }),
      },
    );
    const body = await response.json();
    assert.equal(typeof body.access_token, "string");
    return body.access_token;
  };
  await db.insert(githubApps).values({
    ...github.config,
    workspaceId,
    callback: "https://example.test/github/callback",
  });
  for (const [m, who, githubId] of [
    [author, "author", "711"],
    [reviewer, "reviewer", "712"],
    [outsider, "third", "713"],
  ]) {
    await db.insert(githubAccounts).values({
      workspaceId,
      memberId: m.id,
      githubId,
      login: github.login(who),
      token: await tokenFor(who),
    });
  }

  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Project Flow",
    identifier: "FLOW",
    visibility: "private",
    repository: repositoryName,
    repositoryId: "801",
    defaultBranch: "main",
    filesCommitSha: originalSha,
  });
  await db.insert(projectMembers).values(
    all.map((m) => ({
      projectId,
      userId: m.id,
      role: m === author ? "owner" : "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    all.map((m, idx) => ({
      projectId,
      memberId: m.id,
      login: `gh-user-${idx}`,
      state: "granted",
    })),
  );
  await db.insert(channels).values({
    id: channelId,
    workspaceId,
    projectId,
    type: "project",
    creatorId: author.id,
    name: "general",
  });
  await db
    .insert(channelMembers)
    .values(all.map((m) => ({ channelId, userId: m.id })));

  // Built-in RDB table.
  await db.$client.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.orders (id bigint generated by default as identity primary key, item text not null)`;
    await tx`insert into public.orders(item) values ('Baseline')`;
  });

  runtime = new QueryRuntime(
    host.userSql,
    workspaceId,
    "qa-browser-notices",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("qa-browser-notices");
  const registry = makeRegistry(host.userSql.available, runtime, overlay);
  const transport = await listenToCommands(t, db, registry, secret);
  stopEvents = attachEvents(
    transport.server,
    db,
    registry,
    secret,
    host.listen,
  );

  // Mount built @work-system/web static client onto the same HTTP server.
  const site = await webClient(
    fileURLToPath(new URL("../../apps/web/dist/", import.meta.url)),
    webTempDir,
  );
  const require = createRequire(
    new URL("../../apps/server/package.json", import.meta.url),
  );
  const servePage = require("@hono/node-server").getRequestListener(site.fetch);
  const [commands] = transport.server.listeners("request");
  const serve = (req, res) =>
    req.method === "GET" &&
    !req.url.startsWith("/api/") &&
    !req.url.startsWith("/mcp")
      ? servePage(req, res)
      : commands(req, res);
  transport.server.off("request", commands).on("request", serve);
  t.after(() => {
    transport.server.off("request", serve).on("request", commands);
  });

  // Make Built-in RDB private ("SecretDB"): only Author & Reviewer have access (Outsider does NOT).
  await db.insert(builtinRdbMembers).values([{ memberId: reviewer.id }]);
  await transport.invoke(author, "rdb.update", {
    rdbId: workspaceId,
    visibility: "private",
    display_name: "SecretDB",
    require_review: true,
  });
  const builtinTables = (
    await transport.invoke(author, "table.list", {
      rdb: workspaceId,
      schema: "public",
    })
  ).tables;
  const ordersOid = builtinTables.find((x) => x.name === "orders").oid;

  async function createIssue(num, slug, body) {
    const id = postId();
    const branch = `flow-${String(num).padStart(3, "0")}-${slug}`;
    await db.insert(threads).values({
      id,
      channelId,
      authorId: author.id,
      rootId: id,
      body,
      isPrivate: false,
      path: [],
      publishedAt: new Date().toISOString(),
    });
    await db.insert(projectIssues).values({
      threadId: id,
      projectId,
      number: num,
      title: body,
      assigneeId: author.id,
      status: "todo",
      branch,
    });
    await db.insert(threadFollows).values([
      { threadId: id, userId: author.id, following: true },
      { threadId: id, userId: reviewer.id, following: true },
      { threadId: id, userId: outsider.id, following: true },
    ]);
    return { id, branch };
  }

  // === 1. Data-only PR (Unit 2) ===
  const issue1 = await createIssue(1, "orders", "Track confidential orders");
  const dataPullId = postId();
  const [preview1] = (
    await transport.invoke(author, "row.insert", {
      rdb: workspaceId,
      schema: "public",
      table: "orders",
      branch: issue1.id,
      local_changes: [],
      values: { item: "Initial Item" },
    })
  ).changes;
  await transport.invoke(author, "thread.create", {
    id: dataPullId,
    channelId,
    parentThreadId: issue1.id,
    body: "Quarterly orders data PR",
    visibility: "public",
    pull_request: {
      draft: false,
      title: "Add quarterly orders",
      data_changes: [
        {
          id: randomUUID(),
          version: 1,
          seq: 1,
          rdbId: workspaceId,
          targetId: postId(),
          targetKind: "table",
          op: "insert",
          schemaName: "public",
          tableName: "orders",
          relationOid: ordersOid,
          recordedBy: author.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
          after: preview1.after,
          primaryKey: { id: preview1.after.id },
          rowKey: preview1.rowKey,
        },
      ],
    },
  });
  await transport.invoke(reviewer, "thread.follow", {
    threadId: dataPullId,
  });
  await transport.invoke(outsider, "thread.follow", {
    threadId: dataPullId,
  });

  const [preview2] = (
    await transport.invoke(author, "row.insert", {
      rdb: workspaceId,
      schema: "public",
      table: "orders",
      branch: issue1.id,
      local_changes: [],
      values: { item: "CONFIDENTIAL-WIDGET" },
    })
  ).changes;
  await transport.invoke(author, "pullRequest.addDataChanges", {
    pullRequestId: dataPullId,
    requestId: postId(),
    expectedDataVersion: 1,
    dataChanges: [
      {
        id: randomUUID(),
        version: 2,
        seq: 1,
        rdbId: workspaceId,
        targetId: postId(),
        targetKind: "table",
        op: "insert",
        schemaName: "public",
        tableName: "orders",
        relationOid: ordersOid,
        recordedBy: author.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
        after: preview2.after,
        primaryKey: { id: preview2.after.id },
        rowKey: preview2.rowKey,
      },
    ],
  });

  const dataReviewId = postId();
  await transport.invoke(reviewer, "thread.create", {
    id: dataReviewId,
    channelId,
    parentThreadId: dataPullId,
    visibility: "public",
    body: "Data changes look great",
    review: { verdict: "approve", data_version: 2 },
  });

  // === 2. GitHub PR (Unit 1 review_requested & pr_reviewed browser check) ===
  const issue2 = await createIssue(2, "release", "Ship release notes");
  await git(repository.worktree, "checkout", "-B", issue2.branch, originalSha);
  await writeFile(
    join(repository.worktree, "notes.md"),
    "Release notes v0.1\n",
  );
  await git(repository.worktree, "add", "--", "notes.md");
  await git(repository.worktree, "commit", "-m", "Add release notes");
  await git(repository.worktree, "push", repository.bare, issue2.branch);
  await git(repository.worktree, "checkout", "main");

  const ghPullId = postId();
  const ghPull = await transport.invoke(author, "projects.pull.create", {
    id: ghPullId,
    issueId: issue2.id,
    body: "Publish release notes for QA",
    draft: false,
  });
  await transport.invoke(author, "projects.pull.requestReview", {
    pullId: ghPull.threadId,
    memberId: reviewer.id,
  });
  const ghReviewId = postId();
  await transport.invoke(reviewer, "projects.review.submit", {
    id: ghReviewId,
    pullId: ghPull.threadId,
    headSha: ghPull.headSha,
    verdict: "request_changes",
    body: "Please tighten release note wording",
    comments: [],
  });

  // === Launch REAL Chromium browser ===
  browser = await chromium.launch({
    channel: existsSync("/Applications/Google Chrome.app")
      ? "chrome"
      : undefined,
  });

  // 1) Reviewer browser: real login -> Notifications -> data_updated -> DevicePullDetail -> read -> review_requested -> PullDetail -> read
  const revBrowser = await signInBrowser(
    browser,
    transport.origin,
    reviewer.email,
    reviewer.password,
  );
  try {
    const revMenu = await openNotificationsMenu(revBrowser.page);
    const dataUpdatedItem = revMenu
      .locator('[data-slot="notifications-menu-item"]')
      .filter({ hasText: "updated data in the pull request" })
      .first();
    const reviewRequestedItem = revMenu
      .locator('[data-slot="notifications-menu-item"]')
      .filter({ hasText: "requested your review" })
      .first();
    await expect(dataUpdatedItem).toBeVisible();
    await expect(reviewRequestedItem).toBeVisible();
    await maybeShot(revBrowser.page, "browser-notifications-list.png");

    // Click data_updated -> opens Data-only PR detail and marks read via UR-03.
    const markDataRead = revBrowser.page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.markRead" &&
        res.request().method() === "POST" &&
        res.status() === 200,
    );
    await dataUpdatedItem.click();
    await markDataRead;
    await expect(
      revBrowser.page.getByText("Updated data in public.orders"),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      revBrowser.page.getByText("SecretDB", { exact: false }).first(),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const notes = await transport.invoke(reviewer, "notification.list", {
          filter: "all",
          limit: 20,
        });
        return notes.find(
          (n) =>
            n.event?.type === "pr_activity" &&
            n.event.activity === "data_updated",
        )?.read;
      })
      .toBe(true);
    await maybeShot(revBrowser.page, "browser-data-pr-detail.png");

    // Click review_requested (Unit 1) -> opens GitHub PR detail and marks read.
    const revMenu2 = await openNotificationsMenu(revBrowser.page);
    await revMenu2
      .locator('[data-slot="notifications-menu-item"]')
      .filter({ hasText: "requested your review" })
      .first()
      .click();
    await expect(
      revBrowser.page.locator(`[data-reply-id="${ghReviewId}"]`),
    ).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => {
        const notes = await transport.invoke(reviewer, "notification.list", {
          filter: "all",
          limit: 20,
        });
        return notes.find((n) => n.event?.type === "review_requested")?.read;
      })
      .toBe(true);
    await maybeShot(revBrowser.page, "browser-review-requested-pr.png");

    // 2) Author browser: real login -> Notifications -> pr_reviewed (GitHub PR + Data-only PR)
    const authorBrowser = await signInBrowser(
      browser,
      transport.origin,
      author.email,
      author.password,
    );
    try {
      const authorMenu = await openNotificationsMenu(authorBrowser.page);
      const ghReviewedItem = authorMenu
        .locator('[data-slot="notifications-menu-item"]')
        .filter({ hasText: "requested changes on your pull request" })
        .first();
      const dataReviewedItem = authorMenu
        .locator('[data-slot="notifications-menu-item"]')
        .filter({ hasText: "approved your pull request" })
        .first();
      await expect(ghReviewedItem).toBeVisible();
      await expect(dataReviewedItem).toBeVisible();

      // Unit 1 pr_reviewed click -> navigates to GitHub PR and renders review reply.
      await ghReviewedItem.click();
      await expectReviewTarget(
        authorBrowser.page,
        ghReviewId,
        "browser-pr-reviewed-gh.png",
      );
      await expect
        .poll(async () => {
          const notes = await transport.invoke(author, "notification.list", {
            filter: "all",
            limit: 20,
          });
          return notes.find(
            (n) =>
              n.event?.type === "pr_reviewed" &&
              n.event.result === "changes_requested",
          )?.read;
        })
        .toBe(true);

      // Unit 2 pr_reviewed click -> navigates to Data-only PR and highlights review reply.
      const authorMenu2 = await openNotificationsMenu(authorBrowser.page);
      await authorMenu2
        .locator('[data-slot="notifications-menu-item"]')
        .filter({ hasText: "approved your pull request" })
        .first()
        .click();
      await expectReviewTarget(
        authorBrowser.page,
        dataReviewId,
        "browser-pr-reviewed-data.png",
      );
      await expect
        .poll(async () => {
          const notes = await transport.invoke(author, "notification.list", {
            filter: "all",
            limit: 20,
          });
          return notes.find(
            (n) =>
              n.event?.type === "pr_reviewed" && n.event.result === "approved",
          )?.read;
        })
        .toBe(true);
      // Selecting the very same notification after changing sections is a
      // new request to reveal the reply, even if the tab is reused.
      const summaryTab = authorBrowser.page.getByRole("tab", {
        name: /^Summary/,
      });
      await summaryTab.click();
      await expect(summaryTab).toHaveAttribute("aria-selected", "true");
      await dataReviewedItem.click();
      await expectReviewTarget(
        authorBrowser.page,
        dataReviewId,
        "browser-pr-reviewed-reopened.png",
      );
    } finally {
      await authorBrowser.context.close();
    }

    // 3) Outsider browser (NT-05 isolation): sees 0 data_updated, 0 SecretDB, 0 CONFIDENTIAL-WIDGET.
    const outsiderBrowser = await signInBrowser(
      browser,
      transport.origin,
      outsider.email,
      outsider.password,
    );
    try {
      const outMenu = await openNotificationsMenu(outsiderBrowser.page);
      await expect(
        outMenu.getByText("updated data in the pull request"),
      ).toHaveCount(0);
      const outText =
        (await outsiderBrowser.page.locator("body").textContent()) ?? "";
      assert.ok(!outText.includes("SecretDB"));
      assert.ok(!outText.includes("CONFIDENTIAL-WIDGET"));
    } finally {
      await outsiderBrowser.context.close();
    }

    // 4) Live RDB revocation on open Reviewer browser + Re-login check.
    const revMenuBeforeRevoke = await openNotificationsMenu(revBrowser.page);
    await expect(
      revMenuBeforeRevoke.getByText("updated data in the pull request"),
    ).toHaveCount(1);
    await transport.invoke(author, "rdb.removeMember", {
      rdbId: workspaceId,
      memberId: reviewer.id,
    });
    await expect(
      revMenuBeforeRevoke.getByText("updated data in the pull request"),
    ).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await revBrowser.context.close();
  }

  // Fresh browser re-login via normal auth.signIn form after RDB revocation.
  const reloginBrowser = await signInBrowser(
    browser,
    transport.origin,
    reviewer.email,
    reviewer.password,
  );
  try {
    const reloginMenu = await openNotificationsMenu(reloginBrowser.page);
    await expect(
      reloginMenu.getByText("updated data in the pull request"),
    ).toHaveCount(0);
    await expect(reloginMenu.getByText("requested your review")).toHaveCount(1);
    const reloginText =
      (await reloginBrowser.page.locator("body").textContent()) ?? "";
    assert.ok(!reloginText.includes("SecretDB"));
    assert.ok(!reloginText.includes("CONFIDENTIAL-WIDGET"));

    // 5) RDB re-grant (NT-08 + FW-07): revoked data_updated does NOT resurrect,
    //    while a NEW upload on SecretDB arrives live.
    await transport.invoke(author, "rdb.addMembers", {
      rdbId: workspaceId,
      memberIds: [reviewer.id],
    });
    await reloginBrowser.page.reload();
    const afterRdbRegrantMenu = reloginBrowser.page.locator(
      '[data-slot="notifications-menu"]',
    );
    await expect(afterRdbRegrantMenu).toBeVisible({ timeout: 15_000 });
    await expect(
      afterRdbRegrantMenu.getByText("requested your review"),
    ).toHaveCount(1, { timeout: 15_000 });
    await expect(
      afterRdbRegrantMenu.getByText("updated data in the pull request"),
    ).toHaveCount(0);
    await maybeShot(
      reloginBrowser.page,
      "browser-after-rdb-regrant-no-resurrect.png",
    );

    const [preview3] = (
      await transport.invoke(author, "row.insert", {
        rdb: workspaceId,
        schema: "public",
        table: "orders",
        branch: issue1.id,
        local_changes: [],
        values: { item: "POST-REGRANT-WIDGET" },
      })
    ).changes;
    await transport.invoke(author, "pullRequest.addDataChanges", {
      pullRequestId: dataPullId,
      requestId: postId(),
      expectedDataVersion: 2,
      dataChanges: [
        {
          id: randomUUID(),
          version: 3,
          seq: 1,
          rdbId: workspaceId,
          targetId: postId(),
          targetKind: "table",
          op: "insert",
          schemaName: "public",
          tableName: "orders",
          relationOid: ordersOid,
          recordedBy: author.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
          after: preview3.after,
          primaryKey: { id: preview3.after.id },
          rowKey: preview3.rowKey,
        },
      ],
    });
    await expect(
      afterRdbRegrantMenu.getByText("updated data in the pull request"),
    ).toHaveCount(1, { timeout: 15_000 });
    await maybeShot(
      reloginBrowser.page,
      "browser-after-rdb-regrant-new-event.png",
    );

    // 6) Private project eviction -> live disappearance -> re-invite non-resurrection
    //    -> fresh re-login -> NEW event delivered via preserved follow (FW-07).
    await transport.invoke(author, "projects.changeMember", {
      projectId,
      userId: reviewer.id,
      role: null,
    });
    await expect(
      afterRdbRegrantMenu.locator('[data-slot="notifications-menu-item"]'),
    ).toHaveCount(0, { timeout: 15_000 });
    await maybeShot(reloginBrowser.page, "browser-after-project-evict.png");

    await transport.invoke(author, "projects.addMembers", {
      projectId,
      memberIds: [reviewer.id],
    });
    await reloginBrowser.page.reload();
    const afterProjReinviteMenu = reloginBrowser.page.locator(
      '[data-slot="notifications-menu"]',
    );
    await expect(afterProjReinviteMenu).toBeVisible({ timeout: 15_000 });
    await expect(
      afterProjReinviteMenu.getByText("No notifications yet"),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      afterProjReinviteMenu.locator('[data-slot="notifications-menu-item"]'),
    ).toHaveCount(0);
    await maybeShot(
      reloginBrowser.page,
      "browser-after-project-reinvite-no-resurrect.png",
    );
  } finally {
    await reloginBrowser.context.close();
  }

  // Fresh browser login after project re-invite: 0 resurrected notices, then NEW event arrives live!
  const reinviteBrowser = await signInBrowser(
    browser,
    transport.origin,
    reviewer.email,
    reviewer.password,
  );
  try {
    const reinviteMenu = await openNotificationsMenu(reinviteBrowser.page);
    await expect(reinviteMenu.getByText("No notifications yet")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      reinviteMenu.locator('[data-slot="notifications-menu-item"]'),
    ).toHaveCount(0);
    await transport.invoke(author, "projects.issue.update", {
      threadId: issue1.id,
      status: "in_progress",
    });
    await expect(
      reinviteMenu.locator('[data-slot="notifications-menu-item"]'),
    ).toHaveCount(1, { timeout: 15_000 });
    await expect(reinviteMenu.getByText("In progress")).toBeVisible();
    await maybeShot(
      reinviteBrowser.page,
      "browser-after-project-reinvite-new-event.png",
    );
  } finally {
    await reinviteBrowser.context.close();
  }
});
