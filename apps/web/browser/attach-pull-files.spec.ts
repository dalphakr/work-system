import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { z } from "zod";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

for (const withData of [false, true]) {
  test(`attach selected files ${withData ? "and new data" : "only"} to the existing data pull`, async ({
    browser,
  }, info) => {
    await withMixedFixture(
      async ({
        a,
        b,
        author,
        reader,
        rdb,
        branch,
        origin,
        selectedPath,
        excludedPath,
        invoke,
        originalFile,
        mergedFiles,
        providerActions,
      }) => {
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
          const issueURL = `${origin}/#/thread/${branch}`;
          const choice = (name: string) =>
            A.getByRole("checkbox", { name: `Include ${name}`, exact: true });
          const post = (command: string) =>
            A.waitForResponse(
              (r) =>
                r.url().endsWith(`/${command}`) &&
                r.request().method() === "POST",
            );
          const send = A.getByRole("button", { name: "Send", exact: true });
          const retry = A.getByRole("button", {
            name: "Retry upload",
            exact: true,
          });
          async function openComposer() {
            await A.goto(issueURL);
            await A.getByRole("textbox", { name: "Reply..." }).click();
            await A.getByRole("tab", { name: "PR", exact: true }).click();
          }
          await openComposer();
          await choice(selectedPath).uncheck();
          await choice(excludedPath).uncheck();
          await choice("web_input").uncheck();
          await A.getByRole("textbox", { name: "Reply..." }).fill(
            "Existing data proposal",
          );
          await A.getByRole("tab", {
            name: "Ready for review",
            exact: true,
          }).click();
          const creating = post("local.data.upload");
          await send.click();
          const created = await creating;
          expect(created.ok()).toBe(true);
          const { requestId: pullId, dataVersion } = await created.json();
          expect(dataVersion).toBe(1);
          const prURL = `${origin}/#/pull-request/${pullId}`;
          await B.goto(prURL);
          await B.getByRole("button", { name: "people", exact: true }).click();
          const previousReview = B.waitForResponse(
            (r) =>
              r.url().endsWith("/thread.create") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          expect((await previousReview).ok()).toBe(true);
          const readThread = () =>
            invoke(b, "thread.get", { threadId: pullId });
          const originalThread = (await readThread()).thread;
          const previousReviews = await invoke(
            b,
            "pullRequest.getDataChanges",
            { pullRequestId: pullId, includeReviewState: true },
          );
          expect(previousReviews.reviewState.latestReviews).toHaveLength(1);
          await openComposer();
          await expect(choice(selectedPath)).toBeChecked();
          await choice(excludedPath).uncheck();
          await expect(choice("web_input")).toBeChecked();
          if (!withData) await choice("web_input").uncheck();
          await A.getByRole("textbox", { name: "Commit message" }).fill(
            "Publish selected release notes",
          );

          const steps: { command: string; id: string }[] = [];
          const attachInputs: unknown[] = [];
          const attachCommand = withData
            ? "local.data.upload"
            : "projects.pull.attachFiles";
          A.on("request", (r) => {
            if (r.method() !== "POST") return;
            const command = new URL(r.url()).pathname.split("/").pop();
            if (
              command === "local.preparePullCommit" ||
              command === "local.pushPullCommit"
            )
              steps.push({ command, id: r.postDataJSON().threadId });
            if (command === attachCommand) attachInputs.push(r.postDataJSON());
          });
          const receipts = new Map<string, unknown>();
          for (const command of ["local.pushPullCommit", attachCommand]) {
            await A.route(`**/${command}`, async (route) => {
              if (
                route.request().method() !== "POST" ||
                receipts.has(command)
              ) {
                await route.continue();
                return;
              }
              const response = await route.fetch();
              if (!response.ok()) {
                await route.fulfill({ response });
                return;
              }
              receipts.set(command, await response.json());
              await route.abort("connectionreset");
            });
          }
          await A.screenshot({ path: info.outputPath("selected.png") });
          await send.click();
          await expect(retry).toBeEnabled();
          expect(receipts.has("local.pushPullCommit")).toBe(true);
          expect(attachInputs).toHaveLength(0);
          await author.restart();
          await A.goto(issueURL);
          await retry.click();
          await expect(retry).toBeEnabled();
          expect(receipts.has(attachCommand)).toBe(true);
          await author.restart();
          await A.goto(issueURL);
          const resending = post(attachCommand);
          await retry.click();
          const reply = await resending;
          expect(reply.ok()).toBe(true);
          const receipt = await reply.json();
          const expectedDataVersion = withData ? 2 : 1;
          expect(receipt).toEqual(receipts.get(attachCommand));
          expect(receipt).toMatchObject({
            pullId,
            dataVersion: expectedDataVersion,
          });
          expect(attachInputs).toHaveLength(2);
          expect(attachInputs[0]).toEqual(attachInputs[1]);
          const id = steps[0]?.id;
          expect(z.uuidv7().safeParse(id).success).toBe(true);
          expect(steps).toEqual(
            [
              "local.preparePullCommit",
              "local.pushPullCommit",
              "local.preparePullCommit",
              "local.pushPullCommit",
            ].map((command) => ({ command, id })),
          );
          expect(attachInputs[0]).toMatchObject(
            withData
              ? {
                  attemptId: id,
                  pullRequestId: pullId,
                  expectedDataVersion: 1,
                  headSha: receipt.headSha,
                }
              : {
                  requestId: id,
                  pullId,
                  expectedDataVersion: 1,
                  headSha: receipt.headSha,
                },
          );
          if (withData) {
            expect(receipt.dataUpload).toMatchObject({
              requestId: id,
              dataVersion: 2,
            });
            expect(receipt.dataUpload.accepted).toHaveLength(1);
          } else expect(receipt.dataUpload).toBeUndefined();
          expect((await author.list()).changes.map((c) => c.tableName)).toEqual(
            withData ? [] : ["web_input"],
          );
          expect((await readThread()).thread).toMatchObject({
            id: originalThread.id,
            body: originalThread.body,
            authorId: originalThread.authorId,
          });
          const reviews = await invoke(b, "pullRequest.getDataChanges", {
            pullRequestId: pullId,
            includeReviewState: true,
          });
          expect(
            reviews.reviewState.latestReviews.map((r) => r.threadId),
          ).toContain(previousReviews.reviewState.latestReviews[0].threadId);
          await B.reload();
          await B.locator('[data-slot="data-changes"]')
            .getByRole("button", { name: "people", exact: true })
            .click();
          await expect(
            B.locator('[data-slot="data-diff"]').first(),
          ).toBeVisible();
          await expect(
            B.locator('[data-slot="diff-file"]')
              .filter({ hasText: selectedPath })
              .first(),
          ).toBeVisible();
          await expect(
            B.locator('[data-slot="diff-section"]'),
          ).not.toContainText(excludedPath);
          await expect(
            B.getByRole("button", { name: "Squash and merge", exact: true }),
          ).toBeDisabled();
          const originalRows = () =>
            invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            });
          expect(
            (await originalRows()).rows.map((r) => r.values.label),
          ).toEqual(["Existing"]);
          expect(await originalFile(selectedPath)).toBe("Release notes.\n");
          await B.getByRole("textbox", { name: "Review", exact: true }).click();
          await B.getByRole("tab", { name: "Approve", exact: true }).click();
          const reviewing = B.waitForResponse(
            (r) =>
              r.url().endsWith("/projects.review.submit") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", {
            name: "Submit review",
            exact: true,
          }).click();
          const review = await reviewing;
          expect(review.ok()).toBe(true);
          expect(review.request().postDataJSON()).toMatchObject({
            pullId,
            headSha: receipt.headSha,
            expectedDataVersion,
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
          expect((await merging).ok()).toBe(true);
          expect(await mergedFiles()).toEqual([selectedPath]);
          expect(
            (await originalRows()).rows.map((r) => r.values.label),
          ).toEqual(
            withData ? ["Existing", "Selected device row"] : ["Existing"],
          );
          expect(
            providerActions.filter((a) => a.action === "merge"),
          ).toHaveLength(1);
          for (const width of [1424, 710, 480]) {
            await B.setViewportSize({ width, height: 860 });
            await B.screenshot({
              path: info.outputPath(`attached-${width}.png`),
            });
          }
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify({
              pullId,
              receipt,
              steps,
              attachInputs,
              oldReview: previousReviews.reviewState.latestReviews[0].threadId,
            }),
          );
        } finally {
          await Promise.all([writer.close(), reviewer.close()]);
        }
      },
    );
  });
}
