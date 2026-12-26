import { expect, type Locator, type Page } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { gate } from "./loading-feedback";
import { mockPluginDirectory } from "./plugin-install";

const sourceNames = [
  "Browse plugins",
  "Project folder",
  "Package",
  "MCP server",
];

function pluginSearch(dialog: Locator) {
  return dialog.getByRole("textbox", { name: "Search plugins or file types" });
}

async function expectSingleDialog(page: Page, name: string) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toHaveAccessibleName(name);
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(1);
}

async function expectBrowse(page: Page) {
  await expectSingleDialog(page, "Add plugin");
  const dialog = page.getByRole("dialog");
  const header = dialog.locator('[data-slot="dialog-header"]');
  await expect(
    header.getByRole("heading", { name: "Add plugin" }),
  ).toBeVisible();
  const tabs = header.getByRole("tablist", { name: "Add from" });
  await expect(tabs).toHaveAttribute("data-variant", "line");
  await expect(tabs.getByRole("tab")).toHaveText(sourceNames);
  await expect(tabs.getByRole("tab", { selected: true })).toHaveText(
    "Browse plugins",
  );
  await expect(
    dialog.getByRole("button", { name: "Browse plugins" }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("tabpanel", { name: "Browse plugins" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /^(Cancel|Continue)$/ }),
  ).toHaveCount(0);
  await expect(pluginSearch(dialog)).toBeVisible();
}

async function expectPinnedDirectory(page: Page, dialog: Locator) {
  const list = dialog.getByRole("list", { name: "Plugins" });
  const rows = list.getByRole("listitem");
  const fade = list
    .locator("xpath=../..")
    .locator(':scope > [aria-hidden="true"]');
  const pinned = [
    dialog.getByRole("heading"),
    dialog.getByRole("button", { name: "Close", exact: true }),
    dialog.getByRole("tablist"),
    pluginSearch(dialog),
    dialog.getByLabel("Category", { exact: true }),
    dialog.getByText(/^From dalphakr\/work-system-plugin\./),
  ];
  for (const control of pinned) await expect(control).toBeInViewport();
  const positions = () =>
    Promise.all(pinned.map((control) => control.boundingBox()));
  const before = await positions();
  await expect(fade).toBeVisible();
  await expect(fade).toHaveCSS("pointer-events", "none");
  await expect(rows.last()).not.toBeInViewport();
  await rows.first().hover();
  await page.mouse.wheel(0, 2400);
  await expect(rows.last()).toBeInViewport({ ratio: 0.99 });
  await expect(rows.first()).not.toBeInViewport();
  await expect(fade).toBeHidden();
  expect(await positions()).toEqual(before);
  await page.mouse.wheel(0, -2400);
  await expect(rows.first()).toBeInViewport({ ratio: 0.99 });
  await expect(fade).toBeVisible();

  await pluginSearch(dialog).fill(".note9");
  await expect(rows).toHaveCount(1);
  await expect(fade).toBeHidden();
  expect(await positions()).toEqual(before);
  await pluginSearch(dialog).clear();
  await expect(fade).toBeVisible();
}

test("Add plugin keeps the four header tabs in place across sources, scrolling and resizing", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const plugins = Array.from({ length: 12 }, (_, i) => ({
      name: `notes-${i}`,
      displayName: `Notes ${i}`,
      category: "Documents",
      description: "Open notes from a project.",
      extensions: [`note${i}`],
      version: "1.0.0",
      sha256: i.toString(16).repeat(64),
      size: 1024,
    }));
    await mockPluginDirectory(page, plugins);
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    const launcher = page.getByRole("button", {
      name: "Add plugin",
      exact: true,
    });
    await launcher.click();
    const dialog = page.getByRole("dialog");
    await expectBrowse(page);
    const tabs = dialog.getByRole("tablist");
    const selected = tabs.getByRole("tab", { selected: true });
    const search = pluginSearch(dialog);
    await expect(search).toBeFocused();
    await expect(dialog.getByRole("listitem")).toHaveCount(plugins.length);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.keyboard.press("Shift+Tab");
    await expect(selected).toBeFocused();
    for (const [key, name] of [
      ["ArrowRight", "Project folder"],
      ["ArrowRight", "Package"],
      ["End", "MCP server"],
      ["Home", "Browse plugins"],
    ] as const) {
      await page.keyboard.press(key);
      await expect(selected).toHaveText(name);
      await expect(selected).toBeFocused();
      await expect(dialog.getByRole("tabpanel", { name })).toBeVisible();
    }

    const tabPositions = () =>
      tabs.getByRole("tab").evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      const browseWidth = width === 480 ? 448 : 672;
      const browseBox = {
        x: (width - browseWidth) / 2,
        y: 90,
        width: browseWidth,
        height: 720,
      };
      await expect.poll(() => dialog.boundingBox()).toEqual(browseBox);
      const initial = await tabPositions();
      const group = await tabs.boundingBox();
      if (!group) throw Error("Missing Add plugin tabs.");
      expect(group.x + group.width / 2).toBeCloseTo(width / 2, 0);
      expect(group.y).toBe(130);
      expect(group.width).toBeLessThanOrEqual(browseWidth - 32);
      for (const [name, height] of [
        ["Project folder", 305],
        ["Package", 292],
        ["MCP server", 229],
      ] as const) {
        // The second click must still land on the same tab after the dialog narrows.
        await tabs.getByRole("tab", { name }).dblclick();
        await expect(selected).toHaveText(name);
        await expect(dialog.getByRole("tabpanel", { name })).toBeVisible();
        if (name === "Project folder") {
          await expect(
            dialog
              .getByLabel("Project", { exact: true })
              .locator('[data-slot="select-value"]'),
          ).toHaveText("Select a project");
        }
        await expect(
          dialog.getByRole("button", { name: "Continue" }),
        ).toBeDisabled();
        await expect(
          dialog.getByRole("button", { name: "Cancel" }),
        ).toBeVisible();
        const manualWidth = width === 480 ? 448 : 480;
        const box = await dialog.boundingBox();
        if (!box) throw Error("Missing manual installer.");
        expect(box).toMatchObject({
          x: (width - manualWidth) / 2,
          y: 90,
          width: manualWidth,
        });
        // The narrow footer stacks the buttons. Allow for fractional label line heights.
        expect(
          Math.abs(box.height - height - (width === 480 ? 40 : 0)),
        ).toBeLessThanOrEqual(2);
        expect(await tabPositions()).toEqual(initial);
        await tabs.getByRole("tab", { name: "Browse plugins" }).click();
        await expect(search).toBeVisible();
        expect(await dialog.boundingBox()).toEqual(browseBox);
        expect(await tabPositions()).toEqual(initial);
      }
      await expectSingleDialog(page, "Add plugin");
      if (width !== 710) await expectPinnedDirectory(page, dialog);
    }
    await page.setViewportSize({ width: 1424, height: 640 });
    await expect
      .poll(() => dialog.boundingBox())
      .toEqual({ x: 376, y: 32, width: 672, height: 576 });
    await expectPinnedDirectory(page, dialog);
    await tabs.getByRole("tab", { name: "MCP server" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(launcher).toBeFocused();
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByRole("navigation", { name: "Home", exact: true }),
    ).toBeVisible();
  } finally {
    await owner.close();
    await member.close();
  }
});

