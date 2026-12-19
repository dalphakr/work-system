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
    await page
      .getByRole("button", { name: "Browse plugins", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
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
    expect(added).toHaveLength(0);
  } finally {
    await owner.close();
    await member.close();
  }
});
