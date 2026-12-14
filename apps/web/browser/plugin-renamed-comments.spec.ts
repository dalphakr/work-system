import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type APIRequestContext,
  expect,
  type Frame,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  githubCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import {
  baseSelectedContent,
  repositoryName,
  selectedPath,
} from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/lifetime";
import { Runtime } from "../../local/src/runtime";
import { previewDarkTokens } from "./dark-preview";
import { test } from "./home-project-fixture";

type HighlightTarget = {
  frame: Frame;
  x: number;
  y: number;
  leaveInside: { x: number; y: number } | null;
};

async function captureShot(
  targetPage: Page,
  info: TestInfo,
  filename: string,
): Promise<void> {
  const path = info.outputPath(filename);
  await targetPage.screenshot({ path });
  const evidenceDir = process.env.P270_EVIDENCE_DIR;
  if (evidenceDir) {
    await mkdir(evidenceDir, { recursive: true });
    await copyFile(path, join(evidenceDir, filename));
  }
}

async function findHighlightTarget(
  targetPage: Page,
  highlightNames: string[],
): Promise<HighlightTarget | null> {
  for (const frame of targetPage.frames()) {
    if (frame === targetPage.mainFrame()) continue;
    const local = await frame
      .evaluate((names) => {
        type Rect = {
          left: number;
          top: number;
          right: number;
          bottom: number;
        };
        const toVisibleRects = (name: string): Rect[] => {
          const highlight = CSS.highlights.get(name);
          if (!highlight) return [];
          const rects: Rect[] = [];
          for (const range of highlight) {
            let liveRange: Range;
            if (range instanceof Range) {
              liveRange = range;
            } else {
              liveRange = document.createRange();
              liveRange.setStart(range.startContainer, range.startOffset);
              liveRange.setEnd(range.endContainer, range.endOffset);
            }
            for (const rect of Array.from(liveRange.getClientRects())) {
              const left = Math.max(rect.left, 0);
              const top = Math.max(rect.top, 0);
              const right = Math.min(rect.right, window.innerWidth);
              const bottom = Math.min(rect.bottom, window.innerHeight);
              if (right - left >= 1 && bottom - top >= 1) {
                rects.push({ left, top, right, bottom });
              }
            }
          }
          return rects;
        };

        const [firstName, ...restNames] = names;
        if (!firstName) return null;
        let candidates = toVisibleRects(firstName);
        for (const name of restNames) {
          if (candidates.length === 0) return null;
          const next = toVisibleRects(name);
          const overlaps: Rect[] = [];
          for (const a of candidates) {
            for (const b of next) {
              const left = Math.max(a.left, b.left);
              const top = Math.max(a.top, b.top);
              const right = Math.min(a.right, b.right);
              const bottom = Math.min(a.bottom, b.bottom);
              if (right - left >= 1 && bottom - top >= 1) {
                overlaps.push({ left, top, right, bottom });
              }
            }
          }
          candidates = overlaps;
        }
        const hit = candidates[0];
        if (!hit) return null;
        return {
          x: hit.left + Math.min(32, (hit.right - hit.left) / 2),
          y: (hit.top + hit.bottom) / 2,
          bottom: hit.bottom,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      }, highlightNames)
      .catch(() => null);
    if (!local) continue;

    const frameElement = await frame.frameElement().catch(() => null);
    if (!frameElement) continue;
    try {
      const box = await frameElement.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) continue;
      const inset = await frameElement.evaluate((node) => {
        if (!(node instanceof Element)) return { left: 0, top: 0 };
        const style = getComputedStyle(node);
        return {
          left: node.clientLeft + (Number.parseFloat(style.paddingLeft) || 0),
          top: node.clientTop + (Number.parseFloat(style.paddingTop) || 0),
        };
      });
      const x = box.x + inset.left + local.x;
      const y = box.y + inset.top + local.y;
      const viewport = targetPage.viewportSize();
      const maxPageY = viewport ? viewport.height - 4 : box.y + box.height - 4;
      const bottomInsideY = Math.min(
        box.y + inset.top + local.viewportHeight - 12,
        maxPageY,
      );
      const leaveInside =
        bottomInsideY > box.y + inset.top + local.bottom + 32
          ? {
              x:
                box.x +
                inset.left +
                Math.min(16, Math.max(2, local.viewportWidth / 2)),
              y: bottomInsideY,
            }
          : null;
      return { frame, x, y, leaveInside };
    } finally {
      await frameElement.dispose();
    }
  }
  return null;
}

