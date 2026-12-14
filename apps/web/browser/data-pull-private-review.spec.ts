import { expect, type Locator, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

// 03 RV / 08 DR: a private review of a data-only pull request stays with its
// author, follows the current data version and counts once it is submitted.
test("keep a data-only pull request review private, update it to the new data version and submit it", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, author, reader, origin, invoke, setRequireReview }) => {
      await setRequireReview(true);
      await author.insert("web_input", { label: "First row", note: null });
      const { requestId: id } = await author.uploadNewPull(
        "Private data review",
      );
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
        const post = '[data-slot="pr-post"]';
        const draftRow = (scope: Page | Locator) =>
          scope.locator('[data-slot="thread-row"]').filter({
            has: B.getByRole("button", { name: "Edit review" }),
          });
        await B.goto(addr);
        await expect(B.locator(post)).toContainText("Private data review");
        const input = B.getByRole("textbox", { name: "Review", exact: true });
        await input.click();
        await B.getByRole("tab", { name: "Approve", exact: true }).click();
        await B.getByRole("checkbox", { name: "Private", exact: true }).check();
        await input.fill("First row checked.");
        const saving = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.savePrivate"),
        );
        await B.getByRole("button", {
          name: "Submit review",
          exact: true,
        }).click();
        const saved = await saving;
        expect(saved.ok(), await saved.text()).toBe(true);
        expect(saved.request().postDataJSON()).toMatchObject({
          pullId: id,
          verdict: "approve",
          expectedDataVersion: 1,
          comments: [],
        });
        const reviewId = (await saved.json()).id;
        await expect(draftRow(B)).toContainText("First row checked.");
        await expect(draftRow(B)).toContainText("Approve · Data version 1");
        await captureSchemaWidths(B, shot, "private-draft");
        const reviews = () =>
          invoke(a, "pullRequest.getDataChanges", {
            pullRequestId: id,
            includeReviewState: true,
          });
        expect((await reviews()).reviewState.mergeAllowed).toBe(false);

        await A.goto(addr);
        await expect(A.locator(post)).toContainText("Private data review");
        await expect(A.getByText("First row checked.")).toHaveCount(0);
        expect(
          (await invoke(a, "projects.review.listPrivate", { pullId: id }))
            .reviews,
        ).toEqual([]);

        await author.insert("web_input", { label: "Second row", note: null });
        expect((await author.uploadVersion(id, 1)).dataVersion).toBe(2);
        await B.reload();
        await expect(draftRow(B)).toContainText("Approve · Data version 1");
        await draftRow(B).getByRole("button", { name: "Edit review" }).click();
        const editor = B.getByRole("dialog");
        await editor
          .getByRole("textbox", { name: "Review summary" })
          .fill("Both rows checked.");
        const editing = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.savePrivate"),
        );
        await editor.getByRole("button", { name: "Save changes" }).click();
        const edited = await editing;
        expect(edited.ok(), await edited.text()).toBe(true);
        expect(edited.request().postDataJSON()).toMatchObject({
          id: reviewId,
          expectedDataVersion: 2,
          expectedVersion: 1,
        });
        await expect(draftRow(B)).toContainText("Approve · Data version 2");
        await expect(draftRow(B)).toContainText("Both rows checked.");

        // The draft keeps its actions in a floating tab and in a Drawer.
        const tab = B.locator(".ws-top .ws-tab")
          .filter({ hasText: /Private data review|Pull request/i })
          .last()
          .getByRole("button")
          .first();
        await tab.click({ button: "right" });
        await B.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = B.locator('[data-slot="floating-tab-dialog"]:visible');
        await expect(draftRow(floating)).toContainText("Both rows checked.");
        await captureSchemaWidths(B, shot, "private-floating");
        const toolTab = B.getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first();
        await toolTab.click();
        await expect(floating).toBeHidden();
        const src = await toolTab.boundingBox(),
          pane = await B.locator(".ws-pane:visible").first().boundingBox();
        if (!src || !pane) throw Error("Missing floating tab or main pane");
        await B.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
        await B.mouse.down();
        await B.mouse.move(
          pane.x + pane.width * 0.995,
          pane.y + pane.height / 2,
          {
            steps: 18,
          },
        );
        await B.mouse.up();
        const drawer = B.locator('[data-slot="drawer-tab"]:visible');
        await expect(draftRow(drawer)).toContainText(
          "Approve · Data version 2",
        );
        await captureSchemaWidths(B, shot, "private-drawer");

        await draftRow(drawer)
          .getByRole("button", { name: "Submit review" })
          .click();
        const confirm = B.getByRole("dialog").filter({
          has: B.getByRole("button", { name: "Submit review", exact: true }),
        });
        await expect(confirm).toBeVisible();
        await B.screenshot({ path: shot("private-submit-dialog.png") });
        const submitting = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.publishPrivate"),
        );
        await confirm
          .getByRole("button", { name: "Submit review", exact: true })
          .click();
        const submitted = await submitting;
        expect(submitted.ok(), await submitted.text()).toBe(true);
        await expect(draftRow(drawer)).toHaveCount(0);
        await expect(
          drawer.getByText("Both rows checked.").first(),
        ).toBeVisible();
        const state = (await reviews()).reviewState;
        expect(state.mergeAllowed).toBe(true);
        expect(state.latestReviews).toMatchObject([
          { threadId: reviewId, verdict: "approve", dataVersion: 2 },
        ]);
        await A.reload();
        await expect(A.getByText("Both rows checked.").first()).toBeVisible();
        await captureSchemaWidths(A, shot, "private-submitted");
      } finally {
        await reviewer.close();
        await writer.close();
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
