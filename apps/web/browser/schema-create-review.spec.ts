import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/" + command),
  );
}

test("record a schema and child table, review their selection and merge them into Original", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, branch, origin, author, reader, invoke }) => {
      const writer = await browser.newContext(),
        reviewer = await browser.newContext();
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
        const schema = "draft_space",
          table = "event_entries";
        const database = origin + "/data/workspace";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(database);
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        if (!(await picker.isVisible()))
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await picker.getByRole("button", { name: "Original" }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        const db = A.locator('[data-slot="database-screen"]');
        const button = db.getByRole("button", {
          name: "New schema",
          exact: true,
        });
        await button.click();
        const dialog = A.getByRole("dialog", {
          name: "New schema",
          exact: true,
        });
        const name = dialog.getByLabel("Schema name");
        const create = dialog.getByRole("button", {
          name: "Create schema",
          exact: true,
        });
        await name.fill("pg_reserved");
        await create.click();
        await expect(dialog.getByRole("alert")).toContainText(/reserved/i);
        await dialog.getByRole("button", { name: "Cancel" }).click();
        expect((await author.list()).changes).toHaveLength(0);
        await button.click();
        await name.fill(schema);
        const parentRecorded = response(A, "local.data.record");
        await create.click();
        expect((await parentRecorded).ok()).toBe(true);
        await db.getByRole("button", { name: new RegExp(schema) }).click();
        const screen = A.locator('[data-slot="schema-screen"]');
        await screen.getByRole("button", { name: "More", exact: true }).click();
        await A.getByRole("menuitem", {
          name: "New table",
          exact: true,
        }).click();
        const child = A.getByRole("dialog", { name: "New table in " + schema });
        await child.getByLabel("Name", { exact: true }).fill(table);
        const childRecorded = response(A, "local.data.record");
        await child
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect((await childRecorded).ok()).toBe(true);
        await author.restart();
        await A.goto(database + "/schemas/" + schema + "?branch=FLOW-001");
        await expect(screen.getByText(table, { exact: true })).toBeVisible();
        const { changes } = await author.list();
        expect(changes).toHaveLength(2);
        const [parent, childChange] = changes;
        expect(parent).toMatchObject({ targetKind: "schema", name: schema });
        expect(childChange).toMatchObject({
          targetKind: "table",
          schemaName: schema,
          tableName: table,
          after: {
            createdSchema: {
              id: parent.id,
              version: parent.version,
              targetId: parent.targetId,
            },
          },
        });
        expect(childChange.targetId).not.toBe(parent.targetId);
        await B.goto(database);
        const original = B.locator('[data-slot="database-screen"]');
        await expect(
          original.getByRole("button", { name: /public/ }),
        ).toBeVisible();
        await expect(
          original.getByRole("button", { name: new RegExp(schema) }),
        ).toHaveCount(0);
        await A.goto(database + "/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        const parentBox = A.getByRole("checkbox", {
          name: "Include " + schema,
          exact: true,
        });
        const childBox = A.getByRole("checkbox", {
          name: "Include " + table,
          exact: true,
        });
        await expect(parentBox).toBeChecked();
        await expect(childBox).toBeChecked();
        await parentBox.click();
        await expect(childBox).not.toBeChecked();
        await childBox.click();
        await expect(parentBox).toBeChecked();
        await childBox.click();
        await expect(parentBox).toBeChecked();
        await childBox.click();
        await reply.fill("Add schema and child table");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = response(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await upload;
        expect(uploaded.request().postDataJSON().targetIds.sort()).toEqual(
          [parent.targetId, childChange.targetId].sort(),
        );
        const { requestId: pullId } = dataUploadReceipt.parse(
          await uploaded.json(),
        );
        await B.goto(origin + "/#/pull-request/" + pullId);
        const targets = B.locator('[data-slot="data-changes"]');
        const diff = B.locator('[data-slot="data-structure-diff"]');
        for (const item of [schema, table]) {
          const loaded = response(B, "dataDiff.get");
          await targets
            .getByRole("button", { name: item, exact: true })
            .click();
          const result = await loaded;
          expect(result.ok()).toBe(true);
          const input = result.request().postDataJSON();
          expect(input.schema).toBe(schema);
          if (item === schema) {
            expect(input.includeSchemaCreates).toBe(true);
            expect(input.table).toBeUndefined();
            await expect(diff).toContainText(schema);
          } else {
            expect(input.includeTableCreates).toBe(true);
            expect(input.table).toBe(table);
            await expect(diff).toContainText("created_at");
          }
        }
        const approval = response(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approval).ok()).toBe(true);
        const merge = response(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merge).ok()).toBe(true);
        await B.goto(database);
        await original
          .getByRole("button", { name: new RegExp(schema) })
          .click();
        const merged = B.locator('[data-slot="schema-screen"]');
        await expect(merged.getByText(table, { exact: true })).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath("schema-" + width + ".png"),
          });
        }
        const tables = (await invoke(b, "table.list", { rdb, schema })).tables;
        expect(tables.map((t) => t.name)).toContain(table);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            branch,
            pullId,
            parent: parent.targetId,
            child: childChange.targetId,
            schema,
            table,
            tables,
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
