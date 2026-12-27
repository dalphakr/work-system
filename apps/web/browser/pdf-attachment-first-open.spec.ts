import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import {
  attachmentChunkBytes,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("first open distinguishes PDF loading, unreadable content and a retryable attachment read", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  test.slow();
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const resume = Promise.withResolvers<void>();
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { id: channelId } = await invoke(owner.request, c.createChannel, {
      name: "PDF attachments",
    });
    const valid = await readFile(
      new URL(
        "../../../packages/ui/src/screens/plugin/samples/안내서.pdf",
        import.meta.url,
      ),
    );
    const broken = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n");
    const files = [
      { id: randomUUID(), name: "valid.pdf", bytes: valid },
      { id: randomUUID(), name: "incomplete.pdf", bytes: broken },
      { id: randomUUID(), name: "retry.pdf", bytes: valid },
      {
        id: randomUUID(),
        name: "locked.pdf",
        bytes: await readFile(
          new URL("./fixtures/locked.pdf", import.meta.url),
        ),
      },
      {
        id: randomUUID(),
        name: "mixed-pages.pdf",
        bytes: await readFile(
          new URL("./fixtures/mixed-pages.pdf", import.meta.url),
        ),
      },
    ];
    for (const { id, name, bytes } of files) {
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
    }
    const post = await invoke(owner.request, c.createThread, {
      channelId,
      body: files
        .map(({ id, name }) => `[${name}](attachment://${id})`)
        .join("\n\n"),
    });
    const page = await owner.newPage();
    let failOnce = true;
    let opening: string | undefined;
    await page.route("**/api/commands/plugin.readResource", async (route) => {
      const { uri } = route.request().postDataJSON();
      if (opening === files[0].name && uri === `attachment://${files[0].id}`)
        await resume.promise;
      if (
        opening === files[2].name &&
        uri === `attachment://${files[2].id}` &&
        failOnce
      ) {
        failOnce = false;
        return route.fulfill({
          status: 503,
          json: {
            error: { code: "unavailable", message: "Temporarily unavailable." },
          },
        });
      }
      await route.continue();
    });
    await page.goto("/#/thread/" + post.id);
    const viewer = page
      .locator(".ws-pane:visible")
      .last()
      .frameLocator("iframe:visible")
      .frameLocator('iframe[title="Plugin content"]');
    const threadTab = page
      .locator(".ws-top .ws-tab")
      .first()
      .getByRole("button")
      .first();
    const open = async (name: string) => {
      await threadTab.click();
      const preview = page.getByRole("region", { name, exact: true });
      // The inline preview and the open file read the same URI. Inject the
      // delayed/failed read only after the inline preview has finished.
      if (name === "valid.pdf" || name === "retry.pdf") {
        await expect(
          preview
            .frameLocator("iframe:visible")
            .frameLocator('iframe[title="Plugin content"]')
            .locator("canvas")
            .first(),
        ).toBeVisible();
      }
      opening = name;
      await preview.getByRole("button", { name, exact: true }).click();
    };
    const pages = viewer.getByRole("region", { name: "PDF pages" });
    await open("valid.pdf");
    await expect(viewer.getByRole("status")).toHaveText("Loading PDF…");
    resume.resolve();
    const footer = viewer.locator('[data-slot="file-pdf"] > p');
    await expect(footer).toHaveText("1 / 3");
    const first = pages.locator('canvas[aria-label="Page 1"]');
    const last = pages.locator('canvas[aria-label="Page 3"]');
    await first.click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Control+f");
    const find = viewer.getByRole("searchbox", { name: "Find in PDF" });
    await find.fill("배포 후 확인");
    await find.press("Enter");
    const selection = () =>
      pages.evaluate((el) => el.ownerDocument.getSelection()?.toString());
    await expect.poll(selection).toBe("배포 후 확인");
    await expect(last).toBeInViewport();
    // A single fill cannot catch WebKit losing the caret after one input.
    await find.selectText();
    await find.pressSequentially("pra-001");
    await expect(find).toHaveValue("pra-001");
    await find.press("Enter");
    await expect.poll(selection).toBe("PRA-001");
    await expect(first).toBeInViewport();
    await find.press("Shift+Enter");
    await expect(last).toBeInViewport();
    await find.press("Escape");
    await expect(find).toHaveCount(0);
    await expect.poll(selection).toBe("");
    await page.keyboard.press("Meta+f");
    await expect(find).toHaveValue("pra-001");
    await expect(find).toBeFocused();
    expect(
      await find.evaluate(
        (el) =>
          el instanceof HTMLInputElement && [
            el.selectionStart,
            el.selectionEnd,
          ],
      ),
    ).toEqual([0, 7]);
    await find.press("Escape");
    await expect(pages).toBeFocused();
    const width = () =>
      first.evaluate((element) => element.getBoundingClientRect().width);
    const offset = () => pages.evaluate((el) => el.scrollTop);
    await page.keyboard.press("Home");
    await expect.poll(offset).toBe(0);
    const initial = await width();
    await page.keyboard.press("Control+=");
    await expect.poll(width).toBeGreaterThan(initial);
    const zoomMenu = viewer.getByRole("button", { name: "Zoom", exact: true });
    const setZoom = async (percent: number) => {
      await zoomMenu.click();
      await viewer
        .getByRole("menuitemcheckbox", { name: `${percent}%`, exact: true })
        .click();
      await expect(zoomMenu).toHaveText(`${percent}%`);
    };
    // Ensure even a small sheet overflows at the host's desktop width.
    await setZoom(200);
    await expect.poll(width).toBe(initial * 2);
    const enlarged = await width();
    const position = () =>
      pages.evaluate((el) => {
        const api: unknown = Reflect.get(
          el.ownerDocument.defaultView ?? {},
          "openai",
        );
        if (!api || typeof api !== "object") return;
        return Reflect.get(api, "widgetState");
      });
    const left = () => pages.evaluate((el) => el.scrollLeft);
    await pages.hover();
    await page.mouse.wheel(90, 0);
    await expect.poll(left).toBeGreaterThan(0);
    await expect.poll(offset).toBe(0);
    const horizontal = await left();
    await expect.poll(position).toMatchObject({
      page: 1,
      zoom: 2,
      atTop: true,
      x: expect.any(Number),
    });
    await expect.poll(async () => (await position())?.x).toBeGreaterThan(0);
    await page.reload();
    await expect.poll(width).toBe(enlarged);
    await expect.poll(left).toBe(horizontal);
    await expect.poll(offset).toBe(0);
    await pages.hover();
    await page.mouse.wheel(0, 165);
    await expect.poll(offset).toBe(165);
    const top = await offset();
    await expect.poll(position).toMatchObject({ zoom: 2, atTop: false });
    await page.reload();
    await expect.poll(width).toBe(enlarged);
    await expect
      .poll(async () => Math.abs((await offset()) - top))
      .toBeLessThan(3);
    await pages.focus();
    const viewport = () =>
      pages.evaluate(async (el) => {
        // Check after ResizeObserver has had a chance to restore an anchor.
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return [el.scrollLeft, el.scrollTop, el.clientHeight] as const;
      });
    const [x, y, height] = await viewport();
    await page.keyboard.press("Control+f");
    await expect(find).toBeFocused();
    await expect.poll(viewport).toEqual([x, y, height - 40]);
    await find.press("Escape");
    await expect.poll(viewport).toEqual([x, y, height]);
    await page.keyboard.press("Control+0");
    await expect.poll(width).toBe(initial);
    // The second sheet is half as high as it is wide. Top-aligning it
    // used to save the following rotated page, discarding zoom on reload.
    const size = { width: 1280, height: 1100 };
    await page.setViewportSize(size);
    // On macOS, Chrome can clip iframe input below its native content area.
    if (
      process.platform === "darwin" &&
      browser.browserType().name() === "chromium" &&
      info.project.use.channel === "chrome"
    ) {
      const session = await owner.newCDPSession(page);
      try {
        const { windowId } = await session.send("Browser.getWindowForTarget");
        await session.send("Browser.setContentsSize", { windowId, ...size });
      } finally {
        await session.detach();
      }
    }
    for (const [file, needle, target, count, zoom] of [
      ["valid.pdf", "배포 후 확인", 3, 3, 1.25],
      ["mixed-pages.pdf", "Reading reference 2 /", 2, 7, 0.75],
    ] as const) {
      if (file === "mixed-pages.pdf") await open(file);
      await expect(footer).toHaveText(`1 / ${count}`);
      await setZoom(zoom * 100);
      await expect.poll(position).toMatchObject({ zoom });
      await pages.focus();
      await page.keyboard.press("Control+f");
      if (file === "mixed-pages.pdf") {
        // Insert in the middle, then finish the final syllable with one
        // Enter (IME keydown, native commit, keyup). Never send another Enter
        // until the first result has been selected.
        const field = await find.elementHandle();
        const inputState = () =>
          field.evaluate((node) => {
            if (!(node instanceof HTMLInputElement))
              throw new Error("Expected a search input");
            return {
              focused: node.ownerDocument.activeElement === node,
              value: node.value,
              // The browser owns the live value. React must not mirror each
              // composition update into the input's default value.
              initial: node.defaultValue,
              caret: [node.selectionStart, node.selectionEnd],
            };
          });
        await find.fill("한글 문서 색");
        await find.press("ArrowLeft");
        if (browser.browserType().name() === "chromium") {
          const middle = await owner.newCDPSession(page);
          try {
            for (const text of ["ㄱ", "거", "검", "거", "검"]) {
              await middle.send("Input.imeSetComposition", {
                text,
                selectionStart: 1,
                selectionEnd: 1,
              });
              expect(await inputState()).toEqual({
                focused: true,
                value: `한글 문서 ${text}색`,
                initial: "",
                caret: [7, 7],
              });
            }
            await middle.send("Input.insertText", { text: "검" });
          } finally {
            await middle.detach();
          }
        } else {
          await page.keyboard.insertText("검");
        }
        expect(await inputState()).toEqual({
          focused: true,
          value: "한글 문서 검색",
          initial: "",
          caret: [7, 7],
        });
        // End scrolls the page on macOS WebKit. The last syllable is one step away.
        await find.press("ArrowRight");
        expect((await inputState()).caret).toEqual([8, 8]);
        await find.press("Backspace");
        await expect(find).toHaveValue("한글 문서 검");
        const ime =
          browser.browserType().name() === "chromium"
            ? await owner.newCDPSession(page)
            : null;
        try {
          if (ime) {
            for (const text of ["ㅅ", "새", "색", "새", "색"]) {
              await ime.send("Input.imeSetComposition", {
                text,
                selectionStart: 1,
                selectionEnd: 1,
              });
              expect(await inputState()).toEqual({
                focused: true,
                value: `한글 문서 검${text}`,
                initial: "",
                caret: [8, 8],
              });
            }
          } else {
            await page.keyboard.insertText("색");
          }
          await find.dispatchEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 229,
            isComposing: true,
          });
          if (ime) await ime.send("Input.insertText", { text: "색" });
          await find.dispatchEvent("keyup", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
          });
        } finally {
          await ime?.detach();
        }
        await expect(find).toHaveValue("한글 문서 검색");
        await expect.poll(selection).toBe("한글 문서 검색");
        const count = viewer.locator("#pdf-find-status");
        await expect(count).toHaveText("1/6");
        await find.press("Enter");
        await expect(count).toHaveText("2/6");

        // Some engines still mark the release as composing. Neither the
        // composition flags nor key repeats should swallow or double a step.
        const composing = { isComposing: true, keyCode: 229 };
        await find.dispatchEvent("keydown", { key: "Escape", ...composing });
        await find.dispatchEvent("keydown", {
          code: "KeyG",
          metaKey: true,
          ...composing,
        });
        const enter = { key: "Enter", code: "Enter", ...composing };
        await find.dispatchEvent("keydown", enter);
        await find.dispatchEvent("keydown", { ...enter, repeat: true });
        await expect(count).toHaveText("2/6");
        await find.dispatchEvent("keyup", { ...enter, keyCode: 13 });
        await expect(count).toHaveText("3/6");
        await find.press("Shift+Enter");
        await expect(count).toHaveText("2/6");
        await find.press("Meta+g");
        await expect(count).toHaveText("3/6");
        await find.press("Meta+Shift+g");
        await expect(count).toHaveText("2/6");
        await expect(find).toHaveValue("한글 문서 검색");
        // A deliberate repeated syllable must not be deduplicated either.
        await find.fill("검검");
        expect(await inputState()).toEqual({
          focused: true,
          value: "검검",
          initial: "",
          caret: [2, 2],
        });
        await field.dispose();
      }
      await find.fill(needle);
      await find.press("Enter");
      await expect.poll(selection).toBe(needle);
      const sheet = pages.locator(`[data-pdf-page="${target}"]`);
      const targetWidth = () =>
        sheet.evaluate((el) => el.getBoundingClientRect().width);
      const zoomed = await targetWidth();
      if (target === 2) {
        expect(
          await sheet.evaluate(
            (el: HTMLDivElement) =>
              el.offsetHeight < (el.closest("section")?.clientHeight ?? 0) / 2,
          ),
        ).toBe(true);
      }
      await expect(footer).toHaveText(`${target} / ${count}`);
      await expect.poll(position).toMatchObject({ page: target, zoom });
      await page.reload();
      await expect.poll(targetWidth).toBe(zoomed);
      await expect(footer).toHaveText(`${target} / ${count}`);
      await expect(sheet).toBeInViewport();
      await expect(sheet).toContainText(needle);
    }
    await pages.hover();
    await page.mouse.wheel(0, 440);
    await expect(footer).toHaveText("3 / 7");
    await expect.poll(position).toMatchObject({ page: 3, zoom: 0.75 });
    await page.reload();
    await expect(footer).toHaveText("3 / 7");
    await open("incomplete.pdf");
    const alert = viewer.getByRole("alert");
    await expect(alert).toContainText("This file is damaged or isn't a PDF.");
    await expect(alert).toContainText("choose Download from this tab");
    await expect(
      alert.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("damaged-attachment.png") });
    const pending = page.waitForEvent("download");
    await page
      .locator(".ws-pane:visible")
      .last()
      .getByRole("button", { name: "Download", exact: true })
      .click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe("incomplete.pdf");
    const saved = info.outputPath("downloaded-original.pdf");
    await download.saveAs(saved);
    expect(await readFile(saved)).toEqual(broken);
    await open("locked.pdf");
    await expect(alert).toContainText("This PDF is password-protected.");
    await expect(
      alert.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await open("retry.pdf");
    await expect(alert).toContainText("Couldn't read this PDF.");
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(footer).toHaveText("1 / 3");
    await expect(first).toBeInViewport();
    const field = viewer.getByRole("textbox", { name: "Page", exact: true });
    await field.fill("99");
    await field.press("Enter");
    await expect(field).toHaveValue("3");
    await expect(last).toBeInViewport();
    await field.fill("1");
    await field.press("Escape");
    await expect(field).toHaveValue("3");
    const chooseView = async (name: string) => {
      await viewer.getByRole("button", { name: "View", exact: true }).click();
      await viewer.getByRole("menuitemcheckbox", { name, exact: true }).click();
    };
    await chooseView("Two pages");
    await field.fill("2");
    await field.press("Enter");
    await expect(field).toHaveValue("1");
    await expect(first).toBeInViewport();
    await expect(pages.locator('canvas[aria-label="Page 2"]')).toBeInViewport();
    await chooseView("Single page");
    await expect(pages.locator("[data-pdf-page]")).toHaveCount(1);
    await pages.focus();
    await page.keyboard.press("Control+]");
    await expect
      .poll(() => first.evaluate((el) => el.clientWidth > el.clientHeight))
      .toBe(true);
    await chooseView("Continuous scroll");
    await expect(footer).toHaveText("1 / 3");
  } finally {
    resume.resolve();
    await Promise.all([owner.close(), reader.close()]);
  }
});

