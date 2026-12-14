import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { gateway } from "../../desktop/native/gateway.mjs";
import { restoreShell, saveShell } from "../../desktop/native/shell-state.mjs";

const assets = fileURLToPath(new URL("../dist", import.meta.url));
const rootText = "Draft's original discussion";
const targetText = "Existing attachment discussion";
const draftText = "A reply still being written";

async function pasteThread(editor: Locator, url: string) {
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
  }, url);
}

test("a pasted thread reference opens with link gestures and keeps the draft (01 T-10, I-15)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  const other = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(author.request, other.request, modelProvider);
    const room = await invoke(author.request, c.createChannel, {
      name: "reference",
    });
    const original = await invoke(author.request, c.createThread, {
      channelId: room.id,
      body: rootText,
    });
    const attachmentId = randomUUID();
    const bytes = Buffer.from("Existing fixture attachment");
    await invoke(author.request, c.upload, {
      id: attachmentId,
      name: "reference-note.txt",
      size: bytes.length,
      offset: 0,
      data: bytes.toString("base64"),
    });
    const target = await invoke(author.request, c.createThread, {
      channelId: room.id,
      body: `${targetText}\n\n[reference-note.txt](attachment://${attachmentId})`,
    });
    const page = await author.newPage();
    await page.goto(`/#/thread/${original.id}`);
    const editor = page.getByRole("textbox", { name: "Reply..." });
    await editor.fill(draftText);
    await editor.press("End");
    await editor.press("Space");
    await pasteThread(editor, `${workspaceURL}/#/thread/${target.id}`);
    const reference = editor.getByRole("button", { name: targetText });
    await expect(reference).toBeVisible();
    await expect(reference.locator('[data-slot="avatar"]')).toBeVisible();
    for (const width of [1728, 1424, 710, 480]) {
      await page.setViewportSize({
        width,
        height: width === 1728 ? 1084 : 900,
      });
      await expect(reference).toBeInViewport();
      await page.screenshot({
        path: info.outputPath(`composer-reference-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1424, height: 900 });
    await reference.press("ControlOrMeta+k");
    const address = page.getByRole("textbox", { name: "Link address" });
    await expect(address).toHaveValue(`thread://${target.id}`);
    await address.fill("https://example.com/reference");
    await address.press("Enter");
    await expect(
      editor.getByRole("link", { name: targetText }),
    ).toHaveAttribute("href", "https://example.com/reference");
    await editor.fill(draftText);
    await editor.press("End");
    await editor.press("Space");
    await pasteThread(editor, `${workspaceURL}/#/thread/${target.id}`);

    const tabs = page.locator('[data-slot="tab"]');
    const beforeTabs = await tabs.count();
    await reference.click({ modifiers: ["ControlOrMeta"] });
    await expect(tabs).toHaveCount(beforeTabs + 1);
    await expect(editor).toContainText(draftText);
    await expect(page).toHaveURL(new RegExp(original.id));
    await tabs.last().click();
    await expect(page).toHaveURL(new RegExp(target.id));
    await expect(
      page.getByRole("button", { name: "Open reference-note.txt" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: `Close ${targetText}`, exact: true })
      .click();

    await reference.click({ button: "middle" });
    await expect(tabs).toHaveCount(beforeTabs + 1);
    await expect(page).toHaveURL(new RegExp(original.id));
    await page
      .locator("[data-tab-item]")
      .last()
      .getByRole("button", { name: /^Close / })
      .click();

    await reference.click();
    await expect(page).toHaveURL(new RegExp(target.id));
    await expect(
      page.getByRole("button", { name: "Open reference-note.txt" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: `Close ${targetText}`, exact: true })
      .last()
      .click();
    await expect(editor).toContainText(draftText);
    await expect(reference).toBeVisible();

    await reference.press("Enter");
    await expect(page).toHaveURL(new RegExp(target.id));
    await page
      .getByRole("button", { name: `Close ${targetText}`, exact: true })
      .last()
      .click();
    await editor.press("End");
    await editor.press("Space");
    await pasteThread(editor, `${workspaceURL}/#/thread/${randomUUID()}`);
    await expect(
      editor.getByRole("button", { name: "Private conversation" }),
    ).toBeVisible();
    expect(
      (await invoke(author.request, c.listReplies, { threadId: original.id }))
        .threads,
    ).toHaveLength(0);
  } finally {
    await author.close();
    await other.close();
  }
});

async function selectDraftText(editor: Locator, anchor: number, head: number) {
  await editor.focus();
  await editor.evaluate(
    (element, { anchor, head }) => {
      const text = element.querySelector("p")?.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE)
        throw new Error("Expected the draft's text.");
      element.ownerDocument
        .getSelection()
        ?.setBaseAndExtent(text, anchor, text, head);
    },
    { anchor, head },
  );
}

function draftTextSelection(editor: Locator) {
  return editor.evaluate((element) => {
    const selection = element.ownerDocument.getSelection();
    if (
      !selection?.anchorNode ||
      !selection.focusNode ||
      !element.contains(selection.anchorNode) ||
      !element.contains(selection.focusNode)
    )
      return null;
    return [
      selection.anchorOffset,
      selection.focusOffset,
      selection.toString(),
    ];
  });
}

test("reply selection survives reference activation and a desktop address return (01 I-15)", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  const other = await browser.newContext({ baseURL: workspaceURL });
  const upstream = new URL(workspaceURL);
  const outgoing = await gateway(
    upstream,
    assets,
    () => {},
    () => {},
  );
  let incoming: Awaited<ReturnType<typeof gateway>> | undefined;
  const previousDirectory = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
  process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = join(workspaceDataDir, "shell");
  try {
    await setupAccounts(author.request, other.request, modelProvider);
    const room = await invoke(author.request, c.createChannel, {
      name: "restored-reference",
    });
    const original = await invoke(author.request, c.createThread, {
      channelId: room.id,
      body: rootText,
    });
    const target = await invoke(author.request, c.createThread, {
      channelId: room.id,
      body: targetText,
    });
    const upstreamCookies = await author.cookies(workspaceURL);
    await author.addCookies(
      upstreamCookies.map((cookie) => ({
        ...cookie,
        name: outgoing.prefix + cookie.name,
      })),
    );
    const page = await author.newPage();
    await page.goto(`${outgoing.origin}/#/thread/${original.id}`);
    const editor = page.getByRole("textbox", { name: "Reply..." });
    await editor.fill(draftText);
    await editor.press("End");
    await editor.press("Space");
    await pasteThread(editor, `${outgoing.origin}/#/thread/${target.id}`);
    await expect(editor).toContainText(targetText);
    const chip = editor.getByRole("button", { name: targetText });
    const selectedWord = draftText.slice(0, 7);
    await selectDraftText(editor, 0, 7);
    await expect
      .poll(() => draftTextSelection(editor))
      .toEqual([0, 7, selectedWord]);
    await chip.click({ modifiers: ["ControlOrMeta"] });
    await expect(page).toHaveURL(new RegExp(original.id));
    await expect.soft
      .poll(() => draftTextSelection(editor), { timeout: 1000 })
      .toEqual([0, 7, selectedWord]);
    await page
      .locator("[data-tab-item]")
      .last()
      .getByRole("button", { name: /^Close / })
      .click();

    await selectDraftText(editor, 0, 7);
    await chip.click();
    await expect(page).toHaveURL(new RegExp(target.id));
    await page.getByRole("button", { name: `Close ${targetText}` }).click();
    await expect(editor).toHaveCount(1);
    const originalTab = page
      .locator('[data-slot="tab"]')
      .getByText(rootText, { exact: true });
    await editor.focus();
    await expect.soft
      .poll(() => draftTextSelection(editor), { timeout: 1000 })
      .toEqual([0, 7, selectedWord]);

    await editor.click({ position: { x: 17, y: 10 } });
    await expect
      .poll(async () => (await draftTextSelection(editor))?.[2])
      .toBe("");
    await selectDraftText(editor, 7, 0);
    await expect
      .poll(() => draftTextSelection(editor))
      .toEqual([7, 0, selectedWord]);
    // Capture exactly the snapshot the desktop bridge copies before switching gateways.
    const snapshot = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((item) =>
        item.startsWith("work-system:shell:v1:"),
      );
      if (!key) throw new Error("Expected a saved shell layout.");
      const value = localStorage.getItem(key);
      if (!value) throw new Error("Expected the shell layout value.");
      return { [key]: value };
    });
    const cookie = upstreamCookies
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
    await saveShell(
      upstream.origin,
      "legacy",
      cookie,
      snapshot,
      undefined,
      true,
    );
    incoming = await gateway(
      upstream,
      assets,
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      (cookie: string) => restoreShell(upstream.origin, "legacy", cookie),
    );
    await page.goto(`${incoming.origin}/#/thread/${target.id}`);
    await expect(editor).toBeVisible();
    await expect(editor).not.toContainText(draftText);
    await originalTab.click();
    await expect(editor).toContainText(draftText);
    await expect(editor).toContainText(targetText);
    await editor.focus();
    await expect.soft
      .poll(() => draftTextSelection(editor), { timeout: 1000 })
      .toEqual([7, 0, selectedWord]);

    await selectDraftText(editor, 4, 4);
    await expect.poll(() => draftTextSelection(editor)).toEqual([4, 4, ""]);
    await page
      .locator('[data-slot="tab"]')
      .getByText(targetText, { exact: true })
      .click();
    await originalTab.click();
    await editor.focus();
    await expect.poll(() => draftTextSelection(editor)).toEqual([4, 4, ""]);
    await editor.press("X");
    await expect(editor).toContainText(
      `${draftText.slice(0, 4)}X${draftText.slice(4)}`,
    );

    await editor.fill("");
    await expect(editor).not.toContainText(draftText);
    await page.reload();
    await expect(editor).toBeVisible();
    await expect(editor).not.toContainText(draftText);
  } finally {
    incoming?.close();
    outgoing.close();
    if (previousDirectory === undefined)
      delete process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
    else process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = previousDirectory;
    await author.close();
    await other.close();
  }
});