test("Add plugin offers retry offline and falls back to Project folder when Browse is denied", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    let requests = 0;
    await page.route("**/api/commands/plugin.browse", (route) => {
      requests++;
      return route.fulfill({
        status: 403,
        json: {
          error: { code: "forbidden", message: "Directory access denied." },
        },
      });
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    const open = page.getByRole("button", { name: "Add plugin", exact: true });
    await expect(open).toBeVisible();
    // Pause the browser's query listener without disconnecting the workspace session.
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await open.click();
    await expectBrowse(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("alert")).toContainText(
      "Check your connection",
    );
    await expect(
      dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Install / })).toHaveCount(
      0,
    );
    expect(requests).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const tabs = dialog
      .locator('[data-slot="dialog-header"]')
      .getByRole("tablist");
    await expect(tabs.getByRole("tab")).toHaveText(sourceNames.slice(1));
    await expect(tabs).toHaveAttribute("data-variant", "line");
    await expectSingleDialog(page, "Add plugin");
    await expect(pluginSearch(dialog)).toHaveCount(0);
    const project = tabs.getByRole("tab", { name: "Project folder" });
    await expect(project).toBeFocused();
    await expect(project).toHaveAttribute("aria-selected", "true");
    const projectField = dialog.getByLabel("Project", { exact: true });
    await expect(projectField).toBeVisible();
    await expect(projectField.locator('[data-slot="select-value"]')).toHaveText(
      "Select a project",
    );
    await expect(dialog.getByLabel("Folder", { exact: true })).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Continue" }),
    ).toBeDisabled();
    await page.keyboard.press("End");
    await expect(dialog.getByLabel("Server URL")).toBeVisible();
    await page.keyboard.press("Home");
    await expect(project).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests).toBe(1);
  } finally {
    await owner.close();
    await member.close();
  }
});

