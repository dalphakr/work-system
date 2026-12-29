import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST || !process.env.WORK_SYSTEM_REFERENCE_PACKAGES,
  "Use the Swift test host and the included plugin catalog.",
);

async function link(page: Page, projectId: string, expectedMemberId: string) {
  const asset = (
    await readdir(fileURLToPath(new URL("../dist/assets/", import.meta.url)))
  ).find((s) => /^dispatch-.*\.js$/.test(s));
  if (!asset) throw Error("Missing device command bundle.");
  await page.evaluate(
    async ({ asset, projectId, expectedMemberId }) => {
      const api = await import(`/assets/${asset}`);
      await api.tabletCommand("local.connectFolder", {
        projectId,
        expectedMemberId,
        method: "clone",
        grantId: "picker",
      });
    },
    { asset, projectId, expectedMemberId },
  );
}
const article = `# Spring Sale

The launch is set for **Thursday at 9 AM**. Keep the campaign at $24,000 and move $2,000 from search to email for returning customers.

## Channel budgets

| Channel | Allocation | Owner |
| --- | --- | --- |
| Search | $10,000 | James Chen |
| Paid social | $8,000 | Anna Lee |
| Email | $6,000 | Mina Park |

## Launch checklist

- [x] Confirm the offer code with Finance
- [x] Check the links on the campaign page
- [ ] Send the final forecast to the launch channel

## Regional copy

서울 캠페인의 최종 문구를 확인하고 발송 시간을 공유해 주세요.`;
const guest = (page: Page) =>
  page
    .frameLocator("iframe:visible")
    .last()
    .frameLocator('iframe[title="Plugin content"]');
const open = async (page: Page, path: string) => {
  const row = page.locator(
    `[data-slot="file-tree"] [data-tree-path="${path}"]:visible`,
  );
  await row.tap({ timeout: 8000 });
  console.log("Tapped", path);
};
async function capture(page: Page, file: string) {
  const dir = process.env.PAD_TEST_OUTPUT;
  if (dir)
    await page.screenshot({
      path: join(dir, `${file}.png`),
      animations: "disabled",
      timeout: 4000,
    });
}
const menuItem = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const header = (page: Page) =>
  page
    .locator('[data-slot="tab-header"]:visible')
    .filter({ has: page.locator('[data-slot="file-header-actions"]') });
