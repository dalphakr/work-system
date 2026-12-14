import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

// 08 DR-09: row and cell comments on the data Diff of a data-only pull request
// stay in the review composer and go with the public or private review.
test("send data comments with public and private reviews of a data-only pull request", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, author, reader, origin, invoke }) => {
      await author.insert("web_input", {
        label: "First review value",
        note: null,
      });
      const { requestId: id } = await author.uploadNewPull("Data comments");
      const addr = origin + "/#/pull-request/" + id;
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
        const shot = (file: string) => info.outputPath(file);
        const dataDiff = B.locator('[data-slot="data-diff"]');
        const openDiff = async (page: Page) => {
          await page
            .locator('[data-slot="data-changes"]')
            .getByRole("button", { name: "web_input", exact: true })
            .click();
          await expect(
            page
              .locator('[data-slot="data-diff"]')
              .getByRole("row", { name: /First review value/ })
              .first(),
          ).toBeVisible();
        };
        const addNote = async (button: string, input: string, text: string) => {
          await dataDiff
            .getByRole("row")
            .filter({ hasText: "First review value" })
            .getByRole("button", { name: button, exact: true })
            .click();
          await B.getByRole("textbox", { name: input, exact: true }).fill(text);
          await B.getByRole("button", {
            name: "Add to review",
            exact: true,
          }).click();
        };
        // A comment-only review sends from the composer's Send button.
        const sendReview = () =>
          B.getByRole("button", { name: "Send", exact: true }).click();

        await B.goto(addr);
        await openDiff(B);
        await addNote("Comment on row", "Row review comment", "Check this row");
        await addNote(
          "Comment on label",
          "Cell review comment on label",
          "Check this label",
        );
        await expect(
          dataDiff.getByText("Pending", { exact: true }),
        ).toHaveCount(2);
        const pending = B.getByRole("region", { name: "Inline comments" });
        await expect(pending).toContainText("2 inline comments");
        await captureSchemaWidths(B, shot, "data-only-pending");

        // A comment-only review needs no body when it carries data comments.
        await B.getByRole("textbox", { name: "Review", exact: true }).click();
        const posting = B.waitForResponse((r) =>
          r.url().endsWith("/thread.create"),
        );
        await sendReview();
        const posted = await posting;
        expect(posted.ok(), await posted.text()).toBe(true);
        expect(posted.request().postDataJSON()).toMatchObject({
          parentThreadId: id,
          body: "Review comments",
          review: {
            verdict: "comment",
            data_version: 1,
            data_comments: [
              { body: "Check this row", data_anchor: {} },
              { body: "Check this label", data_anchor: { column: "label" } },
            ],
          },
        });
        await expect(B.getByText("Check this row").first()).toBeVisible();
        await expect(B.getByText("Check this label").first()).toBeVisible();
        await openDiff(B);
        await expect(
          dataDiff.getByText("Pending", { exact: true }),
        ).toHaveCount(0);
        await expect(dataDiff.getByText("Check this row")).toBeVisible();
        await expect(dataDiff.getByText("Check this label")).toBeVisible();
        await captureSchemaWidths(B, shot, "data-only-saved");

        // A private review keeps its data comment until it is submitted.
        await addNote(
          "Comment on row",
          "Row review comment",
          "Privately noted",
        );
        await B.getByRole("textbox", { name: "Review", exact: true }).click();
        await B.getByRole("checkbox", { name: "Private", exact: true }).check();
        const saving = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.savePrivate"),
        );
        await sendReview();
        const saved = await saving;
        expect(saved.ok(), await saved.text()).toBe(true);
        expect(saved.request().postDataJSON()).toMatchObject({
          pullId: id,
          verdict: "comment",
          expectedDataVersion: 1,
          dataComments: [{ body: "Privately noted" }],
        });
        const draftRow = B.locator('[data-slot="thread-row"]').filter({
          has: B.getByRole("button", { name: "Edit review" }),
        });
        await expect(draftRow).toContainText("Privately noted");
        await A.goto(addr);
        await expect(A.getByText("Check this row").first()).toBeVisible();
        await expect(A.getByText("Privately noted")).toHaveCount(0);

        await draftRow.getByRole("button", { name: "Submit review" }).click();
        const confirm = B.getByRole("dialog").filter({
          has: B.getByRole("button", { name: "Submit review", exact: true }),
        });
        const publishing = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.publishPrivate"),
        );
        await confirm
          .getByRole("button", { name: "Submit review", exact: true })
          .click();
        const published = await publishing;
        expect(published.ok(), await published.text()).toBe(true);
        await expect(draftRow).toHaveCount(0);
        const read = await invoke(a, "pullRequest.getDataReviewComments", {
          pullRequestId: id,
        });
        expect(
          read.dataComments.map((comment: { body: string }) => comment.body),
        ).toEqual(
          expect.arrayContaining([
            "Check this row",
            "Check this label",
            "Privately noted",
          ]),
        );
        await A.reload();
        await expect(A.getByText("Privately noted").first()).toBeVisible();
        await openDiff(A);
        await expect(
          A.locator('[data-slot="data-diff"]').getByText("Privately noted"),
        ).toBeVisible();
        await captureSchemaWidths(A, shot, "data-only-author");

        // The saved comments stay on the Diff in a floating tab and a Drawer.
        const tab = A.locator(".ws-top .ws-tab")
          .filter({ hasText: /Data comments|Pull request/i })
          .last()
          .getByRole("button")
          .first();
        await tab.click({ button: "right" });
        await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = A.locator('[data-slot="floating-tab-dialog"]:visible');
        await expect(
          floating.getByText("Privately noted").first(),
        ).toBeVisible();
        await A.screenshot({ path: shot("data-only-floating.png") });
        const toolTab = A.getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first();
        await toolTab.click();
        await expect(floating).toBeHidden();
        const src = await toolTab.boundingBox(),
          pane = await A.locator(".ws-pane:visible").first().boundingBox();
        if (!src || !pane) throw Error("Missing floating tab or main pane");
        await A.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
        await A.mouse.down();
        await A.mouse.move(
          pane.x + pane.width * 0.995,
          pane.y + pane.height / 2,
          {
            steps: 18,
          },
        );
        await A.mouse.up();
        const drawer = A.locator('[data-slot="drawer-tab"]:visible');
        await expect(drawer.getByText("Privately noted").first()).toBeVisible();
        await A.screenshot({ path: shot("data-only-drawer.png") });
      } finally {
        await reviewer.close();
        await writer.close();
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
