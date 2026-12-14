import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { postId } from "../../local/src/post-id";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function linkedRows(page: Page, table: string) {
  return page.waitForResponse((response) => {
    if (!response.url().endsWith("/table.rows")) return false;
    const input = response.request().postDataJSON();
    return input.table === table && !!input.entityLink;
  });
}

test("08 EN-05 Show all opens the linked rows of every link group and composite key", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      db,
      rdb,
      branch,
      origin,
      author,
      reader,
      invoke,
      setDatabasePrivate,
    }) => {
      await author.stageCustomerDeals();
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create table public.zones (code text not null, ordinal bigint not null, unique(ordinal, code))`;
        await tx`insert into public.zones values ('west', 7), ('west', 8), ('east', 7)`;
        await tx`create table public.imported_orders (id integer primary key, customer_number integer)`;
        await tx`insert into public.imported_orders select i, case when i = 24 then 8 else 7 end from generate_series(1, 24) i`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const definition = (
        name: string,
        table: string,
        key: string[],
        label: string | null,
      ) => ({
        display_name: name,
        description: "",
        synonyms: [],
        key_schema: "public",
        key_table: table,
        key_columns: key,
        label_column: label,
      });
      const saved: Record<string, string> = {};
      for (const [name, table, key, label] of [
        ["customer", "customers", ["id"], "name"],
        ["zone", "zones", ["code", "ordinal"], null],
      ] as const) {
        const [change] = (
          await invoke(a, "entity.save", {
            rdb,
            branch,
            local_changes: (await author.list()).changes,
            name,
            definition: definition(name, table, [...key], label),
          })
        ).changes;
        saved[name] = change.after.id;
        await author.recordCalculated([change]);
      }
      // A manual link has no FK, so Show all must reach it through the Entity definition alone.
      const { changes: manualLink } = await invoke(a, "entity.link", {
        rdb,
        branch,
        local_changes: (await author.list()).changes,
        name: "customer",
        entityId: saved.customer,
        schema_name: "public",
        table_name: "imported_orders",
        columns: ["customer_number"],
      });
      expect(manualLink).toHaveLength(1);
      await author.recordCalculated(manualLink);
      const { requestId: pullId, dataVersion } = await author.uploadNewPull(
        "Customer, zone and imported orders",
      );
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: "Reviewed",
        review: { data_version: dataVersion, verdict: "approve" },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pullId,
        expectedDataVersion: dataVersion,
      });
      // 125 deals link to customer 7: 120 through customer_id and 5 only through alternate.
      // Customer 8's own deals 126-130 stay out. Regions 1-24 match (west, 7) on both key columns.
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`insert into public.customers values (8, 'Other')`;
        await tx`alter table public.deals add column alternate integer references public.customers(id)`;
        await tx`insert into public.deals(id, customer_id, alternate) select i, case when i <= 120 then 7 else 8 end, case when i between 121 and 125 then 7 end from generate_series(2, 130) i`;
        await tx`create table public.regions (id integer primary key, zone text, n bigint, foreign key (n, zone) references public.zones(ordinal, code))`;
        await tx`insert into public.regions select i, case when i = 25 then 'east' else 'west' end, case when i = 26 then 8 else 7 end from generate_series(1, 26) i`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });

      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(database + "/entities/customer/keys/7");
        const detail = B.locator('[data-slot="entity-detail-screen"]');
        await expect(
          detail.getByText("public.deals", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("customer-detail-show-all.png"),
        });
        const firstPage = linkedRows(B, "deals");
        // The manual imported_orders link also has more than 20 rows, so pick the deals section's button.
        await detail
          .getByText("public.deals", { exact: true })
          .locator("xpath=ancestor::h2[1]/following-sibling::button[1]")
          .click();
        const first = await firstPage;
        expect(first.status()).toBe(200);
        expect(first.request().postDataJSON()).toMatchObject({
          rdb,
          schema: "public",
          table: "deals",
          filters: [],
          entityLink: {
            entity: "customer",
            entityId: saved.customer,
            key: ["7"],
          },
        });
        const firstRows = tableCommands.rows.output.parse(await first.json());
        expect(firstRows.row_count).toBe(125);
        expect(firstRows.rows).toHaveLength(100);
        expect(firstRows.next_cursor).toBeTruthy();
        const tableUrl = new URL(B.url());
        expect(tableUrl.pathname).toBe(
          "/data/workspace/schemas/public/tables/deals",
        );
        expect(
          JSON.parse(tableUrl.searchParams.get("entityLink") ?? "null"),
        ).toEqual({
          entity: "customer",
          entityId: saved.customer,
          key: ["7"],
        });
        // The condition chip carries the same label as the Entity detail header.
        const customerSeven = await invoke(b, "entity.get", {
          rdb,
          entity: "customer",
          key: ["7"],
        });
        await expect(
          B.locator('[data-slot="table-linked-entity"] [title]'),
        ).toHaveAttribute("title", `customer: ${customerSeven.row.values.name}`);
        // Show all follows the link policy and opens the Table beside the Entity detail.
        const grid = B.locator('[data-slot="data-grid"]').filter({
          hasText: "integer",
        });
        await expect(
          grid.locator('[data-slot="data-cell"][data-column="id"]').first(),
        ).toHaveText("1");
        const nextPage = linkedRows(B, "deals");
        await grid.hover();
        for (let i = 0; i < 40; i += 1) await B.mouse.wheel(0, 2000);
        const next = await nextPage;
        expect(next.status()).toBe(200);
        expect(next.request().postDataJSON().cursor).toBe(
          firstRows.next_cursor,
        );
        const nextRows = tableCommands.rows.output.parse(await next.json());
        expect(nextRows.next_cursor).toBeNull();
        const shown = [...firstRows.rows, ...nextRows.rows].map((row) =>
          Number(row.values.id),
        );
        expect(shown.sort((x, y) => x - y)).toEqual(
          Array.from({ length: 125 }, (_, i) => i + 1),
        );
        const lastCell = grid
          .locator('[data-slot="data-cell"][data-column="id"]')
          .filter({ hasText: /^125$/ });
        await lastCell.scrollIntoViewIfNeeded();
        await expect(lastCell).toBeVisible();
        await expect(
          grid
            .locator('[data-slot="data-cell"][data-column="id"]')
            .filter({ hasText: /^126$/ }),
        ).toHaveCount(0);
        await B.screenshot({
          path: info.outputPath("deals-show-all-1424.png"),
        });
        await B.reload();
        const restored = await linkedRows(B, "deals");
        expect(
          tableCommands.rows.output.parse(await restored.json()).row_count,
        ).toBe(125);
        // Show all opens a split, so a 784 window gives the Table tab the 480 review width.
        await B.setViewportSize({ width: 784, height: 860 });
        await B.screenshot({
          path: info.outputPath("deals-show-all-tab-480.png"),
        });

        await A.setViewportSize({ width: 710, height: 860 });
        await A.goto(database + "/entities/zone/keys/west,7");
        const zone = A.locator('[data-slot="entity-detail-screen"]');
        await expect(
          zone.getByText("public.regions", { exact: true }),
        ).toBeVisible();
        const regionsPage = linkedRows(A, "regions");
        await zone
          .getByRole("button", { name: "Show all", exact: true })
          .click();
        const regions = await regionsPage;
        expect(regions.status()).toBe(200);
        expect(regions.request().postDataJSON().entityLink).toEqual({
          entity: "zone",
          entityId: saved.zone,
          key: ["west", "7"],
        });
        const regionRows = tableCommands.rows.output.parse(
          await regions.json(),
        );
        expect(regionRows.rows.map((row) => Number(row.values.id))).toEqual(
          Array.from({ length: 24 }, (_, i) => i + 1),
        );
        await expect(
          A.locator(
            '[data-slot="data-grid"] [data-slot="data-cell"][data-column="id"]',
          ).filter({ hasText: /^24$/ }),
        ).toHaveCount(1);
        await A.screenshot({
          path: info.outputPath("regions-show-all-710.png"),
        });
        // Without a label column the chip shows the key values, and clearing it opens every row.
        const zoneChip = A.locator('[data-slot="table-linked-entity"]');
        await expect(zoneChip.locator("[title]")).toHaveAttribute(
          "title",
          "zone: west, 7",
        );
        const allRegions = A.waitForResponse((response) => {
          if (!response.url().endsWith("/table.rows")) return false;
          const input = response.request().postDataJSON();
          return input.table === "regions" && !input.entityLink;
        });
        await zoneChip.getByRole("button", { name: "Show all rows" }).click();
        expect(
          tableCommands.rows.output.parse(await (await allRegions).json())
            .row_count,
        ).toBe(26);
        await expect(zoneChip).toHaveCount(0);
        expect(new URL(A.url()).searchParams.has("entityLink")).toBe(false);

        await A.goto(database + "/entities/customer");
        const openByKey = A.getByRole("textbox", { name: "Open by key" });
        await openByKey.fill("7");
        await openByKey.press("Enter");
        await expect(A).toHaveURL(database + "/entities/customer/keys/7");
        const customer = A.locator('[data-slot="entity-detail-screen"]').filter(
          { hasText: "public.imported_orders" },
        );
        await expect(
          customer.getByText("public.imported_orders", { exact: true }),
        ).toBeVisible();
        const importedPage = linkedRows(A, "imported_orders");
        await customer
          .getByText("public.imported_orders", { exact: true })
          .locator("xpath=ancestor::h2[1]/following-sibling::button[1]")
          .click();
        const imported = await importedPage;
        expect(imported.status()).toBe(200);
        const importedRows = tableCommands.rows.output.parse(
          await imported.json(),
        );
        expect(importedRows.rows.map((row) => Number(row.values.id))).toEqual(
          Array.from({ length: 23 }, (_, i) => i + 1),
        );
        await A.screenshot({
          path: info.outputPath("imported-orders-manual-710.png"),
        });

        await setDatabasePrivate(true);
        try {
          await invoke(b, "rdb.leave", { rdbId: rdb });
          await expect(grid).toHaveCount(0);
          // Both the Entity detail and the Table beside it close.
          await expect(
            B.getByText("This page doesn't exist or you don't have access."),
          ).toHaveCount(2);
          await B.screenshot({
            path: info.outputPath("deals-show-all-revoked.png"),
          });
        } finally {
          await setDatabasePrivate(false);
        }
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            pullId,
            dataVersion,
            entityIds: saved,
            tableUrl: tableUrl.pathname + tableUrl.search,
            deals: {
              rowCount: firstRows.row_count,
              pages: [firstRows.rows.length, nextRows.rows.length],
            },
            regions: regionRows.rows.map((row) => row.values),
            importedOrders: importedRows.rows.length,
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
