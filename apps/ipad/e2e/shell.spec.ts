import { randomUUID } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

const dist =
  process.env.PAD_SHELL_DIST ??
  fileURLToPath(new URL("../dist/", import.meta.url));
test.skip(!process.env.PAD_TEST_HOST, "Requires the Swift tablet host.");
test.beforeEach(({ page }) => {
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) =>
    console.log("Page error", e.message.slice(0, 138)),
  );
});
async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (a) =>
            a.playState === "running" &&
            Number.isFinite(a.effect?.getComputedTiming().endTime),
        )
        .map((a) => a.finished),
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}
async function capture(
  page: Page,
  name: string,
  caret: "initial" | "hide" = "hide",
) {
  await settle(page);
  const dir = process.env.PAD_TEST_OUTPUT;
  if (dir)
    await page.screenshot({
      path: join(dir, `${name}.png`),
      animations: "disabled",
      caret,
    });
}
const button = (page: Page, name: string) =>
  page
    .getByRole("button", { name, exact: true })
    .filter({ visible: true })
    .first();
const app = (page: Page, id: string) =>
  page.locator(`[data-app-id="${id}"]:visible`).first().tap();
const discussion = (page: Page) =>
  page
    .locator('[data-slot="menu-list"]')
    .getByText("discussion", { exact: true })
    .first()
    .tap();