async function more(page: Page) {
  await header(page).getByRole("button", { name: "More", exact: true }).tap();
}
async function signedIn(
  page: Page,
  scenario: Parameters<typeof connect>[1] & {
    projectId: string;
    memberId: string;
  },
) {
  page.setDefaultTimeout(6500);
  await connect(page, scenario);
  await link(page, scenario.projectId, scenario.memberId);
  await page.getByRole("button", { name: "Project Files", exact: true }).tap();
}
test("Markdown edits, keyboard and disk conflict recovery", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  try {
    const file = join(host.work, "Documents", "fixture", "README.md");
    await signedIn(page, scenario);
    await writeFile(file, article);
    await open(page, "README.md");
    const doc = guest(page).locator(".ProseMirror[contenteditable=true]");
    const paragraph = doc.getByText("서울 캠페인", { exact: false });
    await expect(paragraph).toBeVisible({ timeout: 13000 });
    await expect(header(page)).toHaveCount(1);
    const grip = guest(page).getByRole("button", { name: "Block actions" });
    await expect(grip).toBeVisible();
    await capture(page, "markdown");
    await paragraph.tap();
    await page.keyboard.insertText("예산 확정.");
    await page.setViewportSize({ width: 1194, height: 451 });
    await expect(paragraph).toBeInViewport({ ratio: 1 });
    await expect(grip).toBeInViewport({ ratio: 1 });
    await capture(page, "keyboard");
    await page.keyboard.press("Meta+s");
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 9000 })
      .toContain("예산 확정.");
    await page.setViewportSize({ width: 1194, height: 790 });
    const dismiss = page
      .locator('[data-slot="file-banner"]')
      .getByRole("button", { name: "Dismiss" });
    if (await dismiss.isVisible()) await dismiss.tap();
    await doc.getByRole("columnheader").first().tap();
    const tools = guest(page).locator(
      '.work-markdown-picker:has([aria-label="Column alignment"])',
    );
    await expect(tools).toBeVisible();
    await expect
      .poll(async () => {
        const box = await tools.boundingBox(),
          row = await doc.locator("tr").first().boundingBox();
        return (
          !!box &&
          !!row &&
          (box.y + box.height <= row.y - 5 || box.y >= row.y + row.height + 5)
        );
      })
      .toBe(true);
    await capture(page, "table-tools");
    await doc.getByRole("heading", { name: "Regional copy" }).tap();
    await grip.tap();
    await guest(page).getByRole("menuitem", { name: "Duplicate" }).tap();
    await expect(
      doc.getByRole("heading", { name: "Regional copy" }),
    ).toHaveCount(2);
    await writeFile(file, "# Concurrent copy\n");
    const reload = page.getByRole("button", { name: "Reload from disk" });
    await expect(reload).toBeVisible({ timeout: 12000 });
    await capture(page, "disk-conflict");
    await more(page);
    await menuItem(page, "Save").tap();
    await expect(reload).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("# Concurrent copy\n");
    await page.getByRole("button", { name: "Keep my changes" }).tap();
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 10000 })
      .toContain("예산 확정.");
    await expect(reload).toHaveCount(0);
    // Switch the same preview from Markdown to another real built-in.
    await open(page, "src");
    await open(page, "src/stats.ts");
    await expect(
      header(page).getByRole("button", { name: "stats.ts", exact: true }),
    ).toBeVisible({ timeout: 14000 });
    await expect(
      page.locator('[data-slot="plugin-view"]:visible'),
    ).toHaveAttribute("data-state", "ready", { timeout: 12000 });
    const active = page
      .frameLocator('iframe[title="stats.ts"]:visible')
      .frameLocator('iframe[title="Plugin content"]');
    const line = active.locator(".monaco-editor .view-line").first();
    // The preview replaces both opaque frames. Resolve the current guest on
    // each probe, then verify the new editor by writing to the second file.
    await expect
      .poll(() => line.isVisible().catch(() => false), { timeout: 12000 })
      .toBe(true);
    const recovered = await readFile(file, "utf8");
    await line.tap();
    await page.keyboard.insertText("/* forecast */");
    await expect
      .poll(
        () =>
          readFile(
            join(host.work, "Documents", "fixture", "src/stats.ts"),
            "utf8",
          ),
        { timeout: 9000 },
      )
      .toContain("/* forecast */");
    expect(await readFile(file, "utf8")).toBe(recovered);
    await expect(page.getByText("Saved on this iPad")).toHaveCount(0);
  } finally {
    await page.close().catch(() => {});
    await host.close();
  }
});

test("PDF page and zoom controls and Media fit", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  try {
    await signedIn(page, scenario);
    await open(page, "assets");
    await open(page, "assets/Cover.svg");
    await expect(guest(page).locator("button.image img")).toBeVisible({
      timeout: 12000,
    });
    await capture(page, "media");
    await guest(page).getByRole("button", { name: "Show actual size" }).tap();
    await expect(
      guest(page).getByRole("button", { name: "Fit to window" }),
    ).toBeVisible();
    await open(page, "assets/Campaign.pdf");
    await expect(
      header(page).getByRole("button", { name: "Campaign.pdf", exact: true }),
    ).toBeVisible({ timeout: 14000 });
    await expect(
      page.locator('[data-slot="plugin-view"]:visible'),
    ).toHaveAttribute("data-state", "ready", { timeout: 12000 });
    await expect(guest(page).locator(".pdf-paper").first()).toBeVisible({
      timeout: 10000,
    });
    const toolbar = guest(page).getByRole("toolbar", { name: "Page and zoom" });
    await expect(toolbar).toBeVisible();
    await capture(page, "pdf");
    const zoom = toolbar.getByRole("button", { name: "Zoom", exact: true });
    const previous = (await zoom.textContent({ timeout: 2000 })) ?? "";
    await toolbar.getByRole("button", { name: "Zoom in" }).tap();
    await expect(zoom).not.toHaveText(previous);
    const current = toolbar.getByLabel("Page", { exact: true });
    await current.fill("2");
    await current.press("Enter");
    await expect(current).toHaveValue("2");
    await page.setViewportSize({ width: 480, height: 790 });
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    await capture(page, "pdf-narrow");
  } finally {
    await page.close().catch(() => {});
    await host.close();
  }
});

