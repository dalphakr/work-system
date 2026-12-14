import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

function controls(page: Page) {
  const area = page.locator(
    '[data-conversation-thread]:visible [data-slot="composer"]',
  );
  return {
    editor: area.locator(".ProseMirror[contenteditable=true]"),
    send: area.getByRole("button", { name: "Send", exact: true }),
    privateBox: area.getByRole("checkbox", { name: "Private", exact: true }),
    channel: area.getByRole("checkbox", {
      name: "Send to channel",
      exact: true,
    }),
    ai: area.getByRole("tab", { name: "Write with AI", exact: true }),
    write: area.getByRole("tab", { name: "Write", exact: true }),
  };
}
async function attach(editor: Locator, name: string) {
  await editor.evaluate((el, name) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File(["합성 파일 내용"], name, { type: "text/plain" }),
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, name);
  await expect(
    editor.getByRole("button", { name: `Download ${name}` }),
  ).toBeAttached();
}
async function fixture(
  a: BrowserContext,
  b: BrowserContext,
  modelProvider: { url: string; key: string },
) {
  await setupAccounts(a.request, b.request, modelProvider);
  const room = await invoke(a.request, c.createChannel, {
    name: "draft-delivery",
  });
  await invoke(b.request, c.joinChannel, { channelId: room.id });
  const root = async (body: string) =>
    invoke(a.request, c.createThread, { body, channelId: room.id });
  const first = await root("공개 기준 글");
  const other = await root("다른 원글");
  const replies = async (ctx: BrowserContext) =>
    (await invoke(ctx.request, c.listReplies, { threadId: first.id })).threads;
  const path = `/#/thread/${first.id}`;
  return { path, other: `/#/thread/${other.id}`, replies, room, first };
}
test("file-only reply keeps private delivery after deleting text and restoring the tab", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    const f = await fixture(a, b, modelProvider);
    const page = await b.newPage();
    await page.goto(f.path);
    const { editor, send, privateBox, channel } = controls(page);
    await editor.click();
    await attach(editor, "only.txt");
    await expect(send).toBeEnabled();
    await privateBox.check();
    await expect(channel).toBeDisabled();
    const tabs = page.locator(".ws-top [data-tab-item]");
    const reopen = async () => {
      if ((await tabs.count()) === 1)
        await page
          .getByRole("button", { name: "New tab", exact: true })
          .click();
      else await tabs.last().getByRole("button").first().click();
      await expect(editor).toHaveCount(0);
      await tabs.first().getByRole("button").first().click();
      await expect(
        editor.getByRole("button", { name: "Download only.txt" }),
      ).toBeAttached();
      await expect(send).toBeEnabled();
      await expect(privateBox).toBeChecked();
      await expect(channel).toBeDisabled();
    };
    await reopen();
    await editor.click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End",
    );
    await page.keyboard.insertText("삭제");
    await expect(editor).toContainText("삭제");
    for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowLeft");
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString()))
      .toBe("삭제");
    await page.keyboard.press("Backspace");
    await expect(editor).not.toContainText("삭제");
    await expect(privateBox).toBeChecked();
    await reopen();
    await page.screenshot({ path: info.outputPath("file-only.png") });
    await send.click();
    await expect.poll(async () => (await f.replies(b)).length).toBe(1);
    const [item] = await f.replies(b);
    expect(item?.isPrivate).toBe(true);
    expect(item?.body).toContain("only.txt");
    expect(item?.body).not.toContain("삭제");
    expect(item?.sendToChannel).toBe(false);
    await expect(privateBox).not.toBeChecked();
    await page.reload();
    await expect(editor).toHaveText("");
    await expect(privateBox).not.toBeChecked();
    expect(await f.replies(a)).toEqual([]);
    const denied = await a.request.post("/api/commands/thread.get", {
      data: { threadId: item?.id },
    });
    expect([403, 404]).toContain(denied.status());
    console.log("file-only saved", item?.isPrivate, item?.sendToChannel);
    const id = item?.body.match(/attachment:\/\/([\da-f-]+)/)?.[1];
    expect(id).toBeTruthy();
    const file = await a.request.post("/api/commands/attachment.get", {
      data: { id },
    });
    expect([403, 404]).toContain(file.status());
    console.log("owner blocked", denied.status(), file.status());
  } finally {
    await b.close();
    await a.close();
  }
});
test("reply delivery is isolated by account, draft, mode and storage across browser restart", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    const f = await fixture(a, b, modelProvider);
    const page = await b.newPage();
    await page.goto(f.path);
    const { editor, privateBox, channel, ai, write } = controls(page);
    await editor.fill("개인 원고");
    await channel.check();
    await page.reload();
    await expect(channel).toBeChecked();
    await privateBox.check();
    await expect(channel).toBeDisabled();
    await expect(channel).not.toBeChecked();
    await editor.click();
    await ai.click();
    await expect(ai).toHaveAttribute("aria-selected", "true");
    await expect(privateBox).toHaveCount(0);
    await page.reload();
    await editor.click();
    await expect(ai).toHaveAttribute("aria-selected", "true");
    await write.click();
    await expect(privateBox).toBeChecked();
    await expect(channel).not.toBeChecked();
    await editor.fill("수정된 비공개 원고");
    await expect(privateBox).toBeChecked();
    await page.goto(f.other);
    await expect(editor).toHaveText("");
    await expect(privateBox).not.toBeChecked();
    await expect(channel).not.toBeChecked();
    await editor.fill("별도 원고");
    await page.goto(f.path);
    await expect(editor).toHaveText("수정된 비공개 원고");
    await expect(privateBox).toBeChecked();
    await privateBox.uncheck();
    await editor.click();
    await ai.click();
    await editor.fill("AI 비공개 추가");
    await page.reload();
    await editor.click();
    await expect(ai).toHaveAttribute("aria-selected", "true");
    await write.click();
    await expect(privateBox).toBeChecked();
    await editor.fill("수정된 비공개 원고");
    const saved = await b.storageState();
    await page.close();
    // Reload a synthetic account's browser storage in fresh contexts. Never write session data to disk.
    const cases = [
      { kind: "restored", state: saved },
      {
        kind: "other account",
        state: { ...(await a.storageState()), origins: saved.origins },
      },
      { kind: "empty device", state: { ...saved, origins: [] } },
    ];
    for (const { kind, state } of cases) {
      const fresh = await browser.newContext({
        baseURL: workspaceURL,
        storageState: state,
      });
      try {
        const tab = await fresh.newPage();
        await tab.goto(f.path);
        const v = controls(tab);
        if (kind === "restored") {
          await expect(v.editor).toHaveText("수정된 비공개 원고");
          await expect(v.privateBox).toBeChecked();
          await tab.screenshot({ path: info.outputPath("restored.png") });
          await v.editor.click();
          await tab.keyboard.press("ControlOrMeta+a");
          await tab.keyboard.press("Backspace");
          await expect(v.editor).toHaveText("");
          await expect(v.privateBox).toBeChecked();
          await tab.keyboard.press("ControlOrMeta+z");
          await expect(v.editor).toHaveText("수정된 비공개 원고");
          await expect(v.privateBox).toBeChecked();
          await tab.keyboard.press("ControlOrMeta+a");
          await tab.keyboard.press("Backspace");
          await tab.keyboard.insertText("새 원고");
          await expect(v.privateBox).toBeChecked();
          await tab.reload();
          await expect(v.editor).toHaveText("새 원고");
          await expect(v.privateBox).toBeChecked();
          await v.editor.fill("");
          await expect(v.editor).toHaveText("");
          await expect(v.privateBox).toBeChecked();
          await tab.reload();
          await expect(v.editor).toHaveText("");
          await expect(v.privateBox).not.toBeChecked();
        } else {
          await expect(v.editor).toHaveText("");
          await expect(v.privateBox).not.toBeChecked();
        }
        console.log(kind, "ok");
      } finally {
        await fresh.close();
      }
    }
    expect(await f.replies(a)).toEqual([]);
    expect(await f.replies(b)).toEqual([]);
  } finally {
    await b.close();
    await a.close();
  }
});
test("retry keeps the private target and cancellation never publishes the failed draft", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    const f = await fixture(a, b, modelProvider);
    const page = await b.newPage();
    const reader = await a.newPage();
    await reader.goto(f.path);
    await expect(controls(reader).editor).toBeVisible();
    const sent: string[] = [];
    await page.route("**/api/commands/thread.create", async (route) => {
      const data = route.request().postDataJSON();
      if (data.body === "정상 공개") return route.continue();
      expect(data.visibility).toBe("private");
      expect(data.sendToChannel).toBe(false);
      sent.push(data.id);
      if (data.body === "재시도 전용" && sent.length === 2)
        return route.continue();
      await route.fulfill({
        status: 409,
        json: { error: { code: "conflict", message: "Temporary failure." } },
      });
    });
    await page.goto(f.path);
    const { editor, privateBox, channel, send } = controls(page);
    const row = (body: string) =>
      page.locator('[data-slot="thread-row"]').filter({ hasText: body });
    await editor.fill("재시도 전용");
    await channel.check();
    await privateBox.check();
    await send.click();
    const failed = row("재시도 전용");
    await expect(failed.getByRole("alert")).toBeVisible();
    await page.screenshot({ path: info.outputPath("failed-private.png") });
    await editor.fill("별도 초안");
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect.poll(async () => (await f.replies(b)).length).toBe(1);
    expect(sent[0]).toBe(sent[1]);
    expect((await f.replies(b))[0]?.isPrivate).toBe(true);
    await expect(editor).toHaveText("별도 초안");
    await editor.fill("취소 전용");
    await privateBox.check();
    await send.click();
    const discard = row("취소 전용");
    await expect(discard.getByRole("alert")).toBeVisible();
    await discard.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(discard).toHaveCount(0);
    await expect(privateBox).not.toBeChecked();
    await expect(channel).not.toBeChecked();
    await editor.fill("정상 공개");
    await editor.press("Enter");
    await expect(reader.getByText("정상 공개", { exact: true })).toBeVisible();
    await expect(reader.getByText("재시도 전용", { exact: true })).toHaveCount(
      0,
    );
    await expect(reader.getByText("취소 전용", { exact: true })).toHaveCount(0);
    expect((await f.replies(a)).map((t) => t.body)).toEqual(["정상 공개"]);
    expect((await f.replies(b)).map((t) => t.body).sort()).toEqual(
      ["재시도 전용", "정상 공개"].sort(),
    );
    await reader.screenshot({ path: info.outputPath("peer.png") });
  } finally {
    await b.close();
    await a.close();
  }
});

