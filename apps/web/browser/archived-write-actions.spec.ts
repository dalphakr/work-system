import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { managementCommands } from "@work-system/protocol/projects";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { test as projectTest } from "./home-project-fixture";

async function capture(page: Page, filename: string) {
  const shots = process.env.WORK_SYSTEM_CHANNEL_DIALOG_SHOTS;
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: join(shots, `${filename}-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1424, height: 900 });
}

projectTest(
  "Home offers only reading actions on a post of an archived project (01 C-10, D-37)",
  async ({ page, workspaceURL, project }) => {
    await page.setViewportSize({ width: 1424, height: 900 });
    const command = async (name: string, data: Record<string, unknown>) => {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/${name}`,
        { data },
      );
      expect(response.status(), name).toBe(200);
    };
    await command(c.createThread.name, {
      channelId: project.channelId,
      body: "Archived plan notes",
    });
    await command(managementCommands.archive.name, {
      projectId: project.id,
      archived: true,
    });

    await page.goto(`${workspaceURL}/#/sent`);
    const post = page.getByText("Archived plan notes").first();
    await expect(post).toBeVisible();

    // The row menu keeps sharing and account actions only (D-37).
    const row = page.locator("[data-thread-link]").first();
    // The menu decides once it has read the channel, so wait for that read.
    const channelRead = page.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${c.getChannel.name}`),
    );
    await row.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Copy text" }),
    ).toBeVisible();
    expect((await channelRead).status()).toBe(200);
    await page.waitForTimeout(500);
    for (const action of ["Reply", "Add reaction", "Edit", "Delete"])
      await expect(page.getByRole("menuitem", { name: action })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The row's reaction button opens the thread, as in the channel.
    await row.hover();
    await page.getByRole("button", { name: "Add reaction" }).first().click();
    await expect(page.getByText("This project is archived")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await capture(page, "30-archived-project-reaction");
  },
);

test("a DM opened by address keeps its name in History after a reload", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const peerIdentity = await invoke(peer.request, account.getSession, {});
    const room = await invoke(owner.request, c.openDirect, {
      memberId: peerIdentity.member.id,
    });
    const page = await owner.newPage();
    await page.goto("/");
    await page.goto("about:blank");
    await page.goto(`/#/channel/${room.id}`);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Invited Member");

    const history = page.getByRole("dialog", { name: "History" });
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await page.keyboard.press("Control+Alt+y");
      await expect(history).toBeVisible();
      await expect(
        history.getByRole("button", { name: "Invited Member", exact: true }),
      ).toBeVisible();
      await expect(
        history.getByRole("button", { name: "Channel", exact: true }),
      ).toHaveCount(0);
      if (reload) await capture(page, "31-history-dm-title");
      await page.keyboard.press("Escape");
    }
  } finally {
    await owner.close();
    await peer.close();
  }
});

test("a reader who hasn't joined the channel gets no reaction dialog", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const reader = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const author = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(reader.request, author.request, modelProvider);
    const room = await invoke(author.request, c.createChannel, {
      name: "garden-notes",
    });
    const post = await invoke(author.request, c.createThread, {
      channelId: room.id,
      body: "Garden plan for the reader",
    });
    const page = await reader.newPage();

    // The thread's own reaction button doesn't open the dialog: reacting
    // needs the channel joined (channel.get canPost).
    await page.goto(`/#/thread/${post.id}`);
    await expect(
      page.getByText("Garden plan for the reader").first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add reaction" }).first().click();
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await capture(page, "32-unjoined-thread-reaction");

    // A row's reaction button in the channel opens the thread instead.
    await page.goto(`/#/channel/${room.id}`);
    const row = page.locator("[data-thread-link]").first();
    await expect(row).toBeVisible();
    await row.hover();
    await page.getByRole("button", { name: "Add reaction" }).first().click();
    await expect(page.getByText("No replies yet")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await reader.close();
    await author.close();
  }
});
