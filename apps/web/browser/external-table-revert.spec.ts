import { expect, test } from "@playwright/test";
import { postId } from "../../local/src/post-id.ts";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("external Table deletion and History Revert use the verified definition", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      author,
      db,
      host,
      databaseDir,
      invoke,
      origin,
      branch,
      rdb: workspace,
    }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      const context = await browser.newContext();
      const previous = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = databaseDir;
      try {
        const { rdbId: rdb } = await invoke(b, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.writer,
          visibility: "private",
          included_schemas: ["sales"],
        });
        await invoke(b, "rdb.addMembers", { rdbId: rdb, memberIds: [a.id] });
        await invoke(b, "rdb.update", { rdbId: rdb, require_review: false });
        await warehouse.warehouse`create table sales.refunds(id int primary key,note text)`;
        await warehouse.warehouse`alter table sales.refunds owner to qa_writer`;
        await warehouse.warehouse`create index refunds_note_idx on sales.refunds(note)`;
        await warehouse.warehouse`insert into sales.refunds values(1,'refund')`;
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const path = origin + "/data/warehouse/schemas/sales/tables/";
        await page.setViewportSize({ width: 1424, height: 860 });
        const deleteTable = async (name: string) => {
          await page.goto(path + name);
          await expect(
            page.getByRole("button", { name: "History", exact: true }),
          ).toBeVisible();
          await page
            .locator('[data-frame-menu-header] [data-slot="tab-header"]')
            .getByRole("button", { name: "More", exact: true })
            .click();
          await page
            .getByRole("menuitem", { name: "Delete table…", exact: true })
            .click();
          await page
            .getByRole("dialog", { name: `Delete table ${name}?` })
            .getByRole("button", { name: "Delete table", exact: true })
            .click();
        };
        await deleteTable("orders");
        await expect(page.getByRole("dialog")).toContainText(
          "its owner or access privileges cannot be restored",
        );
        expect((await author.list("original", rdb)).changes).toHaveLength(0);
        await page.screenshot({ path: info.outputPath("refused-delete.png") });
        await deleteTable("refunds");
        await expect(page).toHaveURL(/\/local-changes\/original/);
        await page
          .getByRole("button", { name: "Apply changes", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByRole("listitem")
          .filter({ hasText: "Delete table sales.refunds" })
          .getByLabel("Type refunds to confirm.", { exact: true })
          .fill("refunds");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        const history = (
          await invoke(a, "dataHistory.list", {
            rdb,
            schema: "sales",
            table: "refunds",
          })
        ).items[0];
        expect(history.changes[0].before.externalRestore.owner).toBe(
          "qa_writer",
        );
        // Reverts are recorded on the selected Issue for review.
        await invoke(b, "rdb.update", { rdbId: rdb, require_review: true });
        await page.goto(path + "orders");
        await page
          .getByRole("button", { name: "Choose issue", exact: true })
          .click();
        await page.getByPlaceholder("Search issues").fill("FLOW-001");
        await page
          .getByRole("option", { name: /FLOW-001.*Preview/ })
          .last()
          .click();
        await page.goto(path + "refunds");
        await page
          .getByRole("main")
          .getByRole("button", { name: "History", exact: true })
          .click();
        const revertDialog = page.getByRole("dialog", {
          name: "Revert history changes",
          exact: true,
        });
        const drawer = page.locator('[data-slot="drawer-tab"]:visible');
        await drawer
          .locator('[data-slot="data-history-item"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Revert", exact: true })
          .click();
        await expect(revertDialog).toContainText("Restore table sales.refunds");
        await page.screenshot({ path: info.outputPath("history-drawer.png") });
        await revertDialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await page.goto(path + "refunds/history");
        await expect(
          page.locator('[data-slot="data-history-item"]'),
        ).toBeVisible();
        await page
          .locator(".ws-tab")
          .getByRole("button", { name: /refunds.*history/i })
          .first()
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Move to floating tab" })
          .click();
        const floating = page.locator(
          '[data-slot="floating-tab-dialog"]:visible',
        );
        await expect(
          floating.locator('[data-slot="data-history-item"]'),
        ).toBeVisible();
        await page.screenshot({
          path: info.outputPath("history-floating.png"),
        });
        const more = page
          .locator('[data-slot="data-history-item"]')
          .getByRole("button", { name: "More", exact: true });
        await more.click();
        await page
          .getByRole("menuitem", { name: "Revert", exact: true })
          .click();
        await expect(revertDialog).toContainText("Restore table sales.refunds");
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 860 });
          await page.screenshot({
            path: info.outputPath(`verified-restore-${width}.png`),
          });
        }
        await revertDialog
          .getByRole("button", { name: "Add to local changes" })
          .click();
        await expect(revertDialog).toHaveCount(0);
        const restored = (await author.list(branch, rdb)).changes;
        expect(restored).toHaveLength(1);
        expect(restored[0].before.historyId).toBe(history.id);
        expect(restored[0].after).toEqual(history.changes[0].before.definition);
        await db.$client`update work_system_internal.data_pull_history set changes=changes #- '{0,before,externalRestore}' where id=${history.id}`;
        await page.goto(path + "refunds/history");
        await more.click();
        const disabled = page.getByRole("menuitem", {
          name: "Revert",
          exact: true,
        });
        await expect(disabled).toBeDisabled();
        await page
          .locator('[data-slot="tooltip-trigger"]')
          .filter({ has: disabled })
          .hover();
        await expect(page.getByRole("tooltip")).toHaveText(
          "This deletion cannot be reverted because the original table’s restore checks were not recorded.",
        );
        await page.screenshot({ path: info.outputPath("legacy-history.png") });
        await db.$client`update work_system_internal.data_pull_history set changes=jsonb_set(changes,'{0,before,externalRestore}',${JSON.stringify(history.changes[0].before.externalRestore)}::text::jsonb) where id=${history.id}`;
        const staged = await author.list(branch, rdb);
        const pull = await author.runtime.command("local.data.upload", {
          expectedMemberId: a.id,
          expectedWorkspaceId: workspace,
          branch,
          rdb,
          baseHash: staged.hash,
          targetIds: [restored[0].targetId],
          draft: false,
          body: "Restore the archived table",
          destination: "create_pull_request",
        });
        await invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pull.requestId,
          body: "Approved",
          review: { verdict: "approve", data_version: pull.dataVersion },
        });
        await invoke(b, "pullRequest.merge", {
          pullRequestId: pull.requestId,
          expectedDataVersion: pull.dataVersion,
        });
        expect(
          Array.from(
            await warehouse.warehouse`select id,note from sales.refunds`,
          ),
        ).toEqual([{ id: 1, note: "refund" }]);
        expect(
          (
            await warehouse.warehouse`select to_regclass('sales.refunds_note_idx') is not null as present`
          )[0].present,
        ).toBe(true);
      } finally {
        await context.close();
        await warehouse.close();
        if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
        else process.env.WORK_SYSTEM_DATA_DIR = previous;
      }
    },
    { liveEvents: true, gitAccess: true },
  );
});
