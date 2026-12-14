import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { inspectSkippedChanges, skippedChanges } from "./history-skipped";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function openRevertMenu(page: Page) {
  await page
    .locator('[data-slot="data-history-item"]')
    .getByRole("button", { name: "More", exact: true })
    .click();
  return page.getByRole("menuitem", { name: "Revert", exact: true });
}

test("revert one History entry across tables, recording only reviewed nonconflicting changes", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, rdb, branch, origin, author, reader, invoke } = fixture;
      await fixture.setRequireReview(false);
      await author.updateLabel("Applied label");
      await fixture.prepareRowTracking("people");
      await author.insert("people", { name: "Added for History" });
      const connected = await browser.newContext();
      const disconnected = await browser.newContext();
      try {
        const A = await openSession(
          connected,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(disconnected, origin, b.state.headers);
        const table = `${origin}/data/workspace/schemas/public/tables/web_input`;
        await A.goto(table);
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        await A.getByRole("dialog")
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect
          .poll(async () => (await author.list()).changes.length)
          .toBe(0);
        await fixture.replaceOriginalLabel("Later original edit");
        const original = async () => {
          const [webInput, people] = await Promise.all([
            invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            }),
            invoke(b, "table.rows", { rdb, schema: "public", table: "people" }),
          ]);
          return {
            label: webInput.rows[0]?.values.label,
            people: people.rows.map(({ values }) => values.name),
          };
        };
        const before = await original();
        expect(before).toMatchObject({ label: "Later original edit" });
        expect(before.people).toContain("Added for History");
        const history = `${table}/history`;
        const requestNames: string[] = [];
        A.on("request", (request) => {
          if (request.method() === "POST")
            requestNames.push(
              new URL(request.url()).pathname.split("/").at(-1) ?? "",
            );
        });
        const tableHistory = A.getByRole("main").getByRole("button", {
          name: "History",
          exact: true,
        });
        await tableHistory.click();
        const revert = await openRevertMenu(A);
        await expect(revert).toBeEnabled();
        expect(
          requestNames.filter((name) => name === "dataHistory.get"),
        ).toHaveLength(0);
        await revert.click();
        const dialog = A.getByRole("dialog", {
          name: "Revert history changes",
        });
        await expect(
          dialog.getByText("public.web_input, public.people", { exact: true }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("region", { name: "Reverse changes" }),
        ).toContainText("Added for History");
        await inspectSkippedChanges(dialog, "Applied label");
        await expect(
          skippedChanges(dialog)
            .locator("summary")
            .filter({ hasText: "1 will be skipped." }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("button", { name: "Add to local changes" }),
        ).toBeEnabled();
        await expect(dialog.getByText("Branch: Original")).toBeVisible();
        expect((await author.list()).changes).toEqual([]);
        expect(await original()).toEqual(before);
        await A.setViewportSize({ width: 480, height: 760 });
        await A.screenshot({ path: info.outputPath("revert-480.png") });
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        expect((await author.list()).changes).toEqual([]);
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(table);
        await A.getByRole("button", {
          name: "Choose issue",
          exact: true,
        }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ })
          .last()
          .click();
        await tableHistory.click();
        await (await openRevertMenu(A)).click();
        await expect(dialog.getByText("Branch: FLOW-001")).toBeVisible();
        await expect(
          skippedChanges(dialog)
            .locator("summary")
            .filter({ hasText: "1 will be skipped." }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("revert-1424.png") });
        await dialog
          .getByRole("button", { name: "Add to local changes" })
          .click();
        await expect(dialog).toHaveCount(0);
        await author.restart();
        const after = await author.list(branch);
        expect((await author.list()).changes).toEqual([]);
        expect(after.changes).toHaveLength(1);
        expect(after.changes[0]).toMatchObject({
          op: "delete",
          tableName: "people",
        });
        expect(await original()).toEqual(before);
        expect((await reader.list(branch)).changes).toEqual([]);
        expect(
          requestNames.filter((name) => name === "local.data.record"),
        ).toHaveLength(1);
        expect(
          requestNames.filter((name) => name === "data.apply"),
        ).toHaveLength(0);

        await B.goto(history);
        const offline = await openRevertMenu(B);
        await expect(offline).toBeDisabled();
        await B.locator('[data-slot="tooltip-trigger"]')
          .filter({ has: offline })
          .hover();
        await expect(B.getByRole("tooltip")).toHaveText(
          "Editing is unavailable. Restart Work System to edit.",
        );
        await B.screenshot({ path: info.outputPath("revert-no-runtime.png") });

        await fixture.seedHistoryWithUnkeptData();
        requestNames.length = 0;
        await A.setViewportSize({ width: 710, height: 760 });
        await A.goto(history);
        const unkept = await openRevertMenu(A);
        await expect(unkept).toBeDisabled();
        await A.locator('[data-slot="tooltip-trigger"]')
          .filter({ has: unkept })
          .hover();
        await expect(A.getByRole("tooltip")).toHaveText(
          "This change can't be reverted because the deleted data wasn't kept.",
        );
        await A.screenshot({ path: info.outputPath("revert-unkept-710.png") });
        expect(
          requestNames.filter(
            (name) =>
              name === "dataHistory.get" || name === "dataHistory.revert",
          ),
        ).toEqual([]);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              originalBeforeAndAfter: before,
              recordedIssueBranch: branch,
              changesAfterDeviceRestart: after.changes.map((change) => ({
                id: change.id,
                version: change.version,
                op: change.op,
                table: "tableName" in change ? change.tableName : null,
              })),
              conflicts: [
                {
                  table: "public.web_input",
                  displayed: "Applied label",
                  original: before.label,
                },
              ],
              crossTableUnkeptData:
                "Seeded DV-20 change in public.people; Revert disabled on public.web_input without an entry lookup",
            },
            null,
            2,
          ),
        );
      } finally {
        await connected.close();
        await disconnected.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});

