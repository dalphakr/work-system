import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "../../web/browser/rdb-fixture";
import { browserHost } from "./host";
import { login } from "./login";

test.use({ timezoneId: "Asia/Seoul" });

async function align(row: Locator, y: number) {
  await row.evaluate((node, offset) => {
    const port = node.closest(".m-scroll");
    if (!port) throw Error("Missing reading pane");
    port.scrollTop +=
      node.getBoundingClientRect().top -
      port.getBoundingClientRect().top -
      offset;
  }, y);
}

test("the first visible day survives idle, date navigation and switching reply sections", async ({
  page,
  browserName,
  playwright,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const context = () =>
    playwright.request.newContext({ baseURL: workspaceURL });
  const owner = await context();
  const peer = await context();
  const device = await context();
  const db = await fixtureDatabase(workspaceDataDir);
  const host = await browserHost(page, device, workspaceURL);
  const shot = (name: string) =>
    page.screenshot({
      path: info.outputPath(`${name}.png`),
      animations: "disabled",
    });
  const pane = page.locator(".m-timeline > .m-scroll");
  const days = pane.locator(".m-day");
  const rules = pane.locator('.m-day-start [data-slot="separator"]');
  const item = (id: string) => pane.locator(`[data-post="${id}"]`);
  const pinned = async (index: number) => {
    const day = days.nth(index);
    await expect(rules.nth(index)).not.toBeInViewport();
    await expect(day).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        day.evaluate((el) => {
          const top = el.closest(".m-scroll")?.getBoundingClientRect().top ?? 0;
          const tabs = el
            .closest(".m-thread-stream")
            ?.querySelector(".m-thread-tabs");
          const edge = Math.max(top, tabs?.getBoundingClientRect().bottom ?? 0);
          return Math.abs(el.getBoundingClientRect().top - edge);
        }),
      )
      .toBeLessThan(1);
    return day;
  };
  const resize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    // Let the viewport's reading anchor settle before the next gesture.
    await pane.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  };
  const hit = browserName === "webkit" ? 44 : 48;
  const back = page.getByRole("button", { name: "Back", exact: true });
  try {
    const { ownerPassword } = await setupAccounts(owner, peer, modelProvider);
    const brief = await invoke(owner, c.createChannel, { name: "brief" });
    const channel = await invoke(owner, c.createChannel, { name: "launch" });
    const channelId = channel.id;
    await invoke(peer, c.joinChannel, { channelId });
    await invoke(owner, c.createThread, {
      channelId: brief.id,
      body: "First and only update",
    });
    const post = async (
      body: string,
      day: 0 | 1 | 2,
      minute: number,
      parentThreadId?: string,
    ) => {
      const message = await invoke(peer, c.createThread, {
        channelId,
        body,
        parentThreadId,
      });
      // Only the isolated fixture database supplies historical publication dates.
      const dates = ["2024-12-31", "2025-01-01", "2025-09-24"];
      const at = new Date(`${dates[day]}T00:00:00Z`);
      at.setUTCMinutes(minute);
      await db`update work_system_internal.threads set published_at=${at}, created_at=${at} where id=${message.id}`;
      return message.id;
    };
    const root = await post("Release notes", 0, 3);
    const first = await post("Check the first screenshot.", 0, 4, root);
    const replies = [];
    for (let i = 0; i < 12; i++) {
      replies.push(
        await post(
          `Review change ${i + 1} in the release notes.`,
          i < 3 ? 0 : 1,
          i + 5,
          root,
        ),
      );
    }
    const middle = await post("The new year starts here.", 1, 0);
    const unread = await post("Check the draft before sending.", 1, 15);
    for (let i = 0; i < 10; i++)
      await post(`Campaign update ${i + 1}`, i < 3 ? 1 : 2, 20 + i);
    await invoke(owner, c.markRead, {
      channelId,
      threadId: unread,
      unread: true,
    });
    await login(page, workspaceURL, ownerPassword);
    if (browserName === "webkit") {
      // Use iPhone hit targets and the iOS tab inset in the web transport.
      await page.locator("html").evaluate((el) => {
        el.dataset.platform = "ios";
        el.dataset.apple = "";
      });
    }
    await page.getByText(brief.name, { exact: true }).tap();
    await expect(days).toHaveCount(1);
    await expect(days.first()).toHaveText(/\S/);
    await expect(rules).toBeInViewport();
    await expect(pane.locator(".m-byline .m-when time")).toHaveText(
      /\d+:\d\d [AP]M/,
    );
    await shot("short");
    await back.tap();
    await page.getByText(channel.name, { exact: true }).tap();
    await expect(days).toHaveCount(3);
    await expect(await pinned(1)).toContainText("January 1");
    const boundary = pane.locator(".m-new");
    await expect(boundary).toBeInViewport({ ratio: 1 });
    const pinnedBox = await days.nth(1).boundingBox();
    if (!pinnedBox) throw Error("Missing channel date");
    expect((await boundary.boundingBox())?.y).toBeGreaterThanOrEqual(
      pinnedBox.y + hit,
    );
    await expect(item(unread).locator(".m-when time")).toHaveText("9:15 AM");
    await shot("unread");
    await pane.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(rules.first()).toBeInViewport();
    await expect(days.first()).toContainText("December 31");
    await expect(item(root).locator(".m-byline .m-when time")).toHaveText(
      "9:03 AM",
    );
    await shot("first");
    await page.emulateMedia({ colorScheme: "dark" });
    await resize(320, 640);
    await align(item(root).locator(".m-row-actions"), 0);
    await expect(await pinned(0)).toContainText("December 31");
    // Wait past the former idle timeout while stopped directly on row actions.
    await page.waitForTimeout(750);
    await expect(await pinned(0)).toContainText("December 31");
    await expect(days).toHaveCount(3);
    expect(
      await days.first().evaluate((el) => {
        const box = el.getBoundingClientRect();
        return (
          document
            .elementFromPoint(box.left + 72, box.top + box.height / 2)
            ?.closest(".m-row-actions") === null
        );
      }),
    ).toBe(true);
    await shot("idle");
    await align(item(middle), -5);
    await expect(await pinned(1)).toContainText("January 1");
    const button = days.nth(1).getByRole("button");
    const box = await button.boundingBox();
    if (!box) throw Error("Missing pinned jump target");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    for (const direction of [-1, 1]) {
      expect(
        await button.evaluate(
          (el, [cx, cy]) => el.contains(document.elementFromPoint(cx, cy)),
          [x, y + direction * (hit / 2 - 1)] as const,
        ),
      ).toBe(true);
    }
    await page.touchscreen.tap(x, y + hit / 2 - 2);
    const dialog = page.getByRole("dialog", { name: "Jump to date" });
    const input = dialog.locator('input[type="date"]');
    await expect(input).toHaveValue("2025-01-01");
    await input.fill("2024-12-31");
    await dialog.getByRole("button", { name: "Jump to date" }).tap();
    await expect(rules.first()).toBeInViewport();
    await expect(item(root)).toBeInViewport();
    await shot("jump");
    await host.fontScale(2);
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    await align(item(middle), -5);
    await expect(await pinned(1)).toContainText("January 1");
    await shot("large");
    expect(
      await pane.locator(".m-day button, .m-when time").evaluateAll((list) =>
        list
          .filter(
            (el) =>
              el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1,
          )
          .map((el) => ({
            label: el.textContent,
            width: [el.clientWidth, el.scrollWidth],
            height: [el.clientHeight, el.scrollHeight],
          })),
      ),
    ).toEqual([]);
    await align(pane.locator(".m-day-start").nth(2), 300);
    const rule = await rules.nth(2).boundingBox();
    const longDay = days.nth(2).getByRole("button");
    await expect(longDay).toContainText("Wednesday, September 24");
    const pill = await longDay.boundingBox();
    if (!rule || !pill) throw Error("Missing full date at large text size");
    expect(pill.x).toBeGreaterThan(rule.x);
    expect(pill.x + pill.width).toBeLessThan(rule.x + rule.width);
    expect(pill.height).toBeLessThanOrEqual(
      (await days.nth(2).boundingBox())?.height ?? 0,
    );
    await shot("large-transition");
    await host.fontScale(1);
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    await pane.evaluate((el) => {
      el.scrollTop = 0;
    });
    await item(root).getByText("Release notes", { exact: true }).tap();
    await expect(item(first)).toBeAttached();
    await pane.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(days).toHaveCount(2);
    await expect(days.first()).toContainText("December 31");
    await expect(rules.first()).toBeInViewport();
    await expect(days.getByRole("button")).toHaveCount(0);
    await expect(item(first).locator(".m-byline .m-when time")).toHaveText(
      "9:04 AM",
    );
    await shot("first-reply");
    await resize(480, 710);
    await align(item(replies[4] ?? ""), 0);
    await expect(await pinned(1)).toContainText("January 1");
    const tabs = pane.getByRole("tablist");
    await shot("replies");
    await tabs.getByRole("tab", { name: /Files/ }).tap();
    await expect(days).toHaveCount(0);
    await tabs.getByRole("tab", { name: /Replies/ }).tap();
    await expect(await pinned(1)).toContainText("January 1");
    await align(item(first), 0);
    await expect(await pinned(0)).toContainText("December 31");
    await expect(days).toHaveCount(2);
    await shot("reverse");
    await page.locator("html").evaluate((el) => {
      el.dataset.keyboard = "";
    });
    await expect(await pinned(0)).toContainText("December 31");
    await shot("keyboard-tabs-away");
    await page.locator("html").evaluate((el) => {
      delete el.dataset.keyboard;
    });
    await expect(await pinned(0)).toContainText("December 31");
    // A real arrival on a third day must not move the reader to that day.
    await expect.poll(host.online).toBe(true);
    // The jump dock takes one hit target out of the pane. The reading
    // anchor follows its lower edge while the visible reply stays in place.
    const anchor = page.getByText("Review change 2 in the release notes.", {
      exact: true,
    });
    await expect(anchor).toBeInViewport({ ratio: 1 });
    const position = () =>
      anchor.evaluate((el) => {
        const port = el.closest(".m-scroll");
        if (!port) throw Error("Missing reading pane");
        return (
          port.getBoundingClientRect().bottom -
          el.getBoundingClientRect().bottom
        );
      });
    const previous = await position();
    const incoming = await invoke(peer, c.createThread, {
      parentThreadId: root,
      body: "The launch notes are approved.",
    });
    const jump = page.getByRole("button", { name: "New replies", exact: true });
    await expect(jump).toBeVisible();
    await expect(days).toHaveCount(3);
    await expect(item(incoming.id)).not.toBeInViewport();
    await expect(await pinned(0)).toContainText("December 31");
    await expect(anchor).toBeInViewport({ ratio: 1 });
    await expect.poll(position).toBeCloseTo(previous, 0);
    await shot("arrival");
    await jump.tap();
    await expect(item(incoming.id)).toBeInViewport();
    await expect(days.last()).toHaveText("Today");
    await expect(rules.last()).toBeInViewport();
    await expect(jump).toHaveCount(0);
    if (browserName === "webkit") {
      expect(
        await pane.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return !!document
            .elementFromPoint(box.left + box.width / 2, box.top + 4)
            ?.closest(".m-thread-tabs");
        }),
      ).toBe(true);
    }
    await shot("latest-reply");
    await expect
      .poll(
        async () =>
          (await invoke(owner, c.getThread, { threadId: root }))
            .firstUnreadReplyId ?? null,
      )
      .toBeNull();
    expect(host.errors).toEqual([]);
  } catch (error) {
    await shot("stopped").catch(() => {});
    throw error;
  } finally {
    host.close();
    await Promise.all([
      db.end(),
      owner.dispose(),
      peer.dispose(),
      device.dispose(),
    ]);
  }
});

