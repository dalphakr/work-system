import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

// 01 L-03: rows that arrive while an earlier part of the channel feed is in
// view keep it in place and raise New threads. At the end the feed follows.
test("new threads below an earlier part of the feed raise New threads", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "arrivals",
    });
    for (let index = 1; index <= 24; index++)
      await invoke(a.request, c.createThread, {
        body: `Earlier thread ${index}`,
        channelId: channel.id,
      });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    const page = await b.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const feed = page.locator('[data-slot="thread-list"]');
    const newThreads = page.getByRole("button", { name: "New threads" });
    await expect(page.getByText("Earlier thread 24")).toBeInViewport();

    await feed.evaluate((list) => {
      list.scrollTop = -list.scrollHeight;
    });
    const anchor = page.getByText("Earlier thread 3", { exact: true });
    await expect(anchor).toBeInViewport();
    const before = await top(page, "Earlier thread 3");
    await invoke(a.request, c.createThread, {
      body: "Arrived while reading",
      channelId: channel.id,
    });
    await expect(newThreads).toBeVisible();
    expect(
      Math.abs((await top(page, "Earlier thread 3")) - before),
    ).toBeLessThan(2);
    await expect(page.getByText("Arrived while reading")).not.toBeInViewport();
    await page.screenshot({ path: info.outputPath("new-threads-1728.png") });
    await page.setViewportSize({ width: 784, height: 900 });
    await expect(newThreads).toBeVisible();
    await page.screenshot({ path: info.outputPath("new-threads-784.png") });
    await page.setViewportSize({ width: 1728, height: 1084 });

    // Focusing after the button appears must not move the feed or hide the button.
    const editor = page.locator(
      '[data-slot="composer"] [contenteditable="true"]',
    );
    const reading = await top(page, "Earlier thread 3");
    await editor.click();
    await expectAboveControls(
      newThreads,
      page.locator('[data-slot="composer-context-area"]'),
    );
    expect(
      Math.abs((await top(page, "Earlier thread 3")) - reading),
    ).toBeLessThan(2);
    await newThreads.click();
    await expect(page.getByText("Arrived while reading")).toBeInViewport();
    await expect(newThreads).toBeHidden();

    await invoke(a.request, c.createThread, {
      body: "Arrived at the end",
      channelId: channel.id,
    });
    await expect(page.getByText("Arrived at the end")).toBeInViewport();
    await expect(newThreads).toBeHidden();

    await feed.evaluate((list) => {
      list.scrollTop = -list.scrollHeight;
    });
    await expect(anchor).toBeInViewport();
    await editor.click();
    await editor.pressSequentially("My own thread");
    await editor.press("Enter");
    await expect(page.getByText("My own thread")).toBeInViewport();
    await expect(newThreads).toBeHidden();
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

function top(page: Page, text: string) {
  return page
    .getByText(text, { exact: true })
    .evaluate((el) => el.getBoundingClientRect().top);
}

// 01 C-01 in a thread's replies: the reply the viewer sends scrolls into view
// above the composer. Another member's reply leaves an earlier part in place.
test("the viewer's own reply scrolls into view in the thread", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "long-replies",
    });
    const root = await invoke(a.request, c.createThread, {
      body: "Root of a long thread",
      channelId: channel.id,
    });
    for (let index = 1; index <= 32; index++)
      await invoke(a.request, c.createThread, {
        body: `Earlier reply ${index}`,
        channelId: channel.id,
        parentThreadId: root.id,
      });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    const page = await b.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`/#/thread/${root.id}`);
    const body = page.locator('[data-slot="thread-screen-body"]');
    await expect(page.getByText("Earlier reply 32")).toBeVisible();
    const editor = page.locator(
      '[data-slot="composer"] [contenteditable="true"]',
    );

    for (const width of [1424, 784]) {
      await page.setViewportSize({ width, height: 900 });
      await body.evaluate((scrollport) => {
        scrollport.scrollTop = 0;
      });
      await invoke(a.request, c.createThread, {
        body: `Another reply at ${width}`,
        channelId: channel.id,
        parentThreadId: root.id,
      });
      const another = body.getByText(`Another reply at ${width}`);
      await expect(another).toBeAttached();
      await expect(another).not.toBeInViewport();
      // P-278: another member's reply keeps the earlier part in place and
      // raises New replies.
      await expect(
        page.getByRole("button", { name: "New replies" }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`new-replies-${width}.png`),
      });

      await editor.click();
      await editor.pressSequentially(`My own reply at ${width}`);
      await editor.press("Enter");
      await expect(editor).toHaveText("");
      // The saved row replaces the sending one and scrolls to the end again,
      // so the next width scrolls up only after it is in place.
      await expect(
        body
          .locator("[data-visible-reply]")
          .filter({ hasText: `My own reply at ${width}` }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("button", { name: "New replies" }),
      ).toBeHidden();
      await page.screenshot({
        path: info.outputPath(`own-reply-${width}.png`),
      });
    }
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

