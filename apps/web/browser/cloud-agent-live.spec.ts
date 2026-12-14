import { expect, type Page } from "@playwright/test";
import { cloudAgentCommands as agents } from "@work-system/protocol/cloud-agents";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

// P-249: renaming and disconnecting a cloud Agent reaches the conversation
// screens that are already open, for the member who did it and for another
// member, without reloading the app. A list read before the change isn't shown
// again while the new one loads.
test("cloud agent changes reach open conversation screens (P-249)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const issued = await invoke(owner.request, agents.create, {
      service: "chatgpt_dot",
      alias: "Dot",
    });
    const connect = async (code: string) => {
      const exchanged = await fetch(
        workspaceURL + "/api/commands/cloudAgent.connect",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        },
      );
      expect(exchanged.status).toBe(200);
      return (await exchanged.json()).credential as string;
    };
    const credential = await connect(issued.connection.code);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Launch",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    // A mention makes Dot join the channel, and Dot posts there.
    await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: `[@Dot](agent://${issued.agent.id}) please summarize`,
    });
    const posted = await fetch(workspaceURL + "/api/commands/thread.create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + credential,
      },
      body: JSON.stringify({
        channelId: channel.id,
        body: "Launch summary from Dot",
      }),
    });
    expect(posted.status).toBe(200);

    const open = async (page: Page) => {
      await page.goto(`/#/channel/${channel.id}`);
      await expect(page.getByText("Launch summary from Dot")).toBeVisible();
    };
    const membersDialog = (page: Page) =>
      page.locator('[data-slot="members-dialog"]');
    const openMembers = async (page: Page) => {
      await page.getByRole("button", { name: "2 members" }).click();
      await expect(membersDialog(page)).toBeVisible();
    };
    const mentionOption = (page: Page) =>
      page
        .getByRole("listbox", { name: "Mention someone" })
        .locator('[data-slot="mention-agent"]');
    const composer = (page: Page) =>
      page.locator('[contenteditable="true"]').filter({ visible: true }).last();
    const openMentions = async (page: Page) => {
      await composer(page).click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("@");
    };
    const author = (page: Page) =>
      page
        .locator("[data-slot=thread-row]")
        .filter({ hasText: "Launch summary from Dot" })
        .first();

    const A = await owner.newPage();
    const B = await peer.newPage();
    await open(A);
    await open(B);
    // A opens Members once so its list is cached, as in the report.
    await openMembers(A);
    await expect(membersDialog(A).getByText("Dot", { exact: true })).toBeVisible();
    await A.keyboard.press("Escape");
    // B keeps Members open while the Agent changes.
    await openMembers(B);
    await expect(membersDialog(B).getByText("Dot", { exact: true })).toBeVisible();

    // Rename.
    await invoke(owner.request, agents.update, {
      id: issued.agent.id,
      alias: "Dotty",
    });
    await expect
      .soft(membersDialog(B).getByText("Dotty", { exact: true }))
      .toBeVisible();
    await B.keyboard.press("Escape");
    await expect.soft(author(B)).toContainText("Dotty");
    await openMentions(A);
    await expect.soft(mentionOption(A)).toContainText("Dotty");
    await A.keyboard.press("Escape");
    await A.screenshot({ path: info.outputPath("01-renamed-owner.png") });

    // Disconnect. A's Agent list loads slowly, as over the AWS server, so
    // reopening Members shows what A has cached until the new list arrives.
    await A.route("**/api/commands/channel.listAgents", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.continue();
    });
    await openMembers(B);
    await invoke(owner.request, agents.disconnect, { id: issued.agent.id });
    await expect
      .soft(membersDialog(B).getByText("Agents", { exact: true }))
      .toBeHidden();
    await B.screenshot({ path: info.outputPath("02-disconnected-peer.png") });
    await B.keyboard.press("Escape");
    // Let the event reach A before it reopens the Dialog.
    await A.waitForTimeout(1000);
    await openMembers(A);
    await expect
      .soft(membersDialog(A).getByText("Agents", { exact: true }))
      .toBeHidden({ timeout: 1000 });
    await A.screenshot({ path: info.outputPath("03-disconnected-owner.png") });
    await A.keyboard.press("Escape");
    await A.unroute("**/api/commands/channel.listAgents");
    await openMentions(A);
    await expect
      .soft(A.getByRole("listbox", { name: "Mention someone" }))
      .toBeVisible();
    await expect.soft(mentionOption(A)).toHaveCount(0);
    await A.keyboard.press("Escape");
    // The post keeps its author, and the badge says it's disconnected.
    await author(B).getByText("Agent", { exact: true }).hover();
    await expect
      .soft(B.getByText(/Disconnected/))
      .toBeVisible();
    await B.screenshot({ path: info.outputPath("04-author-disconnected.png") });
  } finally {
    await owner.close();
    await peer.close();
  }
});