async function waitForHighlightTarget(
  targetPage: Page,
  threadIds: readonly string[],
): Promise<HighlightTarget> {
  const names = threadIds.map((id) => `ws-file-comment-id-${id}`);
  await expect
    .poll(async () => (await findHighlightTarget(targetPage, names)) !== null, {
      timeout: 10_000,
    })
    .toBe(true);
  const target = await findHighlightTarget(targetPage, names);
  if (!target) {
    throw Error(`Missing CSS highlight for ${names.join(", ")}`);
  }
  return target;
}

async function leaveHighlightTarget(
  targetPage: Page,
  target: HighlightTarget,
): Promise<void> {
  if (target.leaveInside) {
    await targetPage.mouse.move(target.leaveInside.x, target.leaveInside.y, {
      steps: 4,
    });
  }
  await targetPage.mouse.move(2, 2, { steps: 3 });
}

test("a renamed working file opens its existing comment channel from the installed File header", async ({
  browser,
  page,
  project,
  workspaceURL,
  workspaceDataDir,
  projectFlow: { github, repository },
}, info) => {
  const path = "handoff notes.md";
  const fileUrl = new URL(
    `/projects/FLOW/files/${encodeURIComponent(path)}`,
    workspaceURL,
  ).href;
  const old = { projectId: project.id, path: selectedPath };
  const current = { projectId: project.id, path };
  async function invoke<T>(
    command: { name: string; output: { parse(input: unknown): T } },
    input: Record<string, unknown>,
    client: APIRequestContext = page.request,
  ) {
    const response = await client.post(
      new URL(`/api/commands/${command.name}`, workspaceURL).href,
      { data: input },
    );
    expect(response.status(), command.name).toBe(200);
    return command.output.parse(await response.json());
  }
  const { channelId } = await invoke(fileCommentCommands.ensure, old);
  const quote = baseSelectedContent.trim();
  const root = await invoke(conversationCommands.createThread, {
    channelId,
    file: old,
    fileAnchor: { quote, prefix: "", suffix: "", line: 1 },
    body: "Review the original release note",
  });
  const reply = await invoke(conversationCommands.createThread, {
    channelId,
    parentThreadId: root.id,
    body: "The original discussion is still here",
  });
  const markdown = (await invoke(pluginCommands.list, {})).plugins.find(
    (p) => p.builtIn && p.name === "markdown",
  );
  if (!markdown) throw Error("Missing installed Markdown");
  await git(
    repository.worktree,
    "fetch",
    repository.bare,
    "main:refs/remotes/origin/main",
  );
  await git(repository.worktree, "switch", "-c", "rename-notes");
  await rename(
    join(repository.worktree, selectedPath),
    join(repository.worktree, path),
  );
  await git(repository.worktree, "add", "-A");
  await git(repository.worktree, "commit", "-m", "Rename release notes");
  expect(await git(repository.worktree, "status", "--porcelain")).toBe("");

  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(workspaceDataDir, "device");
  const runtime = new Runtime();
  const reviewer = await browser.newContext({ baseURL: workspaceURL });
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const session = await invoke(accountCommands.getSession, {});
    const authorName = session.member.name.trim();
    expect(authorName.length).toBeGreaterThan(0);
    expect(authorName).not.toBe(session.member.id);
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    });
    if (!runtime.projects) throw Error("No bound device");
    await runtime.projects.command("local.connectFolder", {
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(repository.worktree)),
    });
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    await page.addInitScript((discovery) => {
      if (window !== window.top) return;
      Object.defineProperty(window, "workSystemLocal", {
        value: {
          discovery: async () => discovery,
          chooseFolder: async () => null,
        },
      });
    }, sidecar.discovery);

    const opened = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/plugin.open") &&
        r.request().postDataJSON()?.entrypoint === "file",
    );
    await page.goto(fileUrl);
    const open = await opened;
    expect(open.request().postDataJSON()).toMatchObject({
      pluginId: markdown.id,
      projectId: project.id,
      filePath: path,
      fileSource: "local",
    });
    expect(
      pluginCommands.open.output.parse(await open.json()).hostContext.file,
    ).toMatchObject(current);
    const header = page.locator('[data-slot="tab-header"]').filter({
      has: page.getByRole("button", { name: /^Comments\s*1$/ }),
    });
    await expect(header).toContainText(path);
    await captureShot(page, info, "renamed-file-header.png");
    const publicHighlight = await waitForHighlightTarget(page, [root.id]);
    const publicTooltip = publicHighlight.frame.getByRole("tooltip");
    await page.mouse.move(2, 2);
    await expect(publicTooltip).toBeHidden();
    await page.mouse.move(publicHighlight.x, publicHighlight.y, { steps: 5 });
    await expect(publicTooltip).toBeVisible();
    await expect(publicTooltip).toContainText(authorName);
    await expect(publicTooltip).toContainText(root.body);
    await expect(publicTooltip).not.toContainText("+1");
    await captureShot(page, info, "tooltip-renamed-single-public.png");
    await leaveHighlightTarget(page, publicHighlight);
    await expect(publicTooltip).toBeHidden();
    const listed = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/thread.listInChannel") &&
        r.request().postDataJSON()?.channelId === channelId,
    );
    await header.getByRole("button", { name: /^Comments\s*1$/ }).click();
    const listing = conversationCommands.listThreads.output.parse(
      await (await listed).json(),
    );
    expect(listing.threads.map((row) => row.id)).toContain(root.id);
    const drawer = page.locator('[data-slot="drawer-tab"]');
    await expect(drawer.locator('[data-slot="file-comment-quote"]')).toHaveText(
      quote,
    );
    const workingQuote = drawer.getByRole("button", {
      name: quote,
      exact: true,
    });
    await workingQuote.click();
    await expect
      .poll(async () => {
        const frames = await Promise.all(
          page
            .frames()
            .map((frame) =>
              frame
                .evaluate(() =>
                  [...(CSS.highlights.get("ws-file-comment-focus") ?? [])].map(
                    (range) => range.toString(),
                  ),
                )
                .catch(() => []),
            ),
        );
        return frames.flat();
      })
      .toContain(quote);
    await expect(drawer.getByText(root.body, { exact: true })).toBeVisible();
    await expect(
      drawer.getByRole("navigation", { name: "Breadcrumb" }),
    ).toContainText(path);
    await page.screenshot({ path: info.outputPath("renamed-file-drawer.png") });
    const replies = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/thread.listReplies") &&
        r.request().postDataJSON()?.threadId === root.id,
    );
    await drawer.getByRole("link", { name: "Open thread details" }).click();
    const detail = conversationCommands.listReplies.output.parse(
      await (await replies).json(),
    );
    expect(detail.threads.find((row) => row.id === reply.id)).toMatchObject({
      channelId,
      parentThreadId: root.id,
    });
    await expect(
      page.getByText(reply.body, { exact: true }).first(),
    ).toBeVisible();
    expect(await invoke(fileCommentCommands.get, current)).toMatchObject({
      channelId: null,
      threadCount: 0,
    });
    const privateRoot = await invoke(conversationCommands.createThread, {
      channelId,
      file: old,
      fileAnchor: { quote, prefix: "", suffix: "", line: 1 },
      visibility: "private",
      body: "Private review of the release note",
    });
    expect(privateRoot.isPrivate).toBe(true);
    await writeFile(
      join(repository.worktree, path),
      "Replaced after rename.\n",
    );
    const renamedRead = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/plugin.comments.list") &&
        r.request().postDataJSON()?.workingCopyCommentPath === selectedPath,
    );
    await page.goto(fileUrl);
    const renamedResponse = await renamedRead;
    expect(renamedResponse.status()).toBe(200);
    const { comments } = pluginCommands.commentsList.output.parse(
      await renamedResponse.json(),
    );
    expect(comments.map((comment) => comment.id).sort()).toEqual(
      [root.id, privateRoot.id].sort(),
    );
    const renamedComments = page.getByRole("button", {
      name: /^Comments\s*2$/,
    });
    await expect(renamedComments).toBeVisible();
    if (!(await drawer.isVisible())) await renamedComments.click();
    await expect(drawer.getByText("Outdated", { exact: true })).toHaveCount(2);
    for (const button of await drawer
      .getByRole("button", { name: quote, exact: true })
      .all()) {
      await expect(button).toBeDisabled();
    }
    expect(
      await findHighlightTarget(page, [`ws-file-comment-id-${root.id}`]),
    ).toBeNull();
    expect(
      await findHighlightTarget(page, [`ws-file-comment-id-${privateRoot.id}`]),
    ).toBeNull();
    await captureShot(page, info, "renamed-outdated.png");
    await writeFile(join(repository.worktree, path), baseSelectedContent);
    await git(repository.worktree, "switch", "main");
    const originalUrl = new URL(
      `/projects/FLOW/files/${encodeURIComponent(selectedPath)}`,
      workspaceURL,
    ).href;
    await page.goto(originalUrl);
    const updatedComments = page.getByRole("button", {
      name: /^Comments\s*2$/,
    });
    await expect(updatedComments).toBeVisible();
    if (!(await drawer.isVisible())) await updatedComments.click();
    await expect(drawer.getByText("Outdated", { exact: true })).toHaveCount(0);
    const quotes = drawer.getByRole("button", { name: quote, exact: true });
    await expect(quotes).toHaveCount(2);
    for (const button of await quotes.all()) {
      await expect(button).toBeEnabled();
    }
    const overlappingHighlight = await waitForHighlightTarget(page, [
      root.id,
      privateRoot.id,
    ]);
    const overlappingTooltip = overlappingHighlight.frame.getByRole("tooltip");
    // Focus the Markdown frame, hover the overlapping highlight, and confirm
    // Escape dismisses the tooltip without leaving the highlight.
    await overlappingHighlight.frame.locator(".tiptap").focus();
    await page.mouse.move(2, 2);
    await expect(overlappingTooltip).toBeHidden();
    await page.mouse.move(overlappingHighlight.x, overlappingHighlight.y, {
      steps: 5,
    });
    const latestFirstLine = privateRoot.body.split("\n")[0] ?? privateRoot.body;
    await expect(overlappingTooltip).toBeVisible();
    await expect(overlappingTooltip).toContainText(authorName);
    await expect(overlappingTooltip).toContainText(latestFirstLine);
    await expect(overlappingTooltip).toContainText("+1");
    await expect(overlappingTooltip).not.toContainText(root.body);
    await captureShot(page, info, "tooltip-overlap-drawer-1424-light.png");
    await page.keyboard.press("Escape");
    await expect(overlappingTooltip).toBeHidden();
    // Moving back onto the highlight restores the tooltip; clicking it passes
    // straight through the tooltip to open the overlapping choice menu.
    await page.mouse.move(overlappingHighlight.x + 2, overlappingHighlight.y, {
      steps: 3,
    });
    await expect(overlappingTooltip).toBeVisible();
    await page.mouse.click(overlappingHighlight.x, overlappingHighlight.y);
    await expect(overlappingTooltip).toBeHidden();
    const overlapMenu = page.getByRole("menu");
    await expect(overlapMenu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(overlapMenu).toHaveCount(0);
    await leaveHighlightTarget(page, overlappingHighlight);
    await expect(overlappingTooltip).toBeHidden();
    await quotes.first().click();
    await expect
      .poll(async () =>
        overlappingHighlight.frame
          .evaluate(() =>
            [...(CSS.highlights.get("ws-file-comment-focus") ?? [])].map(
              (range) => range.toString(),
            ),
          )
          .catch(() => []),
      )
      .toContain(quote);
    await writeFile(
      join(repository.worktree, selectedPath),
      "Replacement text.\n",
    );
    await page.goto(originalUrl);
    await expect(updatedComments).toBeVisible();
    if (!(await drawer.isVisible())) await updatedComments.click();
    for (const thread of [root, privateRoot]) {
      const row = drawer.locator('[data-slot="thread-row"]').filter({
        hasText: thread.body,
      });
      const rowHeader = row.locator('[data-slot="thread-row-header"]');
      const badge = rowHeader
        .locator('[data-slot="thread-status"][data-variant="amber"]')
        .filter({ hasText: /^Outdated$/ });
      await expect(badge).toBeVisible();
      await expect(
        row.getByRole("button", { name: quote, exact: true }),
      ).toBeDisabled();
      if (thread.isPrivate) {
        await expect(
          rowHeader.getByText("Private", { exact: true }),
        ).toBeVisible();
      }
    }
    for (const width of [1424, 710, 784]) {
      await page.setViewportSize({ width, height: 860 });
      for (const dark of [false, true]) {
        await previewDarkTokens(page, dark);
        await page.screenshot({
          path: info.outputPath(
            `outdated-${width}-${dark ? "dark" : "light"}.png`,
          ),
        });
      }
    }
    const invitation = await invoke(accountCommands.createInvite, {
      email: "reviewer@example.test",
    });
    if (!invitation.link) throw Error("Missing reviewer invitation");
    const reader = await invoke(
      accountCommands.acceptInvite,
      {
        name: "Project reviewer",
        token: new URL(invitation.link).pathname.split("/").at(-1),
        password: randomUUID(),
      },
      reviewer.request,
    );
    const auth = await invoke(githubCommands.authorize, {}, reviewer.request);
    const oauth = new URL(auth.url).searchParams;
    const challenge = oauth.get("code_challenge");
    if (!challenge) throw Error("Missing OAuth challenge");
    await invoke(
      githubCommands.connect,
      {
        state: oauth.get("state"),
        code: github.code("reviewer", challenge),
      },
      reviewer.request,
    );
    await invoke(managementCommands.addMembers, {
      projectId: project.id,
      memberIds: [reader.member.id],
    });
    const file = {
      entrypoint: "file",
      pluginId: markdown.id,
      projectId: project.id,
      filePath: path,
    };
    const reviewerView = await invoke(
      pluginCommands.open,
      { ...file, fileSource: "local" },
      reviewer.request,
    );
    expect(reviewerView.hostContext.file).toMatchObject(current);
    const reviewerComments = await invoke(
      pluginCommands.commentsList,
      { viewId: reviewerView.viewId, workingCopyCommentPath: selectedPath },
      reviewer.request,
    );
    expect(reviewerComments.comments.map((comment) => comment.id)).toEqual([
      root.id,
    ]);
    expect(reviewerComments.comments[0]?.authorName).toBe(authorName);
    const reviewerDrawer = await invoke(
      conversationCommands.listThreads,
      { channelId },
      reviewer.request,
    );
    expect(reviewerDrawer.threads.map((thread) => thread.id)).toEqual([
      root.id,
    ]);

    // Verify Member B in a real read-only browser view sees only the public
    // comment highlight and tooltip, never the author's private comment.
    const reviewerPage = await reviewer.newPage();
    try {
      await reviewerPage.goto(originalUrl);
      const reviewerHighlight = await waitForHighlightTarget(reviewerPage, [
        root.id,
      ]);
      expect(
        await findHighlightTarget(reviewerPage, [
          `ws-file-comment-id-${privateRoot.id}`,
        ]),
      ).toBeNull();
      const reviewerTooltip = reviewerHighlight.frame.getByRole("tooltip");
      await reviewerPage.mouse.move(2, 2);
      await expect(reviewerTooltip).toBeHidden();
      await reviewerPage.mouse.move(reviewerHighlight.x, reviewerHighlight.y, {
        steps: 5,
      });
      await expect(reviewerTooltip).toBeVisible();
      await expect(reviewerTooltip).toContainText(authorName);
      await expect(reviewerTooltip).toContainText(root.body);
      await expect(reviewerTooltip).not.toContainText("+1");
      await expect(reviewerTooltip).not.toContainText(privateRoot.body);
      await captureShot(reviewerPage, info, "tooltip-member-b-public-only.png");
      await leaveHighlightTarget(reviewerPage, reviewerHighlight);
      await expect(reviewerTooltip).toBeHidden();
    } finally {
      await reviewerPage.close();
    }

    // Keep both paths in the remote tree and use a separate checkout from
    // the device Runtime, which is still reading the author's working tree.
    const remoteCheckout = join(workspaceDataDir, "remote-fixture");
    await git(workspaceDataDir, "clone", repository.bare, remoteCheckout);
    await writeFile(join(remoteCheckout, path), baseSelectedContent);
    await git(remoteCheckout, "add", "--", path);
    await git(
      remoteCheckout,
      "-c",
      "user.name=Project fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "Add a copy on main",
    );
    await git(remoteCheckout, "push", repository.bare, "main");
    const ref = await repository.ref("main");
    const unavailableAliases = [];
    for (const viewInput of [
      { fileSource: "remote" },
      { fileSource: "local", ref, refOrigin: { kind: "project" } },
    ]) {
      const view = await invoke(pluginCommands.open, { ...file, ...viewInput });
      expect(view.hostContext.file).toMatchObject(current);
      expect(view.hostContext.file?.ref).toBe(viewInput.ref);
      expect(
        await invoke(pluginCommands.commentsList, { viewId: view.viewId }),
      ).toEqual({ comments: [] });
      const denied = await page.request.post(
        new URL("/api/commands/plugin.comments.list", workspaceURL).href,
        {
          data: {
            viewId: view.viewId,
            workingCopyCommentPath: selectedPath,
          },
        },
      );
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toMatchObject({
        error: { code: "forbidden" },
      });
      unavailableAliases.push({
        source: viewInput.fileSource,
        ref: viewInput.ref,
        status: denied.status(),
      });
    }
    expect(await invoke(fileCommentCommands.get, old)).toMatchObject({
      channelId,
      threadCount: 2,
    });
    await info.attach("file-and-discussion", {
      contentType: "application/json",
      body: JSON.stringify({
        path,
        originalPath: selectedPath,
        channelId,
        root: root.id,
        reply: reply.id,
        reviewerComments: reviewerComments.comments.map(
          (comment) => comment.id,
        ),
        unavailableAliases,
      }),
    });
  } finally {
    await reviewer.close();
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((done) => sidecar?.server.close(() => done()));
    }
    await runtime.shutdown();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
  }
});