test("the tablet composer keeps modes, delivery and caret mentions in the active pane", async ({
  page,
  scenario,
}) => {
  await page.setViewportSize({ width: 1210, height: 716 });
  await page.emulateMedia({ colorScheme: "dark" });
  await scenario.connectAgent();
  const host = await tablet(page, undefined, dist);
  const writer = page.locator(
    "[data-conversation-channel]:visible [data-ipad-composer]:visible",
  );
  const editor = writer.locator(".ProseMirror[contenteditable=true]");
  const modes = writer.getByRole("tablist", { name: "Writing mode" });
  const types = writer.getByRole("tablist", { name: "Message type" });
  const picker = writer.locator("[data-ipad-mentions]");
  const checkBody = async (text: string) => {
    const paragraph = page
      .locator(
        '[data-slot="thread-row-content"]:visible [data-slot="thread-body"] p',
      )
      .filter({ hasText: text })
      .first();
    await expect(paragraph).toHaveCSS("font-size", "16px");
    await expect(paragraph).toHaveCSS("line-height", "24px");
    const gap = await paragraph.evaluate((p) => {
      const header = p
        .closest('[data-slot="thread-row-content"]')
        ?.querySelector('[data-slot="thread-row-header"]');
      if (!header) throw Error("Missing message header.");
      return (
        p.getBoundingClientRect().top - header.getBoundingClientRect().bottom
      );
    });
    expect(gap, text).toBeCloseTo(6, 0);
  };
  const geometry = async () => {
    await settle(page);
    const layout = await writer.evaluate((root) => {
      const box = root.getBoundingClientRect();
      const rows = Array.from(
        root.querySelectorAll(
          '[role="tab"], label, button:not([role="tab"], [role="checkbox"])',
        ),
      ).map((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          name: node.getAttribute("aria-label") ?? node.textContent?.trim(),
          x: rect.left - box.left,
          y: rect.top - box.top,
          w: rect.width,
          h: rect.height,
          hidden:
            !rect.width ||
            style.visibility === "hidden" ||
            style.opacity === "0",
        };
      });
      // The editor keeps invisible block handles mounted for keyboard users.
      const controls = rows.filter((row) => !row.hidden);
      const problems: string[] = [];
      for (const [i, r] of controls.entries()) {
        if (
          r.x < 0 ||
          r.y < 0 ||
          r.x + r.w > box.width ||
          r.y + r.h > box.height
        )
          problems.push(`${r.name} outside writer`);
        for (const b of controls.slice(i + 1)) {
          if (
            Math.min(b.x + b.w, r.x + r.w) - Math.max(b.x, r.x) >= 1 &&
            Math.min(b.y + b.h, r.y + r.h) - Math.max(b.y, r.y) >= 1
          )
            problems.push(`${r.name} overlaps ${b.name}`);
        }
      }
      return { width: box.width, height: box.height, rows, problems };
    });
    console.log("Composer controls", JSON.stringify(layout));
    return layout.problems;
  };
  const anchored = async () => {
    await expect(picker).toBeVisible();
    await expect
      .poll(() =>
        picker.evaluate((menu) => {
          const selection = document.getSelection();
          if (!selection?.rangeCount) return false;
          const caret = selection.getRangeAt(0).getClientRects()[0];
          if (!caret?.height) return false;
          const list = menu.getBoundingClientRect();
          const frame = menu.closest("[data-frame]")?.getBoundingClientRect();
          const left = Math.max(0, frame?.left ?? 0) + 8;
          const right = Math.min(innerWidth, frame?.right ?? innerWidth) - 8;
          const start = Math.max(
            left,
            Math.min(caret.left - 16, right - list.width),
          );
          return (
            Math.abs(caret.top - list.bottom - 6) <= 1 &&
            Math.abs(list.left - start) <= 1 &&
            list.width <= 305 &&
            list.top >= Math.max(0, frame?.top ?? 0) + 7 &&
            list.right <= right + 1
          );
        }),
      )
      .toBe(true);
  };
  try {
    await connect(page, scenario);
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("announcements", { exact: true })
      .first()
      .tap();
    await editor.tap();
    await expect(editor).toBeFocused();
    await expect(writer).toHaveCSS("height", "96px");
    await expect(writer).toHaveCSS("border-radius", "16px");
    await expect(writer).toHaveCSS("box-shadow", /inset/);
    await expect(writer.locator('[data-slot="composer-panel"]')).toHaveCSS(
      "box-shadow",
      "none",
    );
    const transcribe = modes.getByRole("tab", { name: "Transcribe" });
    await expect(transcribe.locator("svg")).toBeVisible();
    await expect(transcribe.getByText("Transcribe")).toBeHidden();
    await expect(modes.getByText("Write", { exact: true })).toBeVisible();
    expect(await geometry()).toEqual([]);
    await capture(page, "composer-empty-dark", "initial");
    await page.keyboard.insertText("@");
    await expect(picker.locator('[data-slot="mention-agent"]')).toContainText(
      "Dot",
    );
    await anchored();
    await capture(page, "composer-mention-dark", "initial");
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(editor).toHaveText("@");
    await editor.fill("@Do");
    await expect(picker.getByRole("option", { selected: true })).toContainText(
      "Dot",
    );
    await page.keyboard.press("Enter");
    await expect(editor.locator("[data-agent-mention]")).toHaveText("@Dot");
    await transcribe.tap();
    const setup = page.locator('[data-transcription="setup"]:visible');
    await expect(setup.getByRole("tab", { name: "Write" })).toHaveAttribute(
      "aria-description",
      "Return to your draft",
    );
    await capture(page, "composer-transcribe");
    await setup.getByRole("tab", { name: "Write" }).tap();
    await expect(editor.locator("[data-agent-mention]")).toHaveText("@Dot");

    await discussion(page);
    await expect(
      page.locator(
        `[data-conversation-channel="${scenario.channelId}"]:visible`,
      ),
    ).toBeVisible();
    await editor.tap();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
    await capture(page, "composer-project-light", "initial");
    await checkBody("Kicking off the mobile pass");
    await checkBody("Can you review the timeline");
    await page.keyboard.insertText("첫 줄 확인했습니다.");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText("금요일 오전 회의 자료를 공유할게요. @");
    const mina = picker.getByRole("option", { name: /Mina Kim/ });
    await expect(mina).toBeVisible();
    await anchored();
    await page.setViewportSize({ width: 375, height: 352 });
    await anchored();
    await expect(mina).toHaveCSS("height", "44px");
    await capture(page, "composer-mention-short", "initial");
    await mina.tap();
    await expect(editor.locator("[data-member-mention]")).toHaveText(
      "@Mina Kim",
    );
    await expect(picker).toBeHidden();
    await expect(editor).toContainText("첫 줄 확인했습니다.");
    await expect(editor).toContainText("금요일 오전 회의 자료를 공유할게요.");
    await capture(page, "composer-mention-picked-short", "initial");
    await page.setViewportSize({ width: 375, height: 620 });
    await capture(page, "composer-mention-selected", "initial");
    await editor.fill("Review the chart.");
    for (const width of [320, 375, 480, 710, 1424]) {
      await page.setViewportSize({ width, height: 620 });
      const narrow = width < 600;
      await expect(writer).toHaveCSS("height", narrow ? "140px" : "96px");
      if (narrow) await expect(types).toHaveCSS("width", "94px");
      await capture(page, `composer-project-${width}`);
      expect(await geometry(), `Composer at ${width}`).toEqual([]);
      if (width === 375) {
        await checkBody("Kicking off the mobile pass");
        await types.getByRole("tab", { name: "Issue" }).tap();
        await expect(writer).toHaveAttribute("data-ipad-composer", "issue");
        // WebKit can drop button focus when the mode bar changes. Issue
        // fields must remain available without another tap on the editor.
        await settle(page);
        await expect(types.getByRole("tab", { name: "Issue" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        const fields = writer.locator('[data-slot="composer-issue-fields"]');
        await expect(fields.getByRole("button")).toHaveCount(3);
        await expect(fields).toBeInViewport({ ratio: 1 });
        await editor.tap();
        await expect(editor).toBeFocused();
        await capture(page, "composer-issue-375");
        expect(await geometry()).toEqual([]);
        await types.getByRole("tab", { name: "Thread" }).tap();
        await expect(editor).toHaveText("Review the chart.");
      }
      if (width === 480) {
        await writer.getByRole("button", { name: "Attach", exact: true }).tap();
        const menu = page.getByRole("menu", { name: "Attach" });
        await expect(menu.getByText("Insert built-in app…")).toBeVisible();
        await expect(menu).toBeInViewport({ ratio: 1 });
        await capture(page, "composer-attach-480");
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
      }
    }

    await page.setViewportSize({ width: 1210, height: 716 });
    await page
      .getByText("Redesign the client dashboard", { exact: true })
      .first()
      .tap();
    const reply = page.locator(
      `[data-conversation-thread="${scenario.threadId}"]:visible [data-ipad-composer]`,
    );
    const text = reply.locator(".ProseMirror[contenteditable=true]");
    await text.tap();
    await checkBody("I’ll check the numbers.");
    await page.keyboard.insertText("두 열 모두 확인했어요.");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText("주간 합계는 그대로 둘게요.");
    const broadcast = reply.getByRole("checkbox", { name: "Send to channel" });
    await broadcast.tap();
    await expect(broadcast).toBeChecked();
    await expect(editor).toHaveText("Review the chart.");
    await capture(page, "composer-split-broadcast");
    await reply.getByRole("checkbox", { name: "Private", exact: true }).tap();
    await expect(broadcast).toBeDisabled();
    await expect(broadcast).not.toBeChecked();
    const options = reply.getByRole("button", { name: "Send options" });
    const face = await options.boundingBox();
    if (!face) throw Error("Missing send options.");
    expect(face.height).toBe(36);
    await page.touchscreen.tap(face.x + face.width / 2, face.y - 2);
    await expect(
      page.getByRole("menuitemradio", { name: "Enter to send", exact: true }),
    ).toBeVisible();
    await capture(page, "composer-send-options");
    await page.keyboard.press("Escape");
    await expect(text).toContainText("주간 합계는 그대로 둘게요.");

    // Verify the fold and expansion against a real message while both
    // panes hold drafts. The body must still fold after twenty lines.
    const id = randomUUID();
    await scenario.guest("thread.create", {
      id,
      channelId: scenario.channelId,
      body: Array.from(
        { length: 23 },
        (_, i) => `Budget review item ${i + 1}`,
      ).join("  \n"),
    });
    const fold = page.locator(
      `[data-thread-row-focus="${id}"] [data-slot="thread-row-folded-body"]`,
    );
    const more = fold.getByRole("button", { name: "Show more" });
    await expect(more).toBeVisible({ timeout: 16000 });
    const clip = fold.locator(":scope > div").first();
    await expect(clip).toHaveCSS("height", "480px");
    await more.scrollIntoViewIfNeeded();
    await capture(page, "composer-long-folded");
    await more.tap();
    await expect(more).toBeHidden();
    await expect
      .poll(() => clip.evaluate((el) => el.clientHeight))
      .toBeGreaterThan(480);
    await expect(editor).toHaveText("Review the chart.");
    await expect(text).toContainText("주간 합계는 그대로 둘게요.");
  } finally {
    await host.close();
  }
});

test("the tablet toolbar keeps creation controls reachable without an empty bottom shelf", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await discussion(page);
    const top = page.locator(".ws-top");
    const add = top.locator('[data-tab-end][aria-label="New tab"]');
    const create = top.getByRole("button", { name: "New floating tab" });
    const switchLayout = top.getByRole("button", {
      name: "Switch to vertical tabs",
    });
    const track = top.locator("[data-tab-scroll]");
    const shelf = page.locator(".ws-floats");
    await expect(shelf).toBeHidden();
    for (const [width, height, x, y, span] of [
      [1210, 782, 300, 0, 760],
      [834, 1158, 208, 0, 476],
      [480, 710, 8, 44, 464],
      [375, 540, 8, 44, 359],
      [320, 620, 8, 44, 304],
    ] as const) {
      await page.setViewportSize({ width, height });
      await settle(page);
      expect(await track.boundingBox()).toMatchObject({
        x,
        y,
        width: span,
        height: 44,
      });
      await expect(track.locator(".ws-tab")).toHaveCSS(
        "width",
        `${span - 4}px`,
      );
      expect(
        await page
          .locator('[data-slot="app-menu"] button')
          .evaluateAll((buttons) =>
            buttons.map((b) => {
              const box = b.getBoundingClientRect();
              return [box.x + box.width / 2, box.width, box.height];
            }),
          ),
      ).toEqual(
        (width === 320 ? [26, 74, 118, 162] : [30, 82, 130, 178]).map(
          (center) => [center, 44, 44],
        ),
      );
      const history = await page
        .locator('[data-slot="app-menu"] [aria-label="History"]')
        .boundingBox();
      const newTab = await add.boundingBox();
      if (!history || !newTab) throw Error("Missing tablet toolbar controls.");
      expect(history.x + history.width).toBeLessThan(newTab.x);
      for (const control of [add, create, switchLayout]) {
        await expect(control).toBeInViewport({ ratio: 1 });
        const box = await control.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeGreaterThanOrEqual(44);
        await control.tap({ trial: true });
      }
      const panes = await page.locator(".ws-panes").boundingBox();
      if (!panes) throw Error("Missing tablet workspace.");
      expect(panes.y).toBe(y + 44);
      expect(height - panes.y - panes.height).toBeLessThanOrEqual(4);
      await capture(page, `toolbar-${width}`);
      if (width === 320) {
        // Tap the facing edges, where History used to cover New tab.
        const popover = page.locator('[data-slot="history-popover"]');
        await page.touchscreen.tap(history.x + history.width - 2, 22);
        await expect(popover).toBeVisible();
        await expect(track.locator(".ws-tab")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        await page.touchscreen.tap(newTab.x + 2, 22);
        await expect(track.locator(".ws-tab")).toHaveCount(2);
        await expect(popover).toBeHidden();
      }
    }
    await page.setViewportSize({ width: 1210, height: 782 });
    await page.emulateMedia({ colorScheme: "dark" });
    const cells = track.locator(".ws-tab");
    await expect(cells).toHaveCount(2);
    await expect(cells.first()).toHaveCSS("width", "376px");
    await expect(cells.last()).toHaveCSS("width", "376px");
    const selected = track.locator('[data-state="active"] > div').first();
    await expect(selected).toHaveCSS("height", "32px");
    await expect(selected).toHaveCSS("background-color", "rgb(64, 64, 64)");
    await capture(page, "toolbar-new-dark");
    await create.tap();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await expect(floating).toBeVisible();
    await expect(shelf).toBeVisible();
    await floating.getByRole("button", { name: "Minimize" }).tap();
    await expect(floating).toBeHidden();
    await shelf.locator("[data-tab-item] button").first().tap();
    await expect(floating).toBeVisible();
    await floating
      .getByRole("button", { name: "Close", exact: true })
      .first()
      .tap();
    await expect(shelf).toBeHidden();
    await expect(create).toBeVisible();
    await switchLayout.tap();
    const list = page.locator('[data-tab-list="vertical"]');
    const back = list.getByRole("button", {
      name: "Switch to horizontal tabs",
    });
    await expect(list.locator("[data-tab-item]")).toHaveCount(2);
    await expect(back).toBeInViewport();
    await expect(top).toHaveCSS("height", "4px");
    await capture(page, "toolbar-vertical");
    await button(page, "Collapse sidebar").tap();
    await expect(create).toBeVisible();
    await button(page, "Open Tabs").tap();
    await expect(page.locator(".ws-main[inert]")).toBeVisible();
    await expect(top).toBeHidden();
    await back.tap();
    await expect(track).toBeVisible();
    await expect(page.locator(".ws-main[inert]")).toHaveCount(0);
    expect((await track.boundingBox())?.x).toBe(208);
    await page.setViewportSize({ width: 375, height: 540 });
    await switchLayout.tap();
    await expect(back).toBeInViewport();
    await list
      .locator("[data-tab-item]")
      .first()
      .locator("button")
      .first()
      .tap();
    await expect(list).toBeHidden();
    await button(page, "Open Tabs").tap();
    await back.tap();
    await expect(track.locator("[data-scroll-active]")).toContainText(
      "discussion",
    );
    await expect(top).toHaveCSS("height", "88px");
  } finally {
    await host.close();
  }
});

test("the tablet toolbar scrolls whole tabs without changing the active pane", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await discussion(page);
    const top = page.locator(".ws-top");
    const add = top.locator('[data-tab-end][aria-label="New tab"]');
    const track = top.locator("[data-tab-scroll]");
    const cells = track.locator(".ws-tab");
    const left = top.getByRole("button", { name: "Scroll tabs left" });
    const right = top.getByRole("button", { name: "Scroll tabs right" });
    await add.tap();
    await add.tap();
    await page.setViewportSize({ width: 710, height: 628 });
    await expect(left).toBeVisible();
    await expect(right).toBeHidden();
    await expect(cells.last()).toHaveAttribute("data-scroll-active");
    await expect(cells.last()).toHaveCSS("width", "172px");
    await expect(cells.nth(1)).toHaveCSS("width", "128px");
    await capture(page, "toolbar-overflow-end");
    await left.tap();
    await expect(left).toBeHidden();
    await expect(right).toBeVisible();
    await expect(cells.last()).toHaveAttribute("data-scroll-active");
    await expect(cells.first()).toBeInViewport({ ratio: 1 });
    await capture(page, "toolbar-overflow-start");
    await cells.nth(1).locator("button").first().tap();
    await expect(cells.nth(1)).toHaveAttribute("data-scroll-active");
    await expect(cells).toHaveCount(3);

    await page.setViewportSize({ width: 834, height: 1158 });
    for (let i = 0; i < 6; i++) await add.tap();
    await expect(cells).toHaveCount(9);
    const middle = cells.nth(4);
    await middle.locator("button").first().focus();
    await page.keyboard.press("Enter");
    await expect(middle).toHaveAttribute("data-scroll-active");
    await expect(middle).toHaveCSS("width", "190px");
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();
    await settle(page);
    const before = await track.evaluate((el) => el.scrollLeft);
    await right.tap();
    await expect
      .poll(() => track.evaluate((el) => el.scrollLeft))
      .toBe(before + 194);
    await expect(middle).toHaveAttribute("data-scroll-active");
    await expect(cells).toHaveCount(9);
    await capture(page, "toolbar-overflow-middle");

    await page.emulateMedia({ colorScheme: "dark" });
    // Check the full window and the 368pt web view inside the 544 × 420
    // reference device after the native 32pt and 20pt insets.
    const rail = page.locator('[data-slot="app-list"]');
    const icons = rail.locator(":scope > div:first-child");
    const badge = icons.locator(
      '[data-slot="app-button"]:has([data-app-id="home"]) [data-slot="unread-badge"]',
    );
    for (const height of [420, 368]) {
      await page.setViewportSize({ width: 544, height });
      await settle(page);
      await icons.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await settle(page);
      await expect(badge).toBeInViewport({ ratio: 1 });
      const slots = await rail.locator("button").evaluateAll((buttons) =>
        buttons.map((el) => {
          const { top, bottom, width, height } = el.getBoundingClientRect();
          return { top, bottom, width, height };
        }),
      );
      expect(slots).toHaveLength(7);
      for (const [index, slot] of slots.entries()) {
        expect(slot).toMatchObject({ width: 44, height: 44 });
        if (index > 0)
          expect(slot.top).toBeGreaterThanOrEqual(
            slots[index - 1]?.bottom ?? 0,
          );
      }
      expect(await icons.evaluate((el) => el.scrollTop)).toBe(0);
      const marker = await badge.boundingBox();
      const clip = await icons.boundingBox();
      if (!marker || !clip) throw Error("Missing Home count or scroll region.");
      expect(marker.y - clip.y).toBeGreaterThanOrEqual(height === 368 ? 4 : 1);
      await capture(page, `toolbar-544-${height}`);
    }
    await expect(top.locator("span[data-tab-edge]")).toHaveCount(2);
    await expect(top.locator("button[data-tab-edge]")).toHaveCount(0);
    await expect(middle).toBeInViewport({ ratio: 1 });
    await button(page, "Switch to vertical tabs").tap();
    const list = page.locator('[data-tab-list="vertical"]');
    await expect(list.locator("[data-tab-item]")).toHaveCount(9);
    await list.locator("[data-tab-item]").last().scrollIntoViewIfNeeded();
    await expect(list.locator(".ipad-tab-actions")).toBeInViewport({
      ratio: 1,
    });
    await list.getByRole("button", { name: "Switch to horizontal tabs" }).tap();
    await expect(middle).toBeInViewport({ ratio: 1 });
  } finally {
    await host.close();
  }
});