test("PDF keeps the current filter while the list loads and through a retry", async ({
  page,
  workspaceURL,
  modelProvider,
}) => {
  const setup = async (name: string, data: unknown) => {
    const response = await page.request.post(
      workspaceURL + "/api/commands/" + name,
      { data },
    );
    expect(response.ok()).toBe(true);
  };
  await setup("setup.createOwner", {
    workspaceName: "QA",
    name: "Reader",
    email: "reader@example.test",
    password: randomUUID(),
  });
  await setup("workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Test model",
    apiKey: modelProvider.key,
  });
  const gate = Promise.withResolvers<void>();
  const projectId = randomUUID();
  let reads = 0;
  let retrying = false;
  await page.route("**/api/commands/plugin.hostCommand", async (route) => {
    if (route.request().postDataJSON().name !== "customFile.list")
      return route.continue();
    reads++;
    if (!retrying) {
      await gate.promise;
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Try later." } },
      });
    }
    const items = ["한국 안내서.PDF", "Quarterly.pdf"].map((name) => ({
      name,
      path: name,
      source: "remote",
      projectName: "Libraries",
      projectId,
      projectIdentifier: "LIB",
      kind: "file",
      modifiedAt: new Date().toISOString(),
      resourceUri: "ws-file://" + projectId + "/" + encodeURIComponent(name),
      location: { type: "file", projectId, path: name, source: "remote" },
    }));
    return route.fulfill({ json: { items } });
  });
  try {
    await page.goto(workspaceURL);
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page.getByRole("button", { name: "PDF", exact: true }).click();
    const viewer = page
      .frameLocator("iframe:visible")
      .last()
      .frameLocator('iframe[title="Plugin content"]');
    const input = viewer.getByRole("searchbox");
    await input.fill("안내");
    gate.resolve();
    const retry = viewer.getByRole("button", { name: /retry|try again/i });
    await expect(retry).toBeVisible();
    retrying = true;
    await retry.click();
    await expect(input).toHaveValue("안내");
    const korean = viewer.getByRole("link", {
      name: "한국 안내서.PDF",
      exact: true,
    });
    const english = viewer.getByRole("link", {
      name: "Quarterly.pdf",
      exact: true,
    });
    await expect(korean).toBeVisible();
    await expect(english).toHaveCount(0);
    await input.fill("QUART");
    await expect(english).toBeVisible();
    await expect(korean).toHaveCount(0);
    expect(reads).toBe(2);
  } finally {
    gate.resolve();
  }
});

