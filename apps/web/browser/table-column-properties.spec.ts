import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { expectColumnValues } from "./column-definitions";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("DE-07 reviews column settings, rolls back on NULL and preserves the applied version in History", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        await db.$client`alter table public.web_input alter column note set default 'old'`;
        await db.$client`update public.web_input set note='kept'`;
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
        const path = `${origin}/data/workspace/schemas/public/tables/web_input`;
        const address = { rdb, schema: "public", table: "web_input" };
        const history = () => invoke(b, "dataHistory.list", address);
        const field = async () =>
          (await invoke(b, "table.describe", address)).columns.find(
            (c) => c.name === "note",
          );
        const initial = await field();
        await A.goto(`${path}?branch=FLOW-001`);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        const dialog = A.getByRole("dialog", { name: "Edit column note" });
        const openColumn = async () => {
          await A.getByRole("button", { name: "note actions" }).click();
          await A.getByRole("menuitem", { name: "Edit column…" }).click();
          await expect(dialog).toBeVisible();
        };
        async function save(patch: {
          defaultValue?: string;
          nullable?: boolean;
        }) {
          const calc = posted(A, "table.alter");
          const record = posted(A, "local.data.record");
          await dialog
            .getByRole("button", { name: "Save", exact: true })
            .click();
          const response = await calc;
          expect(response.ok()).toBe(true);
          expect(response.request().postDataJSON()).toMatchObject({
            column: "note",
            includeTargetId: true,
          });
          expect(response.request().postDataJSON().alterColumn).toEqual(patch);
          expect((await record).ok()).toBe(true);
          await expect(dialog).toHaveCount(0);
        }
        await openColumn();
        await expect(dialog.getByLabel(/^Default/)).toHaveValue(
          initial.default_value,
        );
        await dialog.getByLabel(/^Default/).fill("'new'");
        await save({ defaultValue: "'new'" });
        await openColumn();
        await expect(dialog.getByLabel(/^Default/)).toHaveValue("'new'");
        await dialog
          .getByRole("button", { name: "Nullable", exact: true })
          .click();
        await save({ nullable: false });
        await author.restart();
        const { changes } = await author.list();
        expect(changes).toHaveLength(2);
        expect(changes[1].before).toEqual(changes[0].after);
        expect(changes[1].targetId).toBe(changes[0].targetId);
        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include web_input" }),
        ).toBeChecked();
        await reply.fill("Review note defaults");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );
        const pullUrl = `${origin}/#/pull-request/${pullId}`;
        await B.goto(pullUrl);
        const diffResponse = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        const diffPage = await diffResponse;
        expect(diffPage.request().postDataJSON()).toMatchObject({
          includeColumnAlterations: true,
        });
        const { dataVersion } = await diffPage.json();
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expectColumnValues(diff, "note", "before", "'old'::text", "Yes");
        await expectColumnValues(diff, "note", "after", "'new'", "No");
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath(`column-settings-${width}.png`),
          });
        }
        const [inserted] =
          await db.$client`insert into public.web_input(label,note) values ('Concurrent',NULL) returning id`;
        const approving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approving).ok()).toBe(true);
        const mergeInput = {
          pullRequestId: pullId,
          expectedDataVersion: dataVersion,
        };
        // The open page can learn about the conflict after approval. Exercise
        // the actual merge command with the same reviewer and displayed version.
        await expect(
          invoke(b, "pullRequest.merge", mergeInput),
        ).rejects.toMatchObject({ code: "not_mergeable" });
        expect(await field()).toEqual(initial);
        expect((await history()).items).toEqual([]);
        await B.reload();
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        await expect(
          B.getByRole("button", { name: "Merge pull request" }),
        ).toBeDisabled();
        await db.$client`delete from public.web_input where id=${inserted.id}`;
        await B.reload();
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        const merge = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(merge).toBeEnabled();
        const merging = posted(B, "pullRequest.merge");
        await merge.click();
        const applied = await merging;
        expect(applied.ok()).toBe(true);
        const { applyId } = dataPullCommands.merge.output.parse(
          await applied.json(),
        );
        await db.$client`insert into public.web_input(label) values ('After approval')`;
        const original = await invoke(b, "table.rows", {
          ...address,
          sort: { column: "id", direction: "asc" },
        });
        expect(original.rows.map((row) => row.values.note)).toEqual([
          "kept",
          "new",
        ]);
        expect(await field()).toMatchObject({ nullable: false });
        await B.goto(path);
        const originalGrid = B.locator('[data-slot="data-grid"]');
        await expect(
          originalGrid.getByText("kept", { exact: true }),
        ).toBeVisible();
        await expect(
          originalGrid.getByText("new", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("column-settings-original.png"),
        });
        await B.goto(`${path}/history`);
        const entry = B.locator('[data-slot="data-history-item"]');
        await expect(entry).toHaveCount(1);
        await entry
          .getByRole("button", { name: "Toggle diff", exact: true })
          .first()
          .click();
        await expectColumnValues(entry, "note", "before", "'old'::text", "Yes");
        await expectColumnValues(entry, "note", "after", "'new'", "No");
        const { items } = await history();
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          id: applyId,
          actor: { id: b.id },
          pullRequest: { id: pullId },
        });
        expect(
          items[0].changes.map((change) => [change.before, change.after]),
        ).toEqual(changes.map((change) => [change.before, change.after]));
        await B.screenshot({
          path: info.outputPath("column-settings-history.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ items, original }, null, 2),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});

test("P-283 adds a column and edits its default and NULLability from Structure before merge", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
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
        const path = `${origin}/data/workspace/schemas/public/tables/web_input`;
        const address = { rdb, schema: "public", table: "web_input" };
        await A.goto(`${path}?branch=FLOW-001`);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const addDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addDialog.getByLabel("Name", { exact: true }).fill("segment");
        await addDialog.getByLabel(/Default/).fill("'smb'");
        const addCalc = posted(A, "table.alter");
        const addRecord = posted(A, "local.data.record");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await addCalc).ok()).toBe(true);
        expect((await addRecord).ok()).toBe(true);
        await expect(addDialog).toHaveCount(0);

        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", { name: "segment actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const editDialog = A.getByRole("dialog", {
          name: "Edit column segment",
        });
        await expect(editDialog).toBeVisible();
        await expect(editDialog.getByLabel(/^Default/)).toHaveValue("'smb'");
        await expect(
          editDialog.getByRole("button", { name: "Nullable", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(
          editDialog.getByText("Couldn't load the description."),
        ).toHaveCount(0);
        await editDialog.getByLabel(/^Default/).fill("'enterprise'");
        await editDialog
          .getByRole("button", { name: "Nullable", exact: true })
          .click();
        await A.screenshot({
          path: info.outputPath("new-column-edit-dialog.png"),
        });
        const alterCalc = posted(A, "table.alter");
        const alterRecord = posted(A, "local.data.record");
        await editDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        const alterResponse = await alterCalc;
        expect(alterResponse.ok()).toBe(true);
        const alterBody = await alterResponse.json();
        expect(alterBody.changes[0].before.column.number).toBeNull();
        expect(alterBody.changes[0].after.column.number).toBeNull();
        expect((await alterRecord).ok()).toBe(true);
        await expect(editDialog).toHaveCount(0);

        await author.restart();
        const { changes } = await author.list();
        expect(changes).toHaveLength(2);
        expect(changes[1].targetId).toBe(changes[0].targetId);
        expect(changes[1].before.column.number).toBeNull();
        expect(changes[1].after.column).toMatchObject({
          name: "segment",
          number: null,
          defaultValue: "'enterprise'",
          nullable: false,
        });

        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include web_input" }),
        ).toBeChecked();
        await reply.fill("Add segment and refine settings");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffResponse = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        const diffPage = await diffResponse;
        expect(diffPage.ok()).toBe(true);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expectColumnValues(
          diff,
          "segment",
          "after",
          "'enterprise'",
          "No",
        );
        await B.screenshot({
          path: info.outputPath("new-column-pr-diff.png"),
        });

        const approving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approving).ok()).toBe(true);
        const merging = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merging).ok()).toBe(true);

        const described = await invoke(b, "table.describe", address);
        const segment = described.columns.find((c) => c.name === "segment");
        expect(segment).toMatchObject({
          name: "segment",
          type: "text",
          nullable: false,
          default_value: "'enterprise'::text",
        });
        await db.$client`insert into public.web_input(label) values ('After merge')`;
        const rows = await invoke(b, "table.rows", {
          ...address,
          sort: { column: "id", direction: "asc" },
        });
        expect(rows.rows.map((r) => r.values.segment)).toEqual([
          "smb",
          "enterprise",
        ]);
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});

