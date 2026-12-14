import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { navigationCommands } from "@work-system/protocol/navigation";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("the composer links only web addresses and tabs name a post by its words (01 M-08, M-09)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, { name: "links" });
    const page = await a.newPage();
    const checkLocations = navigationCommands.checkLocations;
    // The initial events connection can hide the pane while access is checked.
    await Promise.all([
      page.waitForResponse((response) => {
        if (
          !response.ok() ||
          !response.url().endsWith(`/${checkLocations.name}`)
        )
          return false;
        const input = checkLocations.input.safeParse(
          response.request().postDataJSON(),
        );
        return (
          input.success &&
          input.data.locations.some(
            (location) =>
              location.kind === "channel" && location.id === channel.id,
          )
        );
      }),
      page.goto(`/#/channel/${channel.id}`),
    ]);
    const editor = page
      .locator('[data-slot="composer"] [contenteditable="true"]')
      .first();
    const bodies = async () =>
      (
        await invoke(a.request, c.listThreads, { channelId: channel.id })
      ).threads.map((thread) => thread.body);
    await editor.click();
    await expect(editor).toBeFocused();
    await page.keyboard.type(
      "Adds signed-1571-draft.md for GIQ-001. See https://example.com/a and www.example.org now.",
    );
    await expect(editor).toContainText(
      "Adds signed-1571-draft.md for GIQ-001.",
    );
    await page.keyboard.press("Enter");
    // The composer takes the next post once the first one is stored.
    await expect.poll(async () => (await bodies()).length).toBe(1);
    await editor.click();
    await editor.evaluate((element) => {
      const data = new DataTransfer();
      data.setData(
        "text/plain",
        "Pasted notes.md beside https://example.com/b",
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(editor).toContainText("Pasted notes.md");
    await editor.press("ControlOrMeta+Enter");

    await expect.poll(async () => (await bodies()).length).toBe(2);
    const [typed, pasted] = (await bodies()).sort();
    expect(typed).toContain("signed-1571-draft.md for GIQ-001.");
    expect(typed).not.toContain("](https://signed-1571-draft.md)");
    expect(typed).toContain("https://example.com/a");
    expect(pasted).not.toContain("](https://notes.md)");
    expect(pasted).toContain("https://example.com/b");
    const typedRow = page
      .locator("[data-thread-row-focus]")
      .filter({ hasText: "signed-1571-draft.md" });
    await expect(
      typedRow.getByRole("link", { name: "https://example.com/a" }),
    ).toBeVisible();
    await expect(
      typedRow.getByRole("link", { name: "www.example.org" }),
    ).toBeVisible();
    await expect(
      typedRow.getByRole("link", { name: "signed-1571-draft.md" }),
    ).toHaveCount(0);

    // A body that already holds a written link names its tab without the
    // link markup.
    const linked = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: "Adds [signed-1571-draft.md](https://signed-1571-draft.md) for **GIQ-001**.\n\nSecond line",
    });
    await page.locator(`[data-thread-link="${linked.id}"]`).click();
    await expect(page).toHaveURL(new RegExp(linked.id));
    const tab = page
      .locator('[data-slot="tab"]')
      .filter({ hasText: "signed-1571-draft.md" });
    await expect(tab).toContainText("Adds signed-1571-draft.md for GIQ-001.");
    await expect(tab).not.toContainText("](");
    await expect(tab).not.toContainText("**");
    await page.screenshot({ path: info.outputPath("first-line-tab.png") });
  } finally {
    await a.close();
    await b.close();
  }
});