test("the tablet toolbar keeps the channel name and project route in a compact header", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await discussion(page);
    const header = page.locator(
      '[data-conversation-channel]:visible [data-slot="tab-header"][data-layout="wide"]',
    );
    const channel = header.locator('button[aria-current="page"]');
    const project = header.locator('button[title="Dashboard"]');
    const menu = header.getByRole("button", { name: "Channel actions" });
    const openProject = page.getByRole("menuitem", {
      name: "Open project",
      exact: true,
    });
    await expect(project).toBeVisible();
    for (const width of [375, 320, 480]) {
      await page.setViewportSize({ width, height: width === 375 ? 540 : 620 });
      await settle(page);
      await expect(header).toHaveCSS("height", "52px");
      await expect(channel).toContainText("discussion");
      const title = channel.locator(".truncate");
      await expect
        .poll(() =>
          title.evaluate(
            (el) => el.clientWidth >= el.scrollWidth && el.clientWidth > 0,
          ),
        )
        .toBe(true);
      await expect(header.locator("button:visible")).toHaveCount(
        width === 480 ? 6 : 5,
      );
      expect(
        await header.evaluate((node) => {
          const frame = node.getBoundingClientRect();
          let edge = frame.left;
          for (const button of node.querySelectorAll("button")) {
            const rect = button.getBoundingClientRect();
            if (!rect.width) continue;
            if (
              rect.left < edge ||
              rect.width < 44 ||
              rect.height < 44 ||
              rect.right > frame.right
            )
              return false;
            edge = rect.right;
          }
          return true;
        }),
      ).toBe(true);
      if (width === 480) {
        await expect(project).toBeVisible();
        await expect(header).not.toHaveAttribute("data-ipad-compact");
        await expect(channel).toHaveAccessibleName("discussion");
      } else {
        await expect(project).toBeHidden();
        await expect(header).toHaveAttribute("data-ipad-compact");
        await expect(channel).toHaveAccessibleName("Dashboard, discussion");
        await expect(
          page.locator(".ws-top [data-scroll-active]"),
        ).toContainText("Dashboard | discussion");
      }
      await capture(page, `channel-header-${width}`);
    }
    await menu.tap();
    await expect(
      page.getByRole("menuitem", { name: "Channel details" }),
    ).toBeVisible();
    await expect(openProject).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 320, height: 620 });
    await expect(header).toHaveAttribute("data-ipad-tight");
    await menu.tap();
    await expect(openProject).toBeVisible();
    const options = page.getByRole("menu").getByRole("menuitem");
    await expect(options.nth(0)).toHaveAccessibleName("Channel details");
    await expect(options.nth(1)).toHaveAccessibleName("Open project");
    await capture(page, "channel-header-project-menu");
    await openProject.tap();
    await expect(
      page.locator('[data-slot="project-settings-screen"]:visible'),
    ).toBeVisible();
  } finally {
    await host.close();
  }
});

