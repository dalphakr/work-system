import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { previewDarkTokens } from "./dark-preview";
import { fixtureDatabase } from "./rdb-fixture";

const tuesday = "Tuesday, November 10th";
const wednesday = "Wednesday, November 11th";
const postsPerDay = 12;

const ruleSelector = '[data-slot="date-divider"] [data-slot="separator"]';

type DayState = "ruled" | "pinned" | "outside";
async function expectDay(list: Locator, label: string, state: DayState) {
  const pill = list.getByText(label, { exact: true });
  const day = list
    .locator('[data-slot="conversation-day"]')
    .filter({ hasText: label });
  const rule = day.locator(ruleSelector);
  await expect(pill).toHaveCount(1);
  if (state === "outside") {
    await expect(pill).not.toBeInViewport();
    await expect(rule).not.toBeInViewport();
    return;
  }
  await expect(pill).toBeInViewport({ ratio: 0.99 });
  const port = await list.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      x: rect.x + el.clientLeft,
      y: rect.y + el.clientTop,
      width: el.clientWidth,
    };
  });
  const box = await pill.boundingBox();
  if (!box) throw Error("Missing date label");
  expect(
    Math.abs(box.x + box.width / 2 - port.x - port.width / 2),
  ).toBeLessThan(3);
  if (state === "pinned") {
    await expect(rule).not.toBeInViewport();
    expect(box.y - port.y).toBeGreaterThanOrEqual(-1);
    expect(box.y - port.y).toBeLessThan(24);
  } else {
    await expect(rule).toBeInViewport();
    const line = await rule.boundingBox();
    if (!line) throw Error("Missing date rule");
    const contentWidth = await day.evaluate((node) => {
      const style = getComputedStyle(node);
      return (
        node.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight)
      );
    });
    expect(Math.abs(line.width - contentWidth)).toBeLessThan(1);
    expect(line.width).toBeGreaterThan(port.width * 0.8);
    expect(
      Math.abs(line.y + line.height / 2 - box.y - box.height / 2),
    ).toBeLessThan(2);
  }
}

test("channel and Sent show one ruled date per local day and keep the top thread's date pinned", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  test.setTimeout(150_000);
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    locale: "en-US",
    timezoneId: "Asia/Seoul",
    viewport: { width: 1424, height: 850 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Night shift",
    });
    // These instants share a UTC date but straddle midnight in Seoul.
    const instants: Date[] = [];
    const addPair = async (index: number) => {
      for (const hour of [14, 15]) {
        const at = new Date(Date.UTC(2026, 10, 10, hour, 5 + index));
        const post = await invoke(owner.request, c.createThread, {
          channelId: channel.id,
          body: `${hour === 14 ? "Evening" : "Overnight"} check ${index + 1}`,
        });
        await db`update work_system_internal.threads
          set created_at = ${at}, published_at = ${at} where id = ${post.id}`;
        instants.push(at);
      }
    };

    await addPair(0);
    for (const history of ["short", "scrolling"]) {
      if (history === "scrolling")
        for (let i = 1; i < postsPerDay; i++) await addPair(i);
      const page = await owner.newPage();
      for (const view of ["channel", "sent"]) {
        const sent = view === "sent";
        const first = sent ? wednesday : tuesday;
        const next = sent ? tuesday : wednesday;
        await page.goto(sent ? "/#/sent" : `/#/channel/${channel.id}`);
        const list = page.locator(
          sent ? '[data-slot="feed-list"]' : '[data-slot="thread-list"]',
        );
        const days = list.locator('[data-slot="conversation-day"]');
        const rows = list.locator(
          sent ? '[data-slot="feed-row"]' : '[data-slot="thread-row"]',
        );
        const times = rows
          .locator('[data-slot="thread-header"]')
          .getByText(/^\d{1,2}:\d{2} (AM|PM)$/)
          .filter({ visible: true });
        await expect(rows).toHaveCount(instants.length);
        await expect(days).toHaveText([first, next]);
        await expect(days.locator(ruleSelector)).toHaveCount(2);
        await expect(days.getByRole("button")).toHaveCount(sent ? 0 : 2);
        const clocks = instants
          .toSorted((a, b) => a.getTime() - b.getTime())
          .map((at) =>
            at.toLocaleTimeString("en-US", {
              timeZone: "Asia/Seoul",
              hour: "numeric",
              minute: "2-digit",
            }),
          );
        await expect(times).toHaveText(sent ? clocks.reverse() : clocks);
        if (history === "short") {
          for (const [index, title] of [
            "November 10, 2026 at 11:05 PM",
            "November 11, 2026 at 12:05 AM",
          ].entries()) {
            const time = times.nth(sent ? 1 - index : index);
            await time.hover();
            const tooltip = page.getByRole("tooltip");
            await expect(tooltip).toBeVisible();
            await expect(tooltip).toHaveText(title);
            await expect(time).toHaveAccessibleDescription(title);
            await page.mouse.move(0, 0);
            await expect(tooltip).toHaveCount(0);
          }
        }
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 850 });
          const capture = async (
            state: string,
            firstState: DayState,
            nextState: DayState,
          ) => {
            for (const dark of [false, true]) {
              await previewDarkTokens(page, dark);
              await expectDay(list, first, firstState);
              await expectDay(list, next, nextState);
              await page.screenshot({
                path: info.outputPath(
                  `${view}-${state}-${width}-${dark ? "dark" : "light"}.png`,
                ),
                animations: "disabled",
              });
            }
            await previewDarkTokens(page, false);
          };
          if (history === "short") {
            await capture("short", "ruled", "ruled");
            continue;
          }
          // Keep the next day's divider in view below the top two posts.
          const moveTo = async (index: number) => {
            await rows
              .nth(index)
              .evaluate((row) => row.scrollIntoView({ block: "start" }));
            await list.evaluate((port) => port.scrollBy(0, 8));
            await expect(rows.nth(index - 1)).not.toBeInViewport();
            await expect(rows.nth(index)).toBeInViewport();
          };
          await moveTo(postsPerDay - 2);
          await capture("boundary", "pinned", "ruled");
          await moveTo(postsPerDay + 2);
          if (width === 1424) {
            // Let any transient scroll indicator expire before checking at rest.
            await expectDay(list, next, "pinned");
            await page.waitForTimeout(2000);
          }
          await capture("pinned", "outside", "pinned");
          if (!sent && width === 480) {
            // Open navigation from the pinned day without scrolling back to its rule.
            await days.getByRole("button", { name: next, exact: true }).click();
            await page
              .getByRole("menuitem", { name: "The very beginning" })
              .click();
            await expect(
              list.getByText("Evening check 1", { exact: true }),
            ).toBeInViewport();
            await expectDay(list, first, "ruled");
            await days
              .getByRole("button", { name: first, exact: true })
              .click();
            await page.getByRole("menuitem", { name: "Most recent" }).click();
            await expect(
              list.getByText(`Overnight check ${postsPerDay}`, { exact: true }),
            ).toBeInViewport();
            await expectDay(list, next, "pinned");
          }
          await days
            .first()
            .evaluate((day) => day.scrollIntoView({ block: "start" }));
          await expectDay(list, first, "ruled");
          await expectDay(list, next, "outside");
        }
      }
      await page.close();
    }
  } finally {
    await Promise.all([db.end(), owner.close(), peer.close()]);
  }
});
