import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  managementCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { failRead, gate } from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("a published GitHub PR reads files while metadata is pending and keeps its access checks", async ({
  browser,
}) => {
  await withMixedFixture(
    async ({
      a,
      b,
      db,
      origin,
      branch,
      projectId,
      invoke,
      worktree,
      selectedPath,
    }) => {
      const body = "Read a GitHub patch before reviewing";
      const pullId = randomUUID();
      await git(worktree, "add", "--", selectedPath);
      await git(worktree, "commit", "-m", "Update the selected file");
      await git(worktree, "push", "origin", "flow-001");
      await invoke(a, pullCommands.create.name, {
        id: pullId,
        issueId: branch,
        body,
        draft: false,
      });
      await invoke(a, managementCommands.update.name, {
        projectId,
        visibility: "private",
      });
      // Keep the automatic sync outside this read-order assertion.
      await db.$client`update work_system_internal.project_pull_requests set last_synced_at=now() - interval '16 minutes' where thread_id=${pullId}`;

      const reader = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      const metadataStarted = gate();
      const releaseMetadata = gate();
      const filesStarted = gate();
      const releaseFiles = gate();
      let metadataRequests = 0;
      let fileRequests = 0;
      try {
        const page = await openSession(reader, origin, b.state.headers);
        await page.route(
          `**/api/commands/${pullCommands.get.name}`,
          async (route) => {
            if (route.request().postDataJSON()?.pullId !== pullId)
              return route.fallback();
            ++metadataRequests;
            metadataStarted.release();
            await releaseMetadata.wait;
            await route.continue();
          },
        );
        await page.route(
          `**/api/commands/${pullCommands.files.name}`,
          async (route) => {
            if (route.request().postDataJSON()?.pullId !== pullId)
              return route.fallback();
            if (++fileRequests === 1) {
              filesStarted.release();
              await releaseFiles.wait;
              await route.fulfill(failRead);
            } else {
              await route.continue();
            }
          },
        );

        const url = `${origin}/#/pull-request/${pullId}`;
        const description = page
          .locator('[data-slot="pr-post"]')
          .getByText(body);
        const hunk = page
          .locator("[data-review-diff-patch]")
          .locator('[data-line][data-line-type="change-addition"]')
          .first();
        await page.goto(url);
        await metadataStarted.wait;
        await filesStarted.wait;
        await expect(description).toBeHidden();
        await expect(hunk).toBeHidden();
        expect(metadataRequests).toBe(1);
        expect(fileRequests).toBe(1);

        releaseFiles.release();
        releaseMetadata.release();
        await expect(description).toBeVisible();
        await page.getByRole("tab", { name: /^Diff/ }).click();
        await page
          .getByRole("group", { name: "File diffs" })
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(hunk).toBeVisible();
        expect(fileRequests).toBe(2);

        await invoke(a, managementCommands.changeMember.name, {
          projectId,
          userId: b.id,
          role: null,
        });
        await expect(
          page.getByText("Not found", { exact: true }).first(),
        ).toBeVisible();
        await expect(description).toBeHidden();
        await expect(hunk).toBeHidden();
        const denied = await page.request.post(
          `${origin}/api/commands/${pullCommands.files.name}`,
          { data: { pullId, includeFolderEntries: true } },
        );
        expect([403, 404]).toContain(denied.status());
      } finally {
        releaseMetadata.release();
        releaseFiles.release();
        await reader.close();
      }
    },
    { seedDeviceRows: false, liveEvents: true },
  );
});