test("Home keeps nested channels, message types and unread tabs separately tappable", async ({
  page,
  scenario,
}) => {
  await scenario.owner("me.updatePreferences", {
    sidebarOpenMode: "tab_per_item",
  });
  for (const name of ["schedule", "materials"]) {
    await scenario.owner("channel.create", {
      projectId: scenario.projectId,
      folderPath: "Workshops",
      name,
    });
  }
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    const home = page.locator('[data-slot="home-menu"]');
    const rail = page.locator('[data-app-id="home"]:visible');
    await expect(rail).toHaveCSS("width", "44px");
    await expect(rail).toHaveCSS("height", "44px");
    expect(
      await rail.evaluate((el) => getComputedStyle(el, "::before").width),
    ).toBe("36px");
    await expect(rail.locator("svg")).toHaveCSS("width", "18px");
    await expect(
      home.locator('[data-slot="sidebar-menu-item"]').first(),
    ).toHaveCSS("height", "32px");
    await expect(
      home
        .locator('[data-slot="sidebar-folder-label"]')
        .filter({ hasText: "Workshops" }),
    ).toHaveCSS("height", "32px");
    await discussion(page);
    const tabs = page.locator('[data-tab-scroll] [data-type="horizontal"]');
    const original = tabs.filter({ hasText: "discussion" });
    await expect(original).toHaveCSS("height", "44px");
    const close = original.getByRole("button", { name: /^Close / });
    await expect(close).toHaveCSS("width", "44px");
    await expect(close).toHaveCSS("height", "44px");
    const rows = home
      .locator('[data-slot="sidebar-sub-menu-item"]')
      .filter({ hasText: /^(schedule|materials)$/ });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveCSS("height", "30px");
    await expect(rows.first().getByRole("button")).toHaveCSS("height", "28px");
    await rows.last().scrollIntoViewIfNeeded();
    // The two pixels between the rows must go to different channels.
    expect(
      await rows.evaluateAll(([first, second]) => {
        if (!first || !second) return false;
        const { x, bottom } = first.getBoundingClientRect();
        const hit = (y: number) =>
          document.elementFromPoint(x + 60, y)?.closest("button");
        return (
          hit(bottom) === first.querySelector("button") &&
          hit(bottom + 1) === second.querySelector("button")
        );
      }),
    ).toBe(true);
    await rows.first().getByRole("button").tap();
    await expect(rows.first().getByRole("button")).toHaveAttribute(
      "aria-current",
      "page",
    );

    const composer = page.locator(
      "[data-conversation-channel]:visible [data-ipad-composer]",
    );
    const draft = composer.locator(".ProseMirror[contenteditable=true]");
    const text = "Move the workshop to room 4.";
    await draft.fill(text);
    const types = composer.getByRole("tablist", { name: "Message type" });
    await expect(types).toHaveCSS("height", "32px");
    await expect(composer).toHaveCSS("height", "96px");
    await expect
      .poll(() => types.evaluate((el) => el.clientWidth))
      .toBeGreaterThan(94);
    await expect(
      composer.getByRole("tablist", { name: "Writing mode" }),
    ).toHaveCSS("height", "32px");
    const issue = types.getByRole("tab", { name: "Issue", exact: true });
    const thread = types.getByRole("tab", { name: "Thread", exact: true });
    const target = await issue.boundingBox();
    if (!target) throw Error("Issue tab is missing.");
    // Hit the top of the 44 pt target, beyond the 32 pt track.
    await page.touchscreen.tap(
      target.x + target.width / 2,
      target.y + target.height / 2 - 20,
    );
    await expect(composer).toHaveAttribute("data-ipad-composer", "issue");
    await draft.tap();
    await expect(issue).toHaveAttribute("aria-selected", "true");
    await thread.tap();
    await expect(draft).toHaveText(text);

    await scenario.guest("thread.create", {
      id: randomUUID(),
      channelId: scenario.channelId,
      body: "Can I book the room now?",
    });
    const dot = close.locator(".rounded-full");
    await expect(dot).toBeVisible({ timeout: 16000 });
    const point = await dot.boundingBox();
    if (!point) throw Error("Unread tab marker is missing.");
    const tap = () =>
      page.touchscreen.tap(
        point.x + point.width / 2,
        point.y + point.height / 2,
      );
    const count = await tabs.count();
    await tap();
    await expect(original).toHaveAttribute("data-state", "active");
    await expect(dot).toHaveCount(0);
    await expect(tabs).toHaveCount(count);
    await tap();
    await expect(tabs).toHaveCount(count - 1);
    await expect(original).toHaveCount(0);
    await expect(draft).toHaveText(text);
  } finally {
    await host.close();
  }
});

