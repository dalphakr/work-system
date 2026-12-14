import { expect, type Locator, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { navigationCommands } from "@work-system/protocol/navigation";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test as workspace } from "../../../tests/e2e/workspace";

async function paste(editor: Locator, source: string) {
  await editor.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  }, source);
}

// Each case owns a disposable server. Wait for the first access check before
// typing so the initial workspace refresh cannot interrupt a composition.
const test = workspace.extend<{ writing: { page: Page; channelId: string } }>({
  writing: async ({ browser, workspaceURL, modelProvider }, use) => {
    const owner = await browser.newContext({
      baseURL: workspaceURL,
      viewport: { width: 1424, height: 900 },
    });
    const peer = await browser.newContext({ baseURL: workspaceURL });
    try {
      await setupAccounts(owner.request, peer.request, modelProvider);
      const channel = await invoke(owner.request, c.createChannel, {
        name: "Writing",
      });
      await use({ page: await owner.newPage(), channelId: channel.id });
    } finally {
      await owner.close();
      await peer.close();
    }
  },
});

async function openEditor(page: Page, kind: "channel" | "thread", id: string) {
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.ok() &&
        response.url().endsWith(`/${navigationCommands.checkLocations.name}`) &&
        Boolean(response.request().postData()?.includes(id)),
    ),
    page.goto(`/#/${kind}/${id}`),
  ]);
  const editor = page
    .locator(
      '[data-slot="composer"] .ProseMirror[contenteditable="true"]:visible',
    )
    .last();
  await editor.click();
  await expect(editor).toBeFocused();
  return editor;
}

test("pasting Markdown keeps complete blocks, inline edges and saved table cells (01 I-19, M-01)", async ({
  writing: { page, channelId },
}, info) => {
  const editor = await openEditor(page, "channel", channelId);
  await page.keyboard.insertText("앞뒤");
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() => editor.evaluate(() => window.getSelection()?.anchorOffset))
    .toBe(1);
  const blocks = [
    ["# 첫 제목", "h1", "첫 제목"],
    ["> 인용", "blockquote", "인용"],
    ["- 첫째\n- 둘째", "ul li", "첫째"],
    ["1. 첫째\n2. 둘째", "ol li", "첫째"],
    ["```ts\nconst x = 1;\n```", "pre code", "const x = 1;"],
  ] as const;
  for (const [source, selector, text] of blocks) {
    await paste(editor, source);
    if (selector === "h1")
      await page.screenshot({ path: info.outputPath("paste-middle.png") });
    await expect(editor.locator(selector).first()).toHaveText(text);
    await expect(editor.locator(":scope > p")).toHaveText(["앞", "뒤"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("앞뒤");
  }
  await paste(editor, "**강조**");
  await expect(editor).toHaveText("앞강조뒤");
  await expect(editor.locator("strong")).toHaveText("강조");
  await page.keyboard.insertText("입력");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveText("앞강조뒤");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveText("앞뒤");
  await page.keyboard.press("ControlOrMeta+a");
  await paste(editor, "| 구분 | 내용 |\n| --- | --- |\n| 값 | 보존 |");
  await expect(editor.locator("th")).toHaveText(["구분", "내용"]);
  await expect(editor.locator("td")).toHaveText(["값", "보존"]);
  await editor.locator("td").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("둘째");
  await expect(editor.locator("td").last()).toContainText("둘째");
  await page.screenshot({ path: info.outputPath("table-draft.png") });
  await page.keyboard.press("ControlOrMeta+Enter");
  const entries = async () =>
    (await invoke(page.request, c.listThreads, { channelId })).threads;
  await expect.poll(async () => (await entries()).length).toBe(1);
  expect((await entries())[0]?.body).toContain("보존<br>둘째");
  const saved = page.locator('[data-slot="thread-body"]');
  await expect(saved.locator("th")).toHaveText(["구분", "내용"]);
  await expect(saved.locator("td")).toHaveText(["값", /보존\s*둘째/]);
  await page.screenshot({ path: info.outputPath("table-post.png") });
});

test("code indentation stays in the reply editor and preserves surrounding blocks", async ({
  writing: { page, channelId },
}, info) => {
  const thread = await invoke(page.request, c.createThread, {
    channelId,
    body: "Review",
  });
  const editor = await openEditor(page, "thread", thread.id);
  await page.keyboard.type("```ts ");
  const code = editor.locator("pre code");
  await expect(code).toHaveCount(1);
  await page.keyboard.type("one");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(editor).toBeFocused();
  await page.keyboard.type("two");
  await page.screenshot({ path: info.outputPath("indent.png") });
  await expect.poll(() => code.textContent()).toBe("one\n    two");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => code.textContent()).toBe("one\ntwo");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Tab");
  await expect.poll(() => code.textContent()).toBe("    one\n    two");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => code.textContent()).toBe("one\ntwo");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("End");
  for (let n = 0; n < 3; n++) await page.keyboard.press("Enter");
  await page.keyboard.insertText("설명");
  await expect(editor.locator(":scope > p").first()).toHaveText("설명");
  await page.keyboard.press("Enter");
  const replies = async () =>
    (
      await invoke(page.request, c.listReplies, { threadId: thread.id })
    ).threads.map((x) => x.body);
  await expect.poll(replies).toEqual(["```ts\none\ntwo\n```\n\n설명"]);
});

