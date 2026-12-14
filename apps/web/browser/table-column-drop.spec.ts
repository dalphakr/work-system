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
test("DE-07 retains removed cell values and restores them through a separate approved PR", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, branch, rdb, origin, author, reader, invoke, db }) => {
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
        await db.$client`update public.web_input set note='Saved note'`;
        await db.$client`insert into public.web_input(label,note) values ('Second',null),('Replaced','Previous note')`;
        const path = origin + "/data/workspace/schemas/public/tables/web_input";
        const local = origin + "/data/workspace/local-changes/FLOW-001";
        const original = async () =>
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
              sort: { column: "id", direction: "asc" },
            })
          ).rows.map((row) => row.values);
        const before = await original();
        async function sendAndReview(
          title: string,
          check: () => Promise<void>,
        ) {
          await A.goto(local);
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
          await reply.fill(title);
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
          const fetch = posted(B, "dataDiff.get");
          await B.getByRole("button", {
            name: "web_input",
            exact: true,
          }).click();
          const diff = await fetch;
          expect(diff.ok()).toBe(true);
          expect(diff.request().postDataJSON().includeColumnDrops).toBe(true);
          await check();
          const approve = posted(B, "thread.create");
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          expect((await approve).ok()).toBe(true);
          const merge = posted(B, "pullRequest.merge");
          await B.getByRole("button", {
            name: "Merge pull request",
            exact: true,
          }).click();
          const res = await merge;
          expect(res.ok()).toBe(true);
          return { pullId, applyId: (await res.json()).applyId };
        }
        await A.goto(path + "?branch=FLOW-001");
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", { name: "note actions" }).click();
        await A.getByRole("menuitem", { name: "Delete column…" }).click();
        const confirm = A.getByRole("dialog", { name: "Delete column note?" });
        const record = posted(A, "local.data.record");
        await confirm
          .getByRole("button", { name: "Delete column", exact: true })
          .click();
        expect((await record).ok()).toBe(true);
        await author.restart();
        expect((await author.list()).changes[0].before.column.name).toBe(
          "note",
        );
        const deletion = await sendAndReview("Delete note", async () => {
          expect(await original()).toEqual(before);
          const kept = B.getByRole("region", { name: "Deleted values" });
          await expect(
            kept.getByText("Saved note", { exact: true }),
          ).toBeVisible();
          await expect(kept.getByText("NULL", { exact: true })).toBeVisible();
          for (const width of [1424, 710, 480]) {
            await B.setViewportSize({ width, height: 860 });
            await B.screenshot({
              path: info.outputPath("deleted-values-" + width + ".png"),
            });
          }
        });
        const deleted = await original();
        expect(deleted).toEqual(before.map(({ note, ...row }) => row));
        await db.$client`delete from public.web_input where id=3`;
        await db.$client`insert into public.web_input(id,label) values(3,'Replacement')`;
        const current = await original();
        await invoke(a, "projects.issue.update", {
          threadId: branch,
          status: "todo",
        });
        await A.goto(path);
        // 08 DE-13 prioritizes row-tracking setup (5-2) over Require review (6),
        // so switch to FLOW-001 through the DV-10 sidebar branch selector.
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        if (!(await picker.isVisible()))
          await A.getByRole("button", {
            name: "Structured Data",
            exact: true,
          })
            .first()
            .click();
        await picker.getByRole("button", { name: /Original|FLOW-/ }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ })
          .last()
          .click();
        await A.getByRole("main")
          .getByRole("button", { name: "History", exact: true })
          .click();
        await A.locator('[data-slot="data-history-item"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        const preview = posted(A, "dataHistory.revert");
        await A.getByRole("menuitem", { name: "Revert", exact: true }).click();
        expect(
          (await preview).request().postDataJSON().includeColumnDrops,
        ).toBe(true);
        const dialog = A.getByRole("dialog", {
          name: "Revert history changes",
        });
        await expect(dialog.getByText("Branch: FLOW-001")).toBeVisible();
        await expect(
          dialog.getByText("Restore column public.web_input.note (text)"),
        ).toBeVisible();
        await expect(
          dialog
            .getByRole("region", { name: "Deleted values" })
            .getByText("Previous note", { exact: true }),
        ).toBeVisible();
        await expect(
          dialog.getByText("1 row skipped because the original changed."),
        ).toBeVisible();
        await A.screenshot({
          path: info.outputPath("restore-skipped-row.png"),
        });
        const restoreRecord = posted(A, "local.data.record");
        await dialog
          .getByRole("button", { name: "Add to local changes" })
          .click();
        expect((await restoreRecord).ok()).toBe(true);
        expect((await author.list()).changes[0].before.historyId).toBe(
          deletion.applyId,
        );
        const restoration = await sendAndReview("Restore note", async () => {
          expect(await original()).toEqual(current);
          await expect(
            B.locator('[data-slot="data-structure-diff"]')
              .getByText("note", { exact: true })
              .first(),
          ).toBeVisible();
        });
        expect(restoration.pullId).not.toBe(deletion.pullId);
        expect(await original()).toEqual([
          before[0],
          before[1],
          { ...current[2], note: null },
        ]);
        const history = await invoke(b, "dataHistory.list", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(history.items.map((i) => i.id)).toEqual([
          restoration.applyId,
          deletion.applyId,
        ]);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            deletion,
            restoration,
            before,
            deleted,
            restored: await original(),
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
