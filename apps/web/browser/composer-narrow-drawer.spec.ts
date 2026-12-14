import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { git } from "../../local/src/lifetime";
import { test } from "./home-project-fixture";

const composerSlot = '[data-slot="composer"]';
const contextSlot = '[data-slot="composer-context-area"]';
const listSlot = '[data-slot="thread-list"]';

function layout(drawer: Locator) {
  return drawer.evaluate(
    (frame, slots) => {
      function box(element: Element | null) {
        if (!element) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      }

      const list = frame.querySelector(slots.list);
      return {
        drawer: box(frame),
        composer: box(frame.querySelector(slots.composer)),
        editor: box(frame.querySelector('[data-slot="composer-editor"]')),
        fileComments: box(frame.querySelector('[data-slot="file-comments"]')),
        list: box(list),
        scrollTop: list?.scrollTop ?? null,
        lastRow: box(
          list?.querySelector('[data-slot="thread-row"]:last-of-type') ?? null,
        ),
        toolbar: box(frame.querySelector('[data-slot="composer-toolbar"]')),
      };
    },
    { composer: composerSlot, list: listSlot },
  );
}

async function expectInside(control: Locator, frame: Locator) {
  const bounds = await frame.boundingBox();
  const button = await control.boundingBox();
  if (!bounds || !button) throw Error("Expected the Drawer and its control");
  expect(button.x).toBeGreaterThanOrEqual(bounds.x);
  expect(button.x + button.width).toBeLessThanOrEqual(bounds.x + bounds.width);
}

test("the file comments Drawer keeps the editor and send controls usable at 174px and 404px", async ({
  page,
  project,
  workspaceURL,
  projectFlow: { repository },
}, info) => {
  expect(project.id).toBeTruthy();
  const file = "blocks.md";
  await writeFile(
    join(repository.worktree, file),
    "# Notes\n\nDraft review.\n",
  );
  await git(repository.worktree, "add", "--", file);
  await git(repository.worktree, "commit", "-m", `Add ${file}`);
  await git(repository.worktree, "push", repository.bare, "main");

  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(new URL(`/projects/FLOW/files/${file}`, workspaceURL).href);
  // P-326 keeps the old narrow content widths available even when the sidebar overlays the Tab Area.
  await page.addStyleTag({
    content: `
      [data-sidebar-overlay] [data-slot="drawer-tab"][data-side="right"] {
        max-width: calc(100vw - 306px);
      }
    `,
  });
  await page.getByRole("button", { name: /^Comments(?: 0)?$/ }).click();
  const drawer = page.locator('[data-slot="drawer-tab"]:visible');
  const composer = drawer.locator(composerSlot);
  const editor = composer.getByRole("textbox");
  const context = composer.locator(contextSlot);
  const send = composer.getByRole("button", { name: "Send", exact: true });
  const options = composer.getByRole("button", { name: "Send options" });
  const privacy = composer.getByRole("checkbox", { name: "Private" });
  await expect(editor).toHaveAccessibleName("Comment on blocks.md");

  async function post(body: string) {
    await editor.fill(body);
    const created = page.waitForResponse((response) =>
      response
        .url()
        .endsWith(`/api/commands/${conversationCommands.createThread.name}`),
    );
    await send.click();
    const response = await created;
    expect(response.status(), await response.text()).toBe(200);
    await expect(drawer.getByText(body, { exact: true })).toBeVisible();
  }

  async function resize(width: 480 | 710) {
    await page.setViewportSize({ width, height: 900 });
    await expect(drawer).toHaveCSS("width", `${width - 306}px`);
    const iconWidth = width === 480 ? "28px" : "32px";
    // Wait for the toolbar buttons' CSS size transition before measuring focus.
    await expect(send).toHaveCSS("width", iconWidth);
    await expect(options).toHaveCSS("width", iconWidth);
  }

  const measurements = [];
  for (const width of [710, 480] as const) {
    await resize(width);
    await page.screenshot({ path: info.outputPath(`empty-${width}.png`) });
    measurements.push({ width, empty: await layout(drawer) });
  }
  await info.attach("empty-layout", {
    body: JSON.stringify(measurements, null, 2),
    contentType: "application/json",
  });

  for (const control of [privacy, send, options]) {
    await expectInside(control, drawer);
  }
  await editor.fill("Read the first comment.");
  await page.screenshot({
    path: info.outputPath("first-comment-ready-480.png"),
  });
  await post("Read the first comment.");
  for (const width of [480, 710] as const) {
    await resize(width);
    await expect(context).toBeHidden();
    const before = await layout(drawer);
    expect(before.drawer?.width).toBeLessThan(width - 290);
    expect(before.list).not.toBeNull();
    expect(before.lastRow).not.toBeNull();
    for (const control of [privacy, send, options]) {
      await expectInside(control, drawer);
    }

    await editor.click();
    await expect(context).toBeVisible();
    const focused = await layout(drawer);
    expect(focused).toEqual(before);

    await options.press("Enter");
    await expect(
      page.getByRole("menuitemradio", { name: "Enter to send", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath(`options-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(options).toBeFocused();
    const wasPrivate = await privacy.isChecked();
    await privacy.press("Space");
    await expect(privacy).toBeChecked({ checked: !wasPrivate });
    await privacy.press("Space");
    await expect(privacy).toBeChecked({ checked: wasPrivate });

    await privacy.evaluate((el) => el.blur());
    await expect(context).toBeHidden();
    const blurred = await layout(drawer);
    expect(blurred).toEqual(before);
    await info.attach(`focus-layout-${width}`, {
      body: JSON.stringify({ before, focused, blurred }, null, 2),
      contentType: "application/json",
    });
    await editor.fill(`Posted with Send at ${width} pixels.`);
    await page.screenshot({
      path: info.outputPath(`ready-to-send-${width}.png`),
    });
    await post(`Posted with Send at ${width} pixels.`);
  }
});