test("keeps Structure tab and edit actions across structure saves, resets on table or branch change, and enforces branch access checks", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      origin,
      author,
      reader,
      revokeReader,
      setRequireReview,
    }) => {
      await setRequireReview(false);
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
        const tablesBase = `${origin}/data/workspace/schemas/public/tables`;
        const dataTab = (page: Page) =>
          page.getByRole("tab", { name: "Data", exact: true });
        const structureTab = (page: Page) =>
          page.getByRole("tab", { name: "Structure", exact: true });

        // 1. Original branch (no ?branch=): consecutive structure saves keep the
        // Structure tab selected and edit actions accessible without re-clicking.
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(`${tablesBase}/web_input`);
        await expect(dataTab(A)).toHaveAttribute("aria-selected", "true");
        await structureTab(A).click();
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");

        const addColumn = async (name: string) => {
          await A.getByRole("button", {
            name: "Add column",
            exact: true,
          }).click();
          const addDialog = A.getByRole("dialog", {
            name: "Add column",
            exact: true,
          });
          await addDialog.getByLabel("Name", { exact: true }).fill(name);
          const addRecord = posted(A, "local.data.record");
          await addDialog
            .getByRole("button", { name: "Add", exact: true })
            .click();
          expect((await addRecord).ok()).toBe(true);
          await expect(addDialog).toHaveCount(0);
        };
        await addColumn("segment");
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");
        await expect(
          A.locator('[data-slot="table-structure"]').getByText("segment", {
            exact: true,
          }),
        ).toBeVisible();

        // Immediately add another column without re-clicking Structure.
        await addColumn("optional_note");
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");
        await expect(
          A.locator('[data-slot="table-structure"]').getByText(
            "optional_note",
            {
              exact: true,
            },
          ),
        ).toBeVisible();
        await expect(
          A.getByRole("button", { name: "note actions", exact: true }),
        ).toBeVisible();

        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await expect(structureTab(A)).toHaveAttribute(
            "aria-selected",
            "true",
          );
          for (const dark of [false, true]) {
            await previewDarkTokens(A, dark);
            await A.screenshot({
              path: info.outputPath(
                `structure-kept-${width}-${dark ? "dark" : "light"}.png`,
              ),
            });
          }
          await previewDarkTokens(A, false);
        }
        await A.setViewportSize({ width: 1424, height: 860 });

        // 2. Switching branch via the sidebar branch selector on the same table
        // resets to the default Data tab, and saving on the selected Issue branch
        // keeps Structure selected.
        const menu = A.locator('[data-slot="structured-data-menu"]');
        if (!(await menu.isVisible()))
          await A.getByRole("button", {
            name: "Structured Data",
            exact: true,
          }).click();
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        await picker.getByRole("button", { name: /Original|FLOW-/ }).click();
        await A.getByRole("option", { name: /FLOW-001/ }).click();
        await expect(picker.getByRole("button")).toContainText("FLOW-001");
        await expect(dataTab(A)).toHaveAttribute("aria-selected", "true");

        await structureTab(A).click();
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");
        const editDialog = A.getByRole("dialog", { name: "Edit column note" });
        await A.getByRole("button", {
          name: "note actions",
          exact: true,
        }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        await expect(editDialog).toBeVisible();
        await editDialog.getByLabel(/^Default/).fill("'branch'");
        const branchRecord = posted(A, "local.data.record");
        await editDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await branchRecord).ok()).toBe(true);
        await expect(editDialog).toHaveCount(0);
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");
        await expect(
          A.locator('[data-slot="table-structure"]').getByText("'branch'", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          A.getByRole("button", { name: "note actions", exact: true }),
        ).toBeVisible();

        // Switching back to Original resets to Data.
        await picker.getByRole("button", { name: /FLOW-001/ }).click();
        await A.getByRole("option", { name: /^Original\b/ }).click();
        await expect(picker.getByRole("button")).toContainText("Original");
        await expect(dataTab(A)).toHaveAttribute("aria-selected", "true");

        // 3. Navigating to another table resets to the default Data tab.
        await structureTab(A).click();
        await expect(structureTab(A)).toHaveAttribute("aria-selected", "true");
        await menu.getByRole("button", { name: "people", exact: true }).click();
        await expect(A).toHaveURL(/\/tables\/people$/);
        await expect(dataTab(A)).toHaveAttribute("aria-selected", "true");

        // 4. Branch access checks still hide the table and Structure actions when
        // access to the requested Issue branch is revoked.
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(`${tablesBase}/web_input?branch=FLOW-001`);
        await structureTab(B).click();
        await expect(structureTab(B)).toHaveAttribute("aria-selected", "true");
        await expect(
          B.getByRole("button", { name: "note actions", exact: true }),
        ).toBeVisible();
        await revokeReader();
        await B.evaluate(() =>
          window.dispatchEvent(new Event("work-system:history-access-changed")),
        );
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(
          B.getByRole("button", { name: "note actions", exact: true }),
        ).toBeHidden();
        await expect(
          B.getByRole("button", { name: "Add column", exact: true }),
        ).toBeHidden();
        await B.screenshot({
          path: info.outputPath("branch-access-revoked.png"),
        });
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