test("Files keeps row actions beside status and Git reachable in a short window", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare, dist);
  try {
    await connect(page, scenario);
    const asset = (await readdir(join(dist, "assets"))).find((name) =>
      /^dispatch-.*\.js$/.test(name),
    );
    if (!asset) throw Error("Missing tablet dispatch asset.");
    await page.evaluate(
      async ({ asset, projectId, expectedMemberId, expectedWorkspaceId }) => {
        const api = await import(`/assets/${asset}`);
        await api.tabletCommand("local.connectFolder", {
          projectId,
          expectedMemberId,
          expectedWorkspaceId,
          method: "clone",
          grantId: "picker",
        });
      },
      {
        asset,
        projectId: scenario.projectId,
        expectedMemberId: scenario.memberId,
        expectedWorkspaceId: scenario.database,
      },
    );
    await writeFile(
      join(host.work, "Documents", "fixture", "README.md"),
      "# June campaign\n\nReview the last changes before Friday’s launch.\n\n## Channel budgets\n\n| Channel | Budget | Owner |\n| --- | --- | --- |\n| Email | $6,000 | Anna Park |\n| Search | $8,000 | Mina Kim |\n\n## Next steps\n\n- Confirm the updated landing page.\n- Review the launch timeline with the design team.\n",
    );
    await app(page, "project-files");
    const tree = page.locator('[data-slot="file-tree"]');
    const row = (path: string) => tree.locator(`[data-tree-path="${path}"]`);
    await row("src").tap();
    await expect(row("src/stats.ts")).toBeVisible();
    await row("README.md").tap();
    const editor = page
      .frameLocator("iframe:visible")
      .last()
      .frameLocator('iframe[title="Plugin content"]')
      .locator(".ProseMirror[contenteditable=true]");
    await expect(editor).toContainText("Channel budgets", { timeout: 15000 });
    await expect(row("README.md")).toHaveAttribute("aria-selected", "true");
    await expect(row("README.md")).toHaveAttribute(
      "aria-description",
      "modified",
    );
    await capture(page, "files");
    const sizes = await tree.getByRole("treeitem").evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect(),
          m = node
            .querySelector("button[aria-haspopup]")
            ?.getBoundingClientRect();
        return [
          node.getAttribute("data-tree-path"),
          r.top,
          r.height,
          m?.width,
          m?.height,
        ];
      }),
    );
    console.log("Tree positions and actions", JSON.stringify(sizes));
    for (const [i, r] of sizes.entries()) {
      expect(r.slice(2)).toEqual([44, 44, 44]);
      if (i) expect(Number(r[1]) - Number(sizes[i - 1]?.[1])).toBe(44);
    }
    const item = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    await button(page, "Actions for README.md").tap();
    await expect(item("View changes")).toBeVisible();
    await expect(item("Open comments")).toBeVisible();
    await capture(page, "file-actions");
    await page.keyboard.press("Escape");
    await expect(item("View changes")).toBeHidden();
    await button(page, "Actions for src").tap();
    await expect(item("New folder…")).toBeVisible();
    await expect(row("src")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(item("New folder…")).toBeHidden();
    const filter = page.getByLabel("Filter files");
    await filter.fill("stats");
    await button(page, "Actions for src/stats.ts").tap();
    await item("Rename").tap();
    const rename = page.getByLabel("Rename stats.ts");
    await expect(rename).toBeFocused();
    await rename.press("Escape");
    await filter.fill("");
    await expect(row("README.md")).toBeVisible();
    await editor.getByText("Channel budgets").tap();
    await page.setViewportSize({ width: 1194, height: 451 });
    await row("README.md").scrollIntoViewIfNeeded();
    const git = page
      .getByRole("navigation", { name: "Project actions" })
      .getByRole("button", { name: "Git", exact: true });
    await capture(page, "files-short");
    console.log("Short window Git", await git.boundingBox());
    await expect(git).toBeInViewport({ ratio: 1 });
    await button(page, "Folder actions").tap();
    await expect(item("Git · Changes and commits")).toBeVisible();
    await page.keyboard.press("Escape");
    await git.tap();
    await expect(page.locator("[data-ipad-repository]:visible")).toBeVisible();
    console.log("Git opened by touch at 1194 × 451.");
  } finally {
    await host.close();
  }
});

test("new divider and a private channel post keep their audience", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await discussion(page);
    const feed = page.locator('[data-slot="thread-list"]:visible').first();
    await expect(feed).toContainText(
      "Can you review the timeline before Friday?",
    );
    const mark = feed.getByText("New", { exact: true }).first();
    await expect(mark).toBeVisible();
    await capture(page, "unread-separator");
    const rect = await mark.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const body = el
        .closest('[data-slot="thread-list"]')
        ?.getBoundingClientRect();
      if (!body) throw Error("Missing thread list.");
      return {
        top: r.top,
        bottom: r.bottom,
        start: body.top,
        end: body.bottom,
      };
    });
    console.log("New marker bounds", rect);
    expect.soft(rect.top).toBeGreaterThanOrEqual(rect.start);
    expect.soft(rect.bottom).toBeLessThanOrEqual(rect.end);
    const composer = page
      .locator("[data-conversation-channel]:visible [data-ipad-composer]")
      .last();
    const text = "Check the revised budget before sharing it with the team.";
    const edit = composer.locator(".ProseMirror[contenteditable=true]");
    await edit.tap();
    await edit.fill(text);
    await composer
      .getByRole("checkbox", { name: "Private", exact: true })
      .tap();
    await composer.getByRole("button", { name: "Send", exact: true }).tap();
    const own = feed
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: text });
    await expect(own).toContainText("Private");
    const read = async (client: typeof scenario.owner) =>
      (
        await client("thread.listInChannel", { channelId: scenario.channelId })
      ).threads.filter((r: { body: string }) => r.body.includes(text));
    await expect
      .poll(() => read(scenario.owner))
      .toMatchObject([{ isPrivate: true }]);
    expect(await read(scenario.guest)).toEqual([]);
    await expect(own).toBeInViewport();
    await capture(page, "private-post");
    console.log("One private post for the owner, none for the peer.");
  } finally {
    await host.close();
  }
});

test("loaded notification filter and bulk action, built-ins, Activity and navigation settings", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await app(page, "agents");
    await page
      .locator('[data-slot="menu-list"]')
      .getByRole("button", { name: /^Activity/ })
      .tap();
    await expect(
      page.getByText("No agent runs yet", { exact: true }),
    ).toBeVisible();
    await page
      .locator('[data-slot="menu-header"] button[aria-label^="Notifications"]')
      .tap();
    const list = page.locator('[data-slot="notifications-menu"]');
    const rows = list.locator('[data-slot="notifications-menu-item"]');
    await expect(rows.first()).toBeVisible();
    const unread = list.getByRole("button", { name: /^Unread/ });
    await expect(
      list.locator('[data-slot="notifications-unread-count"]'),
    ).toHaveText(/^[1-9]/);
    await unread.tap();
    await expect(unread).toHaveAttribute("aria-pressed", "true");
    await expect(rows.first()).toBeVisible();
    await expect(list.locator("[data-read]")).toHaveCount(0);
    await capture(page, "notifications-unread");
    await list
      .getByRole("button", { name: "Mark all as read", exact: true })
      .tap();
    await expect(list.getByText("You're all caught up")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await scenario.owner("unread.getSummary", {})).notifications,
      )
      .toBe(0);
    console.log("Filtered notification list and mark-all readback verified.");
    await app(page, "agents");
    await expect(
      page
        .locator('[data-slot="menu-list"]')
        .getByText("Activity", { exact: true }),
    ).toBeVisible();
    await capture(page, "activity-navigation");
    await app(page, "custom-apps");
    await expect(page.locator('[data-slot="custom-apps-item"]')).toHaveCount(4);
    await expect(
      page.locator('[data-add-plugin],[aria-label="Add to Apps"]'),
    ).toHaveCount(0);
    await capture(page, "built-in-picker");
    await button(page, "Actions for Markdown").tap();
    await expect(
      page.getByRole("menuitem", { name: "Plugin details" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await app(page, "home");
    await discussion(page);
    await expect(
      page.getByText("Can you review the timeline before Friday?").first(),
    ).toBeVisible();
    await button(page, "Account menu").tap();
    await page
      .getByRole("menuitem", { name: /Settings/ })
      .first()
      .tap();
    const settings = page.locator('[data-slot="settings-body"]');
    await expect(
      settings.getByRole("button", { name: "Reset to defaults" }),
    ).toBeEnabled();
    await expect(
      settings.getByText("Open sidebar items", { exact: true }),
    ).toBeVisible();
    await capture(page, "settings-navigation");
  } finally {
    await host.close();
  }
});

