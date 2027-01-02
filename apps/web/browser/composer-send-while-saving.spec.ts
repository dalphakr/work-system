import { writeFile } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { previewDarkTokens } from "./dark-preview";
import { fixtureDatabase } from "./rdb-fixture";

const rowSelector = '[data-slot="thread-row"]';
const bodySelector = '[data-slot="thread-body"]';
const avatarSelector = '[data-slot="avatar"]';
const dateSelector =
  '[data-slot="conversation-day"] [data-slot="date-divider"] button';

function releaseGate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function layout(row: Locator) {
  return row.evaluate(
    (article, { avatar, body }) => {
      function box(node: Element | null) {
        if (!node) throw Error("Missing post layout element");
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      }
      return {
        row: box(article),
        avatar: box(article.querySelector(avatar)),
        body: box(article.querySelector(body)),
      };
    },
    { avatar: avatarSelector, body: bodySelector },
  );
}

type Layout = Awaited<ReturnType<typeof layout>>;
function expectStableLayout(before: Layout, after: Layout) {
  for (const part of ["row", "avatar", "body"] as const)
    for (const coordinate of ["x", "y", "width", "height"] as const)
      expect(
        Math.abs(before[part][coordinate] - after[part][coordinate]),
        `${part} ${coordinate}`,
      ).toBeLessThanOrEqual(2);
}

async function expectSending(row: Locator) {
  await expect(row).toHaveAttribute("data-sending", "true");
  await expect(row.getByRole("status")).toHaveText("Sending…");
  await expect(row.getByRole("status")).toHaveCSS("opacity", "1");
  await expect(row.locator(bodySelector)).toHaveCSS("opacity", "0.8");
  await expect(row.locator(avatarSelector)).toHaveCSS("opacity", "0.8");
  await expect(
    row.getByRole("button", { name: "Add reaction" }),
  ).toBeDisabled();
  await expect(
    row.getByRole("button", { name: "Reply", exact: true }),
  ).toBeDisabled();
  await expect(
    row.getByRole("button", { name: "Share, 0 shares" }),
  ).toBeDisabled();
  await expect(
    row.getByRole("link", { name: "Open thread details" }),
  ).toHaveCount(0);
}

