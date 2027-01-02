import { expect, type Locator } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { cloudAgentCommands as agents } from "@work-system/protocol/cloud-agents";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

const markdown = ".work-markdown-body";
const parent = '[data-slot="parent-thread"]';
const root = '[data-slot="root-post"]';
const feedRow = '[data-slot="feed-row"]';
const threadRow = '[data-slot="thread-row"]';

function formattedContent(post: Locator) {
  return post
    .locator(markdown)
    .first()
    .evaluate((body) =>
      [
        ...body.querySelectorAll(
          "p, strong, em, code, ul, li, a, [data-agent-mention], input",
        ),
      ].map((node) => ({
        tag: node.tagName,
        text: node.textContent,
        href: node.getAttribute("href"),
        agent: node.hasAttribute("data-agent-mention"),
      })),
    );
}

test("posted content agrees in channel, reply, detail, ancestor and personal feeds", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const author = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const reader = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
  });
  try {
    await setupAccounts(author.request, reader.request, modelProvider);
    const readerSession = await invoke(reader.request, account.getSession, {});
    const issued = await invoke(author.request, agents.create, {
      service: "chatgpt_dot",
      alias: "Dot",
    });
    const connected = await author.request.post(
      "/api/commands/cloudAgent.connect",
      {
        data: { code: issued.connection.code },
      },
    );
    expect(connected.ok()).toBe(true);
    const channel = await invoke(author.request, c.createChannel, {
      name: "Posted content",
    });
    await invoke(reader.request, c.joinChannel, { channelId: channel.id });
    const target = await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: "Reference target",
    });
    const mentioned = await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: `Ask [@Dot](agent://${issued.agent.id}) and [@Someone](member://${readerSession.member.id}).`,
    });
    const privateThread = await invoke(author.request, c.createThread, {
      channelId: channel.id,
      body: "Private link target title",
      visibility: "private",
    });
    const complexBody = [
      "A **bold** plan with *emphasis* and `code`.",
      "",
      `Follow [the reference](/#/thread/${target.id}).`,
      "",
      `[Confidential reference](thread://${privateThread.id})`,
      "",
      "- [ ] Review the plan",
      "",
      "```text",
      "code block in the post",
      "```",
      "",
      "The final block stays visible.",
    ].join("\n");
    const share = await invoke(author.request, c.shareThread, {
      threadId: target.id,
      channelId: channel.id,
      body: complexBody,
    });
    const mentionReply = await invoke(reader.request, c.createThread, {
      parentThreadId: mentioned.id,
      body: "Mention reply",
    });
    const reply = await invoke(reader.request, c.createThread, {
      parentThreadId: share.id,
      body: complexBody.replace(
        "A **bold** plan",
        "Reply with a **bold** plan",
      ),
    });
    const descendant = await invoke(author.request, c.createThread, {
      parentThreadId: reply.id,
      body: "Nested reply",
    });
    await invoke(author.request, c.follow, { threadId: share.id });
    await invoke(author.request, c.save, { threadId: share.id });

    const page = await author.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const mentionRow = page.locator(threadRow).filter({ hasText: "Ask @Dot" });
    await expect(mentionRow.locator("[data-agent-mention]")).toHaveText("@Dot");
    await expect(
      mentionRow.locator(".work-markdown-mention").last(),
    ).toHaveText("@Invited Member");
    const mentionContent = await formattedContent(mentionRow);

    const readyComplex = async (post: Locator) => {
      await expect(post.locator("strong")).toHaveText("bold");
      await expect(post.getByText("Private link target title")).toBeVisible();
      await expect(
        post.locator(`[data-thread-link="${target.id}"]`),
      ).toHaveText("the reference");
    };
    const channelPost = page
      .locator(threadRow)
      .filter({ hasText: /A bold plan/u });
    await readyComplex(channelPost);
    const complexContent = await formattedContent(channelPost);

    await page.goto(`/#/thread/${mentionReply.id}`);
    const mentionParent = page.locator(parent);
    await expect(mentionParent.locator("[data-agent-mention]")).toHaveText(
      "@Dot",
    );
    expect(await formattedContent(mentionParent)).toEqual(mentionContent);

    await page.goto(`/#/thread/${share.id}`);
    const rootPost = page.locator(root);
    await readyComplex(rootPost);
    await expect(
      rootPost.locator('[data-slot="shared-thread-card"]'),
    ).toHaveCount(1);
    expect(await formattedContent(rootPost)).toEqual(complexContent);
    const replyPost = page
      .locator(threadRow)
      .filter({ hasText: "Reply with a bold plan" });
    await readyComplex(replyPost);
    const replyContent = await formattedContent(replyPost);

    await page.goto(`/#/thread/${descendant.id}`);
    const ancestor = page.locator(parent).filter({ hasText: /A bold plan/u });
    const replyAncestor = page
      .locator(parent)
      .filter({ hasText: "Reply with a bold plan" });
    await readyComplex(ancestor);
    await readyComplex(replyAncestor);
    expect(await formattedContent(ancestor)).toEqual(complexContent);
    expect(await formattedContent(replyAncestor)).toEqual(replyContent);
    await expect(
      ancestor.locator('[data-slot="shared-thread-card"]'),
    ).toHaveCount(0);
    const link = ancestor.getByRole("link", { name: "the reference" });
    await expect(link).toBeVisible();
    await expect(ancestor.locator("a a")).toHaveCount(0);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      const last = ancestor.getByText("The final block stays visible.");
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`ancestor-${width}.png`) });
    }
    await link.click();
    await expect(
      page.locator(`[data-conversation-thread="${target.id}"]`),
    ).toBeVisible();

    for (const kind of ["threads", "sent", "later"]) {
      await page.goto(`/#/${kind}`);
      const post = page.locator(feedRow).filter({ hasText: /A bold plan/u });
      if (kind === "threads")
        await page.getByRole("tab", { name: "All", exact: true }).click();
      await readyComplex(post);
      expect(await formattedContent(post)).toEqual(complexContent);
      await expect(
        post.locator('[data-slot="shared-thread-card"]'),
      ).toHaveCount(1);
    }

    const surfaces = [
      {
        menu: "Floating tab",
        slot: "floating-tab-dialog",
        shot: "floating",
      },
      { menu: "Drawer", slot: "drawer-tab", shot: "drawer" },
    ] as const;
    for (const { menu, slot, shot } of surfaces) {
      const surfacePage = await author.newPage();
      await surfacePage.setViewportSize({ width: 1424, height: 900 });
      try {
        await surfacePage.goto(`/#/thread/${reply.id}`);
        const nested = surfacePage
          .locator(threadRow)
          .filter({ hasText: "Nested reply" })
          .getByRole("link", { name: "Open thread details" });
        await nested.click({ button: "right" });
        await chooseOpenPlacement(surfacePage, menu);
        const floatingParent = surfacePage
          .locator(`[data-slot="${slot}"]:visible`)
          .locator(parent)
          .filter({ hasText: /A bold plan/u });
        await expect(floatingParent.locator("strong")).toHaveText("bold");
        const last = floatingParent.getByText("The final block stays visible.");
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport();
        await surfacePage.screenshot({
          path: info.outputPath(`ancestor-${shot}.png`),
        });
      } finally {
        await surfacePage.close();
      }
    }

    const readerPage = await reader.newPage();
    await readerPage.goto(`/#/thread/${reply.id}`);
    const readerParent = readerPage.locator(parent);
    await expect(readerParent.getByRole("checkbox")).toBeDisabled();
    await expect(readerParent.getByText("Private conversation")).toBeVisible();
    await expect(
      readerParent.getByText("Private link target title"),
    ).toHaveCount(0);

    const checkContext = await browser.newContext({
      baseURL: workspaceURL,
      viewport: { width: 1424, height: 900 },
      colorScheme: "light",
      storageState: { cookies: await author.cookies(), origins: [] },
    });
    try {
      const checkPage = await checkContext.newPage();
      await checkPage.goto(`/#/thread/${reply.id}`);
      const ownerDetail = checkPage.locator(
        `[data-conversation-thread="${reply.id}"]`,
      );
      const ownerParent = ownerDetail.locator(parent);
      await expect(ownerParent.getByRole("checkbox")).toBeDisabled();
      // The preview is read-only. Open the original to change its checklist.
      const rail = ownerParent.locator('[data-slot="parent-thread-rail"]');
      await rail.scrollIntoViewIfNeeded();
      const bounds = await rail.boundingBox();
      if (!bounds) throw Error("Missing parent rail");
      await checkPage.mouse.click(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      const original = checkPage.locator(
        `[data-conversation-thread="${share.id}"]:visible`,
      );
      const checkbox = original.locator(root).getByRole("checkbox");
      await expect(checkbox).toBeEnabled();
      await checkbox.click();
      await expect
        .poll(
          async () =>
            (
              await invoke(checkContext.request, c.getThread, {
                threadId: share.id,
              })
            ).thread.body,
        )
        .toContain("- [x] Review the plan");
      await expect(checkbox).toBeChecked();
      await expect(original).toBeVisible();
    } finally {
      await checkContext.close();
    }
  } finally {
    await Promise.all([author.close(), reader.close()]);
  }
});

