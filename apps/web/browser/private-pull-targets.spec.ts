import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { inspectPrivatePullLayouts } from "./private-pull-layouts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("DR-17 shows unpublished changes on the writing device and publishes the chosen file and table", async ({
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
      selectedPath,
      excludedPath,
      invoke,
      mergedFiles,
      originalFile,
      worktree,
    }) => {
      const writer = await browser.newContext(),
        other = await browser.newContext(),
        reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const elsewhere = await openSession(other, origin, a.state.headers);
        const B = await openSession(reviewer, origin, b.state.headers);
        await A.goto(origin + "/#/thread/" + branch);
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await A.getByRole("checkbox", {
          name: "Include " + excludedPath,
          exact: true,
        }).uncheck();
        await A.getByRole("checkbox", {
          name: "Include people",
          exact: true,
        }).uncheck();
        await A.getByRole("checkbox", { name: "Private", exact: true }).check();
        await reply.fill("Private file and data selection");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const saving = A.waitForResponse((r) =>
          r.url().endsWith("/local.data.createPrivatePull"),
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const saved = await saving;
        expect(saved.ok()).toBe(true);
        expect(saved.request().postDataJSON()).not.toHaveProperty(
          "data_changes",
        );
        expect(saved.request().postDataJSON().data_targets).toHaveLength(1);
        const { threadId: pullId } = await saved.json();
        const publicationText =
          "File edited after saving the private selection.\n";
        await writeFile(join(worktree, selectedPath), publicationText);
        await author.restart();
        await A.goto(origin + "/#/thread/" + pullId);
        await elsewhere.goto(origin + "/#/thread/" + pullId);
        await expect(
          elsewhere.getByText(
            /Open this on the device with your local changes/,
          ),
        ).toBeVisible();
        const diff = A.locator('[data-slot="data-diff"]');
        await expect(diff).toContainText("Selected device row");
        await expect(diff).not.toContainText("Unselected device row");
        const originalTargets = saved.request().postDataJSON().data_targets;
        const excludedTarget = (await author.list()).changes.find(
          (c) => c.tableName === "people",
        ).targetId;
        await invoke(a, "pullRequest.update", {
          pullRequestId: pullId,
          data_targets: [excludedTarget],
        });
        await expect(diff).toContainText("Unselected device row");
        await expect(diff).not.toContainText("Selected device row");
        await invoke(a, "pullRequest.update", {
          pullRequestId: pullId,
          data_targets: originalTargets,
        });
        await expect(diff).toContainText("Selected device row");
        await expect(
          invoke(b, "thread.get", { threadId: pullId }),
        ).rejects.toMatchObject({ code: "not_found" });
        await inspectPrivatePullLayouts(A,info,origin,branch,pullId,(input)=>invoke(a,"thread.create",input));
        await A.getByRole("button", {
          name: "Make public",
          exact: true,
        }).click();
        await expect(A.getByRole("dialog")).toContainText("1 file · 1 table");
        const posting = A.waitForResponse((r) =>
          r.url().endsWith("/local.data.upload"),
        );
        await A.getByRole("dialog")
          .getByRole("button", { name: "Create pull request", exact: true })
          .click();
        const posted = await posting;
        expect(await posted.text()).toContain('"dataVersion":1');
        const { headSha } = await invoke(b, "projects.pull.get", { pullId });
        await invoke(b, "projects.review.submit", {
          id: crypto.randomUUID(),
          pullId,
          headSha,
          expectedDataVersion: 1,
          verdict: "approve",
          body: "Reviewed both changes.",
          comments: [],
        });
        await invoke(b, "projects.pull.merge", {
          pullId,
          headSha,
          expectedDataVersion: 1,
          method: "squash",
        });
        expect(await mergedFiles()).toEqual([selectedPath]);
        expect((await originalFile(selectedPath)).trim()).toBe(
          publicationText.trim(),
        );
        const after = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(after.rows.map((r) => r.values.label)).toEqual([
          "Existing",
          "Selected device row",
        ]);
        expect((await author.list()).changes.map((c) => c.tableName)).toEqual([
          "people",
        ]);
        await B.goto(origin + "/#/thread/" + pullId);
      } finally {
        await Promise.all([writer.close(), other.close(), reviewer.close()]);
      }
    },
    { liveEvents: true },
  );
});
