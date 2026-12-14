import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { rdbCommands } from "@work-system/protocol/rdb";
import { startExternalRdbHealth } from "../../server/src/modules/structured-data/external-rdb-health";
import { openStoppableExternalRdbFixture } from "../../server/test/external-rdb-outage.fixture.mjs";
import { openSession } from "./device-data-session";
import { withExternalRdb } from "./external-rdb.fixture.mjs";

test.use({ trace: "off", screenshot: "off", video: "off" });

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Structured Data" });
const databaseButton = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name: "Database: " + name, exact: true });

/** Whether the sidebar's Database Command lists the RDB (P-240). */
async function expectDatabaseListed(page: Page, name: string, listed: boolean) {
  await sidebar(page).getByRole("button", { name: /^Database: / }).click();
  const option = page.getByRole("option", {
    name: new RegExp("^" + name + "(\\s|$)"),
  });
  if (listed) await expect(option).toBeVisible();
  else await expect(option).toHaveCount(0);
  await page.keyboard.press("Escape");
}

async function showDataSidebar(page: Page) {
  if (!(await sidebar(page).isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
  await expect(sidebar(page)).toBeVisible();
}

async function openDatabaseMenu(page: Page, origin: string, database: string) {
  await page.goto(`${origin}/data/${database}`);
  await showDataSidebar(page);
  const details = page.getByRole("region", { name: "Database details" });
  await details
    .locator("[data-frame-menu-header]")
    .getByRole("button", { name: "More", exact: true })
    .click();
}

async function rdbSettings(page: Page, origin: string, database: string) {
  await openDatabaseMenu(page, origin, database);
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const screen = page.locator('[data-slot="database-settings-screen"]');
  await expect(screen).toBeVisible();
  return screen;
}

async function workspaceSettings(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
  const modal = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(modal).toBeVisible();
  return modal;
}

test("DX-05/06/08 external RDB outage, replacement and member reconnect", async ({
  browser,
}, info) => {
  test.setTimeout(165_000);
  await withExternalRdb(
    async ({ a, b, origin, invoke, writer, reader, database, external }) => {
      const publicDb = await invoke(a, rdbCommands.connect.name, {
        name: "warehouse",
        display_name: "Warehouse",
        visibility: "public",
        included_schemas: ["sales"],
        connection: writer,
      });
      const privateDb = await invoke(b, rdbCommands.connect.name, {
        name: "warehouse_private",
        display_name: "Member Warehouse",
        visibility: "private",
        included_schemas: ["sales"],
        connection: reader,
      });

      const contexts = await Promise.all([
        browser.newContext({
          viewport: { width: 1424, height: 900 },
          permissions: ["clipboard-read", "clipboard-write"],
        }),
        browser.newContext({ viewport: { width: 1424, height: 900 } }),
      ]);
      let stopHealth: (() => Promise<void>) | undefined;
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers),
          openSession(contexts[1], origin, b.state.headers),
        ]);
        for (const page of [A, B]) {
          await page.goto(
            `${origin}/data/warehouse/schemas/sales/tables/orders`,
          );
          await showDataSidebar(page);
          await expect(databaseButton(page, "Warehouse")).toBeVisible();
        }
        const grid = (page: Page) => page.locator('[data-slot="data-grid"]');
        await expect(grid(A).getByText("first", { exact: true })).toBeVisible();
        await expect(grid(B).getByText("NULL", { exact: true })).toBeVisible();
        await A.goto(`${origin}/data/warehouse/schemas/sales`);
        const orders = A.getByRole("main")
          .locator('button[data-slot="item"]')
          .and(A.getByRole("button", { name: /^orders(?:\s|$)/ }));
        await expect(orders).toBeVisible();
        const started = Date.now();
        await external.stop();
        stopHealth = startExternalRdbHealth(database);
        const alert = databaseButton(B, "Warehouse").getByLabel(
          "Can't reach Warehouse",
          { exact: true },
        );
        await expect(alert).toBeVisible({ timeout: 65_000 });
        await expect(
          sidebar(B).getByText("Can't reach Warehouse. Retrying every minute.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(grid(B)).toHaveCount(0);
        await expect(
          A.getByText("Can't reach Warehouse. Retrying every minute.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(orders).toHaveCount(0);
        await B.screenshot({
          path: info.outputPath("warehouse-unavailable.png"),
        });
        const outageMilliseconds = Date.now() - started;
        await external.start();
        const resumed = Date.now();
        await expect(alert).toHaveCount(0, { timeout: 65_000 });
        await expect(grid(B).getByText("first", { exact: true })).toBeVisible();
        await expect(orders).toBeVisible();
        const recoveryMilliseconds = Date.now() - resumed;

        const ownerForm = await rdbSettings(A, origin, "warehouse");
        const endpoint = `postgresql://${reader.user}:${encodeURIComponent(reader.password)}@${reader.host}:${reader.port}/${reader.database}`;
        await A.evaluate(
          (value) => navigator.clipboard.writeText(value),
          endpoint,
        );
        try {
          const uri = ownerForm.getByLabel("Connection string");
          await uri.focus();
          await uri.press("ControlOrMeta+v");
          await expect(uri).toHaveValue("");
        } finally {
          await A.evaluate(() => navigator.clipboard.writeText(""));
        }
        await expect(ownerForm.getByLabel("User", { exact: true })).toHaveValue(
          reader.user,
        );
        await ownerForm
          .getByRole("button", { name: "Test connection", exact: true })
          .click();
        await expect(
          ownerForm.getByText(/This user can only read\./),
        ).toBeVisible();
        const changed = A.waitForResponse((response) =>
          response.url().endsWith("/api/commands/rdb.update"),
        );
        await ownerForm
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await changed).status()).toBe(200);
        await expect(
          ownerForm.getByLabel("Password", { exact: true }),
        ).toHaveValue("");
        await expect(
          databaseButton(B, "Warehouse").getByText("Read only", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          B.getByText("This database connection is read-only.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(grid(B).getByText("first", { exact: true })).toBeVisible();
        await B.screenshot({
          path: info.outputPath("warehouse-read-only.png"),
        });
        await openDatabaseMenu(B, origin, "warehouse");
        await expect(
          B.getByRole("menuitem", { name: "Disconnect…", exact: true }),
        ).toHaveCount(0);
        await B.keyboard.press("Escape");
        const peerForm = await rdbSettings(B, origin, "warehouse");
        await expect(
          peerForm.getByText("Connection", { exact: true }),
        ).toHaveCount(0);
        await expect(
          peerForm.getByRole("button", { name: "Disconnect database" }),
        ).toHaveCount(0);

        await openDatabaseMenu(B, origin, "warehouse_private");
        const confirm = B.getByRole("alertdialog", {
          name: "Disconnect Member Warehouse?",
        });
        await B.getByRole("menuitem", {
          name: "Disconnect…",
          exact: true,
        }).click();
        await confirm
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expectDatabaseListed(B, "Member Warehouse", true);
        const privateForm = await rdbSettings(B, origin, "warehouse_private");
        await privateForm
          .getByRole("button", { name: "Disconnect database" })
          .click();
        const archived = B.waitForResponse((response) =>
          response.url().endsWith("/api/commands/rdb.disconnect"),
        );
        await confirm
          .getByRole("button", { name: "Disconnect", exact: true })
          .click();
        expect((await archived).status()).toBe(200);
        await expectDatabaseListed(B, "Member Warehouse", false);

        const ownerSettings = await workspaceSettings(A);
        const ownerArchive = await invoke(a, rdbCommands.list.name, {
          includeExternal: true,
          archived: true,
        });
        expect(
          ownerArchive.rdbs.filter(
            (row: { status: string }) => row.status === "archived",
          ),
        ).toHaveLength(0);
        await expect(
          ownerSettings.getByRole("button", {
            name: "Archived databases",
            exact: true,
          }),
        ).toHaveCount(0);

        let archivedReads = 0;
        await B.route("**/api/commands/rdb.list", async (route) => {
          if (!route.request().postDataJSON().archived) return route.continue();
          archivedReads++;
          if (archivedReads === 1) return route.abort("failed");
          return route.continue();
        });
        const memberSettings = await workspaceSettings(B);
        await memberSettings
          .getByRole("button", { name: "Archived databases", exact: true })
          .click();
        await expect(
          memberSettings.getByText("Couldn't load archived databases."),
        ).toBeVisible();
        await memberSettings
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        const reconnect = memberSettings.getByRole("button", {
          name: "Reconnect Member Warehouse",
          exact: true,
        });
        await expect(reconnect).toBeVisible();
        expect(archivedReads).toBe(2);
        await B.screenshot({ path: info.outputPath("member-archive.png") });
        const reconnected = B.waitForResponse((response) =>
          response.url().endsWith("/api/commands/rdb.reconnect"),
        );
        await reconnect.click();
        const resp = await reconnected;
        expect(resp.status()).toBe(200);
        expect(resp.request().postDataJSON()).toEqual({
          rdbId: privateDb.rdbId,
        });
        await expect(
          memberSettings.getByText("No archived databases", { exact: true }),
        ).toBeVisible();
        await memberSettings
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await expectDatabaseListed(B, "Member Warehouse", true);
        expect(await invoke(b, rdbCommands.get.name, privateDb)).toMatchObject({
          id: privateDb.rdbId,
          status: "available",
        });

        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              publicRdbId: publicDb.rdbId,
              memberRdbId: privateDb.rdbId,
              outageMilliseconds,
              recoveryMilliseconds,
              archivedReadsBeforeReconnect: 2,
              unauthorizedArchivedDatabases: 0,
              reconnectUsesStoredCredentials: true,
            },
            null,
            2,
          ),
        );
      } finally {
        try {
          await Promise.all(contexts.map((context) => context.close()));
        } finally {
          await stopHealth?.();
        }
      }
    },
    openStoppableExternalRdbFixture,
  );
});
