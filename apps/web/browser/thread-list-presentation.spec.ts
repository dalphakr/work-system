import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

async function expectParentPreview(parent: Locator, original: string) {
  const body = parent.locator('[data-slot="thread-body"]');
  await expect(body).toBeInViewport();
  await expect(body).toHaveText(original, { useInnerText: true });
  await expect(
    parent.locator(
      '[data-slot="parent-thread-actions"], [data-slot="thread-actions"], [data-slot="reaction-stack"], [data-slot="root-post-reactions"]',
    ),
  ).toHaveCount(0);
  await expect(parent.getByRole("button")).toHaveCount(0);
}

test("thread actions, reply dates, parent navigation and Sent day boundaries", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "launch-notes",
    });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "Launch schedule\nPlease review the second line.",
    });
    const reply = await invoke(a.request, c.createThread, {
      parentThreadId: root.id,
      body: "Ready to review",
    });
    await db`update work_system_internal.threads set published_at=now()-interval '2 days', created_at=now()-interval '2 days' where id=${root.id}`;
    const page = await a.newPage();
    await page.goto(`/#/thread/${root.id}`);
    const thread = page.locator(`[data-conversation-thread="${root.id}"]`);
    const row = thread
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Ready to review" });
    const share = row.getByRole("button", { name: "Share, 0 shares" });
    await expect(share.locator("svg")).toBeVisible();
    await expect(share).toHaveText("");
    await expect(thread.locator('[data-slot="date-divider"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("replies.png") });
    await page.goto(`/#/thread/${reply.id}`);
    const child = page.locator(
      `[data-conversation-thread="${reply.id}"]:visible`,
    );
    const parent = child.locator('[data-slot="parent-thread"]');
    const empty = child.locator('[data-slot="reply-list-empty"]');
    await expect(empty).toHaveText("No replies yet");
    const preview = parent.locator("..");
    const parentLink = preview.getByRole("link", {
      name: "Open parent thread",
      exact: true,
    });
    await expect(parentLink).toHaveAttribute("data-thread-link", root.id);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(empty).toBeInViewport();
      const delta = await empty.evaluate((el) => {
        const area = el
          .closest('[data-slot="reply-list"]')
          ?.getBoundingClientRect();
        const text = el
          .querySelector('[data-slot="empty-description"]')
          ?.getBoundingClientRect();
        if (!area || !text)
          throw Error("Missing reply list or empty description");
        return Math.max(
          Math.abs(text.x + text.width / 2 - area.x - area.width / 2),
          Math.abs(text.y + text.height / 2 - area.y - area.height / 2),
        );
      });
      expect(delta).toBeLessThan(3);
      // The link is the keyboard destination. The preview handles the pointer.
      await page.mouse.move(0, 0);
      const resting = await preview.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      );
      await parent.hover({ position: { x: 8, y: 8 } });
      await expect(preview).not.toHaveCSS("background-color", resting);
      await expectParentPreview(parent, root.body);
      await page.screenshot({
        path: info.outputPath(`parent-${width}.png`),
      });
    }
    const rail = parent.locator('[data-slot="parent-thread-rail"]');
    const bounds = await rail.boundingBox();
    if (!bounds) throw Error("Missing parent rail");
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await expect(
      page.locator(`[data-conversation-thread="${root.id}"]`),
    ).toBeVisible();
    // Opening a parent can keep the child in a split pane. Start the
    // keyboard check from a fresh window so it exercises one preview.
    const keyboard = await a.newPage();
    await keyboard.goto(`/#/thread/${reply.id}`);
    await keyboard
      .getByRole("link", { name: "Open parent thread", exact: true })
      .press("Enter");
    await expect(
      keyboard.locator(`[data-conversation-thread="${root.id}"]`),
    ).toBeVisible();
    await keyboard.close();
    await page.goto("/#/sent");
    const list = page.locator('[data-slot="feed-list"]');
    await expect(
      list.getByText("Ready to review", { exact: true }),
    ).toBeVisible();
    const days = list.locator('[data-slot="conversation-day"]');
    await expect(days).toHaveCount(2);
    await expect(days.getByRole("button")).toHaveCount(0);
    await expect(days.locator('[data-slot="date-divider"]')).toHaveText([
      /\S/,
      /\S/,
    ]);
    await expect(
      list
        .locator('[data-slot="feed-row"],[data-slot="conversation-day"]')
        .first(),
    ).toHaveAttribute("data-slot", "conversation-day");
    await page.screenshot({ path: info.outputPath("sent-dates.png") });
  } finally {
    await Promise.all([db.end(), a.close(), b.close()]);
  }
});