test("extending the first day keeps the reading anchor across pages", async ({
  page,
  playwright,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const peer = await playwright.request.newContext({ baseURL: workspaceURL });
  const device = await playwright.request.newContext();
  const host = await browserHost(page, device, workspaceURL);
  try {
    const { ownerPassword } = await setupAccounts(owner, peer, modelProvider);
    const { id: channelId } = await invoke(owner, c.createChannel, {
      name: "history",
    });
    for (let index = 0; index < 39; index++)
      await invoke(owner, c.createThread, {
        channelId,
        body: `Revision ${index + 1}`,
      });
    await invoke(owner, c.markRead, { channelId });
    await login(page, workspaceURL, ownerPassword);
    await page.getByText("history", { exact: true }).tap();
    const pane = page.locator(".m-timeline > .m-scroll");
    const posts = pane.locator("[data-post]");
    await expect(posts).toHaveCount(36);
    await expect(posts.last()).toBeInViewport();
    const first = posts.first();
    const anchor = await first.getAttribute("data-post");
    if (!anchor) throw Error("Missing first loaded post");
    const expected = await first.evaluate((row) => {
      const port = row.closest(".m-scroll");
      if (!port) throw Error("Missing reading pane");
      const start = row.getBoundingClientRect().top + port.scrollTop;
      port.scrollTop = 0;
      return start;
    });
    await expect(posts).toHaveCount(39);
    const retained = pane.locator(`[data-post="${anchor}"]`);
    await expect
      .poll(() => retained.evaluate((row) => row.getBoundingClientRect().top))
      .toBeCloseTo(expected, 0);
    await expect(pane.locator(".m-day")).toHaveCount(1);
    await expect(pane.locator(".m-day button")).toBeInViewport();
    await page.screenshot({ path: info.outputPath("earlier.png") });
    expect(host.errors).toEqual([]);
  } finally {
    host.close();
    await Promise.all([device.dispose(), owner.dispose(), peer.dispose()]);
  }
});
