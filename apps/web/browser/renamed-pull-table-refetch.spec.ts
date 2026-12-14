import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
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

test("renamed open-PR table loads across existing tab, Renamed sidebar entry, direct new URL, restart, PR update, and access revocation", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      origin,
      author,
      reader,
      branch,
      invoke,
      beforeNextIssueRead,
      revokeReader,
    }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      const observedRows: Array<{
        actor: "author" | "member";
        table: unknown;
        branch: unknown;
        status: number;
      }> = [];
      const trackRows = (page: Page, actor: "author" | "member") => {
        page.on("response", (response) => {
          if (
            response.url().endsWith("/table.rows") &&
            response.request().method() === "POST"
          ) {
            const body = response.request().postDataJSON() as {
              table?: unknown;
              branch?: unknown;
            } | null;
            observedRows.push({
              actor,
              table: body?.table,
              branch: body?.branch,
              status: response.status(),
            });
          }
        });
      };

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
        trackRows(A, "author");
        trackRows(B, "member");

        const base = `${origin}/data/workspace/schemas/public/tables`;
        const oldUrl = `${base}/web_input?branch=FLOW-001`;
        const newUrl = `${base}/reviewed_input?branch=FLOW-001`;

        // 1. Author opens web_input?branch=FLOW-001 in Tab 1 and renames it to reviewed_input.
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(oldUrl);
        await expect(A.getByText("Existing", { exact: true })).toBeVisible();
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Rename table…" }).click();
        const renameDialog = A.getByRole("dialog", {
          name: "Rename table",
          exact: true,
        });
        await renameDialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("reviewed_input");
        const recordingRename = posted(A, "local.data.record");
        await renameDialog
          .getByRole("button", { name: "Rename", exact: true })
          .click();
        expect((await recordingRename).ok()).toBe(true);
        await expect(renameDialog).toHaveCount(0);
        const { changes } = await author.list();
        expect(changes).toHaveLength(1);
        const targetId = changes[0].targetId;

        const upload = async (table: string, first: boolean) => {
          await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
          await A.getByRole("button", {
            name: "Open issue",
            exact: true,
          }).click();
          const reply = A.getByRole("textbox", { name: "Reply..." });
          await reply.click();
          await A.getByRole("tab", { name: "PR", exact: true }).click();
          await expect(
            A.getByRole("checkbox", { name: `Include ${table}`, exact: true }),
          ).toBeChecked();
          if (first) {
            await reply.fill("Rename web_input to reviewed_input");
            await A.getByRole("tab", {
              name: "Ready for review",
              exact: true,
            }).click();
          }
          const uploading = posted(A, "local.data.upload");
          await A.getByRole("button", { name: "Send", exact: true }).click();
          const response = await uploading;
          expect(response.ok()).toBe(true);
          return dataUploadReceipt.parse(await response.json());
        };

        // 2. Upload PR v1 (device changes become empty) and restart author's local runtime.
        const v1 = await upload("web_input", true);
        expect(v1.dataVersion).toBe(1);
        expect((await author.list()).changes).toHaveLength(0);
        await author.restart();

        // Clear earlier pre-rename row requests so every post-upload request is checked strictly.
        const rowsBeforePostUpload = observedRows.length;

        // 3. Entry point 1: Author switches back to previously opened Tab 1 ("reviewed_input").
        const tab1 = A.locator("main")
          .getByRole("button", {
            name: "reviewed_input",
            exact: true,
          })
          .first();
        await expect(tab1).toBeVisible();
        await tab1.click();
        await expect(A).toHaveURL(/\/tables\/reviewed_input\?branch=FLOW-001$/);
        await expect(A.getByText("Existing", { exact: true })).toBeVisible();
        await expect(
          A.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("author-existing-tab1.png"),
        });

        // 4. Entry point 2: Author selects FLOW-001 in sidebar and clicks Renamed row.
        const openViaSidebar = async (
          page: Page,
          screenshotName: string,
          holdIssueRefresh = false,
        ) => {
          const menu = page.locator('[data-slot="structured-data-menu"]');
          if (!(await menu.isVisible())) {
            await page
              .getByRole("button", { name: "Structured Data", exact: true })
              .click();
          }
          const picker = page
            .locator('[data-slot="data-branch-selector"]')
            .first();
          await picker.getByRole("button", { name: /Original|FLOW-/ }).click();
          await page.getByRole("option", { name: /FLOW-001/ }).click();
          await expect(picker.getByRole("button")).toContainText("FLOW-001");
          const renamedRow = menu.getByRole("button", {
            name: /reviewed_input/,
          });
          await expect(renamedRow).toContainText("Renamed");
          const openRenamedTable = async () => {
            await renamedRow.click();
            await expect(page).toHaveURL(
              /\/tables\/reviewed_input\?branch=FLOW-001$/,
            );
          };
          if (holdIssueRefresh) {
            let refreshStarted = false;
            const release = Promise.withResolvers<void>();
            beforeNextIssueRead(async () => {
              refreshStarted = true;
              await release.promise;
            });
            try {
              await invoke(a, "projects.issue.update", {
                threadId: branch,
                priority: "high",
              });
              await expect.poll(() => refreshStarted).toBe(true);
              await openRenamedTable();
            } finally {
              release.resolve();
            }
          } else {
            await openRenamedTable();
          }
          await expect(
            page.getByText("Existing", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText("This page doesn't exist or you don't have access."),
          ).toHaveCount(0);
          await page.screenshot({ path: info.outputPath(screenshotName) });
        };

        await A.goto(`${origin}/data/workspace/schemas/public/tables/people`);
        await openViaSidebar(A, "author-sidebar-renamed.png", true);

        // 5. Entry point 3 (Author): direct navigation to new URL and reload restore.
        await A.goto(newUrl);
        await expect(A.getByText("Existing", { exact: true })).toBeVisible();
        await A.reload();
        await expect(A).toHaveURL(/\/tables\/reviewed_input\?branch=FLOW-001$/);
        await expect(A.getByText("Existing", { exact: true })).toBeVisible();

        // 6. Other member (B): sidebar Renamed row + direct new URL + reload restore + 3 widths / light & dark.
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(origin);
        await openViaSidebar(B, "member-sidebar-renamed.png");
        await B.goto(newUrl);
        await expect(B.getByText("Existing", { exact: true })).toBeVisible();
        await B.reload();
        await expect(B).toHaveURL(/\/tables\/reviewed_input\?branch=FLOW-001$/);
        await expect(B.getByText("Existing", { exact: true })).toBeVisible();

        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await expect(B.getByText("Existing", { exact: true })).toBeVisible();
          for (const dark of [false, true]) {
            await previewDarkTokens(B, dark);
            await B.screenshot({
              path: info.outputPath(
                `member-renamed-${width}-${dark ? "dark" : "light"}.png`,
              ),
            });
          }
          await previewDarkTokens(B, false);
        }
        await B.setViewportSize({ width: 1424, height: 860 });

        // 7. Live PR update (v1 -> v2): Author renames column label -> reviewed_label and uploads v2
        // while B stays on reviewed_input?branch=FLOW-001.
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", { name: "label actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const colDialog = A.getByRole("dialog", { name: "Edit column label" });
        await colDialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("reviewed_label");
        const recordingColumn = posted(A, "local.data.record");
        await colDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await recordingColumn).ok()).toBe(true);
        const v2 = await upload("reviewed_input", false);
        expect(v2.dataVersion).toBe(2);

        // B receives live PR update without 404 or Not found and shows the renamed column.
        await expect(
          B.getByText("reviewed_label", { exact: true }),
        ).toBeVisible({ timeout: 15000 });
        await expect(B.getByText("Existing", { exact: true })).toBeVisible();
        await expect(
          B.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await B.screenshot({
          path: info.outputPath("member-after-pr-v2-update.png"),
        });

        // Assert zero post-upload table.rows requests ever hit web_input or returned 404.
        const postUploadRows = observedRows.slice(rowsBeforePostUpload);
        expect(postUploadRows.length).toBeGreaterThan(0);
        expect(
          postUploadRows.filter(
            (entry) => entry.table === "web_input" || entry.status === 404,
          ),
        ).toEqual([]);

        // 8. Access revocation: revoking B's access truly blocks the renamed table and hides old rows.
        await revokeReader();
        await B.evaluate(() =>
          window.dispatchEvent(new Event("work-system:history-access-changed")),
        );
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(B.getByText("Existing", { exact: true })).toBeHidden();
        await B.screenshot({
          path: info.outputPath("member-access-revoked.png"),
        });

        // Direct navigation to the new URL after revocation also remains blocked.
        await B.goto(newUrl);
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await expect(B.getByText("Existing", { exact: true })).toBeHidden();

        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              pullId: v1.requestId,
              targetId,
              versions: [v1.dataVersion, v2.dataVersion],
              postUploadRows,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
