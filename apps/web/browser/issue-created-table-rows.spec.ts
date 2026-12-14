import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("08 2.3 edits and deletes same-device INSERTs in a newly created Issue table", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke }) => {
      const writer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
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
        const name = "new_customers";
        const value = "Issue-only row";
        const schemaUrl = `${origin}/data/workspace/schemas/public`;
        await A.goto(schemaUrl);
        const branch = A.locator('[data-slot="data-branch-selector"]').first();
        if (!(await branch.isVisible()))
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await branch.getByRole("button", { name: "Original" }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        const screen = A.locator('[data-slot="schema-screen"]');
        await screen.getByRole("button", { name: "More", exact: true }).click();
        await A.getByRole("menuitem", {
          name: "New table",
          exact: true,
        }).click();
        const form = A.getByRole("dialog", { name: "New table in public" });
        await form.getByLabel("Name", { exact: true }).fill(name);
        await form
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await form.getByLabel("Column name").last().fill("label");
        const creating = posted(A, "local.data.record");
        await form.getByRole("button", { name: "Create", exact: true }).click();
        expect((await creating).ok()).toBe(true);
        const created = (await author.list()).changes.find(
          (change) => change.tableName === name,
        );
        if (!created) throw new Error("Missing recorded CREATE");
        const ref = {
          id: created.id,
          version: created.version,
          targetId: created.targetId,
        };
        const item = screen
          .locator('[data-slot="item"]')
          .filter({ has: A.getByText(name, { exact: true }) });
        await expect(item.getByText("Added", { exact: true })).toBeVisible();
        const getting = posted(A, "table.rows");
        await item.click();
        const loaded = await getting;
        expect(loaded.request().postDataJSON()).toMatchObject({
          createdTable: ref,
        });
        expect(
          tableCommands.rows.output.parse(await loaded.json()).createdTable,
        ).toEqual(ref);
        await A.locator('[data-slot="table-toolbar"]')
          .getByRole("button", { name: "Insert row", exact: true })
          .click();
        const row = A.getByRole("dialog", { name: `Insert row into ${name}` });
        await row.getByLabel(/^label /).fill(value);
        const inserting = posted(A, "row.insert");
        const recording = posted(A, "local.data.record");
        await row.getByRole("button", { name: "Insert", exact: true }).click();
        const inserted = await inserting;
        expect(inserted.request().postDataJSON()).toMatchObject({
          createdTable: ref,
          values: { label: value },
        });
        const recorded = await recording;
        expect(recorded.ok()).toBe(true);
        const calculated = recorded.request().postDataJSON().changes[0];
        expect(calculated.createdTable).toEqual(ref);
        expect(calculated).not.toHaveProperty("relationOid");
        await expect(A.getByText(value, { exact: true })).toBeVisible();
        const cell = A.locator(
          '[data-slot="data-cell"][data-column="label"]',
        ).filter({ hasText: value });
        const editedValue = "Edited on the device";
        await cell.click({ button: "right" });
        await expect(
          A.getByRole("menuitem", { name: "Set to NULL", exact: true }),
        ).toBeVisible();
        await A.keyboard.press("Escape");
        const observing = posted(A, "row.beginEdit");
        await cell.dblclick();
        const observed = await observing;
        expect(observed.ok()).toBe(true);
        const observation = await observed.json();
        expect(observed.request().postDataJSON()).toMatchObject({
          createdTable: ref,
        });
        expect(observed.request().postDataJSON()).not.toHaveProperty(
          "relationOid",
        );
        const input = A.locator(
          '[data-slot="data-cell"][data-column="label"]',
        ).getByRole("textbox");
        await input.fill(editedValue);
        const updating = posted(A, "row.update");
        const storing = posted(A, "local.data.record");
        await input.press("Enter");
        const update = await updating;
        expect(update.request().postDataJSON()).toMatchObject({
          createdTable: ref,
          insertChangeId: observation.insertChangeId,
          before: observation.before,
          values: { label: editedValue },
        });
        expect((await storing).ok()).toBe(true);
        const folded = (await author.list()).changes.find(
          (c) => c.id === observation.insertChangeId,
        );
        expect(folded).toMatchObject({
          op: "insert",
          version: 2,
          after: { label: { text: editedValue } },
        });
        await expect(A.getByText(editedValue, { exact: true })).toBeVisible();

        await A.locator('[data-slot="table-toolbar"]')
          .getByRole("button", { name: "Insert row", exact: true })
          .click();
        await row.getByLabel(/^label /).fill("Delete me locally");
        const insertingSecond = posted(A, "local.data.record");
        await row.getByRole("button", { name: "Insert", exact: true }).click();
        expect((await insertingSecond).ok()).toBe(true);
        const second = A.locator('[data-slot="data-row"]').filter({
          hasText: "Delete me locally",
        });
        await second.getByRole("checkbox").click();
        const observingDelete = posted(A, "row.beginEdit");
        const removing = posted(A, "row.delete");
        const savingDeletion = posted(A, "local.data.record");
        await A.getByRole("button", {
          name: "Delete rows",
          exact: true,
        }).click();
        const deleteWitness = await observingDelete;
        const deleted = await removing;
        expect(deleteWitness.request().postDataJSON()).toMatchObject({
          createdTable: ref,
        });
        expect(deleted.request().postDataJSON()).toMatchObject({
          createdTable: ref,
          ...(await deleteWitness.json()),
        });
        expect(deleted.request().postDataJSON()).not.toHaveProperty(
          "relationOid",
        );
        expect((await savingDeletion).ok()).toBe(true);
        await expect(second).toHaveCount(0);
        const reopened = A.url();
        await author.restart();
        await A.goto(reopened);
        await expect(A.getByText(editedValue, { exact: true })).toBeVisible();
        await expect(second).toHaveCount(0);

        const pending = (await author.list()).changes.filter(
          (change) => change.targetId === ref.targetId,
        );
        expect(pending.map((change) => change.op)).toEqual([
          "structure",
          "insert",
        ]);
        const originals = await invoke(b, "table.list", {
          rdb,
          schema: "public",
        });
        expect(
          originals.tables.some(
            (table: { name: string }) => table.name === name,
          ),
        ).toBe(false);
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath(`new-table-row-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.getByRole("button", {
          name: "Review changes",
          exact: true,
        }).click();
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: `Include ${name}`, exact: true }),
        ).toBeChecked();
        await reply.fill("Review the new table and its row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const uploading = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await uploading;
        expect(uploaded.ok()).toBe(true);
        expect(uploaded.request().postDataJSON()).toMatchObject({
          targetIds: [ref.targetId],
        });
        const receipt = dataUploadReceipt.parse(await uploaded.json());
        await B.goto(`${origin}/#/pull-request/${receipt.requestId}`);
        await B.getByRole("button", { name, exact: true }).click();
        await expect(
          B.locator('[data-slot="data-diff"]').getByText(editedValue, {
            exact: true,
          }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("new-table-pr.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ ref, receipt }, null, 2),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
  );
});
