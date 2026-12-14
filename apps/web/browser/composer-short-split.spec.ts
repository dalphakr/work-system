import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function visiblePoint(control: Locator) {
  return control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    const panel = el
      .closest("[data-conversation-thread]")
      ?.getBoundingClientRect();
    const target = document.elementFromPoint(x, y);
    return {
      x,
      y,
      top: r.top,
      bottom: r.bottom,
      panelTop: panel?.top,
      panelBottom: panel?.bottom,
      hit: !!target && el.contains(target),
      at: target?.closest("[data-slot]")?.getAttribute("data-slot"),
    };
  });
}

// Locator.click scrolls its target into view. A pointer user can only reach the
// button if the center is already in the panel, with no overlay in front of it.
async function pressVisible(page: Page, control: Locator) {
  const point = await visiblePoint(control);
  expect(point.hit).toBe(true);
  await page.mouse.click(point.x, point.y);
}
test("a long reply in a short split keeps its toolbar usable across edits and tab changes", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 480, height: 780 },
  });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const channel = await invoke(a.request, c.createChannel, {
      name: "short-replies",
    });
    await invoke(b.request, c.joinChannel, { channelId: channel.id });
    const root = await invoke(a.request, c.createThread, {
      channelId: channel.id,
      body: Array.from({ length: 34 }, (_, i) => `검토할 원문 ${i}`).join(
        "\n\n",
      ),
    });
    const page = await a.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const pane = page.locator(
      `[data-conversation-thread="${root.id}"]:visible`,
    );
    const editor = pane.locator(
      '[data-slot="composer"] .ProseMirror[contenteditable=true]',
    );
    const tools = pane.locator('[data-slot="composer-toolbar"]');
    const attach = tools.getByRole("button", { name: "Attach", exact: true });
    const privacy = tools.getByRole("checkbox", {
      name: "Private",
      exact: true,
    });
    const send = tools.getByRole("button", { name: "Send", exact: true });
    const field = pane.locator('[data-slot="composer-field"]');
    const saved = async () =>
      (await invoke(a.request, c.listReplies, { threadId: root.id })).threads;
    const record = async (stage: string) => {
      await page.screenshot({
        path: info.outputPath(`${stage}.png`),
        animations: "disabled",
      });
      const geometry = await pane.evaluate((el) =>
        [
          "thread-screen-body",
          "composer-panel",
          "composer-field",
          "composer-toolbar",
        ].map((slot) => {
          const node = el.querySelector(`[data-slot="${slot}"]`);
          const rect = node?.getBoundingClientRect();
          return [
            slot,
            rect?.top,
            rect?.bottom,
            node?.scrollTop,
            node?.scrollHeight,
          ];
        }),
      );
      const controls = await Promise.all(
        [attach, privacy, send].map(visiblePoint),
      );
      console.log(stage, JSON.stringify({ geometry, controls }));
      for (const p of controls) {
        expect.soft(p.hit, stage).toBe(true);
        expect
          .soft(p.bottom, stage)
          .toBeLessThanOrEqual((p.panelBottom ?? 0) + 1);
      }
    };
    await editor.click();
    const lines = Array.from({ length: 27 }, (_, i) =>
      i === 13 ? "오타 수정전" : `검토 의견 ${i}`,
    );
    await editor.evaluate((el, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    }, lines.join("\n\n"));
    await expect(send).toBeEnabled();
    await record("long");
    const middle = editor.getByText("오타 수정전", { exact: true });
    const bounds = await field.boundingBox();
    if (!bounds) throw Error("Missing reply input");
    await page.mouse.move(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    for (let i = 0; i < 18; i++) {
      const p = await visiblePoint(middle);
      if (p.hit) break;
      await page.mouse.wheel(0, p.y < bounds.y ? -85 : 85);
      await page.evaluate(
        () =>
          new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          ),
      );
    }
    await pressVisible(page, middle);
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+ArrowRight" : "End",
    );
    await page.keyboard.press("Shift+ArrowLeft");
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString()))
      .toBe("전");
    await page.keyboard.insertText("후");
    await expect(editor).toContainText("오타 수정후");
    await record("middle");
    // Tab indents a paragraph with a preceding sibling.
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home",
    );
    for (
      let n = 0;
      n < 6 && !(await attach.evaluate((el) => el.matches(":focus")));
      n++
    )
      await page.keyboard.press("Tab");
    await expect(attach).toBeFocused({ timeout: 1500 });
    await record("keyboard");
    await page.keyboard.press("Enter");
    const upload = page.getByRole("menuitem", { name: "Upload from computer" });
    await expect(upload).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(upload).toHaveCount(0);
    await expect(attach).toBeFocused();
    for (
      let n = 0;
      n < 8 && !(await privacy.evaluate((el) => el.matches(":focus")));
      n++
    )
      await page.keyboard.press("Tab");
    await expect(privacy).toBeFocused();
    await page.keyboard.press("Space");
    await expect(privacy).toBeChecked();
    await pressVisible(page, privacy);
    await expect(privacy).not.toBeChecked();
    await pressVisible(page, attach);
    await expect(upload).toBeVisible();
    const choosing = page.waitForEvent("filechooser");
    await pressVisible(page, upload);
    await (await choosing).setFiles({
      name: "review.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("검토 초안"),
    });
    const attachment = editor
      .getByRole("button", { name: "Download review.txt" })
      .first();
    await expect(attachment).toBeAttached();
    await expect(send).toBeEnabled();
    await record("attached");
    await pressVisible(page, privacy);
    await expect(privacy).toBeChecked();
    const tabs = page.locator(".ws-top [data-tab-item]");
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(pane).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/commands/attachment.get", async (route) => {
      await gate;
      await route.continue();
    });
    await tabs.first().getByRole("button").first().click();
    await expect(editor).toContainText("오타 수정후");
    try {
      await expect(privacy).toBeChecked();
      await expect(send).toBeDisabled();
      await expect(send).toHaveAttribute(
        "aria-description",
        "Wait for uploads to finish",
      );
      await pressVisible(page, send);
      expect(await saved()).toHaveLength(0);
    } finally {
      release();
    }
    await expect(attachment).toBeAttached();
    await expect(send).toBeEnabled();
    await expect(privacy).toBeChecked();
    await record("return");
    expect(await saved()).toHaveLength(0);
    // A second metadata read can start when the restored split marks the root
    // as read. Check readiness at the point of use, after the screenshot.
    await expect(send).toBeEnabled();
    await pressVisible(page, send);
    await expect.poll(async () => (await saved()).length).toBe(1);
    const [sent] = await saved();
    expect(sent?.isPrivate).toBe(true);
    expect(sent?.body).toContain("오타 수정후");
    expect(sent?.body).toContain("검토 의견 26");
    expect(sent?.body).toContain("review.txt");
    await expect(editor).toHaveText("");
    await expect(privacy).not.toBeChecked();
    const peerReplies = async () =>
      (await invoke(b.request, c.listReplies, { threadId: root.id })).threads;
    expect(await peerReplies()).toHaveLength(0);
    await pressVisible(page, editor);
    await page.keyboard.insertText("다음 검토");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await saved()).length).toBe(2);
    await expect(editor).toHaveText("");
    expect((await saved()).some((row) => row.body === "다음 검토")).toBe(true);
    expect((await peerReplies()).map((row) => row.body)).toEqual(["다음 검토"]);
    await page.screenshot({ path: info.outputPath("posted.png") });
  } finally {
    await a.close();
    await b.close();
  }
});
