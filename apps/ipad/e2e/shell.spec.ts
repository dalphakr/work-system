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
async function capture(page: Page, name: string) {
  await settle(page);
  const dir = process.env.PAD_TEST_OUTPUT;
  if (dir)
    await page.screenshot({
      path: join(dir, `${name}.png`),
      animations: "disabled",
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
    await expect(rail).toHaveCSS("width", "36px");
    await expect(rail).toHaveCSS("height", "36px");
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
    await expect(original).toHaveCSS("height", "34px");
    const close = original.getByRole("button", { name: /^Close / });
    await expect(close).toHaveCSS("width", "24px");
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
    await expect(types).toHaveCSS("width", "94px");
    await expect(types).toHaveCSS("height", "32px");
    await expect(types).toHaveText("");
    await expect(
      composer.getByRole("tablist", { name: "Writing mode" }),
    ).toHaveCSS("height", "32px");
    const issue = types.getByRole("tab", { name: "Issue", exact: true });
    const thread = types.getByRole("tab", { name: "Thread", exact: true });
    const target = await issue.boundingBox();
    if (!target) throw Error("Issue tab is missing.");
    await page.touchscreen.tap(target.x + target.width / 2, target.y - 6);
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
    await expect(
      composer.getByRole("checkbox", { name: "Send to channel" }),
    ).toBeDisabled();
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