test("confirm rechecks the original and destination Issue, and replays a lost record reply", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, author, reader, rdb, branch, origin } = fixture;
      await fixture.setRequireReview(false);
      await author.updateLabel("Applied value");
      await fixture.prepareRowTracking("people");
      await author.insert("people", { name: "Retained person" });
      const ac = await browser.newContext(),
        bc = await browser.newContext();
      try {
        const A = await openSession(
          ac,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          bc,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const table =
          origin + "/data/workspace/schemas/public/tables/web_input";
        await A.goto(table);
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        await A.getByRole("dialog")
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect
          .poll(async () => (await author.list()).changes.length)
          .toBe(0);

        await B.addInitScript(
          ({ storageKey, branch }) => localStorage.setItem(storageKey, branch),
          { storageKey: JSON.stringify(["data-branch", rdb, b.id]), branch },
        );
        const dialogs = [];
        for (const page of [A, B]) {
          await page.goto(table + "/history");
          await (await openRevertMenu(page)).click();
          const dialog = page.getByRole("dialog", {
            name: "Revert history changes",
          });
          await expect(
            dialog.getByRole("region", { name: "Reverse changes" }),
          ).toContainText("Retained person");
          await expect(skippedChanges(dialog)).toHaveCount(0);
          dialogs.push(dialog);
        }
        const [da, db] = dialogs;
        await expect(db.getByText("Branch: FLOW-001")).toBeVisible();
        const attempts: string[] = [];
        await A.route("**/api/commands/local.data.record", async (route) => {
          attempts.push(route.request().postData() ?? "");
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          if (attempts.length === 1) await route.abort("connectionreset");
          else await route.fulfill({ response });
        });
        let readerWrites = 0;
        B.on("request", (req) => {
          if (req.url().endsWith("/local.data.record")) readerWrites++;
        });
        await fixture.replaceOriginalLabel("External value");
        const confirm = da.getByRole("button", {
          name: "Add to local changes",
        });
        await confirm.click();
        await inspectSkippedChanges(da, "Applied value");
        expect(attempts).toHaveLength(0);
        expect((await author.list()).changes).toHaveLength(0);
        await A.screenshot({
          path: info.outputPath("review-updated-preview.png"),
        });

        await fixture.revokeReader();
        await db.getByRole("button", { name: "Add to local changes" }).click();
        await expect(
          db.getByText("This history item is no longer available to revert."),
        ).toBeVisible();
        await expect(db.getByText("Retained person")).toHaveCount(0);
        expect(readerWrites).toBe(0);
        expect((await reader.list(branch)).changes).toHaveLength(0);

        await confirm.click();
        await expect(
          da.getByText(/^Couldn't save the reverse changes\./),
        ).toBeVisible();
        expect((await author.list()).changes).toHaveLength(1);
        await confirm.click();
        await expect(da).toHaveCount(0);
        expect(attempts.length).toBe(2);
        expect(attempts[1]).toBe(attempts[0]);
        const changes = (await author.list()).changes;
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ op: "delete", tableName: "people" });
        await writeFile(
          info.outputPath("recheck.json"),
          JSON.stringify({
            staleWrites: 0,
            readerWrites,
            identicalRetry: true,
            requestId: JSON.parse(attempts[0]).requestId,
            changes: changes.length,
          }),
        );
      } finally {
        await ac.close();
        await bc.close();
      }
    },
    { original: true, readerIsMember: true },
  );
});
