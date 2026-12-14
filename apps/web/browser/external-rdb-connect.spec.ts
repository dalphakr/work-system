import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { type PgConnection, rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { openSession } from "./device-data-session";
import { withExternalRdb } from "./external-rdb.fixture.mjs";
import { showWorkspaceSidebar } from "./workspace-sidebar-fixture";

test.use({ trace: "off", screenshot: "off", video: "off" });

const menu = (page: Page) =>
  page.getByRole("navigation", { name: "Structured Data" });
const databaseButton = (page: Page, name: string) =>
  menu(page).getByRole("button", { name: "Database: " + name, exact: true });
const databaseOption = (page: Page, name: string) =>
  page.getByRole("option", { name: new RegExp("^" + name + "(\\s|$)") });
const responseFor = (page: Page, name: string) =>
  page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/commands/${name}`,
  );

async function showDataMenu(page: Page) {
  await showWorkspaceSidebar(page);
  if (!(await menu(page).isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
}

async function openDialog(page: Page) {
  await showDataMenu(page);
  await menu(page).getByRole("button", { name: /^Database: / }).click();
  await page.getByRole("option", { name: "Connect database" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Connect a database",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  // The closing Database Command must not take focus back from the Dialog.
  await expect
    .poll(() =>
      page.evaluate(
        () => !!document.activeElement?.closest('[role="dialog"]'),
      ),
    )
    .toBe(true);
  return dialog;
}

async function pasteConnection(
  page: Page,
  dialog: Locator,
  connection: PgConnection,
  host = connection.host,
) {
  // The clipboard and password fields are masked. Avoid logging a fill action
  // or attaching a trace containing the ephemeral connection string or body.
  const uri = `postgresql://${connection.user}:${encodeURIComponent(connection.password)}@${host}:${connection.port}/${connection.database}`;
  await page.evaluate((text) => navigator.clipboard.writeText(text), uri);
  try {
    const input = dialog.getByLabel("Connection string");
    await expect(input).toHaveAttribute("type", "password");
    await input.focus();
    await input.press("ControlOrMeta+v");
    await expect(input).toHaveValue("");
    await expect(dialog.getByLabel("Host", { exact: true })).toHaveValue(host);
    await expect(dialog.getByLabel("Port", { exact: true })).toHaveValue(
      String(connection.port),
    );
    const password = dialog.getByLabel("Password", { exact: true });
    await expect(password).toHaveAttribute("type", "password");
    expect(
      await password.evaluate(
        (element: HTMLInputElement) => element.value.length > 0,
      ),
    ).toBe(true);
  } finally {
    await page.evaluate(() => navigator.clipboard.writeText(""));
  }
}

async function testConnection(page: Page, dialog: Locator) {
  const response = responseFor(page, rdbCommands.testConnection.name);
  await dialog
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  return response;
}

