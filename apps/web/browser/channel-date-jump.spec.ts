import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import {
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

// The browser test talks to the isolated server's own PostgreSQL to give posts
// past dates, since posts are always created now.
const postgres = createRequire(
  new URL("../../../packages/db/package.json", import.meta.url),
)("postgres").default;

function daysAgo(today: Date, days: number, hour = 10) {
  return new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - days,
    hour,
  );
}

test("the date divider moves the channel to a chosen time (01 C-14)", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  test.setTimeout(180_000);
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    locale: "en-US",
    timezoneId: "Asia/Seoul",
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Releases",
    });
    const today = new Date();
    // Post 01 to Post 30 are 100 to 71 days old, Post 31 to Post 60 are 60 to
    // 31 days old, and Recent 1 to Recent 5 are from the last three days.
    // Nothing was posted 70 to 61 days ago.
    const dated: Array<{ body: string; at: Date }> = [];
    for (let i = 0; i < 60; i++)
      dated.push({
        body: `Post ${String(i + 1).padStart(2, "0")}`,
        at: daysAgo(today, i < 30 ? 100 - i : 90 - i),
      });
    for (let i = 0; i < 5; i++)
      dated.push({
        body: `Recent ${i + 1}`,
        at: daysAgo(today, 3 - Math.floor(i / 2), 9 + i),
      });
    const posted: Array<{ id: string; at: Date }> = [];
    for (const { body, at } of dated) {
      const post = await invoke(owner.request, c.createThread, {
        channelId: channel.id,
        body,
      });
      posted.push({ id: post.id, at });
    }
    const oldest = posted[0];
    if (!oldest) throw Error("The date jump history is empty");
    const pid = await readFile(
      join(workspaceDataDir, "postgres", "postmaster.pid"),
      "utf8",
    );
    const sql = postgres(
      `postgres://work_system:${await readFile(join(workspaceDataDir, "postgres.secret"), "utf8")}@127.0.0.1:${pid.split("\n")[3]}/postgres`,
      { max: 1, onnotice: () => {} },
    );
    try {
      for (const { id, at } of posted)
        await sql`update work_system_internal.threads set created_at = ${at}, published_at = ${at} where id = ${id}`;
    } finally {
      await sql.end();
    }

    const page = await owner.newPage();
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Home", exact: true })
      .locator('[data-slot="sidebar-channel-item"]')
      .filter({ hasText: channel.name })
      .click();
    const post = (body: string) => page.getByText(body, { exact: true });
    const days = page.locator(
      '[data-slot="thread-list"] [data-slot="conversation-day"]',
    );
    const newer = page.getByRole("button", {
      name: "Load newer messages",
      exact: true,
    });
    await expect(post("Recent 5")).toBeInViewport();
    await expect(post("Post 15")).toHaveCount(0);

    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      // Reload can restore the position at the top of the current page.
      await expect(post("Recent 5")).toHaveCount(1);
      const olderPath = `**/api/commands/${c.listThreads.name}`;
      const failOlder = gate();
      const releaseOlder = gate();
      let olderReads = 0;
      let loadedPageRefreshes = 0;
      await page.route(olderPath, async (route) => {
        const input = route.request().postDataJSON();
        if (input.channelId !== channel.id || typeof input.before !== "string")
          return route.fallback();
        // Once the older content is visible, a realtime refetch of all loaded
        // pages also uses this cursor. Count it separately from the user's read.
        if (await post("Post 15").isVisible()) {
          loadedPageRefreshes++;
          return route.fallback();
        }
        if (++olderReads === 1) {
          await failOlder.wait;
          await route.fulfill(failRead);
        } else {
          await releaseOlder.wait;
          await route.continue();
        }
      });
      try {
        const earlier = page.getByRole("button", {
          name: "Load earlier messages",
          exact: true,
        });
        const loading = page.getByRole("button", {
          name: "Loading earlier messages…",
          exact: true,
        });
        const failure = page
          .getByRole("alert")
          .filter({ hasText: "Couldn't load earlier messages." });
        await clickClock(earlier);
        const first = await expectVisibleAt(loading);
        await expect(loading).toBeDisabled();
        await expect(post("Recent 5")).toHaveCount(1);
        await expect(post("Post 15")).toHaveCount(0);
        failOlder.release();
        const failed = await expectVisibleAt(failure);
        await expect(post("Recent 5")).toHaveCount(1);
        expect(olderReads).toBe(1);
        await clickClock(failure.getByRole("button", { name: "Try again" }));
        const retryFirst = await expectVisibleAt(loading);

        // An independent reaction refreshes the current page while its older
        // page is held. Both readers still share the same before request.
        const refreshed = page.waitForResponse((response) => {
          if (!response.url().endsWith(`/api/commands/${c.listThreads.name}`))
            return false;
          const input = response.request().postDataJSON();
          return (
            input.channelId === channel.id && !input.before && response.ok()
          );
        });
        await invoke(owner.request, c.addReaction, {
          threadId: oldest.id,
          emoji: width === 1424 ? "👍" : width === 710 ? "🎉" : "👀",
        });
        await refreshed;
        await loading.scrollIntoViewIfNeeded();
        await expect(loading).toBeInViewport();
        await expect(loading).toBeDisabled();
        await expect(post("Recent 5")).toHaveCount(1);
        await expect(post("Post 15")).toHaveCount(0);
        await expect(page.getByText("Couldn't load threads.")).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath(`loading-earlier-messages-${width}.png`),
          animations: "disabled",
        });

        releaseOlder.release();
        const complete = await expectVisibleAt(post("Post 15"));
        await post("Post 15").scrollIntoViewIfNeeded();
        await expect(post("Post 15")).toBeInViewport();
        await expect(earlier).toHaveCount(0);
        // Loading the first page adds the missing days without duplicating
        // the former first divider. The five recent posts share three days.
        await expect(days).toHaveCount(63);
        await expect(
          days.locator('[data-slot="date-divider"] button'),
        ).toHaveCount(63);
        expect(olderReads).toBe(2);
        console.log(
          JSON.stringify({
            flow: "load-earlier",
            width,
            first,
            failed,
            retryFirst,
            complete,
            olderReads,
            loadedPageRefreshes,
          }),
        );
      } finally {
        failOlder.release();
        releaseOlder.release();
        await page.unroute(olderPath);
      }
    }
    await page.setViewportSize({ width: 1424, height: 900 });
    // The date-jump fixture starts with just the latest page cached. The
    // pagination checks above intentionally loaded the full history.
    await page.reload();
    await expect(post("Recent 5")).toHaveCount(1);
    await expect(post("Post 15")).toHaveCount(0);
    const shots = process.env.WORK_SYSTEM_DATE_JUMP_SHOTS;
    const capture = async (filename: string) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, filename),
        animations: "disabled",
      });
    };
    const openMenu = async () => {
      // Exercise the first in-flow divider even when a later date is pinned.
      const firstDay = days.first();
      await firstDay.evaluate((day) => day.scrollIntoView({ block: "center" }));
      const divider = firstDay.locator('[data-slot="date-divider"] button');
      await divider.click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(divider).toHaveAttribute("aria-haspopup", "menu");
      await expect(divider).toHaveAttribute("aria-expanded", "true");
    };
    const choose = async (name: string) => {
      await openMenu();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const chooseDate = async (target: Date) => {
      await choose("Jump to a specific date");
      const months =
        (today.getFullYear() - target.getFullYear()) * 12 +
        today.getMonth() -
        target.getMonth();
      for (let i = 0; i < months; i++)
        await page.getByRole("button", { name: /previous month/i }).click();
      await page
        .locator(`button[data-day="${target.toLocaleDateString("en-US")}"]`)
        .click();
    };

    // The five choices, under the divider at the three widths.
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await openMenu();
      for (const name of [
        "Most recent",
        "Last week",
        "Last month",
        "The very beginning",
        "Jump to a specific date",
      ])
        await expect(
          page.getByRole("menuitem", { name, exact: true }),
        ).toBeVisible();
      await capture(`date-jump-menu-${width}.png`);
      // The hidden menu and calendar anchors stay out of the tab order. Base
      // UI's own focus guards around an open popup are left as they are.
      const anchorTabIndexes = await days
        .locator(
          '[data-slot="date-divider"] span[aria-hidden="true"]:not([data-base-ui-focus-guard])',
        )
        .evaluateAll((spans) => spans.map((s) => s.getAttribute("tabindex")));
      expect(anchorTabIndexes.length).toBeGreaterThan(0);
      expect(new Set(anchorTabIndexes)).toEqual(new Set(["-1"]));
      await page
        .getByRole("menuitem", { name: "Jump to a specific date" })
        .click();
      await expect(page.getByRole("grid")).toBeVisible();
      // Closing the menu leaves focus in the calendar.
      await page.waitForTimeout(300);
      expect(
        await page.evaluate(
          () => document.activeElement?.closest('[role="dialog"]') !== null,
        ),
      ).toBe(true);
      await capture(`date-jump-calendar-${width}.png`);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("grid")).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    // The very beginning puts the first post at the top and leaves newer posts
    // to load as the bottom scrolls into view.
    await choose("The very beginning");
    await expect(post("Post 01")).toBeInViewport();
    await expect(newer).toBeVisible();
    await expect(post("Recent 5")).toHaveCount(0);
    await capture("date-jump-very-beginning-1424.png");
    const failNewer = gate();
    const releaseNewer = gate();
    const listPath = `**/api/commands/${c.listThreads.name}`;
    let newerReads = 0;
    await page.route(listPath, async (route) => {
      const input = route.request().postDataJSON();
      if (input.channelId !== channel.id || typeof input.after !== "string")
        return route.fallback();
      if (++newerReads === 1) {
        await failNewer.wait;
        await route.fulfill(failRead);
      } else {
        await releaseNewer.wait;
        await route.continue();
      }
    });
    try {
      const loading = page.getByRole("button", {
        name: "Loading newer messages…",
        exact: true,
      });
      await newer.scrollIntoViewIfNeeded();
      await expect(loading).toBeVisible();
      await expect(loading).toBeDisabled();
      await expect(post("Recent 5")).toHaveCount(0);
      failNewer.release();
      const failure = page
        .getByRole("alert")
        .filter({ hasText: "Couldn't load newer messages." });
      const retry = failure.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      await expect(post("Post 01")).toHaveCount(1);
      await expect(post("Recent 5")).toHaveCount(0);
      expect(newerReads).toBe(1);
      await clickClock(retry);
      const retryFirst = await expectVisibleAt(loading);
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(loading).toBeVisible();
        await expect(loading).toBeDisabled();
        await expect(post("Post 01")).toHaveCount(1);
        await expect(post("Recent 5")).toHaveCount(0);
        await expect(page.getByText("Couldn't load threads.")).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath(`date-jump-loading-newer-${width}.png`),
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1424, height: 900 });
      await expect(loading).toBeVisible();
      releaseNewer.release();
      const complete = await expectVisibleAt(post("Recent 5"));
      await expect(newer).toHaveCount(0);
      expect(newerReads).toBe(2);
      console.log(
        JSON.stringify({
          flow: "load-newer",
          retryFirst,
          complete,
          newerReads,
        }),
      );
    } finally {
      failNewer.release();
      releaseNewer.release();
      await page.unroute(listPath);
    }

    // A date without posts goes to the next post, with older posts above it.
    await chooseDate(daysAgo(today, 65));
    await expect(post("Post 31")).toBeInViewport();
    await expect(post("Post 30")).toHaveCount(1);
    await expect(post("Post 30")).not.toBeInViewport();
    await capture("date-jump-empty-date-1424.png");

    // Last week starts at the first post of the last seven days.
    await choose("Last week");
    await expect(post("Recent 1")).toBeInViewport();

    await choose("Most recent");
    await expect(post("Recent 5")).toBeInViewport();
    await expect(newer).toHaveCount(0);

    // Nothing after the chosen day goes to the bottom.
    await chooseDate(today);
    await expect(post("Recent 5")).toBeInViewport();
    await expect(newer).toHaveCount(0);

    // Sending from an older window returns to the most recent posts.
    await chooseDate(daysAgo(today, 95));
    await expect(post("Post 06")).toBeInViewport();
    await expect(newer).toBeVisible();
    const composer = page.locator(
      '[data-slot="composer"] [contenteditable="true"]',
    );
    await composer.click();
    await page.keyboard.type("Sent from the beginning");
    await page.keyboard.press("Enter");
    await expect(post("Sent from the beginning")).toBeInViewport();
    await expect(newer).toHaveCount(0);
    await expect(post("Post 06")).toHaveCount(0);
  } finally {
    await peer.close();
    await owner.close();
  }
});