test("PR detail uses the posted issue body and preserves parent navigation", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, origin, author, branch, invoke, excludedPath }) => {
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
        colorScheme: "light",
      });
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const body =
          "A **formatted issue** with `code`.\n\nA second paragraph.\n\nEntire third paragraph.";
        await invoke(a, "thread.update", { threadId: branch, body });
        await page.goto(`${origin}/#/thread/${branch}`);
        await expect(page.locator(root).locator("strong")).toHaveText(
          "formatted issue",
        );
        const bodyInThread = await formattedContent(page.locator(root));
        await page.getByRole("textbox", { name: "Reply..." }).click();
        await page.getByRole("tab", { name: "PR", exact: true }).click();
        for (const name of [excludedPath, "people", "web_input"]) {
          await page
            .getByRole("checkbox", { name: `Include ${name}`, exact: true })
            .uncheck();
        }
        await page
          .getByRole("textbox", { name: "Reply..." })
          .fill("Review the selected file");
        const create = page.waitForResponse((res) =>
          res.url().endsWith("/projects.pull.create"),
        );
        await page.getByRole("button", { name: "Send", exact: true }).click();
        const response = await create;
        expect(response.ok()).toBe(true);
        const { threadId } = await response.json();
        await page.goto(`${origin}/#/pull-request/${threadId}`);
        await expect(page.locator('[data-slot="pr-post"]')).toContainText(
          "Review the selected file",
        );
        const issue = page
          .locator(parent)
          .filter({ hasText: "formatted issue" });
        await expect(issue.locator("strong")).toHaveText("formatted issue");
        expect(await formattedContent(issue)).toEqual(bodyInThread);
        await issue
          .getByText("Entire third paragraph.")
          .scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath("pull-request-parent.png"),
        });
        await issue
          .locator("..")
          .getByRole("link", { name: "Open parent thread" })
          .click();
        await expect(
          page.locator(`[data-conversation-thread="${branch}"]`),
        ).toBeVisible();
      } finally {
        await context.close();
      }
    },
  );
});