test("vertical tabs use the saved appearance choice and bundled colors", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    await discussion(page);
    await expect(
      page.getByText("Can you review the timeline before Friday?").first(),
    ).toBeVisible();
    await page
      .locator('button[data-tab-end][aria-label="New tab"]')
      .first()
      .tap();
    await page.goto(`${host.origin}/#/thread/${scenario.timelineId}`);
    await expect(
      page
        .locator("[data-conversation-thread]:visible [data-slot=root-post]")
        .last(),
    ).toBeVisible();
    await button(page, "Account menu").tap();
    await page
      .getByRole("menuitem", { name: /Settings/ })
      .first()
      .tap();
    const settings = page.locator('[data-slot="settings-body"]');
    await button(page, "Appearance").tap();
    await settings.getByRole("combobox").tap();
    await page.getByRole("option", { name: "Vertical", exact: true }).tap();
    await expect(settings.getByRole("combobox")).toContainText("Vertical");
    expect(
      await page.evaluate(() => localStorage.getItem("work-system:tab-list")),
    ).toBe("vertical");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    if (!(await page.locator('[data-tab-list="vertical"]').isVisible()))
      await app(page, "tabs");
    await expect(
      page.locator('[data-tab-list="vertical"] [data-tab-item]').first(),
    ).toBeVisible();
    const appearance = () =>
      page.evaluate(() => ({
        preference: matchMedia("(prefers-color-scheme: dark)").matches,
        applied: document.documentElement.classList.contains("dark"),
        background: getComputedStyle(document.documentElement).backgroundColor,
      }));
    const light = await appearance();
    expect(light).toMatchObject({ preference: false, applied: false });
    try {
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(appearance).toMatchObject({
        preference: true,
        applied: true,
      });
      await settle(page);
      const dark = await appearance();
      expect(dark.background).not.toBe(light.background);
      console.log("System appearance", { light, dark });
      await capture(page, "vertical-dark");
    } finally {
      await page.emulateMedia({ colorScheme: "light" });
      await expect.poll(appearance).toEqual(light);
      console.log("Restored original light appearance", await appearance());
    }

    // WKWebView can report the old media preference while UIKit has already
    // changed the scene. A reply started before suspension must not win.
    await page.evaluate(() => {
      const host = Reflect.get(window, "webkit").messageHandlers.tablet;
      const send = host.postMessage;
      const late = Promise.withResolvers<string>();
      const responses = [
        Promise.resolve("dark"),
        late.promise,
        Promise.resolve("light"),
      ];
      host.postMessage = (input: { action: string }) =>
        input.action === "appearance" ? responses.shift() : send(input);
      window.addEventListener(
        "finish-pending-appearance",
        () => late.resolve("dark"),
        { once: true },
      );
      window.dispatchEvent(new Event("work-system:ipad-appearance"));
    });
    await expect
      .poll(appearance)
      .toMatchObject({ preference: false, applied: true });
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await page.evaluate(() => {
      window.dispatchEvent(new Event("work-system:ipad-appearance"));
      window.dispatchEvent(new Event("work-system:ipad-resumed"));
    });
    await expect.poll(appearance).toEqual(light);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("finish-pending-appearance")),
    );
    await settle(page);
    expect(await appearance()).toEqual(light);
    await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  } finally {
    await host.close();
  }
});

test("reading an unread post keeps both panes populated on rotation and restore", async ({
  page,
  scenario,
}) => {
  await page.setViewportSize({ width: 1210, height: 782 });
  const host = await tablet(page, undefined, dist);
  const channel = page.locator(
    `[data-conversation-channel="${scenario.channelId}"]:visible`,
  );
  const thread = page.locator(
    `[data-conversation-thread="${scenario.threadId}"]:visible`,
  );
  const issue = channel.getByText("Redesign the client dashboard", {
    exact: true,
  });
  const channelOnly = channel.getByText(
    "Can you review the timeline before Friday?",
    { exact: true },
  );
  const first = thread.getByText(
    "The table can stay above the fold if the labels wrap.",
    { exact: true },
  );
  const last = thread.getByText("I’ll check the numbers.", { exact: true });
  const editor = thread.locator(
    "[data-ipad-composer] .ProseMirror[contenteditable=true]",
  );
  const reading = async (step: string) => {
    await expect(page.locator(".ws-pane:visible")).toHaveCount(2);
    await expect(channelOnly).toBeInViewport();
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect(editor).toBeVisible();
    await settle(page);
    console.log(step, {
      source: await issue.first().boundingBox(),
      channel: await channelOnly.boundingBox(),
      answer: await first.boundingBox(),
      focus: await page.evaluate(() => document.activeElement?.tagName),
    });
    await expect(editor).not.toBeFocused();
    await expect(
      thread.locator('[data-slot="composer-context-area"]'),
    ).toHaveCount(0);
    await expect(issue.first()).toBeInViewport();
    await expect(
      channel.locator('[data-slot="thread-row"][data-selected]'),
    ).toContainText("Kicking off the mobile pass");
    await expect(
      channel
        .getByText("Kicking off the mobile pass", { exact: false })
        .first(),
    ).toBeInViewport();
  };
  try {
    await connect(page, scenario);
    const jump = page.getByPlaceholder("Search or jump to…");
    await expect(jump).toBeVisible();
    await settle(page);
    await expect(jump).not.toBeFocused();
    await discussion(page);
    await expect(
      channel.getByRole("button", { name: "2 replies, unread" }),
    ).toBeVisible();
    await issue.first().tap();
    await expect(thread.getByRole("separator", { name: "New" })).toBeVisible();
    await reading("Landscape");
    await expect(
      thread
        .locator('[data-slot="root-post"] [data-slot="thread-author-name"]')
        .first(),
    ).toBeInViewport();
    await expect(last).toBeInViewport();
    await page.setViewportSize({ width: 834, height: 1158 });
    await reading("Portrait");

    // Hold only the source list so the restored thread can finish first.
    const gate = Promise.withResolvers<void>();
    await page.route("**/thread.listInChannel", async (route) => {
      if (route.request().postDataJSON()?.channelId === scenario.channelId)
        await gate.promise;
      await route.continue();
    });
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(first).toBeVisible({ timeout: 15000 });
      await expect(
        channel.locator('[data-slot="thread-row-skeleton"]'),
      ).toHaveCount(3);
      await expect(channel.getByText("No threads yet")).toHaveCount(0);
    } finally {
      gate.resolve();
    }
    await expect(channelOnly).toBeVisible({ timeout: 15000 });
    await expect(
      channel.locator('[data-slot="thread-row-skeleton"]'),
    ).toHaveCount(0);
    await reading("Restored portrait");
    await page.setViewportSize({ width: 1210, height: 782 });
    await reading("Rotated back");
    await editor.tap();
    await expect(editor).toBeFocused();
    await page.keyboard.insertText("확인 후 답변하겠습니다.");
    await capture(page, "composer-split-reply");
    await page.setViewportSize({ width: 1210, height: 374 });
    await expect(last).toBeInViewport();
    await expect(editor).toBeFocused();
    await page.setViewportSize({ width: 834, height: 838 });
    await expect(last).toBeInViewport();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText("확인 후 답변하겠습니다.");
    await expect(issue.first()).toBeInViewport({ ratio: 1 });
    await capture(page, "intentional-reply-portrait");
    // A deliberate scroll releases the channel anchor through further resizes.
    await channel
      .locator(`[data-thread-row-focus="${scenario.threadId}"]`)
      .press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const newer = channel
      .getByText("Spacing tokens are updated.", { exact: false })
      .first();
    await expect(newer).toBeInViewport();
    await page.setViewportSize({ width: 834, height: 868 });
    await settle(page);
    await expect(newer).toBeInViewport();
    await expect(last).toBeInViewport({ ratio: 1 });
  } finally {
    await host.close();
  }
});