for (const dark of [false, true]) {
  const theme = dark ? "dark tokens" : "light";
  test(`queued channel posts keep their layout and save in order (${theme})`, async ({
    browser,
    workspaceURL,
    workspaceDataDir,
    modelProvider,
  }, info) => {
    const a = await browser.newContext({
      baseURL: workspaceURL,
      viewport: { width: 1424, height: 900 },
    });
    const b = await browser.newContext({ baseURL: workspaceURL });
    const db = await fixtureDatabase(workspaceDataDir);
    const firstGate = releaseGate();
    const secondGate = releaseGate();
    const firstHandled = releaseGate();
    let firstStarted = false;
    try {
      await setupAccounts(a.request, b.request, modelProvider);
      const channel = await invoke(a.request, c.createChannel, {
        name: "Send order",
      });
      const page = await a.newPage();
      const created: { body: string; id: string }[] = [];
      const requests: { url: string; body: string | null }[] = [];
      page.on("request", (request) =>
        requests.push({ url: request.url(), body: request.postData() }),
      );
      await page.route("**/api/commands/projects.github.teams", (route) =>
        route.fulfill({
          json: {
            teams: [{ organization: "acme", slug: "design", name: "Design" }],
            unavailable: [],
          },
        }),
      );
      await page.route("**/api/commands/thread.create", async (route) => {
        const input = route.request().postDataJSON();
        created.push({ body: input.body, id: input.id });
        if (input.body.includes("First while saving")) {
          firstStarted = true;
          try {
            await firstGate.wait;
            const response = await route.fetch();
            if (response.ok()) {
              // Simulate the recorded GitHub team while exercising the real
              // post and list commands without connecting a provider account.
              await db`insert into work_system_internal.thread_team_mentions (thread_id, organization, slug) values (${input.id}, 'acme', 'design')`;
            }
            await route.fulfill({ response });
          } finally {
            firstHandled.release();
          }
        } else {
          await secondGate.wait;
          await route.continue();
        }
      });
      await page.goto(`/#/channel/${channel.id}`);
      await previewDarkTokens(page, dark);
      const channelView = page.locator(
        `[data-conversation-channel="${channel.id}"]`,
      );
      const editor = channelView
        .locator('[data-slot="composer"] [contenteditable="true"]')
        .first();
      await editor.click();
      await page.keyboard.type("First while saving @ac");
      await page
        .getByRole("option", { name: "@acme/design Design", exact: true })
        .click();
      await expect(editor.locator("[data-team-mention]")).toHaveText(
        "@acme/design",
      );
      await page.keyboard.press("ControlOrMeta+b");
      await page.keyboard.type("bold");
      await page.keyboard.press("ControlOrMeta+b");
      await channelView.locator('input[type="file"]').setInputFiles({
        name: "pending-note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Held until the post is saved."),
      });
      await expect(
        editor.getByRole("button", { name: "Download pending-note.txt" }),
      ).toBeVisible();
      await channelView
        .getByRole("button", { name: "Send", exact: true })
        .click();
      await expect(editor).toHaveText("");
      await expect.poll(() => created.length).toBe(1);
      expect(created[0]?.body).toMatch(
        /@acme\/design(?:\s|&#x20;)+\*\*bold\*\*/u,
      );

      await editor.click();
      await page.keyboard.type("Second while saving");
      await page.keyboard.press("Enter");
      await expect(editor).toHaveText("");
      const rows = channelView.locator(rowSelector);
      const first = rows.filter({ hasText: "First while saving" });
      const second = rows.filter({ hasText: "Second while saving" });
      await expectSending(first);
      await expectSending(second);
      await expect(first.getByText("Owner", { exact: true })).toBeVisible();
      await expect(first.locator("strong")).toHaveText("bold");
      const team = first.getByRole("link", { name: "@acme/design" });
      await expect(team).toHaveAttribute("data-team-mention", "");
      await expect(team).toHaveAttribute(
        "href",
        "https://github.com/orgs/acme/teams/design",
      );
      await expect(
        first.getByRole("button", { name: "Download pending-note.txt" }),
      ).toBeDisabled();
      const day = channelView.locator(dateSelector);
      await expect(day).toHaveCount(1);
      await expect(day).toBeInViewport();
      const pendingDate = await day.allTextContents();
      expect(pendingDate).toEqual([expect.stringMatching(/\S/)]);
      const clock = /^\d{1,2}:\d{2} (AM|PM)$/;
      const times = rows
        .locator('[data-slot="thread-header"]')
        .getByText(clock)
        .filter({ visible: true });
      await expect(times).toHaveCount(2);
      await first.locator(bodySelector).click({ position: { x: 3, y: 10 } });
      await expect(channelView).toBeVisible();
      expect(
        requests.filter(
          ({ url, body }) =>
            !url.endsWith("/thread.create") &&
            body?.includes(created[0]?.id ?? "missing"),
        ),
      ).toEqual([]);
      const firstBefore = await layout(first);
      const secondBefore = await layout(second);
      await page.screenshot({ path: info.outputPath("two-sending.png") });
      expect(created).toHaveLength(1);

      firstGate.release();
      await expect
        .poll(() =>
          created.map(({ body }) =>
            body.includes("First while saving") ? "first" : body,
          ),
        )
        .toEqual(["first", "Second while saving"]);
      await expect(first.getByRole("status")).toHaveCount(0);
      await expect(first).toHaveCount(1);
      await expect(team).toHaveAttribute("data-team-mention", "");
      await expect(team).toHaveAttribute(
        "href",
        "https://github.com/orgs/acme/teams/design",
      );
      await expect(
        first.getByRole("button", { name: "Download pending-note.txt" }),
      ).toBeEnabled();
      await expectSending(second);
      await expect(day).toHaveText(pendingDate);
      expectStableLayout(firstBefore, await layout(first));
      expectStableLayout(secondBefore, await layout(second));

      secondGate.release();
      await expect(second.getByRole("status")).toHaveCount(0);
      await expect(channelView.locator("[data-thread-row-focus]")).toHaveCount(
        2,
      );
      await expect(day).toHaveText(pendingDate);
      await expect(times).toHaveCount(2);
      const firstAfter = await layout(first);
      const secondAfter = await layout(second);
      expectStableLayout(firstBefore, firstAfter);
      expectStableLayout(secondBefore, secondAfter);
      expect(firstAfter.row.y).toBeLessThan(secondAfter.row.y);
      await writeFile(
        info.outputPath("layout.json"),
        JSON.stringify(
          { firstBefore, firstAfter, secondBefore, secondAfter },
          null,
          2,
        ),
      );
      await page.screenshot({ path: info.outputPath("saved-in-order.png") });

      await first
        .getByRole("link", { name: "Open thread details" })
        .press("Enter");
      await expect(
        page.locator(`[data-conversation-thread="${created[0]?.id}"]`),
      ).toBeVisible();
    } finally {
      firstGate.release();
      secondGate.release();
      if (firstStarted) await firstHandled.wait;
      await Promise.all([db.end(), a.close(), b.close()]);
    }
  });

  test(`pending replies preserve their original body through failure and retry (${theme})`, async ({
    browser,
    workspaceURL,
    modelProvider,
  }, info) => {
    const a = await browser.newContext({
      baseURL: workspaceURL,
      viewport: { width: 1424, height: 900 },
    });
    const b = await browser.newContext({ baseURL: workspaceURL });
    const retry = releaseGate();
    const privateSend = releaseGate();
    try {
      await setupAccounts(a.request, b.request, modelProvider);
      const channel = await invoke(a.request, c.createChannel, {
        name: "Reply queue",
      });
      const parent = await invoke(a.request, c.createThread, {
        channelId: channel.id,
        body: "Reply here",
      });
      const page = await a.newPage();
      const replyIds: string[] = [];
      await page.route("**/api/commands/thread.create", async (route) => {
        const input = route.request().postDataJSON();
        if (input.body === "A private reply") {
          expect(input.visibility).toBe("private");
          await privateSend.wait;
          await route.continue();
          return;
        }
        if (input.body === "Retry a reply") {
          replyIds.push(input.id);
          if (replyIds.length > 1) {
            await retry.wait;
            await route.continue();
            return;
          }
        }
        await route.fulfill({
          status: 409,
          json: { error: { code: "conflict", message: "Temporary failure." } },
        });
      });
      await page.goto(`/#/thread/${parent.id}`);
      await previewDarkTokens(page, dark);
      const view = page.locator(`[data-conversation-thread="${parent.id}"]`);
      const editor = view
        .locator('[data-slot="composer"] [contenteditable="true"]')
        .first();
      await editor.click();
      await page.keyboard.type("Retry a reply");
      await page.keyboard.press("Enter");
      const row = view
        .locator(rowSelector)
        .filter({ hasText: "Retry a reply" });
      const fail = row.getByRole("alert");
      await expect(fail).toHaveText("Couldn't send. Temporary failure.");
      await expect(
        row.getByRole("button", { name: "Delete", exact: true }),
      ).toBeEnabled();
      await expect(row.locator(bodySelector)).toHaveText("Retry a reply");
      await page.screenshot({ path: info.outputPath("reply-failed.png") });
      await row.getByRole("button", { name: "Try again" }).click();
      await expectSending(row);
      await expect.poll(() => replyIds.length).toBe(2);
      expect(replyIds[0]).toBe(replyIds[1]);
      const before = await layout(row);
      await page.screenshot({ path: info.outputPath("reply-sending.png") });
      retry.release();
      await expect(row).toHaveCount(1);
      await expect(row.getByRole("status")).toHaveCount(0);
      await expect(
        row.getByRole("link", { name: "Open thread details" }),
      ).toBeVisible();
      await expect(view.getByText("Temporary failure.")).toHaveCount(0);
      const after = await layout(row);
      expectStableLayout(before, after);
      await writeFile(
        info.outputPath("reply-layout.json"),
        JSON.stringify({ before, after }, null, 2),
      );
      await page.screenshot({ path: info.outputPath("reply-saved.png") });

      await editor.click();
      await page.keyboard.type("Discard a reply");
      await page.keyboard.press("Enter");
      const discard = view
        .locator(rowSelector)
        .filter({ hasText: "Discard a reply" });
      await discard
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await expect(discard).toHaveCount(0);
      await editor.click();
      await page.keyboard.type("A private reply");
      await view
        .getByRole("checkbox", { name: "Private", exact: true })
        .check();
      await view.getByRole("button", { name: "Send", exact: true }).click();
      const privateRow = view
        .locator(rowSelector)
        .filter({ hasText: "A private reply" });
      await expectSending(privateRow);
      await expect(
        privateRow.locator('[data-slot="thread-status"]'),
      ).toHaveText("Private");
      const privateBefore = await layout(privateRow);
      await page.screenshot({
        path: info.outputPath("reply-private-sending.png"),
      });
      privateSend.release();
      await expect(privateRow.getByRole("status")).toHaveCount(0);
      await expect(
        privateRow.locator('[data-slot="thread-status"]'),
      ).toHaveText("Private");
      expectStableLayout(privateBefore, await layout(privateRow));

      const { threads } = await invoke(a.request, c.listReplies, {
        threadId: parent.id,
      });
      expect(threads.map((post) => post.body)).toEqual([
        "Retry a reply",
        "A private reply",
      ]);
    } finally {
      retry.release();
      privateSend.release();
      await Promise.all([a.close(), b.close()]);
    }
  });
}