test("the plugin directory stays open across sidebar changes, filters extensions, and reviews before Add", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const firstLoad = gate();
  const inspection = gate();
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const entry = {
      name: "workbook",
      displayName: "Workbook",
      version: "1.0.0",
      category: "Documents",
      description: "Edit spreadsheets.",
      extensions: ["xlsx"],
      size: 1024,
      sha256: "a".repeat(64),
    };
    let browse = 0;
    await page.route("**/api/commands/plugin.browse", async (route) => {
      if (++browse === 1) {
        await firstLoad.wait;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "plugin_unavailable",
              message: "Could not load the plugin directory.",
            },
          },
        });
      }
      await route.fulfill({
        json: { schemaVersion: 1, release: "1.0.0", plugins: [entry] },
      });
    });
    const sources: unknown[] = [];
    await page.route("**/api/commands/plugin.inspect", async (route) => {
      sources.push(route.request().postDataJSON());
      await inspection.wait;
      await route.fulfill({
        json: {
          source: "package",
          name: entry.name,
          version: entry.version,
          description: entry.description,
          displayName: entry.displayName,
          icon: null,
          fileTypes: [{ extension: "xlsx", name: "Workbook", kind: "file" }],
          menu: [],
          entrypoints: [
            {
              type: "file",
              extensions: ["xlsx"],
              toolName: null,
              resourceUri: "ui://workbook/file.html",
            },
          ],
          csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
          skillCount: 1,
          envKeys: [],
          runOn: null,
          projectId: null,
          path: "workbook.zip",
          commitSha: entry.sha256,
          packageHash: entry.sha256,
        },
      });
    });
    const added: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/plugin.add")) added.push(r.postDataJSON());
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await expect(page.getByText("No plugins added yet")).toBeVisible();
    await expect(page.getByText("Built-in", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Browse plugins|Load from folder/ }),
    ).toHaveCount(0);
    expect(browse).toBe(0);
    await page.getByRole("button", { name: "Add plugin" }).click();
    const dialog = page.getByRole("dialog");
    const search = pluginSearch(dialog);
    await expectBrowse(page);
    await expect(search).toBeFocused();
    await expect(
      dialog.getByRole("status", { name: "Loading plugins" }),
    ).toBeVisible();
    await expect.poll(() => browse).toBe(1);
    firstLoad.release();
    await expect(dialog.getByRole("alert")).toContainText(
      "Could not load the plugin directory.",
    );
    await expect(dialog.getByRole("button", { name: /^Install / })).toHaveCount(
      0,
    );
    await expect(dialog.getByRole("tab", { disabled: false })).toHaveCount(4);
    await dialog.getByRole("button", { name: "Try again" }).click();
    const install = dialog.getByRole("button", { name: "Install Workbook" });
    await expect(install).toBeVisible();
    await search.fill("photo");
    await expect(dialog.getByText("No matching plugins")).toBeVisible();
    await dialog.getByRole("button", { name: "Clear filters" }).click();
    await expect(search).toHaveValue("");
    await search.fill(".XLSX");
    await page.setViewportSize({ width: 480, height: 750 });
    await install.click();
    await expect(install).toHaveText("Checking…");
    await expect(install).toBeDisabled();
    await expect(dialog.getByRole("tab", { disabled: true })).toHaveCount(4);
    inspection.release();
    await expectSingleDialog(page, "Add Workbook");
    await expect(
      dialog.getByRole("heading", { name: "Add Workbook" }),
    ).toBeVisible();
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Add", exact: true }),
    ).toBeEnabled();
    expect(sources).toEqual([
      { source: "directory", name: entry.name, packageHash: entry.sha256 },
    ]);
    expect(added).toHaveLength(0);
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await expectBrowse(page);
    await expect(search).toHaveValue(".XLSX");
    await expect(install).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);
    expect(browse).toBe(2);
    expect(added).toHaveLength(0);
  } finally {
    firstLoad.release();
    inspection.release();
    await owner.close();
    await member.close();
  }
});

