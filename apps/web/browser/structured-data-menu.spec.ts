import { mkdir } from "node:fs/promises";
import {
  type BrowserContext,
  expect,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { withInsertFixture } from "./table-insert.fixture.mjs";
import { previewDarkTokens } from "./dark-preview";

async function signedPage(
  context: BrowserContext,
  origin: string,
  cookie: string | null,
  discovery?: { baseUrl: string; token: string },
) {
  if (!cookie) throw new Error("Missing fixture session");
  const at = cookie.indexOf("=");
  await context.addCookies([
    { url: origin, name: cookie.slice(0, at), value: cookie.slice(at + 1) },
  ]);
  if (discovery)
    await context.addInitScript((info) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => info },
      });
    }, discovery);
  const page = await context.newPage();
  await page.goto(origin + "/");
  return page;
}

const menu = (page: Page) =>
  page.getByRole("navigation", { name: "Structured Data" });

async function openMenu(page: Page) {
  if (!(await menu(page).isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
  await expect(menu(page)).toBeVisible();
}

async function chooseSchema(page: Page, from: string, to: string) {
  await menu(page)
    .getByRole("button", { name: "Schema: " + from, exact: true })
    .click();
  // A read-only schema's lock adds "Read only" to the option's name.
  await page
    .getByRole("option", { name: new RegExp("^" + to + "( Read only)?$") })
    .click();
  await expect(
    menu(page).getByRole("button", { name: "Schema: " + to, exact: true }),
  ).toBeVisible();
}

async function expectHint(page: Page, button: string, hint: string) {
  const target = menu(page).getByRole("button", { name: button, exact: true });
  await expect(target).toBeDisabled();
  await target.locator("xpath=..").hover();
  await expect(page.getByText(hint)).toBeVisible();
  await page.mouse.move(0, 0);
}

async function shoot(page: Page, info: TestInfo, label: string) {
  await mkdir(info.outputDir, { recursive: true });
  const path = info.outputPath(label + ".png");
  await page.screenshot({ path, animations: "disabled" });
  await info.attach(label, { path, contentType: "image/png" });
}

test("P-240 Structured Data sidebar: database, schema, table search, kept choice, and DE-13 states for two members", async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  await withInsertFixture(async ({ a, b, db, rdb, invoke, origin, author, reader, setRequireReview }) => {
    await db.$client.unsafe("create schema qa_empty");
    await db.$client.unsafe("create schema qa_bulk");
    await db.$client.unsafe(
      Array.from(
        { length: 240 },
        (_, index) =>
          "create table qa_bulk.t" + String(index + 1).padStart(3, "0") + " (id bigint primary key);",
      ).join("\n"),
    );
    await db.$client.unsafe(
      "grant usage on schema qa_empty, qa_bulk to ws_sql_reader, ws_sql_writer; grant select on all tables in schema qa_bulk to ws_sql_reader, ws_sql_writer",
    );
    await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
    const owner = await browser.newContext({
      viewport: { width: 1424, height: 820 },
    });
    const member = await browser.newContext({
      viewport: { width: 1424, height: 820 },
    });
    const offline = await browser.newContext();
    try {
      const A = await signedPage(
        owner,
        origin,
        a.state.headers.get("cookie"),
        author.discovery,
      );
      await openMenu(A);

      // One database: the selector still shows it, with Overview and the places below.
      await expect(
        menu(A).getByRole("button", { name: "Database: Workspace", exact: true }),
      ).toBeVisible();
      for (const place of ["Overview", "SQL editor", "Entities", "Metrics"])
        await expect(
          menu(A).getByRole("button", { name: place, exact: true }),
        ).toBeVisible();
      await menu(A).getByRole("button", { name: "Overview", exact: true }).click();
      await expect(A).toHaveURL(origin + "/data/workspace");

      // public is the starting schema and its tables are searchable.
      await expect(
        menu(A).getByRole("button", { name: "Schema: public", exact: true }),
      ).toBeVisible();
      await expect(
        menu(A).getByRole("button", { name: "web_input", exact: true }),
      ).toBeVisible();
      await menu(A).getByLabel("Search tables").fill("zzz");
      await expect(menu(A).getByText("No tables found")).toBeVisible();
      await menu(A).getByLabel("Search tables").fill("web");
      await menu(A).getByRole("button", { name: "web_input", exact: true }).click();
      await expect(A).toHaveURL(
        origin + "/data/workspace/schemas/public/tables/web_input",
      );

      // Hundreds of tables: only the table list scrolls.
      await chooseSchema(A, "public", "qa_bulk");
      await menu(A).getByLabel("Search tables").fill("");
      const bulkRows = menu(A).getByRole("button", { name: /^t\d{3}$/ });
      await expect(bulkRows).toHaveCount(240);
      const scrolls = await menu(A).evaluate((nav) => {
        const list = nav.querySelector(".overflow-y-auto");
        return {
          list: list ? list.scrollHeight > list.clientHeight : false,
          nav: nav.scrollHeight > nav.clientHeight + 1,
        };
      });
      expect(scrolls).toEqual({ list: true, nav: false });
      await menu(A).getByLabel("Search tables").fill("t120");
      await expect(bulkRows).toHaveCount(1);
      await bulkRows.click();
      await expect(A).toHaveURL(
        origin + "/data/workspace/schemas/qa_bulk/tables/t120",
      );

      // An empty schema, kept on the device across a reload.
      await chooseSchema(A, "qa_bulk", "qa_empty");
      await expect(menu(A).getByText("No tables yet")).toBeVisible();
      await A.goto(origin + "/");
      await openMenu(A);
      await expect(
        menu(A).getByRole("button", { name: "Schema: qa_empty", exact: true }),
      ).toBeVisible();

      // Opening a schema elsewhere moves the menu to it.
      await menu(A).getByRole("button", { name: "Overview", exact: true }).click();
      await A.getByRole("region", { name: "Database details" })
        .getByRole("button")
        .filter({ has: A.getByText("public", { exact: true }) })
        .click();
      await expect(A).toHaveURL(origin + "/data/workspace/schemas/public");
      await expect(
        menu(A).getByRole("button", { name: "Schema: public", exact: true }),
      ).toBeVisible();

      // DE-13 6: Original with Require review on guides to an issue.
      for (const [label, title] of [
        ["New table", "New table"],
        ["Schema: public", "New schema"],
      ] as const) {
        await menu(A).getByRole("button", { name: label, exact: true }).click();
        if (label === "Schema: public")
          await A.getByRole("option", { name: "New schema", exact: false }).click();
        const guide = A.getByRole("dialog", { name: title, exact: true });
        await expect(guide).toBeVisible();
        await expect(guide).toContainText("Choose an issue");
        await guide.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(guide).toHaveCount(0);
      }
      for (const [scheme, width] of [
        ["light", 1424],
        ["light", 710],
        ["light", 480],
        ["dark", 1424],
        ["dark", 710],
        ["dark", 480],
      ] as const) {
        await A.setViewportSize({ width, height: 820 });
        await openMenu(A);
        await previewDarkTokens(A, scheme === "dark");
        await shoot(A, info, "original-" + scheme + "-" + width);
      }
      await previewDarkTokens(A, false);
      await A.setViewportSize({ width: 1424, height: 820 });
      await openMenu(A);
      await menu(A).getByRole("button", { name: "New table", exact: true }).click();
      await A.getByRole("dialog", { name: "New table", exact: true })
        .getByRole("button", { name: "Choose issue", exact: true })
        .click();
      await A.getByPlaceholder("Search issues").fill("FLOW-001");
      await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();

      // Issue branch: New table and New schema open their Dialogs.
      await menu(A).getByRole("button", { name: "New table", exact: true }).click();
      const create = A.getByRole("dialog", { name: "New table in public" });
      await expect(create).toBeVisible();
      await create.getByRole("button", { name: "Cancel", exact: true }).click();
      await menu(A).getByRole("button", { name: "Schema: public", exact: true }).click();
      await A.getByRole("option", { name: "New schema", exact: false }).click();
      const schemaDialog = A.getByRole("dialog", { name: "New schema" });
      await expect(schemaDialog.getByLabel("Schema name")).toBeVisible();
      await schemaDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await shoot(A, info, "issue-light-1424");

      // work_system is product data.
      await chooseSchema(A, "public", "work_system");
      await expectHint(A, "New table", "Product data is read-only.");
      await chooseSchema(A, "work_system", "public");

      // Require review off: Original opens the create Dialog directly (DE-14).
      await setRequireReview(false);
      await A.locator('[data-slot="data-branch-selector"] button').first().click();
      await A.getByRole("option", { name: "Original", exact: true }).click();
      await A.goto(origin + "/");
      await openMenu(A);
      await menu(A).getByRole("button", { name: "New table", exact: true }).click();
      await expect(
        A.getByRole("dialog", { name: "New table in public" }),
      ).toBeVisible();
      await A.keyboard.press("Escape");
      await setRequireReview(true);

      // Member B has not joined: Join database and the DE-13 5 reason.
      const B = await signedPage(
        member,
        origin,
        b.state.headers.get("cookie"),
        reader.discovery,
      );
      await openMenu(B);
      await expect(
        menu(B).getByRole("button", { name: "Join database", exact: true }),
      ).toBeVisible();
      await expect(
        menu(B).getByRole("button", { name: "web_input", exact: true }),
      ).toBeVisible();
      await shoot(B, info, "member-not-joined-1424");

      // A without the local runtime: DE-13 1.
      const disconnected = await signedPage(
        offline,
        origin,
        a.state.headers.get("cookie"),
      );
      await openMenu(disconnected);
      await expectHint(
        disconnected,
        "New table",
        "Editing is unavailable. Restart Work System to edit.",
      );
    } finally {
      await offline.close();
      await member.close();
      await owner.close();
    }
  });
});

