import { type BrowserContext, expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test.describe
  .serial("Sent across workspace sessions", () => {
    let desktop: BrowserContext;
    let page: Page;
    let firstWorkspace: string;
    test.afterAll(async () => {
      await desktop?.close();
    });
    test("Sent intersects the reader's private and channel filters before pagination", async ({
      browser,
      workspaceURL,
      modelProvider,
    }, info) => {
      const a = await browser.newContext({ baseURL: workspaceURL });
      desktop = a;
      const b = await browser.newContext({ baseURL: workspaceURL });
      try {
        await setupAccounts(a.request, b.request, modelProvider);
        firstWorkspace = (
          await invoke(a.request, accountCommands.getSession, {})
        ).workspace.id;
        const alpha = await invoke(a.request, c.createChannel, {
          name: "alpha",
        });
        const beta = await invoke(a.request, c.createChannel, { name: "beta" });
        await invoke(b.request, c.joinChannel, { channelId: alpha.id });
        const old = await invoke(a.request, c.createThread, {
          channelId: alpha.id,
          visibility: "private",
          body: "Alpha draft",
        });
        const pub = await invoke(a.request, c.createThread, {
          channelId: alpha.id,
          body: "Alpha public",
        });
        const reply = await invoke(a.request, c.createThread, {
          parentThreadId: pub.id,
          visibility: "private",
          body: "Alpha private reply",
        });
        await invoke(a.request, c.createThread, {
          channelId: beta.id,
          visibility: "private",
          body: "Beta draft",
        });
        await invoke(a.request, c.createThread, {
          channelId: beta.id,
          body: "Beta public",
        });
        await invoke(b.request, c.createThread, {
          channelId: alpha.id,
          visibility: "private",
          body: "Member private",
        });
        for (let n = 0; n < 50; n++)
          await invoke(a.request, c.createThread, {
            channelId: beta.id,
            body: `Newer beta post ${n}`,
          });
        const options = await invoke(b.request, c.sentChannels, {});
        expect(options.map((row) => row.id)).toEqual([alpha.id]);
        const first = await invoke(a.request, c.sent, {
          channelId: alpha.id,
          privateOnly: true,
          limit: 1,
        });
        expect(first.map((row) => row.id)).toEqual([reply.id]);
        const next = await invoke(a.request, c.sent, {
          channelId: alpha.id,
          privateOnly: true,
          limit: 1,
          before: {
            id: reply.id,
            postedAt: reply.publishedAt ?? reply.createdAt,
          },
        });
        expect(next.map((row) => row.id)).toEqual([old.id]);
        page = await a.newPage();
        await page.goto("/#/sent");
        const feed = page.locator('[data-slot="feed-screen"]');
        const rows = feed.locator('[data-slot="feed-row"]');
        await expect(rows).toHaveCount(50);
        const privateButton = feed.getByRole("button", {
          name: "Private",
          exact: true,
        });
        const select = feed.getByRole("combobox", { name: "Channel" });
        await expect(rows.filter({ hasText: "Alpha draft" })).toHaveCount(0);
        await select.selectOption(alpha.id);
        await expect(rows).toHaveCount(3);
        await select.selectOption("");
        await privateButton.click();
        await expect(rows).toHaveCount(3);
        await select.selectOption(alpha.id);
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ hasText: "Alpha draft" })).toHaveCount(1);
        await expect(
          rows.filter({ hasText: "Alpha private reply" }),
        ).toHaveCount(1);
        await page.screenshot({
          path: info.outputPath("sent-intersection.png"),
        });
        await privateButton.click();
        await expect(rows).toHaveCount(3);
        await expect(
          rows.filter({ hasText: "Alpha public" }).first(),
        ).toBeVisible();
        await feed.getByRole("button", { name: "Clear filters" }).click();
        await expect(rows).toHaveCount(50);
        await feed.getByRole("button", { name: "Load more" }).click();
        await expect(rows).toHaveCount(55);
        await expect(select).toHaveValue("");
        await expect(rows.filter({ hasText: "Member private" })).toHaveCount(0);
        await page.screenshot({ path: info.outputPath("sent-clear.png") });
        await select.selectOption(alpha.id);
        await privateButton.click();
        await expect(rows).toHaveCount(2);
        await a.clearCookies();
        await a.addCookies((await b.storageState()).cookies);
        await page.reload();
        await expect(privateButton).toHaveAttribute("aria-pressed", "false");
        await expect(select).toHaveValue("");
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText("Member private");
        await privateButton.click();
        await select.selectOption(alpha.id);
        await expect(privateButton).toHaveAttribute("aria-pressed", "true");
      } finally {
        await b.close();
      }
    });

    test("switch the same Sent window to a second installed workspace", async ({
      browser,
      workspaceURL,
      modelProvider,
    }, info) => {
      const owner = await browser.newContext({ baseURL: workspaceURL });
      const member = await browser.newContext({ baseURL: workspaceURL });
      try {
        await setupAccounts(owner.request, member.request, modelProvider);
        const second = await invoke(
          owner.request,
          accountCommands.getSession,
          {},
        );
        expect(second.workspace.id).not.toBe(firstWorkspace);
        const channel = await invoke(owner.request, c.createChannel, {
          name: "second-workspace",
        });
        await invoke(owner.request, c.createThread, {
          channelId: channel.id,
          body: "Second workspace public plan",
        });
        await desktop.clearCookies();
        await desktop.addCookies((await owner.storageState()).cookies);
        await page.goto(new URL("/#/sent", workspaceURL).href);
        const feed = page.locator('[data-slot="feed-screen"]');
        await expect(
          feed.getByText("Second workspace public plan", { exact: true }),
        ).toBeVisible();
        await expect(
          feed.getByRole("button", { name: "Private", exact: true }),
        ).toHaveAttribute("aria-pressed", "false");
        await expect(
          feed.getByRole("combobox", { name: "Channel" }),
        ).toHaveValue("");
        await expect(feed.getByRole("option", { name: "# alpha" })).toHaveCount(
          0,
        );
        await page.screenshot({
          path: info.outputPath("sent-workspace-switch.png"),
        });
      } finally {
        await Promise.all([owner.close(), member.close()]);
      }
    });
  });