test("Korean composition, long draft return, undo, edit and send key", async ({
  writing: { page, channelId },
}, info) => {
  const other = await invoke(page.request, c.createChannel, { name: "side" });
  const edit = await openEditor(page, "channel", channelId);
  const posted: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(`/${c.createThread.name}`))
      posted.push(c.createThread.input.parse(request.postDataJSON()).body);
  });
  const key = (shortcut: string) => page.keyboard.press(shortcut);
  const bodies = async () =>
    (await invoke(page.request, c.listThreads, { channelId })).threads;
  const ime = await page.context().newCDPSession(page);
  for (const text of ["ㅎ", "하", "한", "한글"])
    await ime.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await edit.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await ime.send("Input.insertText", { text: "한글" });
  await ime.detach();
  await expect(edit).toHaveText("한글");
  expect(posted).toHaveLength(0);
  await key("Shift+Enter");
  await page.keyboard.insertText("둘째 줄");
  await key("Enter");
  await expect.poll(async () => (await bodies()).length).toBe(1);
  expect(posted[0]).toBe("한글\n둘째 줄");
  await edit.click();
  const long = `${Array.from(
    { length: 42 },
    (_, i) =>
      "문단 " +
      i +
      " **보고서** 진행 상황과 다음 단계가 저장됩니다. ".repeat(4),
  ).join("\n\n")}\n\n마지막 단락`;
  await paste(edit, long);
  await expect(edit).toContainText("마지막 단락");
  await key("ControlOrMeta+z");
  await expect(edit).toHaveText("");
  await key("ControlOrMeta+Shift+z");
  await expect(edit).toContainText("마지막 단락");
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(edit).toContainText("문단 0");
    await expect(edit.locator("strong")).toHaveCount(168);
    await expect(edit).toBeFocused();
    await expect
      .poll(() =>
        edit.evaluate((element) => {
          const selection = element.ownerDocument.getSelection();
          const field = element.closest('[data-slot="composer-field"]');
          if (!field || !selection?.rangeCount || !selection.isCollapsed)
            return false;
          const caret = selection.getRangeAt(0).getBoundingClientRect();
          const bounds = field.getBoundingClientRect();
          return (
            caret.height > 0 &&
            caret.top >= bounds.top &&
            caret.bottom <= bounds.bottom &&
            selection.focusNode?.textContent === "마지막 단락"
          );
        }),
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath(`long-${width}.png`),
    });
  }
  await page.evaluate((id) => location.assign(`#/channel/${id}`), other.id);
  await expect(edit).toHaveText("");
  await edit.fill("다른 초안");
  await page.evaluate((id) => location.assign(`#/channel/${id}`), channelId);
  await expect(edit).toContainText("마지막 단락");
  await page.reload();
  await expect(edit).toContainText("마지막 단락");
  await expect(edit.locator("strong")).toHaveCount(168);
  await edit.focus();
  await key(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
  await key("Shift+ArrowLeft");
  await key("Backspace");
  await expect(edit).not.toContainText("마지막 단락");
  await key("ControlOrMeta+z");
  await expect(edit).toContainText("마지막 단락");
  await key("ControlOrMeta+a");
  await key("Backspace");
  await expect(edit).toHaveText("");
  await page.reload();
  await expect(edit).toHaveText("");
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.getByRole("button", { name: "Send options" }).click();
  await page.getByRole("menuitemradio", { name: /⌘Enter to send/ }).click();
  await edit.click();
  await page.keyboard.insertText("하나");
  await key("Enter");
  await page.keyboard.insertText("둘");
  await key("Shift+Enter");
  await page.keyboard.insertText("셋");
  expect(posted).toHaveLength(1);
  await key("ControlOrMeta+Enter");
  await expect.poll(async () => (await bodies()).length).toBe(2);
  expect(posted[1]).toBe("하나\n\n둘\n셋");
  const row = page
    .locator('[data-slot="thread-row"]')
    .filter({ hasText: "하나" });
  await row.getByText("하나").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
  const inline = page.getByRole("textbox", { name: "Edit message" });
  await inline.fill("수정 취소");
  await inline.press("Escape");
  await expect(row).toContainText("하나");
  await row.getByText("하나").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
  await inline.fill("검수 완료");
  await inline.press("ControlOrMeta+Enter");
  await expect
    .poll(async () => (await bodies()).map((x) => x.body))
    .toContain("검수 완료");
});
