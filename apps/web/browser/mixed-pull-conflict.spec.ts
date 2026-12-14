import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("resolve a mixed pull conflict, review the new data version, then merge", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      author,
      reader,
      origin,
      branch,
      rdb,
      selectedPath,
      excludedPath,
      replaceOriginalLabel,
      invoke,
      originalFile,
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
        await author.updateLabel("Proposed label");
        await A.goto(`${origin}/#/thread/${branch}`);
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        for (const path of [excludedPath, "people"])
          await A.getByRole("checkbox", {
            name: `Include ${path}`,
            exact: true,
          }).uncheck();
        await reply.fill("Review release notes and a tracked row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const creation = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.upload") &&
            r.request().method() === "POST",
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const created = await creation;
        expect(created.ok()).toBe(true);
        const { pullId, headSha } = await created.json();
        const address = `${origin}/#/pull-request/${pullId}`;
        const merge = B.getByRole("button", {
          name: "Squash and merge",
          exact: true,
        });
        const current = async () =>
          (
            await invoke(a, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows.find((row) => row.values.id === "1").values.label;
        async function approve(version: number) {
          await B.getByRole("textbox", { name: "Review", exact: true }).click();
          await B.getByRole("tab", { name: "Approve", exact: true }).click();
          const pending = B.waitForResponse(
            (r) =>
              r.url().endsWith("/projects.review.submit") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", {
            name: "Submit review",
            exact: true,
          }).click();
          const response = await pending;
          expect(response.ok()).toBe(true);
          expect(response.request().postDataJSON()).toMatchObject({
            headSha,
            expectedDataVersion: version,
            verdict: "approve",
          });
        }
        const openTarget = async (page) => {
          await page
            .locator('[data-slot="data-changes"]')
            .getByRole("button", { name: "web_input", exact: true })
            .click();
          return page.locator('[data-slot="data-diff"]');
        };
        await B.goto(address);
        await expect(await openTarget(B)).toContainText("Proposed label");
        await approve(1);
        await expect(merge).toBeEnabled();
        await replaceOriginalLabel("New original label");
        const conflicts = await invoke(a, "pullRequest.getDataChanges", {
          pullRequestId: pullId,
          includeReviewState: true,
          includeConflicts: true,
        });
        expect(conflicts.databases.flatMap((db) => db.targets)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "web_input", conflictCount: 1 }),
          ]),
        );
        await A.goto(address);
        await A.reload();
        const diff = await openTarget(A);
        await diff
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        const values = diff.getByRole("table", { name: "Conflict values" });
        for (const value of [
          "New original label",
          "Existing",
          "Proposed label",
        ])
          await expect(
            values.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        await A.screenshot({ path: info.outputPath("mixed-conflict.png") });
        const resolving = A.waitForResponse(
          (r) =>
            r.url().endsWith("/pullRequest.resolveDataConflict") &&
            r.request().method() === "POST",
        );
        await diff
          .getByRole("button", { name: "Keep pull request", exact: true })
          .click();
        const resolved = await resolving;
        expect(resolved.ok()).toBe(true);
        expect(resolved.request().postDataJSON()).toMatchObject({
          pullRequestId: pullId,
          expectedDataVersion: 1,
          choice: "keep_pull_request",
        });
        const { dataVersion } = await resolved.json();
        expect(dataVersion).toBe(2);
        expect(await current()).toBe("New original label");
        expect(await originalFile(selectedPath)).toBe("Release notes.\n");
        await B.reload();
        await expect(merge).toBeDisabled();
        await expect(await openTarget(B)).toContainText("Proposed label");
        await expect(
          B.getByText("Data version 2", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("mixed-resolved-unapproved.png"),
        });
        await approve(2);
        const merging = B.waitForResponse(
          (r) =>
            r.url().endsWith("/projects.pull.merge") &&
            r.request().method() === "POST",
        );
        await merge.click();
        const merged = await merging;
        expect(merged.ok()).toBe(true);
        expect(merged.request().postDataJSON()).toMatchObject({
          headSha,
          expectedDataVersion: 2,
        });
        expect(await current()).toBe("Proposed label");
        expect(await originalFile(selectedPath)).toBe("Ready for review.\n");
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            pullId,
            headSha,
            approved: [1, 2],
            resolution: "keep_pull_request",
            resolvedVersion: dataVersion,
            originalAfterMerge: await current(),
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
  );
});
