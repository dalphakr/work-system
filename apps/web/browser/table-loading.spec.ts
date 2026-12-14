import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function holdCommand(page: Page, name: string) {
  const response = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route(`**/api/commands/${name}`, async (route) => {
    requested.resolve();
    await response.promise;
    await route.continue();
  });
  return { requested: requested.promise, release: response.resolve };
}

test("opening a table keeps its identity and grid through metadata and row loading", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ b, origin, reader }) => {
    const context = await browser.newContext({
      viewport: { width: 1424, height: 900 },
    });
    const page = await openSession(
      context,
      origin,
      b.state.headers,
      reader.discovery,
    );
    try {
      await page.goto(`${origin}/data/workspace/schemas/public/tables/people`);
      await expect(
        page.getByRole("button", { name: "Join database", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Structured Data", exact: true })
        .click();
      const table = page.locator('[data-slot="table-screen"]:visible');
      const metadata = await holdCommand(page, "table.describe");
      const rows = await holdCommand(page, "table.rows");
      try {
        await page
          .locator(".ws-side")
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        await metadata.requested;
        const grid = table.locator('[aria-busy="true"]');
        await expect(
          table.getByRole("tab", { name: "Data", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
        await expect(
          table.getByText("web_input", { exact: true }).first(),
        ).toBeVisible();
        await expect(
          grid.locator('[data-slot="skeleton"]').first(),
        ).toBeVisible();
        await expect(table.getByText("Existing", { exact: true })).toHaveCount(
          0,
        );
        for (const width of [1728, 1424, 1014, 784, 710, 480]) {
          await page.setViewportSize({
            width,
            height: width === 1728 ? 1084 : 900,
          });
          await expect(grid).toBeVisible();
          await page.screenshot({
            path: info.outputPath(`table-metadata-${width}.png`),
            animations: "disabled",
          });
        }
        await page.setViewportSize({ width: 1424, height: 900 });
        await table.getByRole("tab", { name: "Structure" }).click();
        await expect(
          table.getByRole("status", { name: "Loading" }),
        ).toBeVisible();
        await table.getByRole("tab", { name: "Data", exact: true }).click();
        metadata.release();
        await rows.requested;
        await expect(grid).toBeVisible();
        await page.screenshot({
          path: info.outputPath("table-rows-pending.png"),
          animations: "disabled",
        });
        rows.release();
        await expect(
          table.getByText("Existing", { exact: true }),
        ).toBeVisible();
        await expect(grid).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath("table-ready.png"),
          animations: "disabled",
        });
      } finally {
        metadata.release();
        rows.release();
      }
      await page.setViewportSize({ width: 1728, height: 1084 });
      const history = await holdCommand(page, "dataHistory.list");
      try {
        await table
          .getByRole("button", { name: "History", exact: true })
          .click();
        await history.requested;
        const listing = page.locator('[data-slot="table-history"]:visible');
        await expect(listing.locator('[aria-busy="true"]')).toBeVisible();
        await page.screenshot({
          path: info.outputPath("table-history-pending.png"),
          animations: "disabled",
        });
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(listing).toBeVisible();
          await expect(
            listing.locator('[data-slot="skeleton"]').first(),
          ).toBeVisible();
          await page.screenshot({
            path: info.outputPath(`table-history-pending-${width}.png`),
            animations: "disabled",
          });
        }
        await page.setViewportSize({ width: 1728, height: 1084 });
        history.release();
        await expect(listing.locator('[aria-busy="true"]')).toHaveCount(0);
        await expect(listing).toBeVisible();
      } finally {
        history.release();
      }
    } finally {
      await context.close();
    }
  });
});

test("schema keeps its header and list while the catalog is pending", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ b, origin }) => {
    const context = await browser.newContext({
      viewport: { width: 1728, height: 1084 },
    });
    const page = await openSession(context, origin, b.state.headers);
    const catalog = await holdCommand(page, "schema.list");
    try {
      await page.goto(`${origin}/data/workspace/schemas/public`);
      await catalog.requested;
      const schema = page.locator('[data-slot="schema-screen"]:visible');
      await expect(
        schema.getByText("public", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        schema.locator('[data-slot="skeleton"]').first(),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath("schema-pending.png"),
        animations: "disabled",
      });
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(schema).toBeVisible();
        await expect(
          schema.locator('[data-slot="skeleton"]').first(),
        ).toBeVisible();
        await page.screenshot({
          path: info.outputPath(`schema-pending-${width}.png`),
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1728, height: 1084 });
      catalog.release();
      await expect(
        schema.getByText("web_input", { exact: true }),
      ).toBeVisible();
    } finally {
      catalog.release();
      await context.close();
    }
  });
});

test("a table in a floating tab retries its rows and passes the read to the SQL editor", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ b, origin, reader }) => {
    const context = await browser.newContext({
      viewport: { width: 1728, height: 1084 },
    });
    const page = await openSession(
      context,
      origin,
      b.state.headers,
      reader.discovery,
    );
    let failRows = true;
    await page.route("**/api/commands/table.rows", (route) =>
      failRows
        ? route.fulfill({
            status: 503,
            json: { code: "unavailable", message: "Fixture unavailable" },
          })
        : route.continue(),
    );
    try {
      await page.goto(
        `${origin}/data/workspace/schemas/public/tables/web_input`,
      );
      const table = page.locator('[data-slot="table-screen"]:visible');
      await expect(
        table.getByRole("button", { name: "Try again" }),
      ).toBeVisible();
      await page
        .locator(".ws-top .ws-tab")
        .filter({ hasText: "web_input" })
        .last()
        .getByRole("button")
        .first()
        .click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Move to floating tab" })
        .click();
      const floating = page.locator(
        '[data-slot="floating-tab-dialog"]:visible',
      );
      await expect(floating.locator(table)).toBeVisible();
      const rows = await holdCommand(page, "table.rows");
      try {
        failRows = false;
        await table.getByRole("button", { name: "Try again" }).click();
        await rows.requested;
        await expect(table.locator('[aria-busy="true"]')).toBeVisible();
        await page.screenshot({
          path: info.outputPath("table-floating-retry.png"),
          animations: "disabled",
        });
      } finally {
        rows.release();
      }
      await expect(table.getByText("Existing", { exact: true })).toBeVisible();
      await floating
        .getByRole("button", { name: "More", exact: true })
        .first()
        .click();
      await page
        .getByRole("menuitem", { name: "Open in SQL editor", exact: true })
        .click();
      const editor = page.locator('[data-slot="sql-editor-screen"]:visible');
      const query = await holdCommand(page, "data.query");
      try {
        await editor.getByRole("button", { name: /^Run/ }).click();
        await query.requested;
        await expect(
          editor.getByRole("button", { name: "Cancel", exact: true }),
        ).toBeVisible();
        await expect(
          editor.getByRole("button", { name: /^Run/ }),
        ).toBeDisabled();
        await page.screenshot({
          path: info.outputPath("sql-running.png"),
          animations: "disabled",
        });
      } finally {
        query.release();
      }
      await expect(editor.getByText("Existing", { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
