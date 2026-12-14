import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
} from "@playwright/test";
import { z } from "zod";
import {
  repositoryName,
  selectedPath,
} from "../../../../tests/e2e/project-flow/repository";
import { setupAccounts } from "../../../../tests/e2e/setup-accounts";
import { listen } from "../../src/http";
import { git, Projects } from "../../src/projects";
import { exerciseFileFrames } from "./file-frames";
import { exerciseMedia } from "./file-media";
import { lanView, test } from "./network-fixture";

async function command(
  api: APIRequestContext,
  name: string,
  body: unknown = {},
) {
  const res = await api.post(`/api/commands/${name}`, { data: body });
  expect(res.status(), `${name}: ${await res.text()}`).toBe(200);
  const value: unknown = await res.json();
  return value;
}
async function link(
  context: BrowserContext,
  origin: string,
  projectId: string,
  folder: string,
) {
  const dir = await mkdtemp(join(tmpdir(), "ws-file-browser-"));
  const projects = new Projects(dir);
  await projects.command("local.connectFolder", {
    projectId,
    repository: repositoryName,
    method: "existing",
    defaultBranch: "main",
    ...(await projects.grant(folder)),
  });
  // This harness serves project commands only. The web client also asks the
  // desktop runtime for development plugins before it picks a file view.
  const { server, discovery } = await listen(origin, async (n, data) =>
    n === "local.plugin.listDev" ? { plugins: [] } : projects.command(n, data),
  );
  await context.addInitScript((d) => {
    Object.defineProperty(crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(window, "workSystemLocal", {
      configurable: true,
      value: { discovery: async () => d, chooseFolder: async () => null },
    });
  }, discovery);
  return async () => {
    server.closeAllConnections();
    await new Promise<void>((res) => server.close(() => res()));
    await rm(dir, { force: true, recursive: true });
  };
}
test("two project members post and reopen a file quote in its Drawer", async ({
  browser,
  workspaceURL,
  modelProvider,
  projectFlow,
}, testInfo) => {
  const contexts = await Promise.all([
    browser.newContext({ baseURL: workspaceURL }),
    browser.newContext({ baseURL: workspaceURL }),
  ]);
  const [a, b] = contexts;
  const close: Array<() => Promise<void>> = [];
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const reader = z
      .object({ member: z.object({ id: z.string() }) })
      .parse(await command(b.request, "me.get")).member;
    await command(a.request, "projects.github.configure", {
      ...projectFlow.github.config,
      callback: new URL("/github/callback", workspaceURL).href,
    });
    for (const [api, actor] of [
      [a.request, "author"],
      [b.request, "reviewer"],
    ] as const) {
      const { url } = z
        .object({ url: z.url() })
        .parse(await command(api, "projects.github.authorize"));
      const args = new URL(url).searchParams;
      const challenge = args.get("code_challenge");
      if (!challenge) throw Error("Missing fixture challenge");
      await command(api, "projects.github.connect", {
        state: args.get("state"),
        code: projectFlow.github.code(actor, challenge),
      });
    }
    const { id: projectId } = z.object({ id: z.string() }).parse(
      await command(a.request, "projects.create", {
        name: "File comments",
        repository: repositoryName,
        identifier: "FC",
        visibility: "private",
        memberIds: [],
      }),
    );
    const address = { projectId, path: selectedPath };
    const host = process.env.WORK_SYSTEM_TEST_LAN_IP;
    const lan = host ? await lanView(host, workspaceURL) : null;
    if (lan) {
      close.push(lan.close);
      for (const ctx of contexts) {
        const cookies = await ctx.cookies(workspaceURL);
        await ctx.addCookies(
          cookies.map((c) => ({ ...c, domain: new URL(lan.url).hostname })),
        );
      }
    }
    const url = `${lan?.url ?? workspaceURL}/#/file/${encodeURIComponent(JSON.stringify(address))}`;
    const body = "Check this release note.";
    const quote = "selected phrase";
    const src = "Heading\n\nThe selected phrase belongs here.\n";
    const path = join(projectFlow.repository.worktree, selectedPath);
    await writeFile(path, src);
    const branch = lan ? "main" : "docs/files-qa";
    if (!lan)
      await git(projectFlow.repository.worktree, "switch", "-c", branch);
    if (!lan)
      for (const ctx of contexts)
        close.push(
          await link(
            ctx,
            workspaceURL,
            projectId,
            projectFlow.repository.worktree,
          ),
        );
    const restricted = await b.newPage();
    await restricted.goto(
      `${lan?.url ?? workspaceURL}/#/fileComments/${encodeURIComponent(JSON.stringify(address))}`,
    );
    await expect(
      restricted
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(
      restricted.getByRole("button", { name: "Send", exact: true }),
    ).toHaveCount(0);
    await restricted.close();
    // Keep the invitation pending until the explicit acceptance below.
    projectFlow.github.collaboratorResponses.acceptInvitation = 403;
    await command(a.request, "projects.update", {
      projectId,
      visibility: "public",
    });
    if (!lan) {
      const frames = await a.newPage();
      await exerciseFileFrames(frames, url, path, branch, testInfo);
      await frames.close();
      await writeFile(path, src);
    }
    const author = await a.newPage();
    await author.goto(url);
    if (lan) {
      expect(await author.evaluate(() => window.isSecureContext)).toBe(false);
      expect(await author.evaluate(() => typeof crypto.randomUUID)).toBe(
        "undefined",
      );
    }
    await author.getByRole("button", { name: /^Comments(?: 0)?$/ }).click();
    await expect(
      author.getByText("No comments yet", { exact: true }),
    ).toBeVisible();
    expect(await command(a.request, "fileChannel.get", address)).toMatchObject({
      channelId: null,
      threadCount: 0,
    });
    await author.goto(url);
    await author.reload();
    const editor = lan
      ? author.locator(".work-markdown-body").first()
      : author.getByRole("textbox", { name: "Edit Markdown" });
    await expect(editor).toBeVisible();
    const points = await editor.evaluate((el, quote) => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n = texts.nextNode();
      while (n) {
        const start = n.textContent?.indexOf(quote) ?? -1;
        if (start >= 0) {
          const r = document.createRange();
          r.setStart(n, start);
          r.setEnd(n, start + quote.length);
          const b = r.getBoundingClientRect();
          return { x: b.x + 0.1, y: b.y + b.height / 2, right: b.right - 0.1 };
        }
        n = texts.nextNode();
      }
      throw Error("Missing quote");
    }, quote);
    await author.mouse.move(points.x, points.y);
    await author.mouse.down();
    await author.mouse.move(points.right, points.y, { steps: 12 });
    await author.mouse.up();
    await author.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(
      author.locator("blockquote").filter({ hasText: quote }),
    ).toBeVisible();
    await author
      .getByRole("textbox", { name: `Comment on ${selectedPath}` })
      .fill(body);
    const created = author.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/thread.create") &&
        r.request().method() === "POST",
    );
    await author
      .getByRole("button", { name: "Send", exact: true })
      .last()
      .click();
    expect((await created).status()).toBe(200);
    await expect(
      author.getByRole("button", { name: "Reply", exact: true }).first(),
    ).toBeVisible();
    const first = z
      .object({
        channelId: z.string(),
        threadCount: z.literal(1),
        anchors: z.array(
          z.object({
            threadId: z.string(),
            anchor: z.object({ quote: z.string() }),
          }),
        ),
      })
      .parse(await command(a.request, "fileChannel.get", address));
    expect(first.anchors[0]?.anchor.quote).toBe(quote);
    for (const selected of ["Heading", quote]) {
      await command(a.request, "thread.create", {
        channelId: first.channelId,
        file: address,
        visibility: "private",
        body: `Private: ${selected}`,
        fileAnchor: {
          quote: selected,
          prefix: "",
          suffix: "",
          line: selected === quote ? 3 : 1,
        },
      });
    }
    await expect(editor).toBeVisible();
    const layers = () =>
      author.evaluate(() =>
        [...CSS.highlights].map(([key, highlights]) => ({
          private: key.endsWith("private"),
          priority: highlights.priority,
          quotes: [...highlights].map((r) => r.toString()),
        })),
      );
    await expect
      .poll(async () =>
        (await layers()).some(
          (l) =>
            l.private &&
            l.quotes.includes("Heading") &&
            l.quotes.includes(quote),
        ),
      )
      .toBe(true);
    const authorLayers = await layers();
    expect(
      authorLayers.find((l) => !l.private && l.quotes.includes(quote))
        ?.priority,
    ).toBeGreaterThan(authorLayers.find((l) => l.private)?.priority ?? 0);
    await author.screenshot({
      path: testInfo.outputPath("author-public-private.png"),
    });
    await writeFile(path, `A line added on this device.\n\n${src}`);
    const reviewer = await b.newPage();
    await reviewer.goto(url);
    await reviewer.getByRole("button", { name: /^Comments\s*1$/ }).click();
    await expect(
      reviewer.getByText(body, { exact: true }).first(),
    ).toBeVisible();
    const quoted = reviewer.getByRole("button", { name: quote, exact: true });
    await expect(
      reviewer.getByRole("button", { name: "Join project", exact: true }),
    ).toBeVisible();
    await reviewer
      .getByRole("button", { name: "Join project", exact: true })
      .click();
    await expect(
      reviewer.getByRole("button", { name: "Join project", exact: true }),
    ).toHaveCount(0);
    const joined = z
      .object({ members: z.array(z.object({ userId: z.string() })) })
      .parse(await command(b.request, "projects.get", { projectId }));
    expect(joined.members.some((m) => m.userId === reader.id)).toBe(true);
    await expect(
      reviewer.getByText(/You can post after you get access/).last(),
    ).toBeVisible();
    expect(await command(b.request, "fileChannel.get", address)).toMatchObject({
      canPost: false,
    });
    projectFlow.github.collaboratorResponses.acceptInvitation = 204;
    await command(b.request, "projects.github.acceptInvitation", { projectId });
    await expect
      .poll(
        async () =>
          z
            .object({ canPost: z.boolean() })
            .parse(await command(b.request, "fileChannel.get", address))
            .canPost,
      )
      .toBe(true);
    await expect(
      reviewer.getByText("Private: Heading", { exact: true }),
    ).toHaveCount(0);
    expect(
      await reviewer.evaluate(() =>
        [...CSS.highlights]
          .filter(([key]) => key.endsWith("private"))
          .flatMap(([, h]) => [...h].map((r) => r.toString())),
      ),
    ).toEqual([]);
    await quoted.click();
    await expect
      .poll(() =>
        reviewer.evaluate(() =>
          [...CSS.highlights]
            .filter(([key]) => key.endsWith("focus"))
            .flatMap(([, h]) => [...h].map((r) => r.toString())),
        ),
      )
      .toContain(quote);
    await reviewer.screenshot({
      path: testInfo.outputPath("reviewer-quote.png"),
    });
    expect(
      (
        await b.request.post("/api/commands/thread.get", {
          data: { threadId: first.anchors[0]?.threadId },
        })
      ).status(),
    ).toBe(200);
    await reviewer
      .getByRole("button", { name: "Reply", exact: true })
      .last()
      .click();
    await reviewer
      .getByRole("textbox", { name: /^Reply/ })
      .last()
      .fill("Verified by the second member.");
    const postedReply = reviewer.waitForResponse((r) =>
      r.url().endsWith("/api/commands/thread.create"),
    );
    await reviewer
      .getByRole("button", { name: "Send", exact: true })
      .last()
      .click();
    await expect(
      reviewer
        .getByText("Verified by the second member.", { exact: true })
        .first(),
    ).toBeVisible();
    const replyResponse = await postedReply;
    expect(replyResponse.status(), await replyResponse.text()).toBe(200);
    const replies = z
      .object({ threads: z.array(z.object({ body: z.string() })) })
      .parse(
        await command(a.request, "thread.listReplies", {
          threadId: first.anchors[0]?.threadId,
        }),
      );
    expect(replies.threads.map((r) => r.body)).toContain(
      "Verified by the second member.",
    );
    expect(
      (
        await git(projectFlow.repository.worktree, "branch", "--show-current")
      ).trim(),
    ).toBe(branch);
    await writeFile(path, "The quote has been removed.\n");
    await reviewer.goto(url);
    await reviewer.reload();
    await reviewer.getByRole("button", { name: /^Comments\s*1$/ }).click();
    await expect(reviewer.getByText("Outdated", { exact: true })).toBeVisible();
    await expect(
      reviewer.getByRole("button", { name: quote, exact: true }),
    ).toBeDisabled();
    if (!lan) await exerciseMedia(a, b, url, first.channelId, testInfo);
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
    await Promise.all(close.map((fn) => fn()));
  }
});