test("ordinary post text opens for reading while explicit reply, edit and search take focus", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, dist);
  try {
    await connect(page, scenario);
    const jump = page
      .getByPlaceholder("Search or jump to…")
      .filter({ visible: true });
    await jump.tap();
    await expect(jump).toBeFocused();
    await discussion(page);
    const channel = page.locator(
      `[data-conversation-channel="${scenario.channelId}"]:visible`,
    );
    const own = channel.locator(
      `[data-thread-row-focus="${scenario.timelineId}"]`,
    );
    const text = "Can you review the timeline before Friday?";
    const reply = page.locator(
      `[data-conversation-thread="${scenario.timelineId}"]:visible [data-ipad-composer] .ProseMirror[contenteditable=true]`,
    );
    await own.getByText(text, { exact: true }).tap();
    await expect(reply).toBeVisible();
    await settle(page);
    await expect(reply).not.toBeFocused();
    await own.getByRole("button", { name: "Reply", exact: true }).tap();
    await expect(reply).toBeFocused();
    await page
      .locator("[data-split-group] .ws-tab")
      .last()
      .locator('button[aria-label^="Close "]')
      .tap();
    await expect(reply).toHaveCount(0);
    await own.focus();
    await page.keyboard.press("r");
    await expect(reply).toBeFocused();
    await own.getByLabel(/More actions for/).tap();
    await page
      .locator("[data-ipad-thread-menu]")
      .getByRole("menuitem", { name: /^Edit/ })
      .tap();
    const edit = page.locator("[data-ipad-edit]");
    await expect(edit.locator(".ProseMirror")).toBeFocused();
    await edit.getByText("Cancel", { exact: true }).tap();
    await expect(edit).toBeHidden();
    await own.focus();
    await page.keyboard.press("/");
    await expect(
      channel.locator("[data-ipad-composer] .ProseMirror"),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+t");
    await expect(jump).toBeFocused();
    await page.keyboard.press("Meta+k");
    await expect(page.getByLabel("Search query")).toBeFocused();
  } finally {
    await host.close();
  }
});