test("a Global-only plugin needs a fresh review and explicit Add after each directory change", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const entry = (revision: number) => ({
      name: "standup",
      displayName: "Standup",
      description: "Collect daily updates.",
      category: "  Team & Planning  ",
      version: `1.0.${revision}`,
      sha256: String(revision).repeat(64),
      extensions: [],
      editable: [],
      conditional: [],
      size: 1024,
    });
    const source = (revision: number) => ({
      source: "directory",
      name: "standup",
      packageHash: entry(revision).sha256,
    });
    const metadata = (revision: number) => ({
      source: "package",
      name: "standup",
      displayName: "Standup",
      description: entry(revision).description,
      version: entry(revision).version,
      icon: null,
      fileTypes: [],
      menu: [],
      entrypoints: [
        {
          type: "global",
          toolName: null,
          resourceUri: "ui://standup/view.html",
        },
      ],
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
      skillCount: 0,
      envKeys: [],
      runOn: null,
    });
    const changed = {
      status: 409,
      json: {
        error: { code: "revision_changed", message: "The directory changed." },
      },
    };
    let revision = 1;
    let failRefresh = false;
    const inspected: unknown[] = [];
    const added: unknown[] = [];
    await page.route("**/api/commands/plugin.browse", async (route) => {
      if (failRefresh) {
        failRefresh = false;
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "plugin_unavailable",
              message: "Cannot refresh plugins.",
            },
          },
        });
      }
      await route.fulfill({
        json: {
          schemaVersion: 1,
          release: entry(revision).version,
          plugins: [
            entry(revision),
            {
              ...entry(0),
              name: "notes",
              displayName: "Notes",
              category: "Documents",
            },
          ],
        },
      });
    });
    await page.route("**/api/commands/plugin.inspect", async (route) => {
      inspected.push(route.request().postDataJSON());
      if (revision === 1) {
        revision = 2;
        return route.fulfill(changed);
      }
      await route.fulfill({
        json: {
          ...metadata(revision),
          projectId: null,
          path: "standup.zip",
          commitSha: entry(revision).sha256,
          packageHash: entry(revision).sha256,
        },
      });
    });
    await page.route("**/api/commands/plugin.add", async (route) => {
      added.push(route.request().postDataJSON());
      if (revision === 2) {
        revision = 3;
        failRefresh = true;
        return route.fulfill(changed);
      }
      await route.fulfill({
        json: {
          ...metadata(revision),
          id: "standup",
          activeReleaseId: "release-3",
          latestReleaseId: "release-3",
          status: "enabled",
          addedBy: null,
          canManage: true,
          updateAvailable: false,
        },
      });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    const trigger = page.getByRole("button", {
      name: "Add to Apps",
      exact: true,
    });
    await trigger.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Add plugin…",
      "Load from folder…",
    ]);
    await expect(
      menu.getByRole("menuitem", { name: "Load from folder…" }),
    ).toBeDisabled();
    await expect(
      menu.getByRole("menuitem", { name: "Add plugin…" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expectBrowse(page);
    const search = pluginSearch(dialog);
    await expect(search).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expectSingleDialog(page, "Add plugin");
    await expect(menu).toHaveCount(0);
    await expect(search).toBeFocused();
    expect(inspected).toHaveLength(0);
    expect(added).toHaveLength(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.getByRole("menuitem", { name: "Add plugin…" }).click();
    await dialog.getByRole("tab", { name: "Package" }).click();
    const browseTab = dialog.getByRole("tab", { name: "Browse plugins" });
    await browseTab.dblclick();
    await expectBrowse(page);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await page.getByRole("menuitem", { name: "Add plugin…" }).click();
    await dialog.getByRole("tab", { name: "MCP server" }).click();
    await browseTab.click();
    await expectBrowse(page);
    const install = dialog.getByRole("button", { name: "Install Standup" });
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    const notice = dialog.getByText(/directory changed/i);
    await expect(dialog.getByText("Team & Planning · 1 KB")).toBeVisible();
    await expect(dialog.getByText("Notes", { exact: true })).toBeVisible();
    const category = dialog.getByLabel("Category", { exact: true });
    await category.click();
    await page.getByRole("option", { name: "Team & Planning" }).click();
    await expect(dialog.getByText("Notes", { exact: true })).toHaveCount(0);
    await search.fill("PLANNING daily");
    await dialog.getByRole("tab", { name: "Project folder" }).click();
    await browseTab.click();
    await expect(search).toHaveValue("PLANNING daily");
    await expect(category.locator('[data-slot="select-value"]')).toHaveText(
      "Team & Planning",
    );
    await page.setViewportSize({ width: 710, height: 800 });
    await install.click();
    await expect(notice).toBeVisible();
    await expect(dialog.getByText("v1.0.2", { exact: true })).toBeVisible();
    expect(inspected).toEqual([source(1)]);
    expect(added).toHaveLength(0);

    await install.click();
    await expect(
      dialog.getByRole("heading", { name: "Add Standup" }),
    ).toBeVisible();
    await expect(dialog.getByRole("tablist")).toHaveCount(0);
    await expect(dialog.getByText("Home", { exact: true })).toBeVisible();
    await expect(
      dialog.getByText(/^(Editing|Conditional|File types|Run on|Skills)$/),
    ).toHaveCount(0);
    await expect(dialog.locator('[data-slot="plugin-icon"] svg')).toBeVisible();
    expect(added).toHaveLength(0);
    await add.click();
    await expect(notice).toBeVisible();
    await expect(dialog.getByText("Cannot refresh plugins.")).toBeVisible();
    await expect(add).toHaveCount(0);
    await expect(install).toHaveCount(0);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await page.setViewportSize({ width: 480, height: 750 });
    await expect(dialog.getByText("v1.0.3", { exact: true })).toBeVisible();
    expect(inspected).toEqual([source(1), source(2)]);
    expect(added).toEqual([{ ...source(2), env: {} }]);

    await install.click();
    await expect(dialog.getByText("standup · v1.0.3")).toBeVisible();
    expect(inspected).toEqual([source(1), source(2), source(3)]);
    expect(added).toHaveLength(1);
    await add.click();
    await expect(dialog).toHaveCount(0);
    expect(added).toEqual([
      { ...source(2), env: {} },
      { ...source(3), env: {} },
    ]);
  } finally {
    await owner.close();
    await member.close();
  }
});
