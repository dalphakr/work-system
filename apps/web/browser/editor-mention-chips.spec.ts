import { expect, type Locator } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("mention chips keep their Markdown through paste, draft restore, edit and reply", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const member = (await invoke(peer.request, account.getSession, {})).member;
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Mention chips",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const memberLink = `[@${member.name}](member://${member.id})`;
    const root = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: `Edit these chips ${memberLink} [Example](https://example.com)`,
    });

    const page = await owner.newPage();
    // A connected org's directory response. No GitHub token or network is
    // needed to test the appearance and editing behavior of an eligible team.
    await page.route("**/api/commands/projects.github.teams", (route) =>
      route.fulfill({
        json: {
          teams: [{ organization: "acme", slug: "release", name: "Release" }],
          unavailable: [],
        },
      }),
    );
    await page.goto(`/#/channel/${channel.id}`);
    const composer = page
      .locator('[data-slot="composer"] [contenteditable="true"]')
      .last();
    const chip = (editor: Locator) =>
      editor.locator("span.work-markdown-mention[data-member-mention]");
    const expectMember = async (editor: Locator) => {
      await expect(chip(editor)).toHaveText(`@${member.name}`);
      await expect(chip(editor)).toHaveAttribute(
        "data-member-mention",
        member.id,
      );
      await expect(editor.locator('a[href^="member:"]')).toHaveCount(0);
    };
    const draft = `${memberLink} @acme/release [Example](https://example.com) [Other chat](chatgpt-conversation://example)`;
    await composer.click();
    await paste(composer, draft);
    await expectMember(composer);
    await expect(composer.locator("[data-team-mention]")).toHaveText(
      "@acme/release",
    );
    await expect(composer.locator("[data-markdown-address]")).toHaveText(
      "Other chat",
    );
    await expect(composer.locator('a[href="https://example.com"]')).toHaveText(
      "Example",
    );

    await page.reload();
    await expectMember(composer);
    await expect(composer.locator("[data-team-mention]")).toHaveText(
      "@acme/release",
    );
    const url = page.url();
    await chip(composer).click();
    await expect(page.getByText("Link address", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Couldn't open link", { exact: true }),
    ).toHaveCount(0);
    expect(page.url()).toBe(url);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`draft-${width}.png`) });
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    const row = page.locator('[data-slot="thread-row"]').filter({
      hasText: "Edit these chips",
    });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
    const edit = row.getByRole("textbox", { name: "Edit message" });
    await expectMember(edit);
    await expect(edit.locator('a[href="https://example.com"]')).toHaveText(
      "Example",
    );
    await edit.press("End");
    await page.keyboard.insertText(" 안녕하세요");
    await row.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row.getByText("안녕하세요", { exact: false })).toBeVisible();
    expect(
      (await invoke(owner.request, c.getThread, { threadId: root.id })).thread
        .body,
    ).toContain(memberLink);

    await row.locator("[data-thread-link]").click();
    const reply = page.getByRole("textbox", { name: "Reply...", exact: true });
    await reply.click();
    await paste(
      reply,
      `@${member.name}`,
      `<a href="member://${member.id}">@${member.name}</a>`,
    );
    await expectMember(reply);
    await reply.press("End");
    await page.keyboard.insertText(" 답글");
    await expect(chip(reply)).toHaveText(`@${member.name}`);
    await reply.press("ControlOrMeta+a");
    await reply.press("Backspace");
    await expect(chip(reply)).toHaveCount(0);
    await expect(reply).toHaveText("");

    await page.keyboard.insertText("앞 뒤");
    await reply.press("ArrowLeft");
    await page.keyboard.type("@acme/re");
    const team = page.getByRole("option", { name: /Release/ });
    await expect(team).toBeVisible();
    await team.click();
    await expect(reply).toHaveText("앞 @acme/release 뒤");
    await expect(reply.locator("[data-team-mention]")).toHaveText(
      "@acme/release",
    );
  } finally {
    await owner.close();
    await peer.close();
  }
});

async function paste(editor: Locator, text: string, html?: string) {
  await editor.evaluate(
    (element, { text, html }) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      if (html) data.setData("text/html", html);
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { text, html },
  );
}
