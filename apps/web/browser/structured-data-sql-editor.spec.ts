import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { dataCommands } from "@work-system/protocol/rdb";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const editor = (page: Page) => page.locator('[data-slot="sql-editor-screen"]');
const input = (page: Page) =>
  editor(page).getByRole("textbox", { name: "SQL" });
const result = (page: Page) => editor(page).locator('[data-slot="sql-result"]');
const run = (page: Page) => editor(page).getByRole("button", { name: /^Run/ });
const query = (page: Page) =>
  page.waitForResponse((r) => r.url().endsWith("/api/commands/data.query"));
const issueBadge = (page: Page) =>
  editor(page).getByText("FLOW-001", { exact: true }).filter({ visible: true });

async function sidebarPick(page: Page, option: RegExp, search?: string) {
  const picker = page
    .locator('[data-slot="data-branch-selector"]')
    .filter({ hasNot: editor(page) })
    .first();
  if (!(await picker.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .first()
      .click();
  await picker.getByRole("button").first().click();
  if (search) await page.getByPlaceholder("Search issues").fill(search);
  await page.getByRole("option", { name: option }).click();
}
const sql = "select label from public.web_input order by id";
const queryBlock = ["```sql sql_editor_rows", sql, "```"].join("\n");

test("DQ-04/06/11 Table and posted queries open SQL with the current RDB and branch", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, branch, author, reader, origin, revokeReader }) => {
      await author.insert("web_input", { label: "Published label" });
      const snapshot = await author.list();
      const upload = await fetch(
        `${author.discovery.baseUrl}/api/commands/local.data.upload`,
        {
          method: "POST",
          headers: {
            Origin: origin,
            Authorization: `Bearer ${author.discovery.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            rdb,
            branch,
            expectedMemberId: a.id,
            expectedWorkspaceId: rdb,
            baseHash: snapshot.hash,
            targetIds: [snapshot.changes[0].targetId],
            destination: "create_pull_request",
            title: "SQL editor fixture",
            body: queryBlock,
            draft: false,
          }),
        },
      );
      expect(upload.status).toBe(200);
      const { requestId: pullId } = dataUploadReceipt.parse(
        await upload.json(),
      );
      await author.insert("web_input", { label: "Only on this device" });
      const contexts = await Promise.all(
        Array.from({ length: 2 }, () =>
          browser.newContext({ viewport: { width: 1424, height: 900 } }),
        ),
      );
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);
        await A.goto(
          `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001`,
        );
        await A.locator("[data-frame-menu-header]")
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Open in SQL editor" }).click();
        await expect(input(A)).toHaveValue(
          'SELECT * FROM "public"."web_input";',
        );
        await expect(
          editor(A)
            .getByText("FLOW-001", { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();
        const aQuery = query(A);
        await run(A).click();
        const aRead = await aQuery;
        expect(aRead.status()).toBe(200);
        expect(aRead.request().postDataJSON()).toMatchObject({
          rdb,
          branch,
          limit: 1000,
          local_changes: [
            { targetId: (await author.list()).changes[0].targetId },
          ],
        });
        await expect(result(A).getByText("Only on this device")).toBeVisible();

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const block = B.locator('[data-slot="query-block"]').filter({
          hasText: /sql_editor_rows/,
        });
        await block.getByRole("button", { name: "Query actions" }).click();
        await B.getByRole("menuitem", { name: "Open in SQL editor" }).click();
        await expect(input(B)).toHaveValue(sql);
        await expect(
          editor(B)
            .getByText("FLOW-001", { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();
        const bookmarked = B.url();
        expect(bookmarked).not.toContain("web_input");
        const bQuery = query(B);
        await run(B).click();
        const bRead = await bQuery;
        expect(bRead.status()).toBe(200);
        expect(bRead.request().postDataJSON()).toMatchObject({
          rdb,
          branch,
          sql,
          local_changes: [],
        });
        await expect(result(B).getByRole("cell")).toHaveText([
          "Existing",
          "Published label",
        ]);
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 900 });
          await expect(run(B)).toBeInViewport({ ratio: 1 });
          await expect(
            editor(B).getByRole("button", { name: "More", exact: true }),
          ).toBeInViewport({ ratio: 1 });
          await expect(
            editor(B).getByRole("combobox", { name: "Database" }),
          ).toBeInViewport({ ratio: 1 });
          await B.screenshot({
            path: info.outputPath(`issue-sql-${width}.png`),
          });
        }
        await B.reload();
        await expect(input(B)).toHaveValue(sql);
        await expect(
          result(B).getByText("Run a query to see results"),
        ).toBeVisible();

        await B.setViewportSize({ width: 1424, height: 900 });
        await B.goto(`${origin}/data/workspace/sql`);
        // P-307: the editor runs on the selected branch, so choose Original.
        await sidebarPick(B, /^Original/);
        await input(B).fill(sql);
        const blocker = await db.$client.reserve();
        try {
          await blocker`begin`;
          await blocker`lock table public.web_input in access exclusive mode`;
          const pending = query(B);
          const request = B.waitForRequest((r) =>
            r.url().endsWith("/api/commands/data.query"),
          );
          await run(B).click();
          const executed = dataCommands.query.input.parse(
            (await request).postDataJSON(),
          );
          expect(executed.branch).toBe("original");
          await expect
            .poll(async () => {
              const [state] =
                await db.$client`select exists(select from pg_locks where relation='public.web_input'::regclass and not granted) as waiting`;
              return state.waiting;
            })
            .toBe(true);
          const canceled = B.waitForResponse((r) =>
            r.url().endsWith("/api/commands/data.cancel"),
          );
          await result(B)
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          const cancel = await canceled;
          expect(cancel.status()).toBe(200);
          expect(cancel.request().postDataJSON()).toEqual({
            query_id: executed.query_id,
          });
          expect((await pending).status()).toBe(409);
          await expect(result(B).getByText("Query canceled.")).toBeVisible();
        } finally {
          await blocker`rollback`;
          blocker.release();
        }
        await result(B).getByRole("button", { name: "Run again" }).click();
        await expect(result(B).getByRole("cell")).toHaveText(["Existing"]);
        // DV-10: when the selected issue becomes inaccessible the selection
        // returns to Original and the editor stays open on it.
        await sidebarPick(B, /FLOW-001/, "FLOW-001");
        await expect(issueBadge(B)).toBeVisible();
        await revokeReader();
        await B.goto(bookmarked);
        await expect(input(B)).toBeVisible();
        await expect(issueBadge(B)).toHaveCount(0);
        await input(B).fill(sql);
        const revoked = query(B);
        await run(B).click();
        expect((await revoked).request().postDataJSON()).toMatchObject({
          branch: "original",
        });
        await expect(result(B).getByRole("cell")).toHaveText(["Existing"]);
        await B.screenshot({
          path: info.outputPath("sql-revoked-original.png"),
        });
        await writeFile(
          info.outputPath("sql-editor-receipt.json"),
          JSON.stringify(
            {
              rdb,
              branch,
              pullId,
              author: a.id,
              reader: b.id,
              branchRows: 2,
              originalRows: 1,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { readerIsMember: true },
  );
});