async function connect(page: Page, dialog: Locator) {
  const response = responseFor(page, rdbCommands.connect.name);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  const completed = await response;
  expect(completed.status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  return rdbCommands.connect.output.parse(await completed.json()).rdbId;
}

function screenshot(page: Page, path: string) {
  return page.screenshot({
    path,
    mask: [page.locator('input[type="password"]')],
  });
}

const connectButton = (dialog: Locator) =>
  dialog.getByRole("button", { name: "Connect", exact: true });

test("DX-01–05 external PostgreSQL setup from the Structured Data menu", async ({
  browser,
}, info) => {
  await withExternalRdb(async ({ a, b, origin, invoke, writer, reader }) => {
    const contexts = await Promise.all([
      browser.newContext({
        permissions: ["clipboard-read", "clipboard-write"],
      }),
      browser.newContext({
        permissions: ["clipboard-read", "clipboard-write"],
      }),
    ]);
    try {
      const [A, B] = await Promise.all([
        openSession(contexts[0], origin, a.state.headers),
        openSession(contexts[1], origin, b.state.headers),
      ]);
      let connectRequests = 0;
      for (const page of [A, B]) {
        page.on("request", (request) => {
          if (new URL(request.url()).pathname === "/api/commands/rdb.connect")
            connectRequests++;
        });
        await page.goto(origin);
        await page
          .getByRole("button", { name: "Structured Data", exact: true })
          .click();
        await expect(
          databaseButton(page, "Workspace"),
        ).toBeVisible();
      }
      const externalList = async () =>
        rdbCommands.list.output
          .parse(
            await invoke(a, rdbCommands.list.name, { includeExternal: true }),
          )
          .rdbs.filter(({ kind }) => kind === "postgres");
      expect(await externalList()).toHaveLength(0);

      await B.setViewportSize({ width: 480, height: 760 });
      const failed = await openDialog(B);
      await expect(connectButton(failed)).toBeDisabled();
      await pasteConnection(B, failed, reader, "169.254.169.254");
      const denied = await testConnection(B, failed);
      expect(denied.status()).toBe(400);
      await expect(
        failed.getByLabel("Host", { exact: true }),
      ).toHaveAccessibleDescription(
        "The server can't connect to this address.",
      );
      await expect(connectButton(failed)).toBeDisabled();
      expect(connectRequests).toBe(0);
      expect(await externalList()).toHaveLength(0);
      await screenshot(B, info.outputPath("member-address-denied-480.png"));
      expect(
        await invoke(b, accountCommands.getSession.name, {}).then(
          (session: { member: { role: string } }) => session.member.role,
        ),
      ).toBe("member");

      // Start a new member session on the same browser context while its
      // previous member's failed draft and credentials are still open.
      await contexts[1].clearCookies();
      const switched = await openSession(contexts[1], origin, a.state.headers);
      await B.reload();
      const clean = await openDialog(B);
      for (const label of ["Connection string", "Host", "User", "Password"])
        await expect(
          clean.getByLabel(label, { exact: label !== "Connection string" }),
        ).toHaveValue("");
      await expect(connectButton(clean)).toBeDisabled();
      await clean.getByRole("button", { name: "Cancel", exact: true }).click();
      await switched.close();
      await contexts[1].clearCookies();
      const rebinding = await openSession(contexts[1], origin, b.state.headers);
      await rebinding.close();
      await B.reload();
      await showDataMenu(B);

      await A.setViewportSize({ width: 1424, height: 900 });
      const dialog = await openDialog(A);
      await dialog.getByLabel("Name", { exact: true }).fill("warehouse");
      await dialog
        .getByLabel("Display name", { exact: true })
        .fill("Warehouse");
      await dialog.getByRole("radio", { name: "Public" }).click();
      await pasteConnection(A, dialog, writer);
      const probe = await testConnection(A, dialog);
      expect(probe.status()).toBe(200);
      const writable = rdbCommands.testConnection.output.parse(
        await probe.json(),
      );
      expect(writable).toMatchObject({
        can_write: true,
        schemas: ["public", "sales"],
      });
      await expect(
        dialog.getByText(
          `Connected to PostgreSQL ${writable.server_version}. This user can read and write.`,
        ),
      ).toBeVisible();
      await expect(
        dialog.getByRole("checkbox", { name: "public", exact: true }),
      ).toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "sales", exact: true }),
      ).toBeChecked();
      expect(connectRequests).toBe(0);
      expect(await externalList()).toHaveLength(0);

      const host = dialog.getByLabel("Host", { exact: true });
      await host.fill("localhost");
      await expect(connectButton(dialog)).toBeDisabled();
      await expect(dialog.getByRole("checkbox", { name: "sales" })).toHaveCount(
        0,
      );
      await host.fill(writer.host);
      const restored = await testConnection(A, dialog);
      expect(restored.status()).toBe(200);
      await dialog
        .getByRole("checkbox", { name: "public", exact: true })
        .click();
      await screenshot(A, info.outputPath("owner-tested-1424.png"));
      const warehouseId = await connect(A, dialog);
      expect(connectRequests).toBe(1);

      // The member who connected it sees the new RDB. The other member keeps
      // their choice and finds it in the Database Command (P-240).
      await expect(databaseButton(A, "Warehouse")).toBeVisible();
      await expect(databaseButton(B, "Workspace")).toBeVisible();
      await menu(B).getByRole("button", { name: /^Database: / }).click();
      await expect(databaseOption(B, "Warehouse")).toHaveCount(1);
      await databaseOption(B, "Warehouse").click();
      for (const page of [A, B]) {
        await expect(databaseButton(page, "Warehouse")).toBeVisible();
        await expect(
          menu(page).getByRole("button", { name: "Schema: sales", exact: true }),
        ).toBeVisible();
        await expect(
          menu(page).getByRole("button", { name: "orders", exact: true }),
        ).toBeVisible();
        await expect(
          menu(page).getByText("Review off", { exact: true }),
        ).toHaveCount(0);
      }
      await menu(A).getByRole("button", { name: "Overview", exact: true }).click();
      const details = A.getByRole("region", { name: "Database details" });
      await expect(
        details.getByText("PostgreSQL", { exact: true }),
      ).toBeVisible();
      await expect(
        details.getByRole("button", { name: /sales/i }),
      ).toBeVisible();
      await expect(
        details.getByRole("button", { name: /public/i }),
      ).toHaveCount(0);
      await details.getByRole("button", { name: /sales/i }).click();
      await expect(A).toHaveURL(/\/data\/warehouse\/schemas\/sales$/);
      await expect(
        A.locator('[data-slot="schema-screen"]').getByRole("button", {
          name: /orders/i,
        }),
      ).toBeVisible();
      await screenshot(A, info.outputPath("warehouse-sales-orders.png"));

      const sales = A.locator('[data-slot="schema-screen"]');
      const described = responseFor(A, tableCommands.describe.name);
      const loaded = responseFor(A, tableCommands.rows.name);
      await sales.getByRole("button", { name: /orders/i }).click();
      await expect(A).toHaveURL(
        /\/data\/warehouse\/schemas\/sales\/tables\/orders$/,
      );
      const descriptionResponse = await described;
      const rowsResponse = await loaded;
      expect(descriptionResponse.status()).toBe(200);
      expect(rowsResponse.status()).toBe(200);
      expect(rowsResponse.request().postDataJSON()).toMatchObject({
        rdb: warehouseId,
        schema: "sales",
        table: "orders",
      });
      expect(rowsResponse.request().postDataJSON()).not.toHaveProperty(
        "local_changes",
      );
      expect(rowsResponse.request().postDataJSON()).not.toHaveProperty(
        "includeEditSource",
      );
      const observedRows = tableCommands.rows.output.parse(
        await rowsResponse.json(),
      );
      expect(observedRows.row_count).toBe(3);
      expect(observedRows.rows.some((row) => row.values.label === null)).toBe(
        true,
      );
      const checkGrid = async (page: Page) => {
        const grid = page.locator('[data-slot="data-grid"]');
        await expect(
          grid.getByRole("columnheader", { name: "label" }),
        ).toBeVisible();
        for (const value of ["first", "NULL", "last"])
          await expect(grid.getByText(value, { exact: true })).toBeVisible();
        await expect(grid.getByRole("table")).toHaveAttribute(
          "aria-rowcount",
          "3",
        );
      };
      const insertRow = (page: Page) =>
        page.getByRole("button", { name: "Insert row", exact: true });
      // Both sessions browse Original without a local runtime (DV-16).
      // On the writable connection the edit control is visible but disabled.
      await checkGrid(A);
      await expect(insertRow(A)).toBeVisible();
      await expect(insertRow(A)).toBeDisabled();
      await screenshot(A, info.outputPath("warehouse-orders-data.png"));
      await B.goto(A.url());
      await checkGrid(B);
      await expect(insertRow(B)).toBeVisible();
      await expect(insertRow(B)).toBeDisabled();

      await B.setViewportSize({ width: 710, height: 820 });
      const readDialog = await openDialog(B);
      await readDialog.getByLabel("Name", { exact: true }).fill("warehouse_b");
      await readDialog
        .getByLabel("Display name", { exact: true })
        .fill("Warehouse reader");
      await readDialog.getByRole("radio", { name: "Public" }).click();
      await pasteConnection(B, readDialog, reader);
      const readProbe = await testConnection(B, readDialog);
      expect(readProbe.status()).toBe(200);
      const readonly = rdbCommands.testConnection.output.parse(
        await readProbe.json(),
      );
      expect(readonly.can_write).toBe(false);
      await expect(
        readDialog.getByText(
          `Connected to PostgreSQL ${readonly.server_version}. This user can only read.`,
        ),
      ).toBeVisible();
      await readDialog
        .getByRole("checkbox", { name: "public", exact: true })
        .click();
      await screenshot(B, info.outputPath("member-tested-710.png"));
      const readId = await connect(B, readDialog);
      expect(connectRequests).toBe(2);
      await showDataMenu(B);
      await expect(
        databaseButton(B, "Warehouse reader"),
      ).toBeVisible();
      await expect(
        menu(B).getByText("Read only", { exact: true }),
      ).toBeVisible();
      // The owner of the reader connection can browse the same rows, but
      // the connection itself cannot write (DX-05).
      await menu(B).getByRole("button", { name: "orders", exact: true }).click();
      await expect(B).toHaveURL(/\/data\/warehouse_b\/schemas\/sales\/tables\/orders$/);
      await checkGrid(B);
      await expect(insertRow(B)).toHaveCount(0);
      await menu(A).getByRole("button", { name: /^Database: / }).click();
      await expect(databaseOption(A, "Warehouse reader")).toHaveCount(1);
      await A.keyboard.press("Escape");
      const list = await externalList();
      expect(list).toMatchObject([
        {
          id: warehouseId,
          name: "warehouse",
          can_write: true,
          require_review: true,
        },
        {
          id: readId,
          name: "warehouse_b",
          can_write: false,
          require_review: true,
        },
      ]);
      const owner = rdbCommands.get.output.parse(
        await invoke(b, rdbCommands.get.name, { rdbId: readId }),
      );
      expect(owner.my_role).toBe("owner");
      await writeFile(
        info.outputPath("receipt.json"),
        JSON.stringify(
          {
            denied: denied.status(),
            owner: {
              warehouseId,
              canWrite: true,
              postgres: writable.server_version,
            },
            member: {
              readId,
              canWrite: false,
              postgres: readonly.server_version,
              rdbRole: owner.my_role,
            },
            connectRequests,
            selectedSchemas: ["sales"],
            tableCatalog: "sales.orders",
            tableRows: observedRows.row_count,
            tableDescribeStatus: descriptionResponse.status(),
            tableRowsStatus: rowsResponse.status(),
            credentialArtifacts: false,
          },
          null,
          2,
        ),
      );
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
