import { expect, test } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { captureSchemaWidths } from "./schema-rename-screenshots";

for (const mixed of [false, true]) {
  test(`external row comment in a ${mixed ? "mixed" : "data-only"} pull request`, async ({
    browser,
  }, info) => {
    await withMixedFixture(
      async ({
        a,
        b,
        host,
        databaseDir,
        branch,
        projectId,
        author,
        reader,
        rdb: workspace,
        invoke,
        origin,
        selectedPath,
      }) => {
        const warehouse = await openExternalRdbFixture({
          host,
          dir: databaseDir,
        });
        const context = await browser.newContext();
        const writer = await browser.newContext();
        try {
          const { rdbId: rdb } = await invoke(a, "rdb.connect", {
            name: "warehouse",
            display_name: "Warehouse",
            connection: warehouse.writer,
            visibility: "private",
            included_schemas: ["sales"],
          });
          await invoke(a, "rdb.addMembers", { rdbId: rdb, memberIds: [b.id] });
          const scope = {
            rdb,
            branch,
            expectedWorkspaceId: workspace,
            expectedMemberId: a.id,
          };
          const local = author.runtime;
          const before = await author.list(branch, rdb);
          const row = {
            rdb,
            branch,
            schema: "sales",
            table: "orders",
            local_changes: [],
          };
          const { rows } = await invoke(a, "table.rows", row);
          const first = rows.find(
            (r: { values: { id: string } }) => String(r.values.id) === "1",
          );
          const { tables } = await invoke(a, "table.list", {
            rdb,
            schema: "sales",
          });
          const relationOid = tables.find(
            (t: { name: string }) => t.name === "orders",
          ).oid;
          const selected = { ...row, relationOid, row_key: first.rowKey };
          const { conflicts: _conflicts, ...observed } = await invoke(
            a,
            "row.beginEdit",
            selected,
          );
          expect(observed.originalRowId).toBeTruthy();
          const { changes } = await invoke(a, "row.update", {
            ...selected,
            ...observed,
            values: { label: "External review value" },
          });
          await local.command("local.data.record", {
            ...scope,
            requestId: postId(),
            baseHash: before.hash,
            changes,
          });
          const staged = await author.list(branch, rdb);
          expect(staged.changes[0].originalRowId).toBe(observed.originalRowId);
          const upload = {
            ...scope,
            baseHash: staged.hash,
            targetIds: [staged.changes[0].targetId],
            draft: false,
            body: "Review external orders",
          };
          let pullId: string;
          let gitHead: string | undefined;
          if (mixed) {
            const attemptId = postId();
            const binding = {
              threadId: attemptId,
              projectId,
              expectedMemberId: a.id,
            };
            await local.command("local.preparePullCommit", {
              ...binding,
              branch: "flow-001",
              paths: [selectedPath],
              message: "Update release notes",
            });
            const { sha: headSha } = await local.command(
              "local.pushPullCommit",
              binding,
            );
            gitHead = headSha;
            ({ pullId } = await local.command("local.data.upload", {
              ...upload,
              destination: "create_mixed_pull_request",
              projectId,
              attemptId,
              headSha,
              sendToChannel: false,
            }));
          } else {
            ({ requestId: pullId } = await local.command("local.data.upload", {
              ...upload,
              destination: "create_pull_request",
            }));
          }
          const page = await openSession(
            context,
            origin,
            b.state.headers,
            reader.discovery,
          );
          await page.goto(origin + "/#/pull-request/" + pullId);
          const target = page
            .locator('[data-slot="data-changes"]')
            .getByRole("button", { name: "orders", exact: true });
          await target.click();
          const diff = page.locator('[data-slot="data-diff"]');
          await diff
            .getByRole("row")
            .filter({ hasText: "External review value" })
            .getByRole("button", { name: "Comment on label", exact: true })
            .click();
          await page
            .getByRole("textbox", { name: "Cell review comment on label" })
            .fill("Check the external label");
          await page
            .getByRole("button", { name: "Add to review", exact: true })
            .click();
          await expect(
            diff.getByText("Pending", { exact: true }),
          ).toBeVisible();
          await page
            .getByRole("textbox", { name: "Review", exact: true })
            .click();
          const response = page.waitForResponse(
            (r) =>
              r
                .url()
                .endsWith(
                  mixed ? "/projects.review.submit" : "/thread.create",
                ) && r.request().method() === "POST",
          );
          await page
            .getByRole("button", {
              name: "Send",
              exact: true,
            })
            .click();
          const posted = await response;
          expect(posted.ok(), await posted.text()).toBe(true);
          await page.reload();
          await target.click();
          await expect(
            diff.getByText("Check the external label", { exact: true }),
          ).toBeVisible();
          await captureSchemaWidths(
            page,
            (name) => info.outputPath(name),
            "external-review",
          );
          const authorPage = await openSession(
            writer,
            origin,
            a.state.headers,
            author.discovery,
          );
          const authorDiff = authorPage.locator('[data-slot="data-diff"]');
          async function openAuthorDiff() {
            await authorPage.goto(origin + "/#/pull-request/" + pullId);
            await authorPage
              .locator('[data-slot="data-changes"]')
              .getByRole("button", { name: "orders", exact: true })
              .click();
            await expect(
              authorDiff
                .getByRole("row")
                .filter({ hasText: "External review value" })
                .first(),
            ).toBeVisible();
            await expect(
              authorDiff.getByText("Check the external label", { exact: true }),
            ).toBeVisible();
          }
          await openAuthorDiff();
          const notes = mixed
            ? await invoke(b, "projects.pull.timeline", {
                pullId,
                includeDataComments: true,
              })
            : await invoke(b, "pullRequest.getDataReviewComments", {
                pullRequestId: pullId,
              });
          const note = notes.dataComments.find(
            (c: { body: string }) => c.body === "Check the external label",
          );
          expect(note.data_anchor).toMatchObject({
            rdb,
            schema: "sales",
            table: "orders",
            column: "label",
          });
          const privateId = postId();
          await invoke(b, "projects.review.savePrivate", {
            id: privateId,
            pullId,
            expectedVersion: 0,
            expectedDataVersion: 1,
            ...(gitHead && { headSha: gitHead }),
            body: "Private review",
            verdict: "comment",
            comments: [],
            dataComments: [
              {
                id: postId(),
                body: "Private external note",
                data_anchor: {
                  changeId: note.data_anchor.changeId,
                  column: "label",
                },
              },
            ],
          });
          const privateReviews = () =>
            invoke(b, "projects.review.listPrivate", { pullId });
          expect((await privateReviews()).reviews).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                id: privateId,
                dataComments: [
                  expect.objectContaining({ body: "Private external note" }),
                ],
              }),
            ]),
          );
          await invoke(b, "rdb.leave", { rdbId: rdb });
          expect(
            (await privateReviews()).reviews.find(
              (r: { id: string }) => r.id === privateId,
            )?.dataComments ?? [],
          ).toEqual([]);
          await expect(
            invoke(b, "thread.get", { threadId: note.threadId }),
          ).rejects.toMatchObject({ status: 404 });
          const hidden = mixed
            ? await invoke(b, "projects.pull.timeline", {
                pullId,
                includeDataComments: true,
              })
            : await invoke(b, "pullRequest.getDataReviewComments", {
                pullRequestId: pullId,
              });
          expect(hidden.dataComments ?? []).toHaveLength(0);
          expect(hidden.hiddenDataComments).toEqual([
            { reviewId: expect.any(String), count: 1 },
          ]);
          await page.reload();
          await expect(
            page.locator('[data-slot="hidden-data-comments"]'),
          ).toBeVisible();
          await expect(
            page.getByText("Check the external label", { exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "orders", exact: true }),
          ).toHaveCount(0);
          await page.screenshot({
            path: info.outputPath("external-revoked.png"),
          });
          await authorPage.reload();
          await openAuthorDiff();
          await authorPage.screenshot({
            path: info.outputPath("external-author.png"),
          });
          if (!mixed) {
            const tab = authorPage
              .locator(".ws-top .ws-tab")
              .last()
              .getByRole("button")
              .first();
            await tab.click({ button: "right" });
            await authorPage
              .getByRole("menuitem", { name: "Move to floating tab" })
              .click();
            const floating = authorPage.locator(
              '[data-slot="floating-tab-dialog"]:visible',
            );
            await expect(
              floating.getByText("Check the external label").first(),
            ).toBeVisible();
            await authorPage.screenshot({
              path: info.outputPath("external-floating.png"),
            });
            const toolTab = authorPage
              .getByRole("toolbar", { name: "Floating tabs" })
              .locator(".ws-tab")
              .last()
              .getByRole("button")
              .first();
            await toolTab.click();
            await expect(floating).toBeHidden();
            const source = await toolTab.boundingBox();
            const pane = await authorPage
              .locator(".ws-pane:visible")
              .first()
              .boundingBox();
            if (!source || !pane)
              throw Error("Missing floating tab or main pane");
            await authorPage.mouse.move(
              source.x + source.width / 2,
              source.y + source.height / 2,
            );
            await authorPage.mouse.down();
            await authorPage.mouse.move(
              pane.x + pane.width * 0.995,
              pane.y + pane.height / 2,
              { steps: 18 },
            );
            await authorPage.mouse.up();
            const drawer = authorPage.locator(
              '[data-slot="drawer-tab"]:visible',
            );
            await expect(
              drawer.getByText("Check the external label").first(),
            ).toBeVisible();
            await authorPage.screenshot({
              path: info.outputPath("external-drawer.png"),
            });
          }
        } finally {
          await writer.close();
          await context.close();
          await warehouse.close();
        }
      },
      { seedDeviceRows: false },
    );
  });
}
