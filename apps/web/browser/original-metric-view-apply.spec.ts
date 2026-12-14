import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { prepareSalesDeals } from "../../../tests/e2e/issue-metric.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("08 DE-13 and MT-07 create a Metric View on Original only when review is off and apply it", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, invoke, setRequireReview }) => {
      await prepareSalesDeals({ db });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        await page.setViewportSize({ width: 1424, height: 860 });
        const list = page.locator('[data-slot="metrics-screen"]');
        const create = list
          .getByRole("button", { name: "New metric view", exact: true })
          .first();
        await setRequireReview(true);
        await page.goto(origin + "/data/workspace/metrics");
        await expect(list).toBeVisible();
        await expect(create).toBeDisabled();
        await page.screenshot({ path: info.outputPath("review-on.png") });

        await setRequireReview(false);
        await page.reload();
        await expect(create).toBeEnabled();
        await create.click();
        const view = page.locator('[data-slot="metric-view-screen"]');
        await view.getByLabel("Metric View name").fill("sales");
        const choose = async (label: string, value: string) => {
          await view
            .getByRole("combobox", { name: label, exact: true })
            .click();
          await page.getByRole("option", { name: value, exact: true }).click();
        };
        await choose("Base table", "public.deals");
        await choose("Date column", "ordered_at");
        await choose("Default date grain", "month");
        await view.getByRole("button", { name: "Add metric" }).click();
        await view
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("revenue");
        await view
          .getByRole("textbox", { name: "SQL", exact: true })
          .fill("sum(amount)");
        await page.screenshot({
          path: info.outputPath("review-off-editor.png"),
        });
        await view.getByRole("button", { name: "Save", exact: true }).click();
        await expect
          .poll(async () =>
            (await author.list()).changes.map((c) => [c.op, c.name]),
          )
          .toEqual([["metric_view", "sales"]]);
        await expect(page).toHaveURL(
          /\/data\/workspace\/local-changes\/original$/,
        );
        expect(
          (await invoke(b, "metric.list", { rdb })).metrics.map(
            (m: { name: string }) => m.name,
          ),
        ).not.toContain("revenue");

        await page
          .getByRole("button", { name: "Apply changes", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("Apply 1 change");
        await page.screenshot({ path: info.outputPath("apply-dialog.png") });
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect
          .poll(async () => (await author.list()).changes)
          .toEqual([]);
        const applied = await invoke(b, "metric.list", { rdb });
        expect(
          applied.metrics.map((m: { name: string; viewName: string }) => [
            m.viewName,
            m.name,
          ]),
        ).toContainEqual(["sales", "revenue"]);
        await page.goto(origin + "/data/workspace/metrics/sales");
        await expect(
          page.locator('[data-slot="metric-view-screen"]'),
        ).toBeVisible();
        await page.screenshot({ path: info.outputPath("applied.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ metrics: applied.metrics }, null, 2),
        );
      } finally {
        await context.close();
      }
    },
    { original: true },
  );
});
