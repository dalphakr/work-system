import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { openSession } from "./device-data-session";
import { clickClock, expectVisibleAt, gate } from "./loading-feedback";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("apply a selected original table and recover its committed version after a lost reply", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      origin,
      author,
      reader,
      invoke,
      setRequireReview,
      loseNextApplyReply,
    }) => {
      await setRequireReview(false);
      await author.updateLabel("Applied value");
      await author.insert("people", { name: "Still local" });
      const snapshot = await author.list();
      const chosen = snapshot.changes.find(
        (c) => c.targetKind === "table" && c.tableName === "web_input",
      );
      if (!chosen) throw new Error("Missing selected edit");
      const ac = await browser.newContext({
          colorScheme: "light",
          viewport: { width: 1424, height: 900 },
        }),
        bc = await browser.newContext();
      try {
        const A = await openSession(
          ac,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          bc,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const changes = origin + "/data/workspace/local-changes/original";
        const table =
          origin + "/data/workspace/schemas/public/tables/web_input";
        await B.goto(changes);
        await expect(
          B.getByText("This page doesn't exist or you don't have access."),
        ).toBeVisible();
        await expect(
          B.getByRole("button", { name: /Apply changes|Apply selected/ }),
        ).toHaveCount(0);
        await setRequireReview(true);
        await A.goto(changes);
        await expect(
          A.getByRole("button", { name: "Apply changes", exact: true }),
        ).toBeDisabled();
        await setRequireReview(false);
        await A.goto(table);
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        await expect(A.getByRole("dialog")).toContainText("Apply 2 changes");
        await A.getByRole("button", { name: "Cancel", exact: true }).click();
        await A.getByRole("button", { name: "Review changes" }).click();
        await A.getByRole("checkbox", { name: "Select web_input" }).check();
        await A.getByRole("button", { name: "Apply selected" }).click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText("Apply 1 change");
        await expect(dialog).toContainText("public.web_input");
        await expect(dialog).not.toContainText("public.people");
        await A.screenshot({ path: info.outputPath("confirm-selected.png") });
        const isApply = (request: import("@playwright/test").Request) =>
          request.method() === "POST" &&
          request.url().endsWith("/local.data.apply");
        const firstRequest = A.waitForRequest(isApply);
        loseNextApplyReply();
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect
          .poll(async () => (await author.list()).pendingApplies?.length)
          .toBe(1);
        await expect(dialog).toHaveCount(0);
        await author.restart();
        const pending = (await author.list()).pendingApplies;
        expect(pending?.[0]?.targetIds).toEqual([chosen.targetId]);
        const initial = (await firstRequest).postDataJSON();
        expect(initial).toMatchObject({
          requestId: pending?.[0]?.requestId,
          baseHash: snapshot.hash,
          targetIds: [chosen.targetId],
        });
        await A.reload();
        await A.getByRole("button", {
          name: "Retry pending apply",
          exact: true,
        }).click();
        const retryHeld = gate();
        let retries = 0;
        await A.route("**/api/commands/local.data.apply", async (route) => {
          if (isApply(route.request())) {
            retries++;
            await retryHeld.wait;
          }
          await route.continue();
        });
        const retried = A.waitForRequest(isApply);
        const progress = dialog.getByRole("button", { name: "Retrying…" });
        try {
          await clickClock(
            dialog.getByRole("button", { name: "Retry", exact: true }),
          );
          const retryFirst = await expectVisibleAt(progress);
          await retried;
          for (const width of [1424, 710, 480]) {
            await A.setViewportSize({ width, height: 900 });
            await expect(progress).toBeVisible();
            await expect(progress).toBeDisabled();
            await A.screenshot({
              path: info.outputPath(`original-apply-retrying-${width}.png`),
              animations: "disabled",
            });
          }
          await A.keyboard.press("Enter");
          await expect(progress).toBeDisabled();
          expect(retries).toBe(1);
          console.log(
            JSON.stringify({ flow: "original-apply-retry", retryFirst }),
          );
        } finally {
          retryHeld.release();
        }
        const replay = (await retried).postDataJSON();
        expect(replay).toEqual({
          rdb,
          branch: "original",
          expectedMemberId: a.id,
          expectedWorkspaceId: rdb,
          requestId: initial.requestId,
        });
        await expect
          .poll(async () => (await author.list()).changes.map((c) => c.id))
          .toEqual(
            snapshot.changes.filter((c) => c.id !== chosen.id).map((c) => c.id),
          );
        expect((await author.list()).pendingApplies).toEqual([]);
        await expect(dialog).toHaveCount(0);
        const complete = await expectVisibleAt(
          A.getByRole("checkbox", { name: "Select people" }),
        );
        console.log(
          JSON.stringify({ flow: "original-apply-retry-complete", complete }),
        );
        await expect(
          A.getByRole("checkbox", { name: "Select people" }),
        ).toBeEnabled();
        await expect(
          A.getByRole("checkbox", { name: "Select web_input" }),
        ).toHaveCount(0);
        const original = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(original.rows.map((row) => row.values.label)).toEqual([
          "Applied value",
        ]);
        const received = B.waitForResponse(
          (r) => r.url().endsWith("/dataHistory.list") && r.ok(),
        );
        await B.goto(table + "/history");
        await expect(B.getByText(/Author applied 1 change/)).toBeVisible();
        const { items } = dataHistoryCommands.list.output.parse(
          await (await received).json(),
        );
        expect(items).toHaveLength(1);
        expect(items[0]?.actor.id).toBe(a.id);
        expect(items[0]?.changes.map((c) => [c.id, c.version])).toEqual([
          [chosen.id, chosen.version],
        ]);
        await B.screenshot({ path: info.outputPath("applied-history.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              policySetup: "isolated builtin_rdb_settings seed",
              initial,
              replay,
              applied: items[0]?.changes.map((c) => ({
                id: c.id,
                version: c.version,
              })),
              historyId: items[0]?.id,
              actorId: items[0]?.actor.id,
              remaining: (await author.list()).changes.map((c) => c.targetId),
            },
            null,
            2,
          ),
        );
      } finally {
        await bc.close();
        await ac.close();
      }
    },
    { original: true },
  );
});