// 01 L-03 (P-278) in a split stacked under the channel: the reply the viewer
// sends scrolls into view in the short detail pane. Another member's reply
// follows while the end is in view and raises New replies above it.
test("a reply sent in the stacked split scrolls into view", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "split-replies",
    });
    const root = await invoke(a.request, c.createThread, {
      body: Array.from(
        { length: 12 },
        (_, index) => `Root paragraph ${index + 1}`,
      ).join("\n\n"),
      channelId: channel.id,
    });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    const page = await b.newPage();
    await page.setViewportSize({ width: 784, height: 900 });
    await page.goto(`/#/channel/${channel.id}`);
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const detail = page.locator(`[data-conversation-thread="${root.id}"]`);
    const editor = detail.locator(
      '[data-slot="composer"] [contenteditable="true"]',
    );
    await expect(editor).toBeVisible();
    await editor.click();
    await editor.pressSequentially("My first reply in the split");
    await editor.press("Enter");
    await expect(editor).toHaveText("");
    // Another member replies after the saved row is in place, so the replies
    // keep this order.
    await expect(
      detail
        .locator("[data-visible-reply]")
        .filter({ hasText: "My first reply in the split" }),
    ).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("split-reply-784.png") });

    await invoke(a.request, c.createThread, {
      body: "Another reply at the end",
      channelId: channel.id,
      parentThreadId: root.id,
    });
    const another = detail.getByText("Another reply at the end");
    await expect(another).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("split-another-784.png") });
    await editor.click();
    await editor.pressSequentially("Unsent draft");
    await expectArrivals(page, detail, "split", info, (body) =>
      invoke(a.request, c.createThread, {
        body,
        channelId: channel.id,
        parentThreadId: root.id,
      }),
    );
    await expect(editor).toHaveText("Unsent draft");
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

async function expectAboveControls(button: Locator, controls: Locator) {
  await expect(controls).toBeVisible();
  // Check immediately: even a temporary overlap can steal a quick click.
  const [box, bar] = await Promise.all([
    button.boundingBox(),
    controls.boundingBox(),
  ]);
  if (!box || !bar)
    throw Error("Expected the jump button and writing controls");
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
}

// P-278 in the other places a thread's replies show: a DM thread, a floating
// tab and a Drawer.
test("another member's reply follows the end or raises New replies in DM, floating and Drawer threads", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const reader = await invoke(b.request, account.getSession, {});
    const room = await invoke(a.request, c.openDirect, {
      memberId: reader.member.id,
    });
    const root = await invoke(a.request, c.createThread, {
      body: "Root of a DM thread",
      channelId: room.id,
    });
    const post = (body: string) =>
      invoke(a.request, c.createThread, {
        body,
        channelId: room.id,
        parentThreadId: root.id,
      });
    for (let index = 1; index <= 24; index++)
      await post(`Earlier DM reply ${index}`);
    const page = await b.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`/#/thread/${root.id}`);
    await expect(page.getByText("Earlier DM reply 24")).toBeVisible();
    await expectArrivals(page, page.locator("body"), "dm", info, post);

    await page
      .getByRole("toolbar", { name: "Floating tabs" })
      .getByRole("button", { name: "New floating tab" })
      .click();
    await page.evaluate((h) => location.assign(h), `#/thread/${root.id}`);
    const dialog = page.locator('[data-slot="floating-tab-dialog"]:visible');
    await expect(dialog).toHaveCount(1);
    await expect(dialog.getByText("Earlier DM reply 24")).toBeAttached();
    await expectArrivals(page, dialog, "floating", info, post);

    await dialog.getByRole("button", { name: "Minimize" }).click();
    await expect(dialog).toHaveCount(0);
    const tab = page
      .getByRole("toolbar", { name: "Floating tabs" })
      .locator(".ws-tab")
      .last()
      .getByRole("button")
      .first();
    await dragTo(page, tab, page.locator(".ws-pane:visible").first(), 0.995);
    const drawer = page.locator('[data-slot="drawer-tab"]:visible');
    await expect(drawer).toHaveCount(1);
    await page.waitForTimeout(400);
    await expectArrivals(page, drawer, "drawer", info, post);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