test("the full thread row opens, leaving text selection and its own actions alone", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "timeline",
    });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "One selectable line for copying.",
    });
    const reply = await invoke(a.request, c.createThread, {
      parentThreadId: root.id,
      body: "A reply with its own actions",
    });
    await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "A post on the next day",
    });
    await db`update work_system_internal.threads set published_at=now()-interval '2 days', created_at=now()-interval '2 days' where id=${root.id}`;
    await invoke(a.request, c.addReaction, { threadId: root.id, emoji: "👍" });
    await invoke(a.request, c.addReaction, { threadId: root.id, emoji: "🎉" });

    const page = await a.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`/#/channel/${channel.id}`);
    const feed = page.locator(`[data-conversation-channel="${channel.id}"]`);
    const row = feed
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: root.body });
    const body = row.getByText(root.body, { exact: true });
    await expect(body).toBeVisible();
    const start = feed.locator(
      '[data-slot="thread-row"],[data-slot="conversation-day"]',
    );
    await expect(start.first()).toHaveAttribute(
      "data-slot",
      "conversation-day",
    );
    await expect(
      feed.locator(
        '[data-slot="conversation-day"] [data-slot="date-divider"] button',
      ),
    ).toHaveCount(2);
    const activity = row.locator('[data-slot="thread-actions"]');
    await expect(activity.locator('[data-slot="reaction-stack"]')).toHaveText(
      "👍🎉",
    );
    await expect(
      activity.getByRole("button", { name: "1 reply", exact: true }),
    ).toBeVisible();

    const details = page.locator(`[data-conversation-thread="${root.id}"]`);
    const surface = row.locator("..");
    const restingBackground = await surface.evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    );
    await row.hover({ position: { x: 6, y: 8 } });
    await expect
      .poll(() =>
        surface.evaluate((node) => getComputedStyle(node).backgroundColor),
      )
      .not.toBe(restingBackground);
    await row.locator('[data-slot="avatar"]').first().click();
    await row.getByText("Owner", { exact: true }).click();
    await expect(details).toHaveCount(0);
    const text = body.locator("p").or(body).first();
    const bounds = await text.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
    await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      bounds.x + bounds.width - 2,
      bounds.y + bounds.height / 2,
      { steps: 12 },
    );
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toContain("selectable line");
    await expect(details).toHaveCount(0);
    await a.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: workspaceURL,
    });
    await page.keyboard.press("ControlOrMeta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("selectable line");

    await row.getByRole("button", { name: "Share, 0 shares" }).click();
    await expect(
      page.getByRole("dialog", { name: "Share thread" }),
    ).toBeVisible();
    await expect(details).toHaveCount(0);
    await page.keyboard.press("Escape");
    await body.click();
    await expect(details).toBeVisible();
    const rootPost = details.locator('[data-slot="root-post"]');
    for (const label of ["👍 1", "🎉 1", "Add reaction"]) {
      await expect(
        rootPost.getByRole("button", { name: label, exact: true }),
      ).toBeVisible();
    }
    await expect(rootPost.locator('[data-slot="thread-actions"]')).toHaveCount(
      0,
    );

    await page.goto(`/#/thread/${reply.id}`);
    const child = page.locator(`[data-conversation-thread="${reply.id}"]`);
    const parent = child.locator('[data-slot="parent-thread"]');
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await parent.hover({ position: { x: 8, y: 8 } });
      await expectParentPreview(parent, root.body);
      await page.screenshot({
        path: info.outputPath(`parent-preview-${width}.png`),
      });
    }
    await expect(child).toBeVisible();
    const parentBox = await parent.boundingBox();
    if (!parentBox) throw new Error("Missing parent bounds.");
    await page.mouse.click(parentBox.x + parentBox.width - 6, parentBox.y + 8);
    await expect(details).toBeVisible();
  } finally {
    await Promise.all([db.end(), a.close(), b.close()]);
  }
});

test("reactions update before HTTP and restore after a rejected removal", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "reaction-updates",
    });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "Optimistic reaction fixture",
    });
    await invoke(a.request, c.addReaction, { threadId: root.id, emoji: "👍" });
    const A = await a.newPage();
    const B = await b.newPage();
    await Promise.all([
      A.goto(`/#/thread/${root.id}`),
      B.goto(`/#/channel/${channel.id}`),
    ]);
    const myRoot = A.locator('[data-slot="root-post"]');
    const otherRow = B.locator('[data-slot="thread-row"]').filter({
      hasText: root.body,
    });
    const thumb = myRoot.getByRole("button", { name: "👍 1", exact: true });
    const otherStack = otherRow.locator('[data-slot="reaction-stack"]');
    await expect(thumb).toHaveAttribute("aria-pressed", "true");
    await expect(otherStack).toHaveText("👍");

    const releaseRemoval = Promise.withResolvers<void>();
    const removalSeen = Promise.withResolvers<void>();
    await A.route("**/api/commands/reaction.remove", async (route) => {
      removalSeen.resolve();
      await releaseRemoval.promise;
      await route.fulfill({
        status: 403,
        json: {
          error: { code: "forbidden", message: "The channel is read-only." },
        },
      });
    });
    try {
      await thumb.click();
      await removalSeen.promise;
      await expect(thumb).toHaveCount(0);
      await expect(
        myRoot.getByRole("button", { name: "Add reaction", exact: true }),
      ).toBeVisible();
      await expect(otherStack).toHaveText("👍");
      await A.screenshot({ path: info.outputPath("pending-remove.png") });
    } finally {
      releaseRemoval.resolve();
    }
    await expect(thumb).toHaveAttribute("aria-pressed", "true");
    await expect(
      A.getByText("Couldn't update the reaction.", { exact: true }),
    ).toBeVisible();

    const releaseAdd = Promise.withResolvers<void>();
    const addSeen = Promise.withResolvers<void>();
    await A.route("**/api/commands/reaction.add", async (route) => {
      addSeen.resolve();
      await releaseAdd.promise;
      await route.continue();
    });
    try {
      await myRoot
        .getByRole("button", { name: "Add reaction", exact: true })
        .click();
      await A.getByRole("dialog", { name: "Add reaction" })
        .getByRole("button", { name: "party popper", exact: true })
        .first()
        .click();
      await addSeen.promise;
      await expect(
        myRoot.getByRole("button", { name: "🎉 1", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(otherStack).toHaveText("👍");
    } finally {
      releaseAdd.resolve();
    }
    await expect(otherStack).toHaveText("👍🎉");
    await expect(
      myRoot.getByRole("button", { name: "🎉 1", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await A.screenshot({ path: info.outputPath("successful-reaction.png") });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