test("Text Editor accepts taps, persists edits and opens Find", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  try {
    await signedIn(page, scenario);
    await open(page, "src");
    await open(page, "src/stats.ts");
    const code = guest(page).locator('[data-slot="file-text"] .monaco-editor');
    await expect(code).toBeVisible({ timeout: 13000 });
    await capture(page, "text");
    await code.locator(".view-line").first().tap();
    await page.keyboard.insertText("annual");
    await expect
      .poll(
        () =>
          readFile(
            join(host.work, "Documents", "fixture", "src/stats.ts"),
            "utf8",
          ),
        { timeout: 9500 },
      )
      .toContain("annual");
    await more(page);
    await expect(menuItem(page, "Save")).toHaveCount(1);
    await capture(page, "text-menu");
    await menuItem(page, "Find…").tap();
    await expect(code.locator(".find-widget.visible")).toBeVisible();
    await page.keyboard.press("Escape");
    await more(page);
    await menuItem(page, "Open in").tap();
    await menuItem(page, "Floating tab").tap();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await expect(
      floating.getByRole("button", { name: "More", exact: true }),
    ).toBeVisible({ timeout: 13000 });
    await page.setViewportSize({ width: 710, height: 436 });
    await floating.getByRole("button", { name: "More", exact: true }).tap();
    await expect(menuItem(page, "Find…")).toBeVisible();
    await capture(page, "floating-menu");
    await menuItem(page, "Find…").tap();
    await expect(
      floating
        .frameLocator("iframe:visible")
        .frameLocator('iframe[title="Plugin content"]')
        .locator(".find-widget.visible"),
    ).toBeVisible();
    await capture(page, "floating-find");
  } finally {
    await page.close().catch(() => {});
    await host.close();
  }
});

test("a rejected Markdown write keeps the draft until explicit retry and the file comment survives split", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  try {
    await signedIn(page, scenario);
    const file = join(host.work, "Documents", "fixture", "README.md");
    const original = await readFile(file, "utf8");
    await open(page, "README.md");
    const doc = guest(page).locator(".ProseMirror[contenteditable=true]");
    await expect(doc).toBeVisible({ timeout: 12000 });
    let interrupted = false;
    await page.route("**/__ipad/disk", async (route) => {
      const { op, path } = route.request().postDataJSON();
      if (!interrupted && op === "writeFile" && path.endsWith(".tmp")) {
        interrupted = true;
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "unavailable",
              message: "Could not save to this folder.",
            },
          },
        });
      }
      await route.continue();
    });
    await doc.locator("h1").first().tap();
    await page.keyboard.insertText("Recovery");
    const retry = page
      .locator('[data-slot="file-banner"]')
      .getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 12000 });
    expect(interrupted).toBe(true);
    await page.keyboard.press("Meta+s");
    await more(page);
    await menuItem(page, "Save").tap();
    await expect(retry).toBeVisible();
    await expect(page.getByText("Saved on this iPad")).toHaveCount(0);
    expect(await readFile(file, "utf8")).toBe(original);
    await capture(page, "save-failed");
    await retry.tap();
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 10000 })
      .toContain("Recovery");
    await expect(retry).toHaveCount(0);
    const onFile = { projectId: scenario.projectId, path: "README.md" };
    const before = await scenario.owner("fileChannel.get", onFile);
    await header(page)
      .getByRole("button", { name: /^Comments/ })
      .tap();
    const composer = page
      .locator('[data-ipad-file-comment] [contenteditable="true"]:visible')
      .first();
    await expect(composer).toBeVisible({ timeout: 8500 });
    await composer.tap();
    const draft = "서울 예산 확인.";
    await page.keyboard.insertText(draft);
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() =>
        composer.evaluate((el) =>
          window.getSelection()?.focusNode &&
          el.contains(window.getSelection()?.focusNode ?? null)
            ? window.getSelection()?.focusOffset
            : -1,
        ),
      )
      .toBe(draft.length - 1);
    await capture(page, "drawer");
    await page
      .locator('[data-slot="drawer-tab"]')
      .getByRole("button", { name: "Open in split view", exact: true })
      .tap();
    await expect(composer).toContainText(draft);
    await expect(composer).toBeFocused();
    await expect
      .poll(() =>
        composer.evaluate((el) =>
          window.getSelection()?.focusNode &&
          el.contains(window.getSelection()?.focusNode ?? null)
            ? window.getSelection()?.focusOffset
            : -1,
        ),
      )
      .toBe(draft.length - 1);
    await capture(page, "split");
    await page.keyboard.insertText(" 완료");
    await expect(composer).toContainText("서울 예산 확인 완료.");
    await page.keyboard.press("Meta+Enter");
    await expect
      .poll(
        async () =>
          (await scenario.owner("fileChannel.get", onFile)).threadCount,
      )
      .toBe(Number(before.threadCount) + 1);
  } finally {
    await page.close().catch(() => {});
    await host.close();
  }
});
