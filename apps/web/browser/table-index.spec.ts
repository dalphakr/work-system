import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (r) => r.url().endsWith("/" + command) && r.request().method() === "POST",
  );
}
test("review ordered index creation and removal on the original table", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, branch, rdb, origin, author, reader, invoke }) => {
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
        const path = origin + "/data/workspace/schemas/public/tables/web_input";
        const index = "web_input_order";
        const columns = ["note", "label"];
        async function structure(page: Page, issue = false) {
          await page.goto(path + (issue ? "?branch=FLOW-001" : ""));
          await page
            .getByRole("tab", { name: "Structure", exact: true })
            .click();
          return page
            .getByRole("heading", { name: "Indexes", exact: true })
            .locator("xpath=ancestor::section[1]");
        }
        async function original() {
          const { indexes } = await invoke(b, "table.describe", {
            rdb,
            schema: "public",
            table: "web_input",
          });
          return indexes.find((i) => i.name === index);
        }
        async function review(creating: boolean) {
          const snapshot = await author.list();
          expect(snapshot.changes).toHaveLength(1);
          const [change] = snapshot.changes;
          expect((creating ? change.after : change.before).index).toMatchObject(
            { name: index, columns },
          );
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
          await reply.fill(
            creating ? "Add ordered index" : "Remove ordered index",
          );
          await A.getByRole("tab", {
            name: "Ready for review",
            exact: true,
          }).click();
          const upload = posted(A, "local.data.upload");
          await A.getByRole("button", { name: "Send", exact: true }).click();
          const { requestId: pullId } = dataUploadReceipt.parse(
            await (await upload).json(),
          );
          await B.goto(origin + "/#/pull-request/" + pullId);
          const target = B.locator('[data-slot="data-changes"]').getByRole("button", {
            name: "web_input",
            exact: true,
          });
          await expect(target).toBeVisible();
          const loading = posted(B, "dataDiff.get");
          await target.click();
          const diff = await loading;
          expect(diff.request().postDataJSON().includeTableIndexes).toBe(true);
          await expect(
            B.locator('[data-slot="data-structure-diff"]').getByText(
              "note, label",
              { exact: true },
            ),
          ).toBeVisible();
          if (creating) expect(await original()).toBeUndefined();
          else expect(await original()).toMatchObject({ columns });
          const approval = posted(B, "thread.create");
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          expect((await approval).ok()).toBe(true);
          const merge = posted(B, "pullRequest.merge");
          await B.getByRole("button", {
            name: "Merge pull request",
            exact: true,
          }).click();
          expect((await merge).ok()).toBe(true);
          return pullId;
        }
        const section = await structure(A, true);
        await section.getByRole("button", { name: "Create index" }).click();
        const dialog = A.getByRole("dialog", {
          name: "Create index",
          exact: true,
        });
        await dialog.getByLabel("Index name", { exact: true }).fill(index);
        for (const c of columns)
          await dialog.getByRole("checkbox", { name: c, exact: true }).check();
        await expect(
          dialog.getByText("Index order: note, label"),
        ).toBeVisible();
        const record = posted(A, "local.data.record");
        await dialog
          .getByRole("button", { name: "Create index", exact: true })
          .click();
        expect((await record).ok()).toBe(true);
        await author.restart();
        const created = await review(true);
        const shown = await structure(B);
        const row = shown
          .getByRole("row")
          .filter({ has: B.getByText(index, { exact: true }) });
        await expect(
          row.getByText("note, label", { exact: true }),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await row.scrollIntoViewIfNeeded();
          await B.screenshot({ path: info.outputPath(`index-${width}.png`) });
        }
        await B.setViewportSize({ width: 1424, height: 860 });
        await invoke(a, "projects.issue.update", {
          threadId: branch,
          status: "todo",
        });
        const actions = (await structure(A, true)).getByRole("button", {
          name: index + " actions",
        });
        await actions.click();
        await A.getByRole("menuitem", { name: "Delete index…" }).click();
        const drop = A.getByRole("dialog", {
          name: "Delete index " + index + "?",
        });
        await drop.getByRole("button", { name: "Cancel" }).click();
        expect((await author.list()).changes).toEqual([]);
        await actions.click();
        await A.getByRole("menuitem", { name: "Delete index…" }).click();
        const removed = posted(A, "local.data.record");
        await drop
          .getByRole("button", { name: "Delete index", exact: true })
          .click();
        expect((await removed).ok()).toBe(true);
        const deleted = await review(false);
        expect(deleted).not.toBe(created);
        expect(await original()).toBeUndefined();
        const after = await structure(B);
        await expect(
          after.getByText("web_input_pkey", { exact: true }),
        ).toBeVisible();
        await expect(after.getByText(index, { exact: true })).toHaveCount(0);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            created,
            deleted,
            index,
            columns,
            remaining: (
              await invoke(b, "table.describe", {
                rdb,
                schema: "public",
                table: "web_input",
              })
            ).indexes,
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
