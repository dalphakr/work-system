import { expect, test } from "@playwright/test";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("08 MT/DX external PostgreSQL Metrics UI creates, previews, saves and applies Metric Views across 1424/710/480 light and dark", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      host,
      databaseDir,
      branch,
      invoke,
      origin,
      author,
      reader,
    }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const pg = warehouse.warehouse;
      await pg`
        create table sales.deals(
          id int primary key,
          ordered_at date not null,
          category text not null,
          amount int not null
        )
      `;
      await pg`
        insert into sales.deals values
          (1, '2026-01-10', 'A', 30),
          (2, '2026-01-20', 'B', 20),
          (3, '2026-02-05', 'A', 40)
      `;
      await pg`alter table sales.deals owner to qa_writer`;
      const authorContext = await browser.newContext();
      const readerContext = await browser.newContext();
      const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      try {
        const { rdbId: rdb } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "public",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.join", { rdbId: rdb });

        const A = await openSession(
          authorContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          readerContext,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const channelErrors: number[] = [];
        const previews: Array<{ status: number; rows?: unknown }> = [];
        A.on("response", async (response) => {
          if (
            response.url().endsWith("/api/commands/dataChannel.get") &&
            response.status() >= 400
          )
            channelErrors.push(response.status());
          if (response.url().endsWith("/api/commands/metricView.preview"))
            previews.push({
              status: response.status(),
              rows: (await response.json().catch(() => null))?.rows,
            });
        });

        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(`${origin}/data/warehouse`);
        const nav = A.getByRole("navigation", { name: "Structured Data" });
        if (!(await nav.isVisible()))
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await expect(
          nav.getByRole("button", { name: "Metrics", exact: true }),
        ).toBeVisible();
        await nav.getByRole("button", { name: "Metrics", exact: true }).click();
        await expect(A).toHaveURL(/\/data\/warehouse\/metrics$/);

        const list = A.locator('[data-slot="metrics-screen"]');
        await expect(list).toBeVisible();
        const createBtn = list
          .getByRole("button", { name: "New metric view", exact: true })
          .first();
        // Original with Require review on keeps New metric view disabled.
        await expect(createBtn).toBeDisabled();

        // Switch to Issue branch FLOW-001 to create & preview an external Metric View.
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        await picker.getByRole("button", { name: "Original" }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001/ }).click();
        await expect(createBtn).toBeEnabled();
        await createBtn.click();

        const view = A.locator('[data-slot="metric-view-screen"]');
        await expect(view).toBeVisible();
        await view.getByLabel("Metric View name").fill("sales");
        const choose = async (label: string, value: string) => {
          await view
            .getByRole("combobox", { name: label, exact: true })
            .click();
          await A.getByRole("option", { name: value, exact: true }).click();
        };
        await choose("Base table", "sales.deals");
        await choose("Date column", "ordered_at");
        await choose("Default date grain", "month");
        await view.getByRole("button", { name: "Add dimension" }).click();
        await view
          .getByRole("textbox", { name: "Dimension name" })
          .fill("category");
        await view
          .getByRole("textbox", { name: "Dimension SQL" })
          .fill("category");
        await view.getByRole("button", { name: "Add metric" }).click();
        await view
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("warehouse_revenue");
        await view
          .getByRole("textbox", { name: "Label", exact: true })
          .fill("Warehouse revenue");
        await view
          .getByRole("textbox", { name: "SQL", exact: true })
          .fill("sum(amount)");

        const preview = view.locator('[data-slot="metric-preview"]');
        await expect(preview.locator(".recharts-line-curve")).toBeVisible();
        const table = preview.getByRole("table");
        for (const [category, value] of [
          ["A", "70"],
          ["B", "20"],
        ]) {
          const row = table.getByRole("row").filter({
            has: A.getByRole("cell", { name: category, exact: true }),
          });
          await expect(
            row.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        }
        expect(previews.some((p) => p.status === 200)).toBe(true);

        // Capture Editor + Preview screenshots at 1424, 710, 480 in light & dark
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await previewDarkTokens(A, false);
          await A.screenshot({
            path: info.outputPath(`external-metric-editor-${width}-light.png`),
          });
          await previewDarkTokens(A, true);
          await A.screenshot({
            path: info.outputPath(`external-metric-editor-${width}-dark.png`),
          });
        }
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });

        // Save on Issue branch -> recorded on author's device for warehouse RDB
        await view.getByRole("button", { name: "Save", exact: true }).click();
        await expect
          .poll(async () =>
            (await author.list(branch, rdb)).changes.map((c) => [
              c.op,
              c.name,
              c.rdbId,
            ]),
          )
          .toEqual([["metric_view", "sales", rdb]]);

        // Disable Require review -> switch back to Original -> save & apply directly
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        await A.goto(`${origin}/data/warehouse/metrics`);
        await expect(list).toBeVisible();
        await picker.getByRole("button", { name: /FLOW-001/ }).click();
        await A.getByRole("option", { name: "Original", exact: true }).click();
        await expect(createBtn).toBeEnabled();
        await createBtn.click();
        await view.getByLabel("Metric View name").fill("original_sales");
        await choose("Base table", "sales.deals");
        await choose("Date column", "ordered_at");
        await choose("Default date grain", "month");
        await view.getByRole("button", { name: "Add metric" }).click();
        await view
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("original_revenue");
        await view
          .getByRole("textbox", { name: "Label", exact: true })
          .fill("Original revenue");
        await view
          .getByRole("textbox", { name: "SQL", exact: true })
          .fill("sum(amount)");
        await view.getByRole("button", { name: "Save", exact: true }).click();
        await expect(A).toHaveURL(
          /\/data\/warehouse\/local-changes\/original$/,
        );
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText("Apply 1 change");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect
          .poll(async () => (await author.list("original", rdb)).changes)
          .toEqual([]);

        // Reader sees the applied Metric View on Original without any 404 channel error
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(`${origin}/data/warehouse/metrics`);
        const readerList = B.locator('[data-slot="metrics-screen"]');
        await expect(
          readerList.getByRole("button", { name: "original_sales" }),
        ).toBeVisible();
        await readerList
          .getByRole("button", { name: "original_sales" })
          .click();
        const readerView = B.locator('[data-slot="metric-view-screen"]');
        await expect(readerView).toBeVisible();
        await expect(
          readerView.locator(
            '[data-slot="metric-preview"] .recharts-line-curve',
          ),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await previewDarkTokens(B, false);
          await B.screenshot({
            path: info.outputPath(`external-metric-detail-${width}-light.png`),
          });
          await previewDarkTokens(B, true);
          await B.screenshot({
            path: info.outputPath(`external-metric-detail-${width}-dark.png`),
          });
        }
        await previewDarkTokens(B, false);
        expect(channelErrors).toEqual([]);
      } finally {
        if (previousDataDir === undefined)
          delete process.env.WORK_SYSTEM_DATA_DIR;
        else process.env.WORK_SYSTEM_DATA_DIR = previousDataDir;
        await Promise.all([
          authorContext.close(),
          readerContext.close(),
          warehouse.close(),
        ]);
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});