test("Private first keeps the latest reply and the sender's private message visible", async ({
  page,
  scenario,
}) => {
  await page.setViewportSize({ width: 1210, height: 782 });
  const host = await tablet(page, undefined, dist);
  const channel = page.locator(
    `[data-conversation-channel="${scenario.channelId}"]:visible`,
  );
  const thread = page.locator(
    `[data-conversation-thread="${scenario.threadId}"]:visible`,
  );
  const composer = thread.locator("[data-ipad-composer]");
  const editor = composer.locator(".ProseMirror[contenteditable=true]");
  const privacy = composer.getByRole("checkbox", {
    name: "Private",
    exact: true,
  });
  const send = composer.getByRole("button", { name: "Send", exact: true });
  const disclosure = thread.getByRole("button", {
    name: "1 private thread",
    exact: true,
  });
  const latest = "I’ll check the numbers.";
  const draft = "Keep the figures private";
  const first = thread.getByText(
    "The table can stay above the fold if the labels wrap.",
    { exact: true },
  );
  const text = (message: string) =>
    thread
      .locator('[data-slot="reply-list"]')
      .getByText(message, { exact: true });
  const checkReading = async () => {
    await expect(
      channel.getByText("Can you review the timeline before Friday?", {
        exact: true,
      }),
    ).toBeInViewport();
    await expect(first).toBeInViewport();
    await expect(editor).not.toBeFocused();
  };
  const checkReply = async (message: string, step: string) => {
    await settle(page);
    const bounds = await text(message).evaluate((p) => {
      const port = p.closest('[data-slot="thread-screen-body"]');
      const tabs = port?.querySelector(
        '[data-slot="root-post-section-tabs"] [role=tablist]',
      );
      if (!port || !tabs) throw Error("Thread layout unavailable.");
      const box = port.getBoundingClientRect();
      const line = p.getBoundingClientRect();
      const hit = document.elementFromPoint(
        line.left + 5,
        line.top + line.height / 2,
      );
      return {
        screen: window.innerHeight,
        visual: window.visualViewport?.height,
        start: Math.max(box.top, tabs.getBoundingClientRect().bottom),
        end: box.bottom,
        top: line.top,
        bottom: line.bottom,
        offset: port.scrollHeight - port.scrollTop - port.clientHeight,
        readable: p.contains(hit),
      };
    });
    console.log(step, JSON.stringify(bounds));
    expect.soft(bounds.top, step).toBeGreaterThanOrEqual(bounds.start);
    expect.soft(bounds.bottom, step).toBeLessThanOrEqual(bounds.end);
    expect.soft(bounds.readable, step).toBe(true);
  };
  try {
    await connect(page, scenario);
    await discussion(page);
    await channel
      .getByText("Redesign the client dashboard", { exact: true })
      .first()
      .tap();
    await checkReading();
    await page.setViewportSize({ width: 834, height: 1158 });
    await checkReading();
    // A fast reload can race the frame's debounced scroll save and reopen
    // at the bottom, hiding the checkbox-to-editor focus regression.
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) => key.startsWith("work-system:shell:v1:"))
            .some((key) =>
              localStorage
                .getItem(key)
                ?.includes('"scrollSlot":"thread-screen-body"'),
            ),
        ),
      )
      .toBe(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await checkReading();
    await settle(page);
    const port = thread.locator('[data-slot="thread-screen-body"]');
    const distance = () =>
      port.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    console.log("Restored reading distance from end", await distance());
    await privacy.tap();
    await expect(privacy).toBeChecked();
    const broadcast = composer.getByRole("checkbox", {
      name: "Send to channel",
    });
    await expect(broadcast).not.toBeChecked();
    await expect(broadcast).toBeDisabled();
    await expect(privacy).toBeFocused();
    page.on("console", (message) => {
      if (message.text().startsWith("Editor focus from"))
        console.log(message.text());
    });
    await editor.evaluate((el) => {
      el.addEventListener(
        "focusin",
        (event) => {
          const from = event instanceof FocusEvent && event.relatedTarget;
          console.log(
            "Editor focus from",
            from instanceof Element
              ? (from.getAttribute("aria-label") ?? from.getAttribute("role"))
              : "outside",
          );
        },
        { once: true },
      );
    });
    await editor.tap();
    await expect(editor).toBeFocused();
    await checkReply(latest, "Editor entry before typing");
    await page.keyboard.type(draft);
    await expect(send).toBeEnabled();
    for (const height of [1088, 985, 923, 864, 838]) {
      await page.setViewportSize({ width: 834, height });
      await checkReply(latest, `Keyboard ${height}`);
    }
    // A keyboard guide update can follow the visual viewport resize.
    try {
      await page.evaluate(() => {
        const visual = window.visualViewport;
        if (!visual) throw Error("Missing visual viewport.");
        Object.defineProperty(visual, "height", {
          value: 822,
          configurable: true,
        });
        visual.dispatchEvent(new Event("resize"));
      });
      await checkReply(latest, "Visual viewport leads");
      await page.setViewportSize({ width: 834, height: 822 });
    } finally {
      await page.evaluate(() => {
        if (window.visualViewport) {
          Reflect.deleteProperty(window.visualViewport, "height");
          window.visualViewport.dispatchEvent(new Event("resize"));
        }
      });
    }
    await checkReply(latest, "Settled");
    await expect(editor).toHaveText(draft);
    await expect(editor).toBeFocused();
    await capture(page, "private-first-writing");
    // Observe the local queued row before allowing the real server write.
    const gate = Promise.withResolvers<void>();
    await page.route(
      "**/thread.create",
      async (route) => {
        await gate.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith("/thread.create") &&
        r.request().postDataJSON()?.parentThreadId === scenario.threadId,
    );
    try {
      await send.tap();
      await page.setViewportSize({ width: 834, height: 876 });
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await page.setViewportSize({ width: 834, height: 1020 });
      const pending = thread
        .locator('[data-slot="thread-row"][data-sending]')
        .filter({ hasText: draft });
      await expect(pending).toHaveCount(1);
      await checkReply(draft, "Queued before server acceptance");
      await expect
        .soft(pending.locator('[data-slot="thread-status"] svg'))
        .toBeInViewport({ ratio: 1 });
    } finally {
      gate.resolve();
    }
    await page.setViewportSize({ width: 834, height: 1158 });
    const response = await saved;
    expect(response.status()).toBe(200);
    const post = await response.json();
    expect(post).toMatchObject({
      body: draft,
      isPrivate: true,
      parentThreadId: scenario.threadId,
    });
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const row = thread.locator(`[data-thread-row-focus="${post.id}"]`);
    const badge = row.locator('[data-slot="thread-status"]');
    await expect(row).toContainText(draft);
    await expect(badge).toHaveText("Private");
    await expect(privacy).not.toBeChecked();
    // Keep the same saved message and scroll position for both appearances.
    const root = page.locator("html");
    try {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect
          .poll(() => root.evaluate((el) => el.classList.contains("dark")))
          .toBe(colorScheme === "dark");
        await checkReply(
          draft,
          `Saved without a disclosure tap (${colorScheme})`,
        );
        await expect(badge.locator("svg")).toBeInViewport({ ratio: 1 });
        const png = await page.screenshot({ animations: "disabled" });
        const dir = process.env.PAD_TEST_OUTPUT;
        if (dir) {
          const file =
            colorScheme === "dark"
              ? "private-first-sent-dark.png"
              : "private-first-sent.png";
          await writeFile(join(dir, file), png);
        }
        const edge = await port.evaluate(async (body, data) => {
          const strip = body.querySelector(":scope > .sticky");
          const tab = strip?.querySelector(
            '[data-slot="root-post-section-tabs"] [role="tab"][aria-selected="true"]',
          );
          if (!strip || !tab) throw Error("Missing pinned reply tabs.");
          const box = body.getBoundingClientRect();
          const pinned = strip.getBoundingClientRect();
          const trigger = tab.getBoundingClientRect();
          const line = getComputedStyle(tab, "::after");
          const bottom =
            trigger.bottom -
            parseFloat(getComputedStyle(tab).borderBottomWidth) -
            parseFloat(line.bottom);
          // The rendered gap must be opaque across the entire scrollport,
          // including the part outside the tab labels. Hit testing alone can
          // select the scrollbar rather than the painted background.
          const image = await createImageBitmap(
            new Blob([Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))], {
              type: "image/png",
            }),
          );
          const sample = document.createElement("canvas");
          sample.width = body.clientWidth;
          sample.height = Math.max(
            1,
            Math.floor(pinned.bottom) - Math.ceil(bottom),
          );
          const context = sample.getContext("2d");
          if (!context) throw Error("Cannot read the rendered tab edge.");
          context.drawImage(
            image,
            -Math.round(box.left) - body.clientLeft,
            -Math.ceil(bottom),
          );
          image.close();
          const { data: pixels } = context.getImageData(
            0,
            0,
            sample.width,
            sample.height,
          );
          const background = getComputedStyle(strip).backgroundColor;
          context.fillStyle = background;
          context.fillRect(0, 0, 1, 1);
          const color = context.getImageData(0, 0, 1, 1).data;
          return {
            background,
            width: sample.width,
            opaque:
              color[3] === 255 && pixels.every((v, i) => v === color[i % 4]),
            clearance: pinned.bottom - bottom,
            height: trigger.height,
            offset: body.scrollHeight - body.clientHeight - body.scrollTop,
          };
        }, png.toString("base64"));
        console.log("Pinned Replies", colorScheme, edge);
        expect.soft(edge.opaque).toBe(true);
        expect.soft(edge.clearance).toBeGreaterThan(0);
        expect.soft(edge.height).toBeGreaterThanOrEqual(44);
        expect.soft(Math.abs(edge.offset)).toBeLessThan(1);
      }
    } finally {
      await page.emulateMedia({ colorScheme: "light" });
      await expect(root).not.toHaveClass(/\bdark\b/);
    }
    const visible = async (reader: typeof scenario.owner) =>
      (
        await reader("thread.listReplies", { threadId: scenario.threadId })
      ).threads.filter(
        (r: { id: string; body: string }) =>
          r.body === draft || r.id === post.id,
      );
    expect(await visible(scenario.owner)).toMatchObject([
      { id: post.id, isPrivate: true },
    ]);
    expect(await visible(scenario.guest)).toEqual([]);
    await expect(
      scenario.guest("thread.get", { threadId: post.id }),
    ).rejects.toThrow(/returned (403|404)/);
    console.log(
      "One private reply for the sender, absent and denied to the peer.",
    );
    // A reader moving to an earlier row must not be dragged back on resize.
    await row.press("ArrowUp");
    await page.setViewportSize({ width: 834, height: 838 });
    await settle(page);
    await expect.poll(distance).toBeGreaterThan(6);
    console.log(
      "Distance after intentional earlier-row navigation",
      await distance(),
    );
    await page.setViewportSize({ width: 834, height: 1158 });
    await disclosure.tap();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(text(draft)).toHaveCount(0);
    await disclosure.tap();
    await expect(text(draft)).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(text(draft)).toHaveCount(0);
    await disclosure.tap();
    await expect(row).toContainText(draft);
    console.log(
      "Manual fold and reopen passed. Returning after sync starts folded.",
    );
  } finally {
    await host.close();
  }
});
