import { expect, test } from "@playwright/test";
import { trackOriginalTables } from "../../../packages/db/src/original-row-edits.ts";
import { openSession } from "./device-data-session";
import {
  captureSchemaWidths,
  captureTableIndexPlacements,
} from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("retain indexed column values from Edit column and review the re-uploaded data version", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({ a, b, rdb, origin, branch, author, reader, db, invoke }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`update public.web_input set note='Orchid'`;
        await tx`insert into public.web_input(label,note) values ('Second','Orange')`;
        await tx`alter table public.web_input add constraint label_note_unique unique(label,note)`;
        await tx`create unique index active_note on public.web_input(lower(note)) where note is not null`;
      });
      expect((await trackOriginalTables(db.$client)).skipped.failed).toBe(0);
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
        await A.goto(
          `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001`,
        );
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", { name: "note actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const dialog = A.getByRole("dialog", { name: "Edit column note" });
        const type = dialog.getByRole("combobox", {
          name: "Type",
          exact: true,
        });
        const setWidth = async (width: number) => {
          const value = `varchar(${width})`;
          await type.fill(value);
          await A.getByRole("option", { name: value, exact: true }).click();
        };
        const save = dialog.getByRole("button", { name: "Save", exact: true });
        await setWidth(2);
        await save.click();
        await expect(dialog).toContainText(
          'duplicate values for "active_note"',
        );
        expect((await author.list()).changes).toHaveLength(0);
        const shot = (file: string) => info.outputPath(file);
        await captureSchemaWidths(A, shot, "unique-collision");
        await setWidth(3);
        await save.click();
        await expect(dialog).toBeHidden();
        await author.restart();
        const [record] = (await author.list()).changes;
        expect(
          record.keptValues.rows.map(
            (row: { values: { note: string } }) => row.values.note,
          ),
        ).toEqual(["Orchid", "Orange"]);
        const { requestId: pull } = await author.uploadNewPull(
          "Narrow the indexed note",
        );
        const extra = await invoke(a, "comment.set", {
          rdb,
          branch,
          schema: "public",
          table: "web_input",
          local_changes: [],
          description: "Indexed notes",
        });
        await author.recordCalculated(extra.changes);
        expect((await author.uploadVersion(pull, 1)).dataVersion).toBe(2);
        await B.goto(`${origin}/#/pull-request/${pull}`);
        await B.getByRole("tab", { name: /Summary/ }).click();
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        await expect(
          B.locator('[data-slot="data-structure-diff"]'),
        ).toContainText("character varying(3)");
        await captureSchemaWidths(B, shot, "retained-index-diff");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        const applied = B.waitForResponse(
          (r) =>
            r.url().endsWith("/pullRequest.merge") &&
            r.request().method() === "POST",
        );
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await applied).ok()).toBe(true);
        expect(
          Array.from(
            await db.$client`select note from public.web_input order by id`,
            (r) => r.note,
          ),
        ).toEqual(["Orc", "Ora"]);
        expect(
          (await invoke(b, "dataHistory.list", { rdb })).items,
        ).toHaveLength(1);
        await B.goto(
          origin + "/data/workspace/schemas/public/tables/web_input",
        );
        await B.getByRole("tab", { name: "Structure", exact: true }).click();
        await captureTableIndexPlacements(
          B,
          "web_input",
          "active_note",
          shot,
          "retained-index",
        );
      } finally {
        await reviewer.close();
        await writer.close();
      }
    },
    { readerIsMember: true },
  );
});