test("confirm a selected deletion and keep the conflicting device row in its Diff", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      origin,
      author,
      invoke,
      setRequireReview,
      replaceOriginalLabel,
    }) => {
      await setRequireReview(false);
      await author.updateLabel(null);
      const recorded = await author.list();
      expect(recorded.changes[0]?.op).toBe("delete");
      await replaceOriginalLabel("Changed outside this deletion");
      const ac = await browser.newContext();
      try {
        const A = await openSession(
          ac,
          origin,
          a.state.headers,
          author.discovery,
        );
        await A.goto(
          origin + "/data/workspace/schemas/public/tables/web_input",
        );
        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        const dialog = A.getByRole("dialog");
        await expect(
          dialog.getByText("These changes can't be undone:"),
        ).toBeVisible();
        await expect(
          dialog.getByText("Delete 1 row", { exact: true }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("delete-warning.png") });
        const response = A.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.apply"),
        );
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        const receipt = await (await response).json();
        expect(receipt.state).toBe("conflicts");
        expect(receipt.conflicts[0].id).toBe(recorded.changes[0]?.id);
        const diff = A.getByRole("region", { name: "web_input" });
        await expect(diff.getByText("Conflict", { exact: true })).toBeVisible();
        await expect(
          diff.getByText(receipt.conflicts[0].reason, { exact: true }),
        ).toBeVisible();
        await A.reload();
        await expect(diff.getByText("Conflict", { exact: true })).toBeVisible();
        await expect(diff.getByText("Existing", { exact: true })).toBeVisible();
        expect((await author.list()).changes).toEqual(recorded.changes);
        const original = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(original.rows.map((r) => r.values.label)).toEqual([
          "Changed outside this deletion",
        ]);
        await A.screenshot({ path: info.outputPath("delete-conflict.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              receipt,
              recorded: recorded.changes.map((c) => ({
                id: c.id,
                version: c.version,
              })),
              original: original.rows[0]?.values,
            },
            null,
            2,
          ),
        );
      } finally {
        await ac.close();
      }
    },
    { original: true },
  );
});