test("storage quota cannot restore a private reply as a public draft", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    const f = await fixture(a, b, modelProvider);
    const page = await b.newPage();
    await page.goto(f.path);
    const { editor, privateBox } = controls(page);
    await privateBox.check();
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          this === localStorage &&
          value.includes("회의 전 메모") &&
          value.includes(":delivery")
        ) {
          throw new DOMException("Storage is full", "QuotaExceededError");
        }
        return write.call(this, key, value);
      };
    });
    await editor.fill("회의 전 메모");
    await expect(editor).toHaveText("회의 전 메모");
    await expect(privateBox).toBeChecked();
    const persisted = await page.evaluate(() =>
      Object.values(localStorage).some((value) =>
        value.includes("회의 전 메모"),
      ),
    );
    expect(persisted).toBe(false);
    const warning = page.getByText(
      "Couldn't save this draft on this device. Keep this tab open.",
    );
    await expect(warning).toBeVisible();
    await editor.fill("내일 확인");
    await expect(warning).toHaveCount(0);
    await page.reload();
    await expect(editor).toHaveText("내일 확인");
    await expect(privateBox).toBeChecked();
    expect(await f.replies(a)).toEqual([]);
    expect(await f.replies(b)).toEqual([]);
  } finally {
    await b.close();
    await a.close();
  }
});