// A small uncompressed attachment with 12 words and 4518 individual hits.
// Shift+Enter reaches a four-digit index without thousands of keystrokes.
function countAttachment() {
  const lines = [
    "pair ".repeat(12),
    ...Array(50).fill("x".repeat(90)),
    "x".repeat(18),
  ];
  const content = `BT /F1 9 Tf 12 TL 25 760 Td (${lines.join(") Tj T* (")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const entries = objects.map((body, i) => {
    const offset = String(pdf.length).padStart(10, "0");
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const size = objects.length + 1;
  return Buffer.from(
    `${pdf}xref\n0 ${size}\n0000000000 65535 f \n${entries.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
    "ascii",
  );
}

test("PDF find bar keeps the native field, results and controls within the attachment viewer", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  test.slow();
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { id: channelId } = await invoke(owner.request, c.createChannel, {
      name: "PDF search",
    });
    const id = randomUUID();
    const bytes = countAttachment();
    const name = "counts.pdf";
    await invoke(owner.request, c.upload, {
      id,
      name,
      size: bytes.length,
      offset: 0,
      data: bytes.toString("base64"),
    });
    const post = await invoke(owner.request, c.createThread, {
      channelId,
      body: `[${name}](attachment://${id})`,
    });
    const page = await owner.newPage();
    await page.goto(`/#/thread/${post.id}`);
    await page
      .getByRole("region", { name, exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    const viewer = page
      .locator(".ws-pane:visible")
      .last()
      .frameLocator("iframe:visible")
      .frameLocator('iframe[title="Plugin content"]');
    const pages = viewer.getByRole("region", { name: "PDF pages" });
    await expect(pages.locator("canvas")).toBeVisible();
    const row = viewer.locator('[data-slot="pdf-find-row"]');
    const bar = row.getByRole("search");
    const find = bar.getByRole("searchbox", { name: "Find in PDF" });
    const count = bar.locator("#pdf-find-status");
    const previous = bar.getByRole("button", { name: "Previous result" });
    const next = bar.getByRole("button", { name: "Next result" });
    const close = bar.getByRole("button", { name: "Close", exact: true });
    for (const width of [175, 380, 480]) {
      // Resize the actual nested viewport, leaving the product styles intact.
      await viewer.owner().evaluate((frame, w) => {
        frame.style.setProperty("width", `${w}px`, "important");
      }, width);
      await pages.focus();
      await page.keyboard.press("Control+f");
      await expect(find).toBeFocused();
      await expect(find).toHaveAttribute("type", "text");
      await expect(count).toHaveAttribute("aria-live", "polite");
      await expect(row).toHaveCSS("width", `${width}px`);
      const capture = async (state: string) => {
        await expect(row).toHaveCSS("height", "40px");
        await expect(bar).toHaveCSS("height", "32px");
        await expect(bar).toHaveCSS("width", width === 175 ? "159px" : "320px");
        expect(await find.getAttribute("placeholder")).toBeNull();
        const layout = await bar.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const controls = Array.from(el.querySelectorAll("button"), (button) =>
            button.getBoundingClientRect(),
          );
          return {
            top: box.top,
            right: window.innerWidth - box.right,
            input: el.querySelector("input")?.getBoundingClientRect().width,
            clipped: el.scrollWidth > el.clientWidth,
            icons: Array.from(
              el.querySelectorAll("svg"),
              (svg) => svg.getBoundingClientRect().width,
            ).filter(Boolean),
            sizes: controls.map((button) => [button.width, button.height]),
            gaps: controls
              .slice(1)
              .map((button, i) => button.left - (controls[i]?.right ?? 0)),
          };
        });
        expect(layout).toMatchObject({
          right: 8,
          clipped: false,
          icons: width === 175 ? [16, 16, 16] : [16, 16, 16, 16],
          sizes: [
            [24, 24],
            [24, 24],
            [24, 24],
          ],
          gaps: [2, 4],
        });
        expect(layout.input).toBeGreaterThanOrEqual(60);
        expect(layout.top).toBeGreaterThanOrEqual(3);
        expect(layout.top).toBeLessThanOrEqual(5);
        await row.screenshot({
          path: info.outputPath(`pdf-find-${width}-${state}.png`),
          caret: "initial",
          scale: "css",
        });
      };
      await find.fill("");
      await expect(bar).toHaveCSS("box-shadow", /3px/);
      await capture("empty");
      if (browser.browserType().name() === "chromium") {
        const ime = await owner.newCDPSession(page);
        try {
          for (const text of ["ㅎ", "하", "한", "하", "한"]) {
            await ime.send("Input.imeSetComposition", {
              text,
              selectionStart: 1,
              selectionEnd: 1,
            });
            await expect(find).toHaveValue(text);
            await expect(find).toBeFocused();
          }
          await capture("composing");
          await ime.send("Input.insertText", { text: "한" });
          await expect(find).toHaveValue("한");
          await expect(count).toBeEmpty();
        } finally {
          await ime.detach();
        }
      }
      await find.fill("pair");
      await find.press("Enter");
      await expect(count).toHaveText("1/12");
      await previous.click();
      await expect(count).toHaveText("12/12");
      await next.click();
      await expect(count).toHaveText("1/12");
      await find.press("Enter");
      await expect(count).toHaveText("2/12");
      await find.press("Enter");
      await expect(count).toHaveText("3/12");
      await capture("three");
      await find.fill("x");
      await find.press("Shift+Enter");
      await expect(count).toHaveText("4518/4518");
      expect(await count.evaluate((el) => el.clientWidth <= 1)).toBe(
        width === 175,
      );
      await capture("long-count");
      await find.fill("not present ".repeat(10));
      await find.press("Enter");
      await expect(count).toHaveText("No results");
      await expect(find).toHaveAttribute("aria-invalid", "true");
      await expect(previous).toBeDisabled();
      await expect(next).toBeDisabled();
      await capture("no-results");
      // Fail one text scan in this sandbox only, then retry the same query.
      await find.fill("pair");
      await find.evaluate(() => {
        const original = String.prototype.matchAll;
        String.prototype.matchAll = new Proxy(original, {
          apply(target, receiver, args) {
            if (args[0]?.source === "pair") {
              String.prototype.matchAll = original;
              throw new Error("Simulated scan failure");
            }
            return Reflect.apply(target, receiver, args);
          },
        });
      });
      await find.press("Enter");
      await expect(count).toHaveText("Search failed");
      await expect(find).toHaveValue("pair");
      await capture("failed");
      await find.press("Enter");
      await expect(count).toHaveText("1/12");
      await expect(find).toHaveAttribute("aria-invalid", "false");
      await close.focus();
      await expect(close).toBeFocused();
      await capture("close");
      await close.press("Enter");
      await expect(row).toBeHidden();
      await expect(pages).toBeFocused();
    }
  } finally {
    await Promise.all([owner.close(), reader.close()]);
  }
});
