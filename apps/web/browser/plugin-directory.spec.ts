import { expect } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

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
      if (++browse === 1)
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "plugin_unavailable",
              message: "Could not load the plugin directory.",
            },
          },
        });
      await route.fulfill({
        json: { schemaVersion: 1, release: "1.0.0", plugins: [entry] },
      });
    });
    const sources: unknown[] = [];
    await page.route("**/api/commands/plugin.inspect", async (route) => {
      sources.push(route.request().postDataJSON());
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
    await page.getByRole("button", { name: "Add plugin" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAccessibleName("Add plugin");
    const browseRow = dialog.getByRole("button", { name: "Browse plugins" });
    await expect(browseRow).toBeFocused();
    await expect(dialog.getByRole("tab")).toHaveText([
      "Project folder",
      "Package",
      "MCP server",
    ]);
    await page.keyboard.press("Tab");
    await expect(
      dialog.getByRole("tab", { name: "Project folder" }),
    ).toBeFocused();
    expect(browse).toBe(0);
    await browseRow.dblclick();
    await expect(dialog).toHaveAccessibleName("Browse plugins");
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(1);
    await dialog.getByRole("button", { name: "Try again" }).click();
    const search = dialog.getByRole("textbox");
    await search.fill("photo");
    await expect(dialog.getByText("No matching plugins")).toBeVisible();
    await dialog.getByRole("button", { name: "Clear filters" }).click();
    await search.fill(".XLSX");
    await page.setViewportSize({ width: 480, height: 750 });
    await dialog.getByRole("button", { name: "Install Workbook" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Add Workbook" }),
    ).toBeVisible();
    expect(sources).toEqual([
      { source: "directory", name: entry.name, packageHash: entry.sha256 },
    ]);
    expect(added).toHaveLength(0);
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(search).toHaveValue(".XLSX");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);
    expect(browse).toBe(2);
    expect(added).toHaveLength(0);
  } finally {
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
    await expect(dialog).toHaveAccessibleName("Add plugin");
    await expect(
      dialog.getByRole("button", { name: "Browse plugins" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveAccessibleName("Browse plugins");
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(1);
    await expect(menu).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.getByRole("menuitem", { name: "Add plugin…" }).click();
    await dialog.getByRole("tab", { name: "Package" }).click();
    await dialog.getByRole("button", { name: "Browse plugins" }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await page.getByRole("menuitem", { name: "Add plugin…" }).click();
    await dialog.getByRole("tab", { name: "MCP server" }).click();
    await dialog.getByRole("button", { name: "Browse plugins" }).click();
    await expect(dialog).toHaveAccessibleName("Browse plugins");
    const install = dialog.getByRole("button", { name: "Install Standup" });
    const add = dialog.getByRole("button", { name: "Add", exact: true });
    const notice = dialog.getByText(/directory changed/i);
    await expect(dialog.getByText("Team & Planning · 1 KB")).toBeVisible();
    await expect(dialog.getByText("Notes", { exact: true })).toBeVisible();
    await dialog.getByLabel("Category", { exact: true }).click();
    await page.getByRole("option", { name: "Team & Planning" }).click();
    await expect(dialog.getByText("Notes", { exact: true })).toHaveCount(0);
    await dialog.getByRole("textbox").fill("PLANNING daily");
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