test("publishing the parent alone never widens the audience of an unsent reply", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    const f = await fixture(a, b, modelProvider);
    const parent = await invoke(a.request, c.createThread, {
      channelId: f.room.id,
      body: "점검 계획",
      visibility: "private",
    });
    const page = await a.newPage();
    await page.goto(`/#/thread/${parent.id}`);
    const { editor, privateBox, channel, send } = controls(page);
    await expect(privateBox).toBeChecked();
    await editor.fill("내 초안에는 공개 전 의견이 있습니다");
    await invoke(a.request, c.publishThread, {
      threadId: parent.id,
      scope: "thread_only",
    });
    await expect(privateBox).toBeEnabled();
    await expect(privateBox).toBeChecked();
    await page.reload();
    await expect(editor).toHaveText("내 초안에는 공개 전 의견이 있습니다");
    await expect(privateBox).toBeChecked();
    await expect(channel).toBeDisabled();
    await send.click();
    const replies = async (ctx: BrowserContext) =>
      (await invoke(ctx.request, c.listReplies, { threadId: parent.id }))
        .threads;
    await expect.poll(async () => (await replies(a)).length).toBe(1);
    expect((await replies(a))[0]?.isPrivate).toBe(true);
    expect(await replies(b)).toEqual([]);
    await expect(editor).toHaveText("");
    await expect(privateBox).not.toBeChecked();
    await editor.fill("공개 댓글");
    await send.click();
    await expect
      .poll(async () => (await replies(b)).map((t) => t.body))
      .toEqual(["공개 댓글"]);
  } finally {
    await b.close();
    await a.close();
  }
});
