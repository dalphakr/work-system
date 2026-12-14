import { test, expect } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("discard only confirmed device versions and reopen an undesignated branch", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (f) => {
      const { a, b, rdb, branch, origin, reader, invoke } = f;
      await reader.insert("people", { name: "Keep on device" });
      await reader.insert("people", { name: "Discard after removal" });
      await reader.updateLabel("Discard this row");
      await reader.insert("web_input", {
        label: "Second table change",
        note: null,
      });
      const beforeRows = async () =>
        (
          await invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          })
        ).rows.map((r) => r.values);
      const original = await beforeRows();
      const address = origin + "/data/workspace/local-changes/FLOW-001";
      const ctx = await browser.newContext();
      try {
        const B = await openSession(
          ctx,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await B.goto(address);
        const screen = B.locator('[data-slot="local-changes-screen"]');
        const row = screen
          .getByRole("row")
          .filter({ hasText: "Discard this row" });
        const alert = B.getByRole("alertdialog");
        const discard = alert.getByRole("button", {
          name: "Discard",
          exact: true,
        });
        const sends: unknown[] = [];
        B.on("request", (r) => {
          if (r.method() === "POST" && r.url().endsWith("/local.data.discard"))
            sends.push(r.postDataJSON());
        });
        await row.hover();
        await row.getByRole("button", { name: "Discard" }).click();
        await alert.getByRole("button", { name: "Cancel" }).click();
        expect(sends).toHaveLength(0);
        await row.hover();
        await row.getByRole("button", { name: "Discard" }).click();
        const prior = (await reader.list()).changes.find(
          (c) => c.op === "update",
        );
        expect(prior).toBeDefined();
        await reader.updateLabel("Edited while confirming");
        const snapshot = await reader.list();
        expect(snapshot.changes.find((c) => c.id === prior?.id)?.version).toBe(
          (prior?.version ?? 0) + 1,
        );
        const stale = B.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.discard") &&
            r.request().method() === "POST",
        );
        await discard.click();
        expect((await stale).status()).toBe(409);
        expect((await reader.list()).changes).toEqual(snapshot.changes);
        await reader.seedStructure();
        await B.reload();
        const structure = screen.getByRole("region", {
          name: "Structure change",
        });
        await structure
          .getByRole("button", { name: "Discard structure change" })
          .click();
        const drop = B.waitForRequest(
          (r) =>
            r.url().endsWith("/local.data.discard") && r.method() === "POST",
        );
        await B.route(
          "**/local.data.discard",
          async (route) => {
            const r = await route.fetch();
            expect(r.status()).toBe(200);
            await route.abort("failed");
          },
          { times: 1 },
        );
        const failed = B.waitForEvent("requestfailed", (r) =>
          r.url().endsWith("/local.data.discard"),
        );
        await discard.click();
        const first = (await drop).postDataJSON();
        await failed;
        await expect(discard).toBeEnabled();
        const retry = B.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.discard") &&
            r.request().method() === "POST",
        );
        await discard.click();
        const ack = await retry;
        expect(ack.status()).toBe(200);
        expect(ack.request().postDataJSON()).toEqual(first);
        await expect(structure).toHaveCount(0);
        expect((await reader.list()).changes).toEqual(snapshot.changes);
        const table = screen
          .locator('[data-slot="data-diff"]')
          .filter({ hasText: "Edited while confirming" });
        await table.getByRole("button", { name: "More", exact: true }).click();
        await B.getByRole("menuitem", {
          name: "Discard changes to this table…",
        }).click();
        await expect(alert).toContainText("2 local changes");
        await discard.click();
        await expect(table).toHaveCount(0);
        expect((await reader.list()).changes.map((c) => c.tableName)).toEqual([
          "people",
          "people",
        ]);
        await invoke(a, "projects.issue.remove", { threadId: branch });
      } finally {
        await ctx.close();
      }
      const fresh = await browser.newContext();
      try {
        const B = await openSession(
          fresh,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await B.goto(origin + "/data/workspace");
        const selector = B.locator(
          '[data-slot="data-branch-selector"]',
        ).first();
        if (!(await selector.isVisible()))
          await B.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await selector.getByRole("button", { name: "Original" }).click();
        const review = B.getByRole("option", { name: /Review local changes/ });
        await expect(review).toBeVisible();
        await B.getByPlaceholder("Search issues").fill("Review local changes");
        await expect(review).toHaveAttribute("aria-selected", "true");
        await B.keyboard.press("Enter");
        const screen = B.locator('[data-slot="local-changes-screen"]');
        await expect(
          screen.getByText("Keep on device", { exact: true }),
        ).toBeVisible();
        await expect(
          selector.getByRole("button", { name: "Original" }),
        ).toBeVisible();
        expect(B.url()).not.toContain(branch);
        await B.screenshot({
          path: info.outputPath("retained-issue-changes.png"),
        });
        const removedRow = screen
          .getByRole("row")
          .filter({ hasText: "Discard after removal" });
        await removedRow.hover();
        await removedRow.getByRole("button", { name: "Discard" }).click();
        await B.getByRole("alertdialog")
          .getByRole("button", { name: "Discard", exact: true })
          .click();
        await expect(removedRow).toHaveCount(0);
        expect((await reader.list()).changes).toHaveLength(1);
        await f.setDatabasePrivate(true);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(
          screen.getByText("Keep on device", { exact: true }),
        ).toHaveCount(0);
        await selector.getByRole("button", { name: "Original" }).click();
        await expect(review).toHaveCount(0);
        expect((await reader.list()).changes).toHaveLength(1);
        await B.keyboard.press("Escape");
        await f.setDatabasePrivate(false);
        await invoke(b, "rdb.join", { rdbId: rdb });
        await B.goto(origin + "/data/workspace");
        if (!(await selector.isVisible()))
          await B.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await selector.getByRole("button", { name: "Original" }).click();
        await review.click();
        await expect(
          screen.getByText("Keep on device", { exact: true }),
        ).toBeVisible();
        await f.revokeReader();
        await B.reload();
        await expect(
          B.getByText("Keep on device", { exact: true }),
        ).toHaveCount(0);
        await selector.getByRole("button", { name: "Original" }).click();
        await expect(
          B.getByRole("option", { name: /Review local changes/ }),
        ).toHaveCount(0);
        await B.keyboard.press("Escape");
        await f.restoreReader();
        await B.goto(origin + "/data/workspace");
        if (!(await selector.isVisible()))
          await B.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await selector.getByRole("button", { name: "Original" }).click();
        await review.click();
        await expect(
          screen.getByText("Keep on device", { exact: true }),
        ).toBeVisible();
        await screen
          .getByRole("button", { name: "More", exact: true })
          .first()
          .click();
        await B.getByRole("menuitem", { name: "Discard all…" }).click();
        await B.getByRole("alertdialog")
          .getByRole("button", { name: "Discard", exact: true })
          .click();
        await expect(
          screen.getByText("No local changes", { exact: true }),
        ).toBeVisible();
        expect((await reader.list()).changes).toHaveLength(0);
        expect(await beforeRows()).toEqual(original);
        await info.attach("receipt.json", {
          contentType: "application/json",
          body: JSON.stringify({
            cancelWrites: 0,
            stale: 409,
            identicalRetry: true,
            retainedAfterRevoke: 1,
            remainingAfterDiscardAll: 0,
            original,
            privateValuesHidden: true,
          }),
        });
      } finally {
        await fresh.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );

  await withInsertFixture(
    async (f) => {
      const { author, a, b, rdb, branch, origin, invoke } = f;
      const upload = async (pullRequestId?: string) => {
        const s = await author.list();
        const res = await fetch(
          author.discovery.baseUrl + "/api/commands/local.data.upload",
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: "Bearer " + author.discovery.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              rdb,
              branch,
              expectedWorkspaceId: rdb,
              expectedMemberId: a.id,
              baseHash: s.hash,
              targetIds: [...new Set(s.changes.map((c) => c.targetId))],
              ...(pullRequestId
                ? {
                    destination: "add_to_pull_request",
                    pullRequestId,
                    expectedDataVersion: 1,
                  }
                : {
                    destination: "create_pull_request",
                    draft: false,
                    title: "Published changes",
                    body: "Working row changes",
                  }),
            }),
          },
        );
        return { status: res.status, body: await res.json() };
      };
      await author.updateLabel("Published");
      const first = await upload();
      expect(first.status).toBe(200);
      const pullId = first.body.requestId;
      await author.updateLabel("Sent");
      f.loseNextApplyReply();
      expect((await upload(pullId)).status).toBeGreaterThanOrEqual(400);
      await author.restart();
      const posted = () =>
        invoke(b, "dataDiff.get", {
          rdb,
          pullRequestId: pullId,
          schema: "public",
          table: "web_input",
        });
      const published = await posted();
      expect(published.dataVersion).toBe(2);
      const pending = await author.list();
      const ctx = await browser.newContext();
      try {
        const A = await openSession(
          ctx,
          origin,
          a.state.headers,
          author.discovery,
        );
        await A.goto(origin + "/data/workspace/local-changes/FLOW-001");
        const screen = A.locator('[data-slot="local-changes-screen"]');
        await screen
          .getByRole("button", { name: "More", exact: true })
          .first()
          .click();
        await A.getByRole("menuitem", { name: "Discard all…" }).click();
        const rejected = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.discard") &&
            r.request().method() === "POST",
        );
        await A.getByRole("alertdialog")
          .getByRole("button", { name: "Discard", exact: true })
          .click();
        expect((await rejected).status()).toBe(409);
        expect((await author.list()).changes).toEqual(pending.changes);
        expect(await posted()).toEqual(published);
        expect(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows[0].values.label,
        ).toBe("Existing");
      } finally {
        await ctx.close();
      }
    },
    { readerIsMember: true },
  );
});
