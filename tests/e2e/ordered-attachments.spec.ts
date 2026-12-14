import { readFile, writeFile } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "./setup-accounts";
import { test } from "./workspace";

const pdfName = "최종발표자료.pdf";
const mdName = "최초 기획 초안.md";

async function expectOrderedRows(container: Locator, stage: string) {
  const rows = container.locator('[data-slot="attachment-row"]');
  await expect(rows).toHaveCount(2);
  for (const [index, name] of [pdfName, mdName].entries()) {
    await expect(
      rows.nth(index).getByRole("button", { name: `Download ${name}` }),
    ).toBeVisible();
  }
  const readPositions = () =>
    rows.evaluateAll((elements) => {
      const [first, second] = elements.map((el) => el.getBoundingClientRect());
      if (!first || !second) throw Error("Expected two attachment rows.");
      const scrollers = [];
      for (
        let parent = elements[0]?.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (parent.scrollHeight > parent.clientHeight)
          scrollers.push({
            top: parent.scrollTop,
            height: parent.clientHeight,
            total: parent.scrollHeight,
          });
      }
      return {
        first: first.toJSON(),
        second: second.toJSON(),
        gap: second.top - first.bottom,
        scrollers,
      };
    });
  try {
    await expect
      .poll(async () => (await readPositions()).gap)
      .toBeGreaterThanOrEqual(-1);
    const positions = await readPositions();
    expect(positions.gap).toBeLessThan(positions.first.height / 2);
  } finally {
    await writeFile(
      test.info().outputPath(stage + "-rows.json"),
      JSON.stringify(await readPositions(), null, 2),
    );
  }
}

test("two selected attachments keep their rows through upload, composition and posting", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const author = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  let releaseUpload: (() => void) | undefined;
  try {
    await setupAccounts(author.request, reader.request, modelProvider);
    const [general] = await invoke(author.request, c.listChannels, {
      joinedOnly: true,
    });
    if (!general) throw Error("Expected the general channel.");
    await invoke(reader.request, c.joinChannel, { channelId: general.id });
    const page = await author.newPage();
    await page.goto(`/#/channel/${general.id}`);
    const editor = page
      .locator(".work-markdown-editor-content[contenteditable=true]")
      .last();
    await expect(editor).toBeVisible();
    const pdf = await readFile(
      new URL(
        "../../packages/ui/src/screens/plugin/samples/안내서.pdf",
        import.meta.url,
      ),
    );
    const markdown = Buffer.from("# 기획 초안\n\n검토할 내용입니다.\n");
    const held = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    await page.route("**/api/commands/attachment.upload", async (route) => {
      if (route.request().postDataJSON().name === pdfName) await held;
      await route.continue();
    });
    await page
      .getByRole("button", { name: "Attach", exact: true })
      .last()
      .click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Upload from computer" }).click();
    await (await chooser).setFiles([
      { name: pdfName, mimeType: "application/pdf", buffer: pdf },
      { name: mdName, mimeType: "text/markdown", buffer: markdown },
    ]);
    const queue = page.getByRole("list", { name: "Attachments" });
    // The held PDF shows its progress in the upload list, and the finished
    // Markdown file is already in the body (01 I-18).
    await expect(
      queue.getByLabel(`Uploading ${pdfName}`, { exact: true }),
    ).toBeVisible();
    await expect(
      editor.getByRole("button", { name: `Download ${mdName}` }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("upload.png") });
    releaseUpload?.();
    await expectOrderedRows(editor, "composer");
    await page.screenshot({ path: test.info().outputPath("composer.png") });
    await page
      .getByRole("button", { name: "Send", exact: true })
      .last()
      .click();
    const posted = page
      .locator(".work-markdown-body:not([contenteditable=true])")
      .filter({ hasText: pdfName })
      .last();
    await expectOrderedRows(posted, "author");
    const observer = await reader.newPage();
    await observer.goto(`/#/channel/${general.id}`);
    const body = observer
      .locator(".work-markdown-body:not([contenteditable=true])")
      .filter({ hasText: pdfName })
      .last();
    await expectOrderedRows(body, "reader");
    await observer.screenshot({
      path: test.info().outputPath("published.png"),
    });
    const saved = observer.waitForEvent("download");
    await body.getByRole("button", { name: `Download ${mdName}` }).click();
    const download = await saved;
    expect(download.suggestedFilename()).toBe(mdName);
    const path = await download.path();
    if (!path) throw Error("Missing download");
    expect(await readFile(path)).toEqual(markdown);
  } finally {
    releaseUpload?.();
    await author.close();
    await reader.close();
  }
});
