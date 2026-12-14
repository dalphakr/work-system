import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  type Browser,
  expect,
  type Locator,
  type TestInfo,
} from "@playwright/test";
import {
  attachmentChunkBytes,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";

async function painted(canvas: Locator) {
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const sample = document.createElement("canvas");
        sample.width = 96;
        sample.height = 120;
        const context = sample.getContext("2d");
        if (!context) return false;
        context.drawImage(el, 0, 0, sample.width, sample.height);
        const pixels = context.getImageData(
          0,
          0,
          sample.width,
          sample.height,
        ).data;
        return pixels.some(
          (value, i) => i % 4 === 0 && value < 160 && pixels[i + 3] === 255,
        );
      }),
    )
    .toBe(true);
}

async function verifyAttachmentTabs(
  {
    browser,
    workspaceURL,
    modelProvider,
  }: {
    browser: Browser;
    workspaceURL: string;
    modelProvider: Parameters<typeof setupAccounts>[2];
  },
  info: TestInfo,
  move: "drag" | "menu",
  disableAtomicMove = false,
) {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Tab attachments",
    });
    const pdf = "안내서.pdf";
    const md =
      "검수용으로 작성한 긴 문서 제목과 여러 단계의 변경 사항 및 검토할 항목.md";
    const marker = "Markdown attachment survives reselection";
    const files = [
      [
        pdf,
        await readFile(
          new URL(
            "../../../packages/ui/src/screens/plugin/samples/안내서.pdf",
            import.meta.url,
          ),
        ),
      ],
      [md, Buffer.from("# " + marker)],
    ] as const;
    const links: string[] = [];
    for (const [name, bytes] of files) {
      const id = randomUUID();
      for (
        let offset = 0;
        offset < bytes.length;
        offset += attachmentChunkBytes
      ) {
        const chunk = bytes.subarray(offset, offset + attachmentChunkBytes);
        await invoke(owner.request, c.upload, {
          id,
          name,
          size: bytes.length,
          offset,
          data: chunk.toString("base64"),
        });
      }
      links.push("[" + name + "](attachment://" + id + ")");
    }
    const post = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: links.join("\n\n"),
    });
    const page = await owner.newPage();
    if (disableAtomicMove)
      await page.addInitScript(() => {
        Object.defineProperty(Element.prototype, "moveBefore", {
          configurable: true,
          value: undefined,
        });
      });
    await page.goto("/#/thread/" + post.id);
    const atomicMove = await page.evaluate(
      () => typeof Element.prototype.moveBefore === "function",
    );
    const open = (name: string) =>
      page.getByRole("button", { name: "Open " + name, exact: true });
    const tab = (name: string) =>
      page.locator(".ws-top").getByRole("button", { name, exact: true });
    const panes = page.locator(".ws-pane:visible");
    const viewer = (pane: Locator) =>
      pane
        .frameLocator("iframe:visible")
        .frameLocator('iframe[title="Plugin content"]');
    await open(pdf).click();
    await expect(panes).toHaveCount(2);
    await painted(viewer(panes.nth(1)).locator("canvas").first());
    await tab(pdf).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Separate tabs" }).click();
    await expect(panes).toHaveCount(1);
    const original = page
      .locator(".ws-top .ws-tab")
      .first()
      .getByRole("button")
      .first();
    await original.click();
    await open(md).click();
    await expect(
      viewer(panes.nth(1)).getByText(marker, { exact: true }),
    ).toBeVisible();
    await tab(md).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Separate tabs" }).click();
    await tab(pdf).click();
    await painted(viewer(panes).locator("canvas").first());
    const pdfPages = viewer(panes).getByRole("region", { name: "PDF pages" });
    const outer = await panes.locator("iframe:visible").elementHandle();
    const documentRoot = await viewer(panes).locator("html").elementHandle();
    if (!outer || !documentRoot) throw Error("Missing installed PDF frame");
    // Selectable text is painted over the canvas. Click the page as a reader
    // would, allowing either its text layer or its canvas to receive the hit.
    await pdfPages.locator("[data-pdf-page]").first().click();
    await expect(pdfPages).toBeFocused();
    await page.keyboard.press("End");
    const badge = '[data-slot="file-pdf"] > p';
    await expect(viewer(panes).locator(badge)).toHaveText("3 / 3");
    await expect(page).toHaveURL(/%22page%22%3A3(?:%7D|%2C)/);
    expect(
      await viewer(panes)
        .locator("html")
        .evaluate((el, original) => el === original, documentRoot),
    ).toBe(true);
    await expect(pdfPages).toBeFocused();
    const header = panes.locator("[data-frame-menu-header] header").first();
    const bar = page.getByRole("toolbar", { name: "Floating tabs" });
    if (move === "menu") {
      await tab(pdf).click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Move to floating tab" })
        .click();
    } else {
      const from = await header.boundingBox();
      const to = await bar.boundingBox();
      if (!from || !to) throw Error("Missing file header or floating tab list");
      // The middle of the file header is clear of the sidebar separator and actions.
      const start = {
        x: from.x + from.width / 2,
        y: from.y + from.height / 2,
      };
      expect(
        await header.evaluate((node, { x, y }) => {
          const hit = document.elementFromPoint(x, y);
          return node.contains(hit) && !hit?.closest("button, a");
        }, start),
      ).toBe(true);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width * 0.9, to.y + to.height / 2, {
        steps: 18,
      });
      await page.mouse.up();
    }
    const floating = page.locator('[data-slot="floating-tab-window"]:visible');
    await expect(floating).toBeVisible();
    await expect(viewer(floating).locator(badge)).toHaveText("3 / 3");
    const floatingPage = viewer(floating).locator(
      'canvas[aria-label="Page 3"]',
    );
    await expect(floatingPage).toBeInViewport({ ratio: 0.1 });
    await painted(floatingPage);
    if (atomicMove) {
      expect(
        await floating
          .locator("iframe:visible")
          .evaluate((el, original) => el === original, outer),
      ).toBe(true);
      expect(
        await viewer(floating)
          .locator("html")
          .evaluate((el, original) => el === original, documentRoot),
      ).toBe(true);
    }
    await page.screenshot({
      path: info.outputPath("floating-pdf-page-3.png"),
    });
    await bar
      .getByRole("button", { name: pdf, exact: true })
      .click({ button: "right" });
    await chooseOpenPlacement(page, "New tab");
    await expect(viewer(panes).locator(badge)).toHaveText("3 / 3");
    const returnedPage = viewer(panes).locator('canvas[aria-label="Page 3"]');
    await expect(returnedPage).toBeInViewport({ ratio: 0.1 });
    await painted(returnedPage);
    if (atomicMove)
      expect(
        await viewer(panes)
          .locator("html")
          .evaluate((el, original) => el === original, documentRoot),
      ).toBe(true);
    await page.screenshot({ path: info.outputPath("pdf-restored.png") });
    await pdfPages.locator("[data-pdf-page]").nth(2).click();
    await expect(pdfPages).toBeFocused();
    await page.keyboard.press("Home");
    await expect(viewer(panes).locator(badge)).toHaveText("1 / 3");
    await painted(viewer(panes).locator('canvas[aria-label="Page 1"]'));
    await page.keyboard.press("End");
    await expect(viewer(panes).locator(badge)).toHaveText("3 / 3");
    await expect(page).toHaveURL(/%22page%22%3A3(?:%7D|%2C)/);
    await tab(md).click();
    await expect(
      viewer(panes).getByText(marker, { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("markdown-restored.png") });
    await original.click();
    await open(md).click();
    await expect(panes).toHaveCount(2);
    await expect(
      viewer(panes.nth(1)).getByText(marker, { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".ws-top [data-tab-item]")).toHaveCount(3);
    // Remove the duplicate file pane before checking the standalone tab list.
    await page
      .locator(".ws-top .ws-tab[data-split]")
      .getByRole("button", { name: `Close ${md}`, exact: true })
      .click();
    await tab(md).click();
    await expect(panes).toHaveCount(1);
    await expect(
      viewer(panes).getByText(marker, { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Control+T");
    const vertical = page.locator('[data-tab-list="vertical"]');
    const current = vertical.getByRole("button", { name: md, exact: true });
    await expect(current).toBeFocused();
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 710) {
        await expect(
          page.getByRole("button", { name: "Expand sidebar", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Control+T");
        await expect(current).toBeFocused();
      }
      await expect(current).toBeVisible();
      const geometry = await vertical.evaluate((list) => {
        const rows = [...list.querySelectorAll<HTMLElement>("[data-tab-item]")];
        return {
          overflow: list.scrollWidth - list.clientWidth,
          full: rows.every((row) => {
            const segment = row.querySelector("[data-slot=tab] > div");
            const close = row.querySelector('button[aria-label^="Close "]');
            return (
              segment &&
              close &&
              Math.abs(
                row.getBoundingClientRect().width -
                  segment.getBoundingClientRect().width,
              ) < 2 &&
              close.getBoundingClientRect().right <=
                row.getBoundingClientRect().right
            );
          }),
        };
      });
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      expect(geometry.full).toBe(true);
      await page.screenshot({
        path: info.outputPath("vertical-" + width + ".png"),
      });
    }
    await page
      .getByRole("button", { name: "Tabs", exact: true })
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Open Tabs" }),
    ).toBeVisible();
    await page
      .getByRole("menuitem", { name: "Switch to horizontal tabs" })
      .click();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Dismiss sidebar" }),
    ).toHaveCount(0);
    await expect(tab(md)).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".ws-top .ws-tab")).toHaveCount(3);
    await expect(
      viewer(panes).getByText(marker, { exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all([owner.close(), reader.close()]);
  }
}

for (const [name, move, disableAtomicMove] of [
  ["menu", "menu", false],
  ["drag", "drag", false],
  ["menu without atomic DOM moves", "menu", true],
] as const)
  test(`attachment tabs preserve the PDF when moved by ${name}`, async ({
    browser,
    workspaceURL,
    modelProvider,
  }, info) => {
    await verifyAttachmentTabs(
      { browser, workspaceURL, modelProvider },
      info,
      move,
      disableAtomicMove,
    );
  });

test("thread attachments use the right pane only from a single or left main frame", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Attachment placements",
    });
    async function upload(name: string, bytes: Buffer) {
      const id = randomUUID();
      for (
        let offset = 0;
        offset < bytes.length;
        offset += attachmentChunkBytes
      ) {
        await invoke(owner.request, c.upload, {
          id,
          name,
          size: bytes.length,
          offset,
          data: bytes
            .subarray(offset, offset + attachmentChunkBytes)
            .toString("base64"),
        });
      }
      return { id, link: `[${name}](attachment://${id})` };
    }
    const pdf = "안내서.pdf";
    const txt = "published-notes.txt";
    const marker = "Unique text from the posted attachment";
    const sourcePdf = await upload(
      pdf,
      await readFile(
        new URL(
          "../../../packages/ui/src/screens/plugin/samples/안내서.pdf",
          import.meta.url,
        ),
      ),
    );
    const sourceTxt = await upload(txt, Buffer.from(marker));
    const post = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: `Attachment placement fixture

${sourcePdf.link}

${sourceTxt.link}`,
    });
    async function otherThread(place: "Right" | "Floating" | "Drawer") {
      const name = `${place.toLowerCase()}-notes.txt`;
      const body = `${place} attachment thread`;
      const text = `Contents from the ${place} attachment`;
      const { link } = await upload(name, Buffer.from(text));
      const { id } = await invoke(owner.request, c.createThread, {
        channelId: channel.id,
        body: `${body}

${link}`,
      });
      return { id, body, name, text };
    }
    const rightThread = await otherThread("Right");
    const floatingThread = await otherThread("Floating");
    const drawerThread = await otherThread("Drawer");
    const page = await owner.newPage();
    const check = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    let textOpens = 0;
    let textChunkReads = 0;
    await page.route(
      "**/api/commands/plugin.resolveAttachment",
      async (route) => {
        const input = route.request().postDataJSON();
        if (input?.attachmentId === sourcePdf.id) await check.promise;
        if (input?.attachmentId === sourceTxt.id && input.includeSmallText) {
          textOpens++;
          await read.promise;
        }
        await route.continue();
      },
    );
    await page.route("**/api/commands/attachment.read", async (route) => {
      if (route.request().postDataJSON()?.id === sourceTxt.id) textChunkReads++;
      await route.continue();
    });
    const tabs = page.locator(".ws-top [data-tab-item]");
    const panes = page.locator(".ws-pane:visible");
    const left = panes.first();
    const right = panes.nth(1);
    const output = right
      .frameLocator("iframe:visible")
      .frameLocator('iframe[title="Plugin content"]');
    const composer = (scope: Locator) =>
      scope.getByRole("textbox", { name: "Reply...", exact: true });
    const open = (scope: Locator, name: string) =>
      scope.getByRole("button", { name: `Open ${name}`, exact: true });
    const save = (name: string) =>
      page.screenshot({ animations: "disabled", path: info.outputPath(name) });
    const back = page.getByRole("button", { name: "Back", exact: true });
    const openAddressInNewTab = async (address: string) => {
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page.goto(address);
    };
    const openChannel = () => openAddressInNewTab(`/#/channel/${channel.id}`);
    const rowLink = (body: string) =>
      left
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: body })
        .getByRole("link", { name: "Open thread details" });
    const draft = "Unsent source thread draft";
    try {
      await page.goto(`/#/thread/${post.id}`);
      await composer(left).fill(draft);
      await expect(panes).toHaveCount(1);
      const initialGroups = await tabs.count();
      await open(left, pdf).click();
      await expect(
        left.getByText("Opening file…", { exact: true }),
      ).toBeVisible();
      await save("pdf-resolution-pending.png");
      check.resolve();
      await expect(panes).toHaveCount(2);
      await expect(tabs).toHaveCount(initialGroups);
      const pageOne = output.locator('canvas[aria-label="Page 1"]');
      await painted(pageOne);
      const pages = output.getByRole("region", { name: "PDF pages" });
      await pages.locator("[data-pdf-page]").first().click();
      await expect(pages).toBeFocused();
      await page.keyboard.press("End");
      const badge = '[data-slot="file-pdf"] > p';
      await expect(output.locator(badge)).toHaveText("3 / 3");
      await open(left, txt).click();
      await expect(right.locator('[data-slot="file-skeleton"]')).toBeVisible();
      await expect(tabs).toHaveCount(initialGroups);
      await expect(composer(left)).toHaveText(draft);
      await save("1424-txt-loading-in-existing-split.png");
      read.resolve();
      await expect(right.getByText(marker, { exact: true })).toBeVisible();
      expect(textOpens).toBe(1);
      expect(textChunkReads).toBe(0);
      await back.click();
      await expect(output.locator(badge)).toHaveText("3 / 3");

      await openChannel();
      await rowLink(rightThread.body).click({ button: "right" });
      await chooseOpenPlacement(page, "Split view");
      await expect(open(right, rightThread.name)).toBeVisible();
      const rightGroups = await tabs.count();
      await open(right, rightThread.name).click();
      await expect(tabs).toHaveCount(rightGroups + 1);
      await expect(panes).toHaveCount(1);
      await expect(
        left.getByText(rightThread.text, { exact: true }),
      ).toBeVisible();
      await save("1424-existing-right-source-opens-new-tab.png");

      await openAddressInNewTab(`/#/thread/${floatingThread.id}`);
      const threadTab = page.locator(".ws-top").getByRole("button", {
        name: new RegExp(`^(?:Owner )?${floatingThread.body}$`),
      });
      await threadTab.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: /^Move to floating tab/ })
        .click();
      const floating = page.locator(
        '[data-slot="floating-tab-window"]:visible',
      );
      await page.setViewportSize({ width: 710, height: 900 });
      await expect(open(floating, floatingThread.name)).toBeVisible();
      await composer(floating).fill(draft);
      const floatingGroups = await tabs.count();
      await open(floating, floatingThread.name).click();
      await expect(tabs).toHaveCount(floatingGroups + 1);
      await expect(floating).toBeVisible();
      await expect(composer(floating)).toHaveText(draft);
      await save("710-existing-floating-source-stays-open.png");
      await floating
        .getByRole("button", { name: "Minimize", exact: true })
        .click();
      await expect(panes).toHaveCount(1);
      await expect(
        left.getByText(floatingThread.text, { exact: true }),
      ).toBeVisible();

      await openChannel();
      await page.setViewportSize({ width: 480, height: 900 });
      await rowLink(drawerThread.body).click({
        button: "right",
        position: { x: 8, y: 8 },
      });
      await chooseOpenPlacement(page, "Drawer");
      const drawer = page.locator('[data-slot="drawer-tab"]:visible');
      await expect(open(drawer, drawerThread.name)).toBeVisible();
      await composer(drawer).fill(draft);
      const drawerGroups = await tabs.count();
      await open(drawer, drawerThread.name).click();
      await expect(tabs).toHaveCount(drawerGroups);
      await expect(drawer).toBeVisible();
      await expect(composer(drawer)).toHaveText(draft);
      await save("480-existing-drawer-source-stays-open.png");
      await drawer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(
        right.getByText(drawerThread.text, { exact: true }),
      ).toBeVisible();
      await save("480-file-after-explicit-drawer-close.png");
    } finally {
      check.resolve();
      read.resolve();
    }
  } finally {
    await Promise.all([owner.close(), reader.close()]);
  }
});