test("inline comment tooltips handle leading blank lines, blank bodies, long text overlaps, private-only isolation, floating tabs, and responsive widths", async ({
  browser,
  page,
  project,
  workspaceURL,
  projectFlow: { github, repository },
}, info) => {
  async function invoke<T>(
    command: { name: string; output: { parse(input: unknown): T } },
    input: Record<string, unknown>,
    client: APIRequestContext = page.request,
  ) {
    const response = await client.post(
      new URL(`/api/commands/${command.name}`, workspaceURL).href,
      { data: input },
    );
    expect(response.status(), command.name).toBe(200);
    return command.output.parse(await response.json());
  }

  const docPath = "tooltip-states.md";
  const emptyQuote = "First milestone target.";
  const longQuote = "Long discussion anchor.";
  const privateQuote = "Author private note.";
  const blankQuote = "Blank body anchor.";
  const bodyText = [
    "# Tooltip verification",
    "",
    `${emptyQuote} Confirm rollout date.`,
    "",
    `${longQuote} Confirm overflow behavior across narrow and wide viewports.`,
    "",
    `${privateQuote} Keep this paragraph private to the author.`,
    "",
    `${blankQuote} A comment here has only whitespace.`,
    "",
  ].join("\n");

  await writeFile(join(repository.worktree, docPath), bodyText);
  await git(repository.worktree, "add", "--", docPath);
  await git(repository.worktree, "commit", "-m", "Add tooltip states fixture");
  await git(repository.worktree, "push", repository.bare, "main");

  const session = await invoke(accountCommands.getSession, {});
  const authorName = session.member.name.trim();
  const address = { projectId: project.id, path: docPath };
  const { channelId } = await invoke(fileCommentCommands.ensure, address);

  // 01 M-09: the first line is the first block, so a leading blank line is skipped.
  const leadingBlankLineComment = await invoke(
    conversationCommands.createThread,
    {
      channelId,
      file: address,
      fileAnchor: { quote: emptyQuote, prefix: "", suffix: "", line: 3 },
      body: "\nSecond line details become the first line",
    },
  );
  const blankBodyComment = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote: blankQuote, prefix: "", suffix: "", line: 9 },
    // Only a hidden comment, so the first line is empty (01 M-09).
    body: "%%Reviewer-only reminder%%",
  });
  const olderOverlap = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote: longQuote, prefix: "", suffix: "", line: 5 },
    body: "Earlier public comment on the long anchor",
  });
  const longFirstLine =
    "Very long first line explaining the deployment checklist, rollback window, and sign-off requirements that must clamp cleanly without overflowing the tooltip width";
  const newerOverlap = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote: longQuote, prefix: "", suffix: "", line: 5 },
    body: `${longFirstLine}\nSecond line omitted`,
  });
  // 01 M-09: a first line over 80 characters ends with an ellipsis.
  const shownFirstLine = `${longFirstLine.slice(0, 79)}…`;
  const privateOnlyComment = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote: privateQuote, prefix: "", suffix: "", line: 7 },
    visibility: "private",
    body: "Secret author-only reminder",
  });

  const fileUrl = new URL(
    `/projects/FLOW/files/${encodeURIComponent(docPath)}`,
    workspaceURL,
  ).href;

  await page.setViewportSize({ width: 1424, height: 860 });
  await page.goto(fileUrl);

  // 1. A body that starts with a blank line shows its first block (06 tooltip, 01 M-09).
  const leadingTarget = await waitForHighlightTarget(page, [
    leadingBlankLineComment.id,
  ]);
  const tooltip = leadingTarget.frame.getByRole("tooltip");
  await page.mouse.move(2, 2);
  await expect(tooltip).toBeHidden();
  await page.mouse.move(leadingTarget.x, leadingTarget.y, { steps: 5 });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(authorName);
  await expect(tooltip).toContainText(
    "Second line details become the first line",
  );
  await captureShot(page, info, "tooltip-leading-blank-line.png");
  await leaveHighlightTarget(page, leadingTarget);
  await expect(tooltip).toBeHidden();

  // 1b. A whitespace-only body has no first line, so only the author shows.
  const blankTarget = await waitForHighlightTarget(page, [blankBodyComment.id]);
  await page.mouse.move(blankTarget.x, blankTarget.y, { steps: 5 });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(authorName);
  await captureShot(page, info, "tooltip-blank-body.png");
  await leaveHighlightTarget(page, blankTarget);
  await expect(tooltip).toBeHidden();

  // 2. Private-only highlight is visible with tooltip to its author.
  const privateTarget = await waitForHighlightTarget(page, [
    privateOnlyComment.id,
  ]);
  await page.mouse.move(privateTarget.x, privateTarget.y, { steps: 5 });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(authorName);
  await expect(tooltip).toContainText("Secret author-only reminder");
  await captureShot(page, info, "tooltip-private-only-author.png");
  await leaveHighlightTarget(page, privateTarget);
  await expect(tooltip).toBeHidden();

  // 3. Long first line + overlap (+1) across 1424, 710, 480 widths (light only, P-246).
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 860 });
    const longTarget = await waitForHighlightTarget(page, [
      olderOverlap.id,
      newerOverlap.id,
    ]);
    const activeTooltip = longTarget.frame.getByRole("tooltip");
    await page.mouse.move(2, 2);
    await expect(activeTooltip).toBeHidden();
    await page.mouse.move(longTarget.x, longTarget.y, { steps: 5 });
    await expect(activeTooltip).toBeVisible();
    await expect(activeTooltip).toContainText(`${authorName} +1`);
    await expect(activeTooltip).toContainText(shownFirstLine);
    const box = await activeTooltip.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.width ?? 0).toBeLessThanOrEqual(324);
    expect(box?.height ?? 0).toBeLessThanOrEqual(64);
    await captureShot(page, info, `tooltip-long-overlap-${width}-light.png`);
    await leaveHighlightTarget(page, longTarget);
    await expect(activeTooltip).toBeHidden();
  }

  // 4. Floating tab (narrow 480px window) preserves hover tooltip inside the iframe.
  await page.setViewportSize({ width: 1424, height: 860 });
  await page
    .locator('[data-slot="tab-header"] [aria-current="page"]')
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const floatingDialog = page.locator('[data-slot="floating-tab-dialog"]');
  await expect(floatingDialog).toBeVisible();
  const floatingTarget = await waitForHighlightTarget(page, [
    olderOverlap.id,
    newerOverlap.id,
  ]);
  const floatingTooltip = floatingTarget.frame.getByRole("tooltip");
  await page.mouse.move(floatingTarget.x, floatingTarget.y, { steps: 5 });
  await expect(floatingTooltip).toBeVisible();
  await expect(floatingTooltip).toContainText(`${authorName} +1`);
  await captureShot(page, info, "tooltip-floating-tab-light.png");
  await leaveHighlightTarget(page, floatingTarget);
  await expect(floatingTooltip).toBeHidden();

  // 5. Second member sees public highlights/tooltips but never the author's private-only highlight.
  const reviewer = await browser.newContext({ baseURL: workspaceURL });
  try {
    const invitation = await invoke(accountCommands.createInvite, {
      email: "tooltip-reviewer@example.test",
    });
    if (!invitation.link) throw Error("Missing reviewer invitation");
    const reader = await invoke(
      accountCommands.acceptInvite,
      {
        name: "Tooltip reviewer",
        token: new URL(invitation.link).pathname.split("/").at(-1),
        password: randomUUID(),
      },
      reviewer.request,
    );
    const auth = await invoke(githubCommands.authorize, {}, reviewer.request);
    const oauth = new URL(auth.url).searchParams;
    const challenge = oauth.get("code_challenge");
    if (!challenge) throw Error("Missing OAuth challenge");
    await invoke(
      githubCommands.connect,
      {
        state: oauth.get("state"),
        code: github.code("reviewer", challenge),
      },
      reviewer.request,
    );
    await invoke(managementCommands.addMembers, {
      projectId: project.id,
      memberIds: [reader.member.id],
    });
    const reviewerPage = await reviewer.newPage();
    try {
      await reviewerPage.setViewportSize({ width: 1424, height: 860 });
      await reviewerPage.goto(fileUrl);
      const reviewerEmpty = await waitForHighlightTarget(reviewerPage, [
        blankBodyComment.id,
      ]);
      expect(
        await findHighlightTarget(reviewerPage, [
          `ws-file-comment-id-${privateOnlyComment.id}`,
        ]),
      ).toBeNull();
      const reviewerTooltip = reviewerEmpty.frame.getByRole("tooltip");
      await reviewerPage.mouse.move(reviewerEmpty.x, reviewerEmpty.y, {
        steps: 5,
      });
      await expect(reviewerTooltip).toBeVisible();
      await expect(reviewerTooltip).toHaveText(authorName);
      await leaveHighlightTarget(reviewerPage, reviewerEmpty);
      await expect(reviewerTooltip).toBeHidden();

      const privateParagraphBox = await reviewerEmpty.frame
        .getByText(privateQuote)
        .boundingBox();
      expect(privateParagraphBox).not.toBeNull();
      if (privateParagraphBox) {
        await reviewerPage.mouse.move(
          privateParagraphBox.x + 12,
          privateParagraphBox.y + privateParagraphBox.height / 2,
          { steps: 4 },
        );
      }
      await expect(reviewerTooltip).toBeHidden();
    } finally {
      await reviewerPage.close();
    }
  } finally {
    await reviewer.close();
  }
});
