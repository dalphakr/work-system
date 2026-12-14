import { type BrowserContext, expect, test } from "@playwright/test";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function signedPage(
  context: BrowserContext,
  origin: string,
  cookie: string | null,
  discovery: { baseUrl: string; token: string },
) {
  if (!cookie) throw new Error("Missing fixture session");
  const at = cookie.indexOf("=");
  await context.addCookies([
    { url: origin, name: cookie.slice(0, at), value: cookie.slice(at + 1) },
  ]);
  await context.addInitScript((info) => {
    Object.defineProperty(window, "workSystemLocal", {
      value: { discovery: async () => info },
    });
  }, discovery);
  const page = await context.newPage();
  await page.goto(origin + "/data/workspace/schemas/public/tables/web_input");
  return page;
}

test("08 DV-11 an ended Issue's branch says so under the header and stays editable", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, db, origin, author, prepareRowTracking }) => {
      await prepareRowTracking("web_input");
      await db.$client`update work_system_internal.project_issues set status='completed'`;
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await signedPage(
          context,
          origin,
          a.state.headers.get("cookie"),
          author.discovery,
        );
        const notice = A.getByText("FLOW-001 is Completed.", { exact: true });
        await expect(A.locator('[data-slot="table-screen"]')).toBeVisible();
        await expect(notice).toHaveCount(0);

        await A.getByRole("button", {
          name: "Structured Data",
          exact: true,
        }).click();
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        await picker.getByRole("button").click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001/ }).click();
        await expect(picker.getByRole("button")).toContainText("FLOW-001");

        await expect(notice).toBeVisible();
        await A.getByRole("button", {
          name: "Insert row",
          exact: true,
        }).click();
        await expect(
          A.getByRole("dialog").getByRole("heading", {
            name: "Insert row into web_input",
          }),
        ).toBeVisible();
        await A.keyboard.press("Escape");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(notice).toBeVisible();
          await A.screenshot({ path: info.outputPath(`table-${width}.png`) });
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        await A.goto(origin + "/data/workspace/schemas/public");
        await expect(notice).toBeVisible();
        await A.screenshot({ path: info.outputPath("schema-1424.png") });
        await A.goto(origin + "/data/workspace");
        await expect(notice).toBeVisible();
        await A.screenshot({ path: info.outputPath("database-1424.png") });

        await db.$client`update work_system_internal.project_issues set status='in_progress'`;
        await A.reload();
        await expect(picker.getByRole("button")).toContainText("FLOW-001");
        await expect(notice).toHaveCount(0);
      } finally {
        await context.close();
      }
    },
  );
});
