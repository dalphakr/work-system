import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Use the tablet host.");

test("a shared table recovers one interrupted read without retrying denial or editing a row", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, process.env.PAD_TEST_CLIENT);
  const tableUrl = `${host.origin}/data/workspace/schemas/sales/tables/orders`;
  const endpoint = "**/api/commands/table.rows";
  const requests: unknown[] = [];
  const writes: string[] = [];
  let outcome: "drop" | "fail" | "forbidden" | "read" = "drop";
  const table = page.locator('[data-slot="table-screen"]:visible').first();
  const insert = table.getByRole("button", { name: "Insert row", exact: true });
  const row = table.getByText("1001", { exact: true }).first();
  try {
    await connect(page, scenario);
    page.on("request", (req) => {
      if (
        /\/row\.(insert|update|delete)$/.test(req.url()) ||
        (req.url().endsWith("/__ipad/journal") && "value" in req.postDataJSON())
      ) {
        writes.push(new URL(req.url()).pathname);
      }
    });
    await page.route(endpoint, async (route) => {
      const req = route.request();
      requests.push(req.postDataJSON());
      if (outcome === "drop") {
        outcome = "read";
        return route.abort("connectionreset");
      }
      if (outcome === "read") return route.continue();
      const denied = outcome === "forbidden";
      return route.fulfill({
        status: denied ? 403 : 503,
        json: {
          error: {
            code: denied ? "forbidden" : "server_unreachable",
            message: denied ? "Access denied." : "Can't reach the server.",
          },
        },
      });
    });
    await page.goto(tableUrl);
    await expect(row).toBeVisible({ timeout: 20000 });
    await expect(insert).toBeEnabled();
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    await insert.tap();
    await expect(
      page.getByRole("dialog", { name: "Insert row into orders" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Cancel", exact: true })
      .last()
      .tap();

    // Repeat on a new document with no cached screen data. A sustained
    // interruption must expose Retry. Refusal at that point is definitive.
    outcome = "fail";
    requests.length = 0;
    await page.reload();
    const retry = table.getByRole("button", { name: "Try again", exact: true });
    await expect(retry).toBeVisible({ timeout: 20000 });
    expect(requests).toHaveLength(2);
    await expect(row).toHaveCount(0);
    await expect(insert).toHaveCount(0);
    outcome = "forbidden";
    await retry.tap();
    await expect(retry).toHaveCount(0);
    await expect(
      page
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible({ timeout: 12000 });
    expect(requests).toHaveLength(3);
    expect(writes).toEqual([]);
    await expect(row).toHaveCount(0);
    await expect(insert).toHaveCount(0);
  } finally {
    await host.close();
  }
});