// P-278 in a Table's comments: a thread opened there follows the same rule as
// any other thread detail.
test("another member's reply raises New replies in a Table comment thread", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const { workspace } = await invoke(a.request, account.getSession, {});
    await sql`create schema sales`;
    await sql`create table sales.orders (id integer primary key, label text)`;
    await invoke(a.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await invoke(b.request, rdbCommands.join, { rdbId: workspace.id });
    const { channelId } = await invoke(a.request, dataChannelCommands.ensure, {
      rdb: workspace.id,
      schema: "sales",
      table: "orders",
    });
    const root = await invoke(a.request, c.createThread, {
      body: "Root of a Table comment",
      channelId,
    });
    const post = (body: string) =>
      invoke(a.request, c.createThread, {
        body,
        channelId,
        parentThreadId: root.id,
      });
    for (let index = 1; index <= 24; index++)
      await post(`Earlier Table reply ${index}`);
    const page = await b.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto("/data/workspace/schemas/sales/tables/orders/comments");
    const comments = page.locator("main");
    await comments.getByRole("button", { name: "24 replies" }).click();
    await expect(comments.getByText("Earlier Table reply 24")).toBeAttached();
    await expectArrivals(page, comments, "table-comments", info, post);
  } finally {
    await sql.end();
    await Promise.all([a.close(), b.close()]);
  }
});

// Scrolls the thread inside scope to its end and then to its top, posts
// another member's reply each time, and checks that the reply follows the end
// or keeps the top in place and raises New replies.
async function expectArrivals(
  page: Page,
  scope: Locator,
  label: string,
  info: TestInfo,
  post: (body: string) => Promise<unknown>,
) {
  const body = scope.locator('[data-slot="thread-screen-body"]:visible').last();
  const newReplies = scope.getByRole("button", { name: "New replies" });
  await body.evaluate((scrollport) => {
    scrollport.scrollTop = scrollport.scrollHeight;
  });
  await page.waitForTimeout(200);
  await post(`Arrived at the end in ${label}`);
  await expect(
    body.getByText(`Arrived at the end in ${label}`),
  ).toBeInViewport();
  await expect(newReplies).toBeHidden();

  await body.evaluate((scrollport) => {
    scrollport.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  await post(`Arrived while reading in ${label}`);
  await expect(newReplies).toBeVisible();
  expect(await body.evaluate((scrollport) => scrollport.scrollTop)).toBe(0);
  await expect(
    body.getByText(`Arrived while reading in ${label}`),
  ).not.toBeInViewport();
  if (label === "split")
    await expectAboveControls(
      newReplies,
      scope.locator('[data-slot="composer-context-area"]'),
    );
  await page.screenshot({ path: info.outputPath(`new-replies-${label}.png`) });
  await newReplies.click();
  await expect(
    body.getByText(`Arrived while reading in ${label}`),
  ).toBeInViewport();
  await expect(newReplies).toBeHidden();
}

async function dragTo(page: Page, from: Locator, to: Locator, x: number) {
  const start = await from.boundingBox();
  const box = await to.boundingBox();
  if (!start || !box) throw Error("Expected a visible tab and drop target");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * x, box.y + box.height / 2, {
    steps: 18,
  });
  await page.mouse.up();
}

// 01 C-01 applies L-03 to every conversation type. A DM feed behaves like a
// channel feed: an arrival below the part in view raises New threads.
test("a DM raises New threads for arrivals below the part in view", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const reader = await invoke(b.request, account.getSession, {});
    const room = await invoke(a.request, c.openDirect, {
      memberId: reader.member.id,
    });
    for (let index = 1; index <= 24; index++)
      await invoke(a.request, c.createThread, {
        body: `Earlier message ${index}`,
        channelId: room.id,
      });
    const page = await b.newPage();
    await page.goto(`/#/channel/${room.id}`);
    const feed = page.locator('[data-slot="thread-list"]');
    const newThreads = page.getByRole("button", { name: "New threads" });
    // 01 R-04: the DM opens at its first unread post under the New line.
    await expect(page.getByText("New", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Earlier message 1", { exact: true }),
    ).toBeInViewport();

    await feed.evaluate((list) => {
      list.scrollTop = -list.scrollHeight;
    });
    await expect(
      page.getByText("Earlier message 3", { exact: true }),
    ).toBeInViewport();
    const before = await top(page, "Earlier message 3");
    await invoke(a.request, c.createThread, {
      body: "Arrived in the DM",
      channelId: room.id,
    });
    await expect(newThreads).toBeVisible();
    expect(
      Math.abs((await top(page, "Earlier message 3")) - before),
    ).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath("dm-new-threads-1728.png") });

    await newThreads.click();
    await expect(page.getByText("Arrived in the DM")).toBeInViewport();
    await expect(newThreads).toBeHidden();
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
