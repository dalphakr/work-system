import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

test("two people exchange a channel post and a nested reply without reloading", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const [general] = await invoke(
      owner.request,
      conversationCommands.listChannels,
      {
        joinedOnly: true,
      },
    );
    if (!general) throw Error("Expected the owner's general channel.");
    await invoke(member.request, conversationCommands.joinChannel, {
      channelId: general.id,
    });
    const a = await owner.newPage();
    const b = await member.newPage();
    for (const page of [a, b]) {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Home", exact: true })
        .getByRole("button", { name: "general", exact: true })
        .click();
      await expect(
        page.getByRole("textbox", { name: /^Message .*general$/ }),
      ).toBeVisible();
    }
    const post = "Can we review this change together?";
    const reply = "I have checked the wording.";
    await a.getByRole("textbox", { name: /^Message .*general$/ }).fill(post);
    await a.getByRole("button", { name: "Send", exact: true }).click();
    await expect(b.getByText(post, { exact: true })).toBeVisible();
    for (const page of [a, b]) {
      await page
        .getByRole("link", { name: "Open thread details", exact: true })
        .click();
      await expect(
        page.getByRole("textbox", { name: "Reply...", exact: true }),
      ).toBeVisible();
    }
    const editor = b.getByRole("textbox", { name: "Reply...", exact: true });
    await editor.fill(reply);
    await b
      .locator("[data-frame]")
      .filter({ has: editor })
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await expect(a.getByText(reply, { exact: true })).toBeVisible();
    await a.screenshot({
      path: test.info().outputPath("channel-and-thread.png"),
    });
  } finally {
    await member.close();
    await owner.close();
  }
});
