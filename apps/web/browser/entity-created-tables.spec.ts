import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { listEntities } from "@work-system/protocol/entities";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { postId } from "../../local/src/post-id";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (result) =>
      result.request().method() === "POST" &&
      result.url().endsWith(`/${command}`),
  );
}

async function chooseBranch(page: Page, database: string, branch: string) {
  await page.goto(database);
  const picker = page.locator('[data-slot="data-branch-selector"]').first();
  if (!(await picker.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .first()
      .click();
  await picker.getByRole("button").first().click();
  if (branch === "Original")
    await page.getByRole("option", { name: "Original", exact: true }).click();
  else {
    await page.getByPlaceholder("Search issues").fill(branch);
    await page.getByRole("option", { name: new RegExp(branch) }).click();
  }
  await expect(picker.getByRole("button")).toContainText(branch);
}

async function linkColumn(page: Page, table: string, column: string) {
  const dialog = page.getByRole("dialog", { name: "Link a column" });
  await dialog.getByRole("combobox", { name: "Table" }).fill(table);
  await page.getByRole("option", { name: table, exact: true }).click();
  await dialog.getByRole("combobox", { name: "Column" }).click();
  await page.getByRole("option", { name: column, exact: true }).click();
  return dialog;
}

const accountColumns = [
  { name: "id", type: "bigint", primaryKey: true },
  { name: "name", type: "text" },
];
const invoiceColumns = [
  { name: "id", type: "bigint", primaryKey: true },
  { name: "account_ref", type: "bigint" },
  { name: "backup_account", type: "bigint" },
  { name: "paid", type: "boolean" },
  { name: "memo", type: "text" },
  { name: "token", type: "uuid" },
];

test("08 DV-01/DV-05 keys an Entity and links a column on tables created in the same Issue", async ({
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
      setRequireReview,
    }) => {
      const base = { rdb, branch, schema: "public" };
      for (const [table, columns] of [
        ["accounts", accountColumns],
        ["invoices", invoiceColumns],
      ] as const) {
        const { changes } = await invoke(a, "table.create", {
          ...base,
          table,
          local_changes: (await author.list()).changes,
          columns,
        });
        await author.recordCalculated(changes);
      }
      const created = (await author.list()).changes.find(
        (c: { tableName?: string }) => c.tableName === "accounts",
      );
      const { changes: accountRow } = await invoke(a, "row.insert", {
        ...base,
        table: "accounts",
        local_changes: (await author.list()).changes,
        createdTable: {
          id: created.id,
          version: created.version,
          targetId: created.targetId,
        },
        values: { id: "1", name: "Acme" },
      });
      await author.recordCalculated(accountRow);
      // Neither table exists in the original catalog until the PR merges.
      const original = await invoke(a, "table.list", { rdb, schema: "public" });
      expect(
        original.tables.map((t: { name: string }) => t.name),
      ).not.toContain("accounts");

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
        const database = `${origin}/data/workspace`;
        await A.setViewportSize({ width: 1424, height: 860 });
        await chooseBranch(A, database, "FLOW-001");
        await A.goto(`${database}/entities`);
        const entities = A.locator('[data-slot="entities-screen"]');
        await entities
          .getByRole("button", { name: "New entity", exact: true })
          .first()
          .click();
        const entityDialog = A.getByRole("dialog", {
          name: "New entity",
          exact: true,
        });
        await entityDialog.getByLabel("Name", { exact: true }).fill("account");
        await entityDialog
          .getByLabel("Display name", { exact: true })
          .fill("Account");
        await entityDialog
          .getByRole("combobox", { name: "Key table", exact: true })
          .fill("public.accounts");
        // The Issue's new table is offered as a key table before it exists in the original.
        await A.getByRole("option", {
          name: "public.accounts",
          exact: true,
        }).click();
        await entityDialog.locator("#new-entity-key-columns").fill("id");
        await A.getByRole("option", { name: "id", exact: true }).click();
        await entityDialog.locator("#new-entity-label-column").click();
        await A.getByRole("option", { name: "name", exact: true }).click();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath(`new-entity-created-table-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        const saving = response(A, "entity.save");
        const savedRecord = response(A, "local.data.record");
        await entityDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const saved = await saving;
        expect(saved.ok()).toBe(true);
        expect(saved.request().postDataJSON()).toMatchObject({
          rdb,
          branch,
          name: "account",
          definition: {
            key_schema: "public",
            key_table: "accounts",
            key_columns: ["id"],
            label_column: "name",
          },
        });
        const [definition] = (await saved.json()).changes;
        expect(definition.after.pending).toBe(true);
        expect((await savedRecord).ok()).toBe(true);
        const entityId = definition.after.id as string;
        // Creating the entity opens Local changes with it, keyed on the Issue's new table.
        const localChanges = A.locator('[data-slot="local-changes-screen"]');
        await expect(A).toHaveURL(`${database}/local-changes/FLOW-001`);
        await expect(localChanges.getByText("Account").first()).toBeVisible();
        await expect(
          A.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("after-create.png") });
        await A.reload();
        await expect(localChanges.getByText("Account").first()).toBeVisible();
        await A.screenshot({
          path: info.outputPath("restored-after-create.png"),
        });

        await A.goto(`${database}/entities`);
        await entities.getByText("Account", { exact: true }).first().click();
        const screen = A.locator('[data-slot="entity-definition-screen"]');
        await expect(screen).toBeVisible();
        await A.reload();
        await expect(screen).toBeVisible();
        await screen.getByRole("button", { name: "Link a column…" }).click();
        const dialog = await linkColumn(A, "public.invoices", "account_ref");
        // Only the new table's bigint columns match the bigint key.
        await dialog.getByRole("combobox", { name: "Column" }).click();
        const options = A.locator('[data-slot="select-content"]').getByRole(
          "option",
        );
        await expect(options).toHaveCount(3);
        const offered = await options.allTextContents();
        expect(offered.sort()).toEqual(["account_ref", "backup_account", "id"]);
        await A.getByRole("option", {
          name: "account_ref",
          exact: true,
        }).click();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath(`link-created-table-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        const linking = response(A, "entity.link");
        const linkRecord = response(A, "local.data.record");
        await dialog.getByRole("button", { name: "Link", exact: true }).click();
        const linked = await linking;
        expect(linked.ok()).toBe(true);
        expect(linked.request().postDataJSON()).toMatchObject({
          rdb,
          branch,
          entityId,
          schema_name: "public",
          table_name: "invoices",
          columns: ["account_ref"],
        });
        expect((await linked.json()).changes[0].after.manualLinks).toEqual([
          {
            schema_name: "public",
            table_name: "invoices",
            columns: ["account_ref"],
            pending: true,
          },
        ]);
        expect((await linkRecord).ok()).toBe(true);
        await expect(A).toHaveURL(`${database}/local-changes/FLOW-001`);
        await A.screenshot({ path: info.outputPath("local-changes.png") });
        const staged = (await author.list()).changes.map(
          (c: { op: string; tableName?: string; name?: string }) => [
            c.op,
            c.tableName ?? c.name,
          ],
        );
        expect(staged).toEqual(
          expect.arrayContaining([
            ["structure", "accounts"],
            ["structure", "invoices"],
            ["insert", "accounts"],
            ["entity", "account"],
          ]),
        );
        // The Issue branch shows the Entity and its pending link before the merge.
        await A.goto(`${database}/entities/account`);
        await expect(screen.getByText("Manual", { exact: true })).toBeVisible();
        await A.screenshot({ path: info.outputPath("issue-definition.png") });

        const { requestId: pullId, dataVersion } = await author.uploadNewPull(
          "Accounts and invoices",
        );
        // After the upload and before the merge, the new tables live only in the open PR.
        expect((await author.list()).changes).toEqual([]);
        await A.goto(`${database}/entities`);
        await expect(
          entities.getByText("Account", { exact: true }),
        ).toBeVisible();
        await entities
          .getByRole("button", { name: "New entity", exact: true })
          .first()
          .click();
        await entityDialog.getByLabel("Name", { exact: true }).fill("invoice");
        await entityDialog
          .getByLabel("Display name", { exact: true })
          .fill("Invoice");
        await entityDialog
          .getByRole("combobox", { name: "Key table", exact: true })
          .fill("public.invoices");
        await A.getByRole("option", {
          name: "public.invoices",
          exact: true,
        }).click();
        await entityDialog.locator("#new-entity-key-columns").fill("id");
        await A.getByRole("option", { name: "id", exact: true }).click();
        await A.screenshot({
          path: info.outputPath("uploaded-new-entity.png"),
        });
        const uploadedSave = response(A, "entity.save");
        await entityDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const uploadedSaved = await uploadedSave;
        expect(uploadedSaved.ok()).toBe(true);
        expect(uploadedSaved.request().postDataJSON()).toMatchObject({
          branch,
          definition: { key_table: "invoices", key_columns: ["id"] },
        });
        // Its key table lives only in the open PR, and Local changes still opens.
        await expect(localChanges.getByText("Invoice").first()).toBeVisible();
        await expect(
          A.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("uploaded-after-create.png"),
        });
        // The other member sees the uploaded Entity on the Issue branch and links a PR-only table.
        await B.setViewportSize({ width: 1424, height: 860 });
        await chooseBranch(B, database, "FLOW-001");
        await B.goto(`${database}/entities`);
        await expect(
          B.locator('[data-slot="entities-screen"]').getByText("Account", {
            exact: true,
          }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("uploaded-entities-b.png"),
        });
        await B.goto(`${database}/entities/account`);
        const issueScreen = B.locator('[data-slot="entity-definition-screen"]');
        await expect(
          issueScreen.getByText("public.invoices.account_ref", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("uploaded-definition-b.png"),
        });
        await issueScreen
          .getByRole("button", { name: "Link a column…" })
          .click();
        const uploadedDialog = await linkColumn(
          B,
          "public.invoices",
          "backup_account",
        );
        const uploadedLink = response(B, "entity.link");
        await uploadedDialog
          .getByRole("button", { name: "Link", exact: true })
          .click();
        const uploadedLinked = await uploadedLink;
        expect(uploadedLinked.ok()).toBe(true);
        expect(uploadedLinked.request().postDataJSON()).toMatchObject({
          branch,
          table_name: "invoices",
          columns: ["backup_account"],
        });
        // The sidebar lists the PR-only tables as Added and opens them on the Issue branch (DV-01, DV-06).
        await B.goto(database);
        const sidebarTable = (name: string) =>
          B.getByRole("navigation", { name: "Structured Data" }).getByRole(
            "button",
            { name: new RegExp(`^${name}\\b`) },
          );
        for (const name of ["accounts", "invoices"])
          await expect(
            sidebarTable(name).getByText("Added", { exact: true }),
          ).toBeVisible();
        for (const [name, width] of [
          ["1424", 1424],
          ["1014", 1014],
          ["784", 784],
        ] as const) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath(`uploaded-sidebar-b-${name}.png`),
          });
        }
        await B.setViewportSize({ width: 1424, height: 860 });
        const readingInvoices = response(B, "table.rows");
        await sidebarTable("invoices").click();
        const invoiceRows = await readingInvoices;
        expect(invoiceRows.ok(), await invoiceRows.text()).toBe(true);
        expect(invoiceRows.request().postDataJSON()).toMatchObject({
          branch,
          schema: "public",
          table: "invoices",
          createdTable: { id: expect.any(String) },
        });
        await expect(
          B.getByRole("columnheader", { name: /backup_account/ }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("uploaded-table-b.png"),
        });
        // The Schema tab lists the same PR-only tables on the Issue branch.
        await B.goto(`${database}/schemas/public`);
        for (const name of ["accounts", "invoices"])
          await expect(
            B.getByRole("main")
              .getByRole("button", { name: new RegExp(`^${name}\\b`) })
              .getByText("Added", { exact: true }),
          ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("uploaded-schema-b.png"),
        });
        await chooseBranch(B, database, "Original");
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: pullId,
          rdb,
          schema: "public",
          entity: "account",
        });
        expect(JSON.stringify(diff.changes)).toContain("account_ref");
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

        const listed = listEntities.output.parse(
          await invoke(b, "entity.list", { rdb, includeManualLinks: true }),
        ).entities;
        const account = listed.find((e) => e.id === entityId);
        expect(account?.broken).toBe(false);
        expect(account?.links).toContainEqual({
          kind: "manual",
          schema_name: "public",
          table_name: "invoices",
          columns: ["account_ref"],
        });
        const history = await invoke(b, "dataHistory.list", { rdb });
        expect(
          history.items[0].changes.map((c: { op: string }) => c.op),
        ).toEqual(expect.arrayContaining(["structure", "insert", "entity"]));

        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(`${database}/entities`);
        await expect(
          B.locator('[data-slot="entities-screen"]').getByText("Account", {
            exact: true,
          }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("original-entities.png") });
        await B.goto(`${database}/entities/account`);
        const manual = B.locator('[data-slot="entity-definition-screen"]')
          .getByText("public.invoices.account_ref", { exact: true })
          .locator("..");
        await expect(manual.getByText("Manual", { exact: true })).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath(`original-definition-${width}.png`),
          });
        }
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(`${database}/schemas/public/tables/invoices/history`);
        await expect(
          B.locator('[data-slot="data-history-item"]').first(),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("invoices-history.png") });

        // EN-05: more linked rows than the preview opens Show all with the chip.
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`insert into public.accounts values (2, 'Other')`;
          await tx`insert into public.invoices(id, account_ref, paid, memo, token) select i, case when i = 25 then 2 else 1 end, i % 2 = 0, 'Invoice ' || i, gen_random_uuid() from generate_series(1, 25) i`;
        });
        await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
        await B.goto(`${database}/entities/account/keys/1`);
        const detail = B.locator('[data-slot="entity-detail-screen"]');
        await expect(
          detail.getByText("public.invoices", { exact: true }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("account-detail.png") });
        const rows = B.waitForResponse((r) => {
          if (!r.url().endsWith("/table.rows")) return false;
          const input = r.request().postDataJSON();
          return input.table === "invoices" && !!input.entityLink;
        });
        await detail
          .getByText("public.invoices", { exact: true })
          .locator("xpath=ancestor::h2[1]/following-sibling::button[1]")
          .click();
        const first = await rows;
        expect(first.status()).toBe(200);
        expect(first.request().postDataJSON().entityLink).toEqual({
          entity: "account",
          entityId,
          key: ["1"],
        });
        expect(
          tableCommands.rows.output.parse(await first.json()).row_count,
        ).toBe(24);
        const chip = B.locator('[data-slot="table-linked-entity"]');
        await expect(chip.locator("[title]")).toHaveAttribute(
          "title",
          "Account: Acme",
        );
        await B.screenshot({ path: info.outputPath("show-all-1424.png") });
        await B.setViewportSize({ width: 784, height: 860 });
        await B.screenshot({ path: info.outputPath("show-all-tab-480.png") });
        const everything = B.waitForResponse((r) => {
          if (!r.url().endsWith("/table.rows")) return false;
          const input = r.request().postDataJSON();
          return input.table === "invoices" && !input.entityLink;
        });
        await chip.getByRole("button", { name: "Show all rows" }).click();
        expect(
          tableCommands.rows.output.parse(await (await everything).json())
            .row_count,
        ).toBe(25);
        await expect(chip).toHaveCount(0);

        // DE-13: with Require review off, the merged definition takes another link on Original.
        await setRequireReview(false);
        await A.setViewportSize({ width: 1424, height: 860 });
        await chooseBranch(A, database, "Original");
        await A.goto(`${database}/entities/account`);
        await screen.getByRole("button", { name: "Link a column…" }).click();
        const originalDialog = await linkColumn(
          A,
          "public.invoices",
          "backup_account",
        );
        const originalLink = response(A, "entity.link");
        await originalDialog
          .getByRole("button", { name: "Link", exact: true })
          .click();
        const originalLinked = await originalLink;
        expect(originalLinked.request().postDataJSON().branch).toBe("original");
        expect(JSON.stringify(await originalLinked.json())).not.toContain(
          "pending",
        );
        await expect(A).toHaveURL(`${database}/local-changes/original`);
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        const apply = A.getByRole("dialog");
        await expect(apply).toContainText("Apply 1 change");
        await A.screenshot({ path: info.outputPath("original-apply.png") });
        await apply.getByRole("button", { name: "Apply", exact: true }).click();
        await expect
          .poll(async () => (await author.list("original")).changes)
          .toEqual([]);
        const after = listEntities.output
          .parse(
            await invoke(b, "entity.list", { rdb, includeManualLinks: true }),
          )
          .entities.find((e) => e.id === entityId);
        expect(after?.links).toEqual(
          expect.arrayContaining([
            {
              kind: "manual",
              schema_name: "public",
              table_name: "invoices",
              columns: ["account_ref"],
            },
            {
              kind: "manual",
              schema_name: "public",
              table_name: "invoices",
              columns: ["backup_account"],
            },
          ]),
        );
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              rdb,
              branch,
              entityId,
              pullId,
              dataVersion,
              pendingDefinition: definition.after,
              merged: account,
              historyId: history.items[0].id,
              applied: after,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
