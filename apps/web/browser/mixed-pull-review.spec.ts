import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { reviewDetails } from "@work-system/protocol/projects";
import { z } from "zod";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("select one working file and one device target on the same Issue", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      rdb,
      origin,
      branch,
      author,
      reader,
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
        await A.goto(origin + "/data/workspace/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", {
            name: "Include " + selectedPath,
            exact: true,
          }),
        ).toBeChecked();
        await A.getByRole("checkbox", {
          name: "Include " + excludedPath,
          exact: true,
        }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include web_input", exact: true }),
        ).toBeChecked();
        await A.getByRole("checkbox", {
          name: "Include people",
          exact: true,
        }).click();
        await reply.fill("Review selected release notes and device row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const send = A.getByRole("button", { name: "Send", exact: true });
        await expect(send).toBeEnabled();
        const gitSteps: { command: string; id: string }[] = [];
        const uploads: unknown[] = [];
        A.on("request", (req) => {
          if (req.method() !== "POST") return;
          const command = new URL(req.url()).pathname.split("/").pop() ?? "";
          if (
            command === "local.preparePullCommit" ||
            command === "local.pushPullCommit"
          )
            gitSteps.push({ command, id: req.postDataJSON().threadId });
          if (command === "local.data.upload") uploads.push(req.postDataJSON());
        });
        let savedReceipt: unknown;
        await A.route("**/local.data.upload", async (route) => {
          if (
            route.request().method() !== "POST" ||
            savedReceipt !== undefined
          ) {
            await route.continue();
            return;
          }
          const result = await route.fetch();
          if (!result.ok()) {
            await route.fulfill({ response: result });
            return;
          }
          savedReceipt = await result.json();
          await route.abort("connectionreset");
        });
        await A.screenshot({ path: info.outputPath("mixed-selection.png") });
        await send.click();
        const retry = A.getByRole("button", {
          name: "Retry upload",
          exact: true,
        });
        await expect(retry).toBeEnabled();
        expect(savedReceipt).toBeDefined();
        await author.restart();
        await A.goto(origin + "/#/thread/" + branch);
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(retry).toBeEnabled();
        const received = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.upload") &&
            r.request().method() === "POST",
        );
        await retry.click();
        const upload = await received;
        expect(upload.ok()).toBe(true);
        const receipt = await upload.json();
        expect(receipt).toEqual(savedReceipt);
        const { pullId, headSha, dataUpload } = receipt;
        expect(z.uuidv7().safeParse(pullId).success).toBe(true);
        expect(uploads).toHaveLength(2);
        expect(uploads[1]).toEqual(uploads[0]);
        expect(gitSteps).toEqual([
          { command: "local.preparePullCommit", id: pullId },
          { command: "local.pushPullCommit", id: pullId },
        ]);
        expect(dataUpload.dataVersion).toBe(1);
        expect(dataUpload.accepted).toHaveLength(1);
        expect(uploads[0]).toMatchObject({
          destination: "create_mixed_pull_request",
          attemptId: pullId,
          headSha,
        });
        const before = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(before.rows.map((r) => r.values.label)).toEqual(["Existing"]);
        const issueRows = await invoke(b, "table.rows", {
          rdb,
          branch,
          local_changes: [],
          schema: "public",
          table: "web_input",
        });
        expect(issueRows.rows.map((row) => row.values.label)).toEqual([
          "Existing",
          "Selected device row",
        ]);
        expect(await originalFile(selectedPath)).toBe("Release notes.\n");
        expect((await author.list()).changes.map((c) => c.tableName)).toEqual([
          "people",
        ]);
        // Supply one generated file group while keeping the reader's real database snapshot.
        await B.route(
          `**/api/commands/${reviewDetails.summary.name}`,
          (route) =>
            route.fulfill({
              json: {
                headSha,
                state: "ready",
                sections: [
                  {
                    title: "Release notes",
                    description: "Describe the new input.",
                    changes: [{ path: selectedPath, startLine: 1, endLine: 1 }],
                  },
                ],
              },
            }),
        );
        await B.goto(origin + "/#/pull-request/" + pullId);
        await B.getByRole("tab", { name: /^Summary/ }).click();
        const groups = B.locator('[data-slot="summary-group"]');
        await expect(groups).toHaveCount(2);
        await expect(groups.first()).toContainText("01 / 02");
        await expect(groups.last()).toContainText("02 / 02");
        await expect(groups.last()).toContainText("web_input");
        const edges = await groups.evaluateAll((items) =>
          items.map((item) => {
            const { left, right } = item.getBoundingClientRect();
            return [left, right];
          }),
        );
        expect(edges[1]).toEqual(edges[0]);
        await B.locator('[data-slot="data-changes"]')
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        await expect(B.locator('[data-slot="data-diff"]')).toContainText(
          "Selected device row",
        );
        const file = B.locator('[data-slot="diff-file"]')
          .filter({ hasText: selectedPath })
          .first();
        await expect(file).toContainText(selectedPath);
        await expect(B.locator('[data-slot="diff-section"]')).not.toContainText(
          excludedPath,
        );
        await B.screenshot({ path: info.outputPath("mixed-both-diffs.png") });
        await B.getByRole("textbox", { name: "Review", exact: true }).click();
        await B.getByRole("tab", { name: "Approve", exact: true }).click();
        const approved = B.waitForResponse((r) =>
          r.url().endsWith("/projects.review.submit"),
        );
        await B.getByRole("button", {
          name: "Submit review",
          exact: true,
        }).click();
        const review = await approved;
        expect(review.ok()).toBe(true);
        expect(review.request().postDataJSON()).toMatchObject({
          pullId,
          headSha,
          expectedDataVersion: 1,
          verdict: "approve",
        });
        const merging = B.waitForResponse((r) =>
          r.url().endsWith("/projects.pull.merge"),
        );
        await B.getByRole("button", {
          name: "Squash and merge",
          exact: true,
        }).click();
        const merged = await merging;
        expect(merged.ok()).toBe(true);
        expect(merged.request().postDataJSON()).toMatchObject({
          pullId,
          headSha,
          expectedDataVersion: 1,
        });
        expect(await mergedFiles()).toEqual([selectedPath]);
        expect(await originalFile(selectedPath)).toBe("Ready for review.\n");
        expect(await originalFile(excludedPath)).toBe("Draft.\n");
        const after = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(after.rows.map((r) => r.values.label)).toEqual([
          "Existing",
          "Selected device row",
        ]);
        expect(
          providerActions.filter((a) => a.action === "merge"),
        ).toHaveLength(1);
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath("mixed-merged-" + width + ".png"),
          });
        }
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            branch,
            pullId,
            headSha,
            dataUpload,
            gitSteps,
            uploadCount: uploads.length,
            files: await mergedFiles(),
            rows: after.rows.map((r) => r.values.label),
            gitHub: "isolated HTTP fixture with real Git objects",
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
  );
});
