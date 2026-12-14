import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

test("original Table structure opens from Schema, restores and hides on revocation", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, testInfo) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    await invoke(reader.request, rdbCommands.join, { rdbId: workspace.id });
    await sql`create schema sales`;
    await sql`create table sales.customer (number integer, region text, primary key(region, number))`;
    await sql`create table sales."Order items" (
      buyer integer not null, district text default 'north', item integer,
      constraint order_key primary key(item, buyer),
      constraint district_buyer foreign key(district, buyer) references sales.customer(region, number) on delete cascade
    )`;
    await sql`comment on column sales."Order items".buyer is 'Registered buyer'`;
    await sql`create view sales.order_keys as select item,buyer from sales."Order items"`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    const ownerPage = await owner.newPage();
    const readerPage = await reader.newPage();
    for (const page of [ownerPage, readerPage]) {
      await page.goto("/data/workspace/schemas/sales");
      const describe = page.waitForResponse(
        (res) => new URL(res.url()).pathname === "/api/commands/table.describe",
      );
      await page
        .locator('[data-slot="schema-screen"]')
        .getByRole("button", { name: /Order items/ })
        .click();
      const response = await describe;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual({
        rdb: workspace.id,
        schema: "sales",
        table: "Order items",
      });
      const detail = tableCommands.describe.output.parse(await response.json());
      await expect(page).toHaveURL(
        new URL(
          "/data/workspace/schemas/sales/tables/Order%20items",
          workspaceURL,
        ).href,
      );
      const screen = page.locator('[data-slot="table-screen"]');
      await screen.getByRole("tab", { name: "Structure" }).click();
      await expect(
        screen.getByRole("tab", { name: "Structure" }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(screen.getByRole("tab", { name: "Data" })).toBeEnabled();
      await expect(
        screen.getByRole("button", { name: "Add column" }),
      ).toHaveCount(0);
      const section = screen.locator('[data-slot="table-structure"]');
      const column = (name: string) =>
        section
          .getByRole("row")
          .filter({ has: page.getByRole("cell", { name, exact: true }) });
      await expect(column("district")).toContainText("sales.customer.region");
      await expect(column("buyer")).toContainText("sales.customer.number");
      await expect(column("buyer")).toContainText("Registered buyer");
      const pk = detail.constraints.find((row) => row.name === "order_key");
      expect(pk?.columns).toEqual(["item", "buyer"]);
      if (!pk) throw new Error("Missing primary key");
      await expect(
        section.getByText(pk.definition, { exact: true }),
      ).toBeVisible();
      await page.reload();
      await screen.getByRole("tab", { name: "Structure" }).click();
      await expect(section.getByText("Registered buyer")).toBeVisible();
      await page.keyboard.press("Meta+y");
      const history = page.getByRole("dialog", { name: "History" });
      await history
        .getByRole("button", { name: "Order items", exact: true })
        .click();
      await expect(section.getByText("Registered buyer")).toBeVisible();
    }
    for (const width of [1424, 710, 480]) {
      await readerPage.setViewportSize({ width, height: 820 });
      await readerPage.screenshot({
        path: testInfo.outputPath(`table-structure-${width}.png`),
      });
    }
    await ownerPage.goto("/data/workspace/schemas/sales/tables/order_keys");
    const definition = await invoke(owner.request, tableCommands.describe, {
      rdb: workspace.id,
      schema: "sales",
      table: "order_keys",
    });
    if (!definition.view_definition)
      throw new Error("Missing fixture view SQL");
    await ownerPage
      .getByRole("tab", { name: "Structure", exact: true })
      .click();
    const ownerStructure = ownerPage.locator('[data-slot="table-structure"]');
    await expect(
      ownerStructure.getByText(definition.view_definition, { exact: true }),
    ).toBeVisible();
    await ownerPage.goto("/data/workspace/schemas/work_system/tables/members");
    await ownerPage
      .getByRole("tab", { name: "Structure", exact: true })
      .click();
    await expect(
      ownerStructure.getByRole("heading", { name: "Columns" }),
    ).toBeVisible();
    await expect(
      ownerStructure.getByRole("heading", { name: "Definition" }),
    ).toHaveCount(0);

    await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${workspace.id},true) on conflict (workspace_id) do update set private=true`;
    await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });
    await expect(
      readerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(
      readerPage.locator('[data-slot="table-structure"]'),
    ).toHaveCount(0);
    await expect(readerPage.getByText("Registered buyer")).toHaveCount(0);
    await readerPage.reload();
    await expect(
      readerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await readerPage.keyboard.press("Meta+y");
    const history = readerPage.getByRole("dialog", { name: "History" });
    await expect(history).toBeVisible();
    await expect(
      history.getByRole("button", { name: "Order items", exact: true }),
    ).toHaveCount(0);
    await expect(
      ownerStructure.getByRole("heading", { name: "Columns" }),
    ).toBeVisible();
  } finally {
    await Promise.all([owner.close(), reader.close(), sql.end()]);
  }
});