test("a queued post refreshes server history after acceptance", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const gate = releaseGate();
  const readback = releaseGate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Pending history",
    });
    const page = await owner.newPage();
    // Manual server events would also legitimately refresh the timeline.
    await page.routeWebSocket(/\/(ws|api\/events)\?/, () => {});
    let writes = 0;
    await page.route("**/api/commands/thread.create", async (route) => {
      writes++;
      await gate.wait;
      await route.continue();
    });
    await page.goto(`/#/channel/${channel.id}`);
    const view = page.locator(`[data-conversation-channel="${channel.id}"]`);
    const editor = view
      .locator('[data-slot="composer"] [contenteditable="true"]')
      .first();
    await editor.fill("Waiting for the server");
    await page.waitForLoadState("networkidle");
    // Hold the first readback across the second send. Both writes should
    // commit in order while the first local row remains on screen.
    await page.route("**/api/commands/thread.listInChannel", async (route) => {
      await readback.wait;
      await route.continue();
    });
    let historyReads = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/commands/thread.listInChannel"))
        historyReads++;
    });
    await view.getByRole("button", { name: "Send", exact: true }).click();
    const row = view
      .locator(rowSelector)
      .filter({ hasText: "Waiting for the server" });
    await expect(row).toHaveAttribute("data-sending", "true");
    await expect.poll(() => writes).toBe(1);
    expect(historyReads).toBe(0);
    const saved = () =>
      page.waitForResponse((r) => r.url().endsWith("/thread.create") && r.ok());
    const firstSave = saved();
    gate.release();
    await firstSave;
    await expect.poll(() => historyReads).toBeGreaterThan(0);
    await editor.fill("Next after acceptance");
    const secondSave = saved();
    await view.getByRole("button", { name: "Send", exact: true }).click();
    await secondSave;
    expect(writes).toBe(2);
    await expect(row).toBeVisible();
    readback.release();
    await expect(
      view.locator(rowSelector).filter({ hasText: "Next after acceptance" }),
    ).not.toHaveAttribute("data-sending", "true");
    await expect(row).not.toHaveAttribute("data-sending", "true");
    await expect(row).toHaveCount(1);
    await expect.poll(() => historyReads).toBeGreaterThan(0);
    expect(writes).toBe(2);
  } finally {
    readback.release();
    gate.release();
    await owner.close();
    await member.close();
  }
});
