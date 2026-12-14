import { type BrowserContext, expect, test } from "@playwright/test";
import { withInsertFixture } from "./table-insert.fixture.mjs";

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
  await page.goto(origin + "/data/workspace/schemas/public/tables/web_input");
  return page;
}
test("record, edit and delete Issue insertions on the bound device before review", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      branch,
      origin,
      invoke,
      author,
      reader,
      prepareRowTracking,
    }) => {
      await prepareRowTracking("web_input");
      const owner = await browser.newContext(),
        member = await browser.newContext(),
        disconnected = await browser.newContext();
      try {
        const A = await signedPage(
          owner,
          origin,
          a.state.headers.get("cookie"),
          author.discovery,
        );
        const B = await signedPage(
          member,
          origin,
          b.state.headers.get("cookie"),
          reader.discovery,
        );
        const offline = await signedPage(
          disconnected,
          origin,
          b.state.headers.get("cookie"),
        );
        await expect(
          offline.getByText(
            "Editing is unavailable. Restart Work System to edit.",
            { exact: true },
          ),
        ).toBeVisible();
        await expect(
          offline.getByText("Read only", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByRole("button", { name: "Join database", exact: true }),
        ).toBeVisible();
        await expect(B.getByRole("button", { name: "Insert row" })).toHaveCount(
          0,
        );
        await A.getByRole("button", {
          name: "Structured Data",
          exact: true,
        }).click();
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        await picker.getByRole("button").click();
        const search = A.getByPlaceholder("Search issues");
        await search.fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        await A.getByRole("button", {
          name: "Insert row",
          exact: true,
        }).click();
        const form = A.getByRole("dialog");
        await expect(
          form.getByRole("heading", { name: "Insert row into web_input" }),
        ).toBeVisible();
        await expect(form.getByPlaceholder(/Default:/)).toBeVisible();
        await expect(
          form.getByPlaceholder("NULL", { exact: true }),
        ).toBeVisible();
        await form.getByLabel(/^label /).fill("One pending row");
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({
            path: info.outputPath("insert-" + width + ".png"),
          });
        }
        const call = A.waitForRequest((r) =>
          r.url().endsWith("/api/commands/row.insert"),
        );
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        expect((await call).postDataJSON()).toMatchObject({
          branch,
          local_changes: [],
          values: { label: "One pending row", note: null },
        });
        await expect(
          A.getByRole("button", { name: "Review changes", exact: true }),
        ).toBeVisible();
        const firstInsert = (await author.list()).changes[0];
        expect(firstInsert?.op).toBe("insert");
        const rowsOnDevice = A.locator('[data-slot="data-row"]');
        const pending = rowsOnDevice.filter({ hasText: "One pending row" });
        const rowId = await pending.getAttribute("data-row-key");
        expect(rowId).not.toBeNull();
        const label = rowsOnDevice
          .and(A.locator(`[data-row-key="${rowId}"]`))
          .locator('[data-column="label"]');
        await label.click();
        await A.keyboard.press("Enter");
        const editor = label.getByRole("textbox");
        await editor.fill("Edited pending row");
        await A.screenshot({ path: info.outputPath("edit-pending-row.png") });
        await editor.press("Enter");
        await expect(
          A.getByText("Edited pending row", { exact: true }),
        ).toBeVisible();
        const edited = await author.list();
        expect(edited.changes).toHaveLength(1);
        expect(edited.changes[0]).toMatchObject({
          id: firstInsert?.id,
          version: 2,
          op: "insert",
          after: { label: { text: "Edited pending row" } },
        });

        await A.getByRole("button", {
          name: "Insert row",
          exact: true,
        }).click();
        await form.getByLabel(/^label /).fill("Delete this pending row");
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        const removing = rowsOnDevice.filter({
          hasText: "Delete this pending row",
        });
        await removing.getByRole("checkbox").click();
        await A.screenshot({ path: info.outputPath("delete-pending-row.png") });
        await A.getByRole("button", {
          name: "Delete rows",
          exact: true,
        }).click();
        await expect(removing).toHaveCount(0);
        expect((await author.list()).changes).toEqual(edited.changes);

        await author.restart();
        await A.reload();
        await A.getByRole("button", {
          name: "Review changes",
          exact: true,
        }).click();
        await expect(
          A.locator('[data-slot="local-changes-screen"]'),
        ).toContainText("Edited pending row");
        await expect(
          A.locator('[data-slot="local-changes-screen"]'),
        ).toContainText("Saved on this device only");
        await A.reload();
        await expect(
          A.locator('[data-slot="local-changes-screen"]'),
        ).toContainText("Edited pending row");
        await expect(
          A.locator('[data-slot="local-changes-screen"]'),
        ).not.toContainText("Delete this pending row");
        await A.screenshot({ path: info.outputPath("reopened.png") });
        const rows = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(rows.rows.map((row) => row.values.label)).toEqual(["Existing"]);
        expect((await reader.list()).changes).toHaveLength(0);
        const current = await author.list();
        expect(current.changes).toHaveLength(1);
        expect(current.changes[0]).toMatchObject({
          op: "insert",
          after: {
            id: { text: "2" },
            label: { text: "Edited pending row" },
            note: { text: null },
          },
        });
      } finally {
        await Promise.all([
          owner.close(),
          member.close(),
          disconnected.close(),
        ]);
      }
    },
  );
});
