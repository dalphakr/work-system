import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { issueCommands } from "@work-system/protocol/projects";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const revocationOnly =
  process.env.WORK_SYSTEM_QA_REVIEW_REVOCATION_ONLY === "1";

const title = revocationOnly
  ? "hide an open review discussion after the reader loses RDB access"
  : "review row and cell on v1, revise the same row, approve v2 and hide revoked data";

test(title, async ({ browser }, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      db,
      author,
      reader,
      branch,
      rdb,
      origin,
      selectedPath,
      excludedPath,
      invoke,
      originalFile,
      setDatabasePrivate,
      addProjectMember,
      connectGitHub,
      channelId,
    }) => {
      const writer = await browser.newContext(),
        reviewer = await browser.newContext(),
        destinationReader = await browser.newContext();
      try {
        const d = await addProjectMember("Dora");
        await connectGitHub(d, "third");
        const c = await addProjectMember("Carol");
        await invoke(c, "rdb.join", { rdbId: rdb });
        const A = await openSession(
            writer,
            origin,
            a.state.headers,
            author.discovery,
          ),
          B = await openSession(
            reviewer,
            origin,
            b.state.headers,
            reader.discovery,
          ),
          D = await openSession(destinationReader, origin, d.state.headers);
        await author.updateLabel("First review value");
        async function composer() {
          await A.goto(origin + "/#/thread/" + branch);
          await A.getByRole("textbox", { name: "Reply..." }).click();
          await A.getByRole("tab", { name: "PR", exact: true }).click();
          await A.getByRole("checkbox", {
            name: "Include " + excludedPath,
            exact: true,
          }).uncheck();
          await A.getByRole("checkbox", {
            name: "Include people",
            exact: true,
          }).uncheck();
        }
        const upload = () =>
          A.waitForResponse(
            (r) =>
              r.url().endsWith("/local.data.upload") &&
              r.request().method() === "POST",
          );
        await composer();
        await A.getByRole("textbox", { name: "Reply..." }).fill(
          "Review both versions",
        );
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const creating = upload();
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const initial = await creating;
        expect(await initial.text()).toContain("dataUpload");
        const { pullId, headSha } = await initial.json(),
          address = origin + "/#/pull-request/" + pullId;
        await expect(A).toHaveURL(address);
        await B.goto(address);
        const target = B.locator('[data-slot="data-changes"]').getByRole(
          "button",
          { name: "web_input", exact: true },
        );
        await target.click();
        const row = B.getByRole("row").filter({
          hasText: "First review value",
        });
        const notes = [
          ["Comment on row", "Row review comment", "Check the recorded row"],
          [
            "Comment on label",
            "Cell review comment on label",
            "Change the displayed label",
          ],
        ] as const;
        for (const [button, input, text] of notes) {
          await row.getByRole("button", { name: button, exact: true }).click();
          await B.getByRole("textbox", { name: input, exact: true }).fill(text);
          await B.getByRole("button", {
            name: "Add to review",
            exact: true,
          }).click();
        }
        const dataDiff = B.locator('[data-slot="data-diff"]');
        await expect(
          dataDiff.getByText("Pending", { exact: true }),
        ).toHaveCount(2);
        await dataDiff
          .getByRole("button", { name: "Edit comment", exact: true })
          .first()
          .click();
        await dataDiff
          .getByRole("textbox", { name: "Row review comment", exact: true })
          .fill(notes[0][2] + " updated");
        await dataDiff
          .getByRole("button", { name: "Save comment", exact: true })
          .click();
        const savedRow = notes[0][2] + " updated";
        async function sendReview(
          type: "Request changes" | "Approve",
          body: string,
        ) {
          const edit = B.getByRole("textbox", {
            name: "Review",
            exact: true,
          });
          await edit.click();
          await B.getByRole("tab", { name: type, exact: true }).click();
          if (body) await edit.fill(body);
          const reviewing = B.waitForResponse(
            (r) =>
              r.url().endsWith("/projects.review.submit") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", {
            name: "Submit review",
            exact: true,
          }).click();
          const result = await reviewing;
          expect(await result.text()).toContain("threadId");
          return result.request().postDataJSON();
        }
        const first = await sendReview("Request changes", "Please revise");
        expect(first).toMatchObject({
          headSha,
          expectedDataVersion: 1,
          verdict: "request_changes",
          dataComments: [{ body: savedRow }, { body: notes[1][2] }],
        });
        await expect(B.getByText(savedRow, { exact: true })).toBeVisible();
        await target.click();
        await expect(
          dataDiff.getByText(savedRow, { exact: true }),
        ).toBeVisible();
        await expect(
          dataDiff.getByText("Pending", { exact: true }),
        ).toHaveCount(0);
        await setDatabasePrivate(true);
        const { dataComments } = await invoke(b, "projects.pull.timeline", {
          pullId,
          includeDataComments: true,
        });
        const discussionId = dataComments.find(
          (comment) => comment.body === savedRow,
        )?.threadId;
        expect(discussionId).toBeTruthy();
        const anchorLink = dataDiff.locator(
          `a[data-thread-link="${discussionId}"]`,
        );
        const link = await anchorLink.getAttribute("href");
        expect(link).toContain(discussionId);
        await anchorLink.click();
        const discussion = B.locator(
          `[data-conversation-thread="${discussionId}"]`,
        );
        await expect(
          discussion.locator('[data-slot="root-post"]'),
        ).toContainText(savedRow);
        const replyText = "Please check the protected data discussion";
        async function verifyOpenRevocation() {
          const direct = new URL(link ?? "", origin).href;
          const openReview = await reviewer.newPage();
          try {
            const readerDiscussion = openReview.locator(
              `[data-conversation-thread="${discussionId}"]`,
            );
            await openReview.goto(direct);
            await expect(
              readerDiscussion.getByText(savedRow, { exact: true }),
            ).toBeVisible();
            await expect(
              readerDiscussion.getByText(replyText, { exact: false }),
            ).toBeVisible();
            await invoke(b, "rdb.leave", { rdbId: rdb });
            await expect(
              readerDiscussion.getByText(savedRow, { exact: true }),
            ).toHaveCount(0);
            await expect(
              readerDiscussion.getByText(replyText, { exact: false }),
            ).toHaveCount(0);
            await expect(
              invoke(b, "thread.get", { threadId: discussionId }),
            ).rejects.toMatchObject({ status: 404 });
            await openReview.screenshot({
              path: info.outputPath("revoked-discussion.png"),
            });
          } finally {
            await openReview.close();
          }
          await A.goto(direct);
          const authorDiscussion = A.locator(
            `[data-conversation-thread="${discussionId}"]`,
          );
          await expect(
            authorDiscussion.getByText(savedRow, { exact: true }),
          ).toBeVisible();
          await expect(
            authorDiscussion.getByText(replyText, { exact: false }),
          ).toBeVisible();
          await A.screenshot({
            path: info.outputPath("retained-discussion.png"),
          });
        }
        if (revocationOnly) {
          const reply = await invoke(b, "thread.create", {
            parentThreadId: discussionId,
            body: replyText,
          });
          await verifyOpenRevocation();
          await writeFile(
            info.outputPath("revocation.json"),
            JSON.stringify({
              pullId,
              discussionId,
              replyId: reply.id,
              reader: { id: b.id, status: 404, openBodyHidden: true },
              author: { id: a.id, bodyAndReplyVisible: true },
            }),
          );
          return;
        }
        const composerPanel = discussion.locator('[data-slot="composer"]');
        const replyEditor = composerPanel.getByRole("textbox", {
          name: "Reply...",
          exact: true,
        });
        const replyPrefix = "On this row, ";
        const mentionHref = `member://${d.id}`;
        const mentionLabel = "@Dora";
        await replyEditor.click();
        await replyEditor.pressSequentially(replyPrefix + mentionLabel);
        await expect(replyEditor).toHaveText(replyPrefix + mentionLabel);
        // The mention list is a popup outside the discussion frame.
        await B.getByRole("listbox", { name: "Mention someone" })
          .getByRole("option", { name: /Dora/ })
          .click();
        await expect(
          replyEditor.locator(`a[href="${mentionHref}"]`),
        ).toHaveText(mentionLabel);
        const caret = await replyEditor.evaluate((editor) => {
          const doc = editor.ownerDocument;
          const selection = doc.getSelection();
          const anchor = selection?.anchorNode;
          if (!selection?.isCollapsed || !anchor || !editor.contains(anchor))
            return null;
          const range = doc.createRange();
          range.selectNodeContents(editor);
          range.setEnd(anchor, selection.anchorOffset);
          const element =
            anchor instanceof Element ? anchor : anchor.parentElement;
          return {
            before: range.toString().replaceAll("\u00a0", " "),
            insideLink: !!element?.closest("a"),
          };
        });
        expect(caret).toEqual({
          before: replyPrefix + mentionLabel + " ",
          insideLink: false,
        });
        await replyEditor.pressSequentially(replyText);
        const expectedReply = `${replyPrefix}[${mentionLabel}](${mentionHref}) ${replyText}`;
        const sending = B.waitForResponse(
          (r) =>
            r.url().endsWith("/thread.create") &&
            r.request().method() === "POST",
        );
        await composerPanel
          .getByRole("button", { name: "Send", exact: true })
          .click();
        const posted = await sending;
        expect(posted.status()).toBe(200);
        expect(posted.request().postDataJSON()).toMatchObject({
          parentThreadId: discussionId,
          body: expectedReply,
        });
        const reply = await posted.json();
        expect(reply).toMatchObject({
          body: expectedReply,
          dataReviewDiscussion: true,
        });
        const replyRow = discussion.locator('[data-slot="thread-row"]').filter({
          has: B.locator(`[data-thread-link="${reply.id}"]`),
        });
        await expect(replyRow).toContainText(replyText);
        await expect(
          replyRow.getByRole("link", { name: mentionLabel }),
        ).toHaveAttribute("href", mentionHref);
        await B.screenshot({
          path: info.outputPath("data-review-reply.png"),
        });
        const openD = D.waitForResponse(
          (r) =>
            r.url().endsWith("/thread.get") &&
            r.request().postDataJSON()?.threadId === discussionId,
        );
        await D.goto(new URL(link ?? "", origin).href);
        expect((await openD).status()).toBe(404);
        await expect(D.getByText(savedRow, { exact: true })).toHaveCount(0);
        await D.goto(address);
        await expect(
          D.getByText("Please revise", { exact: true }),
        ).toBeVisible();
        await expect(
          D.locator('[data-slot="hidden-data-comments"]'),
        ).toHaveText("2 comments on data you can't access");
        await D.screenshot({
          path: info.outputPath("data-review-destination-only.png"),
        });

        // 11.7 uses a public post inside the same private RDB. D only joined the project.
        await db.$client`create table public.customers(id int primary key)`;
        const source = await invoke(a, "thread.create", {
          data_channel: { rdb, schema: "public", table: "customers" },
          body: "Review the customer data",
        });
        const sourceAddress = origin + "/#/thread/" + source.id;
        await A.goto(sourceAddress);
        await A.getByRole("button", { name: "Thread actions", exact: true })
          .first()
          .click();
        await A.getByRole("menuitem", {
          name: /Create issue in project/,
        }).click();
        const sharing = A.getByRole("dialog", {
          name: "Create issue in project",
        });
        await sharing.getByRole("option", { name: /# general/i }).click();
        await expect(
          sharing.locator('[data-slot="share-target-notice"]'),
        ).toContainText("can't view the original");
        await A.screenshot({
          path: info.outputPath("customer-share-notice.png"),
        });
        const creatingIssue = A.waitForResponse(
          (r) =>
            r.url().endsWith("/thread.share") &&
            r.request().method() === "POST",
        );
        await sharing
          .getByRole("button", { name: "Create issue", exact: true })
          .click();
        const shared = await creatingIssue;
        expect(shared.status()).toBe(200);
        expect(shared.request().postDataJSON()).toMatchObject({
          threadId: source.id,
          channelId,
          body: "",
        });
        const sharedIssue = await shared.json();
        const issueAddress = origin + "/#/thread/" + sharedIssue.id;
        await D.goto(issueAddress);
        await expect(
          D.locator(
            '[data-slot="shared-thread-card"][data-status="no-access"]',
          ),
        ).toBeVisible();
        await expect(D.getByText(source.body, { exact: true })).toHaveCount(0);
        await D.screenshot({
          path: info.outputPath("customer-share-locked-card.png"),
        });
        const issue = await invoke(d, issueCommands.get.name, {
          threadId: sharedIssue.id,
        });
        expect(issue).toMatchObject({
          title: "Untitled issue",
          assigneeId: a.id,
        });
        await author.updateLabel("Second review value");
        await composer();
        const adding = upload();
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const updated = await adding;
        expect(await updated.json()).toMatchObject({ dataVersion: 2 });
        expect(updated.request().postDataJSON()).toMatchObject({
          pullRequestId: pullId,
          destination: "add_to_pull_request",
          expectedDataVersion: 1,
        });
        // Close the discussion split pane opened at anchorLink.click() so B
        // shows a single PR pane before reloading to inspect Outdated badges.
        if ((await B.locator("[data-frame]:visible").count()) > 1) {
          await B.getByRole("button", { name: /^Close / })
            .last()
            .click();
          await expect(B.locator("[data-frame]:visible")).toHaveCount(1);
        }
        await B.goto(address);
        await B.reload();
        await expect(B.getByText("Outdated", { exact: true })).toHaveCount(2);
        await expect(B.getByText(notes[1][2], { exact: true })).toBeVisible();
        await B.screenshot({ path: info.outputPath("outdated-review.png") });
        expect(await originalFile(selectedPath)).toBe("Release notes.\n");
        const rows = async (who) =>
          (
            await invoke(who, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows.map((row) => row.values.label);
        expect(await rows(b)).toEqual(["Existing"]);
        await target.click();
        await expect(B.locator('[data-slot="data-diff"]')).toContainText(
          "Second review value",
        );
        await expect(dataDiff.getByText(savedRow, { exact: true })).toHaveCount(
          0,
        );
        expect(await sendReview("Approve", "")).toMatchObject({
          headSha,
          expectedDataVersion: 2,
          verdict: "approve",
        });
        const merging = B.waitForResponse(
          (r) =>
            r.url().endsWith("/projects.pull.merge") &&
            r.request().method() === "POST",
        );
        await B.getByRole("button", {
          name: "Squash and merge",
          exact: true,
        }).click();
        const merge = await merging;
        expect(merge.ok()).toBe(true);
        expect(merge.request().postDataJSON()).toMatchObject({
          headSha,
          expectedDataVersion: 2,
        });
        expect(await rows(b)).toEqual([
          "Second review value",
          "Selected device row",
        ]);
        await expect(B.getByText(notes[1][2], { exact: true })).toBeVisible();
        await verifyOpenRevocation();
        await expect(
          B.locator('[data-slot="hidden-data-comments"]'),
        ).toHaveText("2 comments on data you can't access");
        await B.goto(address);
        await B.reload();
        await expect(
          B.locator('[data-slot="hidden-data-comments"]'),
        ).toHaveText("2 comments on data you can't access");
        for (const text of [
          savedRow,
          notes[1][2],
          "First review value",
          "Second review value",
        ])
          await expect(B.getByText(text, { exact: true })).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("hidden-review.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            pullId,
            headSha,
            versions: [1, 2],
            dataAnchors: first.dataComments.map((c) => c.data_anchor),
            discussion: {
              id: discussionId,
              replyId: reply.id,
              mentionMemberId: d.id,
              replyBody: reply.body,
              caret,
              deniedMemberId: d.id,
            },
            sharedCustomer: {
              sourceId: source.id,
              issueId: sharedIssue.id,
              title: issue.title,
            },
            hidden: 2,
            selectedPath,
            rows: await rows(a),
          }),
        );
      } finally {
        await setDatabasePrivate(false);
        await Promise.all([
          writer.close(),
          reviewer.close(),
          destinationReader.close(),
        ]);
      }
    },
    { liveEvents: true },
  );
});
