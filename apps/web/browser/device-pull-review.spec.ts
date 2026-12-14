import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

type Fixture = Parameters<Parameters<typeof withInsertFixture>[0]>[0];
async function upload(
  fixture: Fixture,
  label: string,
  pullId?: string,
  operation: "insert" | "update" = "insert",
  title = "Review additions to web_input",
  expectedDataVersion = 1,
) {
  const { a, author, rdb, branch, origin } = fixture;
  if (operation === "update") await author.updateLabel(label);
  else await author.insert("web_input", { label, note: null });
  const { hash, changes } = await author.list();
  const response = await fetch(
    author.discovery.baseUrl + "/api/commands/local.data.upload",
    {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: "Bearer " + author.discovery.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        branch,
        rdb,
        expectedMemberId: a.id,
        expectedWorkspaceId: rdb,
        baseHash: hash,
        targetIds: [...new Set(changes.map((c) => c.targetId))],
        ...(pullId
          ? {
              destination: "add_to_pull_request",
              pullRequestId: pullId,
              expectedDataVersion,
            }
          : {
              destination: "create_pull_request",
              draft: false,
              title,
              body: "Two proposed rows for the public table.",
            }),
      }),
    },
  );
  expect(response.status).toBe(200);
  return dataUploadReceipt.parse(await response.json());
}

test("approve the displayed data version and merge only after reviewing the replacement", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, origin, author, reader } = fixture;
      const original =
        origin + "/data/workspace/schemas/public/tables/web_input";
      const first = await upload(fixture, "First proposal");
      const pullId = first.requestId;
      let applyId: string | undefined;
      const address = origin + "/#/pull-request/" + pullId;
      const authorContext = await browser.newContext();
      try {
        const A = await openSession(
          authorContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const readOriginal = async () => {
          await A.goto(original);
          await A.reload();
          return A.locator('[data-slot="data-row"] [data-column="label"]');
        };
        await expect(await readOriginal()).toHaveText(["Existing"]);
        for (const version of [1, 2]) {
          const context = await browser.newContext();
          try {
            const B = await openSession(
              context,
              origin,
              b.state.headers,
              reader.discovery,
            );
            await B.goto(address);
            await B.getByRole("button", {
              name: "web_input",
              exact: true,
            }).click();
            const diff = B.locator('[data-slot="data-diff"]');
            await expect(diff).toContainText(
              version === 1 ? "First proposal" : "Second proposal",
            );
            await expect(
              B.getByText("Data version " + version, { exact: true }),
            ).toBeVisible();
            if (version === 2) {
              await expect(
                B.getByText("Data changed after the last approval", {
                  exact: true,
                }),
              ).toBeVisible();
              await expect(await readOriginal()).toHaveText(["Existing"]);
            }
            const merge = B.getByRole("button", {
              name: "Merge pull request",
              exact: true,
            });
            await expect(merge).toBeDisabled();
            const approval = B.waitForResponse(
              (r) =>
                r.url().endsWith("/thread.create") &&
                r.request().method() === "POST",
            );
            await B.getByRole("button", {
              name: "Approve",
              exact: true,
            }).click();
            const accepted = await approval;
            expect(accepted.request().postDataJSON()).toMatchObject({
              parentThreadId: pullId,
              review: { verdict: "approve", data_version: version },
            });
            expect(accepted.status()).toBe(200);
            await expect(merge).toBeEnabled();
            await expect(await readOriginal()).toHaveText(["Existing"]);
            if (version === 1) {
              expect(
                (await upload(fixture, "Second proposal", pullId)).dataVersion,
              ).toBe(2);
            } else {
              for (const width of [480, 710, 1424]) {
                await B.setViewportSize({ width, height: 820 });
                await expect(merge).toBeVisible();
                await B.screenshot({
                  path: info.outputPath("v2-approved-" + width + ".png"),
                });
              }
              const merging = B.waitForResponse(
                (r) =>
                  r.url().endsWith("/pullRequest.merge") &&
                  r.request().method() === "POST",
              );
              await merge.click();
              const merged = await merging;
              expect(merged.request().postDataJSON()).toEqual({
                pullRequestId: pullId,
                expectedDataVersion: 2,
              });
              expect(merged.status()).toBe(200);
              applyId = dataPullCommands.merge.output.parse(
                await merged.json(),
              ).applyId;
            }
          } finally {
            await context.close();
          }
        }
        const cells = await readOriginal();
        await expect(cells).toHaveCount(3);
        expect((await cells.allTextContents()).sort()).toEqual([
          "Existing",
          "First proposal",
          "Second proposal",
        ]);
        const applied = A.waitForResponse(
          (r) => r.url().endsWith("/dataHistory.list") && r.ok(),
        );
        await A.locator('[data-slot="tab-header"]')
          .filter({ hasText: "web_input" })
          .getByRole("button", { name: "History", exact: true })
          .click();
        const record = dataHistoryCommands.list.output.parse(
          await (await applied).json(),
        ).items;
        expect(record).toHaveLength(1);
        expect(record[0]).toMatchObject({
          id: applyId,
          pullRequest: { id: pullId },
          actor: { id: b.id },
        });
        await expect(A.locator('[data-slot="data-history-item"]')).toHaveCount(
          1,
        );
      } finally {
        await authorContext.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});

test("open the merged Table History diff and remove only its PR link after project access is revoked", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, author, reader, origin, revokeReader, invoke } = fixture;
      const { requestId: pullId } = await upload(fixture, "First proposal");
      expect(
        (await upload(fixture, "Second proposal", pullId)).dataVersion,
      ).toBe(2);
      const reviewer = await browser.newContext(),
        owner = await browser.newContext();
      try {
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const A = await openSession(
          owner,
          origin,
          a.state.headers,
          author.discovery,
        );
        await invoke(b, "thread.create", {
          id: randomUUID(),
          parentThreadId: pullId,
          body: "Approved",
          review: { verdict: "approve", data_version: 2 },
        });
        const { applyId } = await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: 2,
        });
        const address =
          origin + "/data/workspace/schemas/public/tables/web_input/history";
        const applied = A.waitForResponse(
          (r) => r.url().endsWith("/dataHistory.list") && r.ok(),
        );
        await A.goto(address);
        const record = dataHistoryCommands.list.output.parse(
          await (await applied).json(),
        ).items;
        expect(record).toHaveLength(1);
        expect(record[0]).toMatchObject({
          id: applyId,
          actor: { id: b.id },
          pullRequest: { id: pullId, title: "Review additions to web_input" },
        });
        const entry = A.locator('[data-slot="data-history-item"]');
        await expect(entry).toHaveCount(1);
        await entry.getByRole("button", { name: "Toggle diff" }).click();
        await expect(entry).toContainText("First proposal");
        await expect(entry).toContainText("Second proposal");
        await A.screenshot({ path: info.outputPath("table-history.png") });
        await B.goto(address);
        const item = B.locator('[data-slot="data-history-item"]');
        await item
          .getByRole("button", { name: "Review additions to web_input" })
          .click();
        await expect(
          B.getByRole("button", { name: "web_input", exact: true }),
        ).toBeVisible();
        await revokeReader();
        const restricted = B.waitForResponse(
          (r) => r.url().endsWith("/dataHistory.list") && r.ok(),
        );
        await B.goto(address);
        const after = dataHistoryCommands.list.output.parse(
          await (await restricted).json(),
        );
        expect(after.items).toEqual(
          record.map((entry) => ({ ...entry, pullRequest: null })),
        );
        await expect(item).toHaveCount(1);
        await expect(
          item.getByText("Review additions to web_input"),
        ).toHaveCount(0);
        await expect(
          item.getByRole("button", { name: /pull request/i }),
        ).toHaveCount(0);
        await expect(item.getByRole("link")).toHaveCount(0);
        await item.getByRole("button", { name: "Toggle diff" }).click();
        await expect(item).toContainText("Second proposal");
        await B.screenshot({
          path: info.outputPath("table-history-restricted.png"),
        });
        await info.attach("history-receipt.json", {
          contentType: "application/json",
          body: JSON.stringify(
            {
              applyId,
              pullId,
              mergedVersion: 2,
              before: record[0],
              after: after.items[0],
            },
            null,
            2,
          ),
        });
      } finally {
        await reviewer.close();
        await owner.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});

test("resolve a recorded PR row conflict and review its new version", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const {
        a,
        b,
        author,
        reader,
        rdb,
        origin,
        invoke,
        revokeReader,
        replaceOriginalLabel,
      } = fixture;
      const { requestId: pullId } = await upload(
        fixture,
        "Proposed row value",
        undefined,
        "update",
      );
      const address = `${origin}/#/pull-request/${pullId}`;
      const current = async () =>
        (
          await invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          })
        ).rows[0]?.values.label;
      const ac = await browser.newContext(),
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
        const open = async (page: typeof A) => {
          await page.goto(address);
          const target = page.getByRole("button", {
            name: "web_input",
            exact: true,
          });
          const diff = page.locator('[data-slot="data-diff"]');
          await expect(target).toBeVisible();
          if (!(await diff.isVisible())) await target.click();
          await expect(diff).toBeVisible();
          return diff;
        };
        const approve = async (version: number) => {
          const approval = B.waitForResponse(
            (r) =>
              r.url().endsWith("/thread.create") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          const accepted = await approval;
          expect(accepted.status()).toBe(200);
          expect(accepted.request().postDataJSON()).toMatchObject({
            parentThreadId: pullId,
            review: { verdict: "approve", data_version: version },
          });
        };
        await open(B);
        await approve(1);
        await expect(
          B.getByRole("button", { name: "Merge pull request", exact: true }),
        ).toBeEnabled();
        expect(await current()).toBe("Existing");

        await replaceOriginalLabel("Current row value");
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await B.reload();
        const limited = await open(B);
        await limited
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        const comparison = limited.getByRole("table", {
          name: "Conflict values",
        });
        for (const value of [
          "Current row value",
          "Existing",
          "Proposed row value",
        ]) {
          await expect(
            comparison.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        }
        await expect(
          limited.getByRole("button", { name: /^Keep / }),
        ).toHaveCount(0);

        const pageRead = A.waitForResponse(
          (r) => r.url().endsWith("/dataDiff.get") && r.ok(),
        );
        const diff = await open(A);
        const checked = dataPullCommands.diff.output.parse(
          await (await pageRead).json(),
        );
        const conflict = checked.conflicts?.[0];
        expect(conflict).toBeDefined();
        await diff
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        const values = diff.getByRole("table", { name: "Conflict values" });
        await expect(
          values.getByRole("cell", { name: "Current row value", exact: true }),
        ).toBeVisible();
        const conflictButton = diff.getByRole("button", {
          name: "Conflict",
          exact: true,
        });
        const keepOriginal = diff.getByRole("button", {
          name: "Keep original",
          exact: true,
        });
        const keepPullRequest = diff.getByRole("button", {
          name: "Keep pull request",
          exact: true,
        });
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          if (width === 480) {
            const target = A.locator(
              '[data-slot="data-target-list"] [data-slot="data-target"]',
            ).first();
            const titleBox = await target
              .getByRole("button", { name: "web_input", exact: true })
              .boundingBox();
            const badgeBox = await target
              .getByText("Conflict", { exact: true })
              .boundingBox();
            expect(
              titleBox &&
                badgeBox &&
                titleBox.y + titleBox.height <= badgeBox.y,
            ).toBe(true);
            await A.screenshot({
              path: info.outputPath("conflict-480-heading.png"),
            });
          }
          await conflictButton.hover();
          await A.mouse.wheel(0, 480);
          await expect(keepOriginal).toBeInViewport({ ratio: 1 });
          await expect(keepPullRequest).toBeInViewport({ ratio: 1 });
          await A.screenshot({
            path: info.outputPath(`conflict-${width}.png`),
          });
        }
        const compareScroll = values.locator("..");
        const outerScrollLeft = () =>
          compareScroll.evaluate(
            (el) =>
              el.closest("td")?.closest("table")?.parentElement?.scrollLeft,
          );
        expect(await outerScrollLeft()).toBe(0);
        await expect
          .poll(() =>
            compareScroll.evaluate((el) => el.scrollWidth > el.clientWidth),
          )
          .toBe(true);
        await compareScroll.hover();
        await A.mouse.wheel(800, 0);
        await expect(
          values.getByRole("cell", { name: "Proposed row value", exact: true }),
        ).toBeInViewport({ ratio: 1 });
        await expect(keepOriginal).toBeInViewport({ ratio: 1 });
        await expect(keepPullRequest).toBeInViewport({ ratio: 1 });
        expect(await outerScrollLeft()).toBe(0);
        await A.screenshot({
          path: info.outputPath("conflict-480-scrolled.png"),
        });
        const resolution = A.waitForResponse(
          (r) =>
            r.url().endsWith("/pullRequest.resolveDataConflict") &&
            r.request().method() === "POST",
        );
        await diff
          .getByRole("button", { name: "Keep pull request", exact: true })
          .click();
        const resolved = await resolution;
        expect(resolved.status()).toBe(200);
        expect(resolved.request().postDataJSON()).toEqual({
          pullRequestId: pullId,
          choice: "keep_pull_request",
          changeId: conflict?.changeId,
          stamp: conflict?.stamp,
          expectedDataVersion: 1,
        });
        expect(
          dataPullCommands.resolve.output.parse(await resolved.json())
            .dataVersion,
        ).toBe(2);
        expect(await current()).toBe("Current row value");
        await invoke(b, "rdb.join", { rdbId: rdb });
        await B.reload();
        await open(B);
        await expect(
          B.getByText("Data version 2", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByText("Data changed after the last approval", { exact: true }),
        ).toBeVisible();
        const merge = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(merge).toBeDisabled();
        await approve(2);
        await expect(merge).toBeEnabled();
        expect(await current()).toBe("Current row value");
        const response = B.waitForResponse(
          (r) =>
            r.url().endsWith("/pullRequest.merge") &&
            r.request().method() === "POST",
        );
        await merge.click();
        const merged = await response;
        expect(merged.status()).toBe(200);
        expect(merged.request().postDataJSON()).toMatchObject({
          expectedDataVersion: 2,
        });
        expect(await current()).toBe("Proposed row value");
        await revokeReader();
        // 02 P-12: navigation.checkLocations blocks restored revoked PR tabs
        // before mounting the thread screen or calling thread.get.
        const locationCheck = B.waitForResponse(
          (r) =>
            r.url().endsWith("/navigation.checkLocations") &&
            r.status() === 200,
        );
        await B.reload();
        await locationCheck;
        await expect(
          B.getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          invoke(b, "thread.get", { threadId: pullId }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(B.locator('[data-slot="data-diff"]')).toHaveCount(0);
        await expect(
          B.getByRole("button", { name: "web_input", exact: true }),
        ).toHaveCount(0);
        await expect(
          B.getByText("Proposed row value", { exact: true }),
        ).toHaveCount(0);
        await info.attach("result", {
          contentType: "application/json",
          body: JSON.stringify({
            pullId,
            conflict: conflict?.kind,
            resolvedVersion: 2,
            reapprovedVersion: 2,
            mergedVersion: 2,
            originalBeforeMerge: "Current row value",
            originalAfterMerge: "Proposed row value",
            readerChoices: 0,
            prAccessRevoked: true,
          }),
        });
      } finally {
        await bc.close();
        await ac.close();
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});

test("select and confirm a current original row for a conflicting PR insert", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, author, reader, rdb, origin, invoke } = fixture;
      const { requestId: pullId } = await upload(fixture, "Proposed");
      const ac = await browser.newContext(),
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
        const open = async (page: typeof A) => {
          await page.goto(origin + "/#/pull-request/" + pullId);
          const diff = page.locator('[data-slot="data-diff"]');
          const table = page.getByRole("button", {
            name: "web_input",
            exact: true,
          });
          await expect(table).toBeVisible();
          if (!(await diff.isVisible())) await table.click();
          await expect(diff).toBeVisible();
          return diff;
        };
        const approve = async (version: number) => {
          const response = B.waitForResponse(
            (r) =>
              r.url().endsWith("/thread.create") &&
              r.request().method() === "POST",
          );
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          const r = await response;
          expect(r.status()).toBe(200);
          expect(r.request().postDataJSON().review.data_version).toBe(version);
        };
        await fixture.prepareRowTracking("web_input");
        await open(B);
        await approve(1);
        await fixture.replaceOriginalLabel("Proposed");
        await fixture.addOriginalLabel("Current");
        const readOriginal = async () =>
          (
            await invoke(a, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows.map((row) => row.values);

        const pick = async (page: typeof A, id: string) => {
          const response = page.waitForResponse(
            (r) =>
              r.url().endsWith("/pullRequest.prepareInsertConflictTarget") &&
              r.request().method() === "POST",
          );
          await page
            .getByRole("combobox", { name: "Original row" })
            .selectOption({ label: "id = " + id });
          const r = await response;
          expect(r.status()).toBe(200);
          return {
            input: r.request().postDataJSON(),
            ...dataPullCommands.prepareInsertTarget.output.parse(
              await r.json(),
            ),
          };
        };
        await B.reload();
        const limited = await open(B);
        await limited
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        expect((await pick(B, "2")).canKeepPullRequest).toBe(false);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(
          B.getByRole("combobox", { name: "Original row" }),
        ).toHaveCount(0);
        await expect(
          B.getByRole("region", { name: "Selected original row" }),
        ).toHaveCount(0);
        const diff = await open(A);
        await diff
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        const keep = diff.getByRole("button", {
          name: "Keep pull request",
          exact: true,
        });
        const resolvedRequests: string[] = [];
        A.on("request", (r) => {
          if (r.url().endsWith("/pullRequest.resolveDataConflict"))
            resolvedRequests.push(r.url());
        });
        expect((await pick(A, "2")).canKeepPullRequest).toBe(false);
        await expect(keep).toBeDisabled();
        expect((await pick(A, "1")).canKeepPullRequest).toBe(false);
        await expect(keep).toBeDisabled();
        const section = diff.getByRole("region", {
          name: "Selected original row",
        });
        await expect(section).toContainText("Primary key · id = 1");
        await expect(section).toContainText("Proposed");
        await expect(section).not.toContainText("Current");
        await fixture.replaceOriginalLabel("Existing");
        await fixture.replaceOriginalLabel("Proposed", 2);
        const before = await readOriginal();
        await A.reload();
        await open(A);
        await diff
          .getByRole("button", { name: "Conflict", exact: true })
          .click();
        const chosen = await pick(A, "2");
        await expect(section).toContainText("Primary key · id = 2");
        await expect(section).toContainText("Proposed");
        await expect(section).not.toContainText("Existing");
        await expect(keep).toBeEnabled();
        await A.screenshot({
          path: info.outputPath("confirm-original-row.png"),
        });
        expect(resolvedRequests).toHaveLength(0);
        const resolving = A.waitForResponse((r) =>
          r.url().endsWith("/pullRequest.resolveDataConflict"),
        );
        await keep.click();
        const response = await resolving;
        expect(response.status()).toBe(200);
        const { selectedKey, ...displayed } = chosen.input;
        expect(chosen.insertTarget.selectedKey).toEqual(selectedKey);
        expect(response.request().postDataJSON()).toEqual({
          ...displayed,
          choice: "keep_pull_request",
          insertTarget: chosen.insertTarget,
        });
        expect(resolvedRequests).toHaveLength(1);
        await expect(
          A.getByText("Data version 2", { exact: true }),
        ).toBeVisible();
        await expect(section).toHaveCount(0);
        expect(await readOriginal()).toEqual(before);
        await invoke(b, "rdb.join", { rdbId: rdb });
        await B.reload();
        await open(B);
        await expect(
          B.getByText("Data changed after the last approval", { exact: true }),
        ).toBeVisible();
        const merge = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(merge).toBeDisabled();
        await approve(2);
        await expect(merge).toBeEnabled();
        await info.attach("receipt.json", {
          contentType: "application/json",
          body: JSON.stringify({
            pullId,
            approvedVersions: [1, 2],
            displayedKey: selectedKey,
            confirmed: 1,
            original: before,
            unavailableTargetDisabled: true,
            permissionRevoked: true,
          }),
        });
      } finally {
        await bc.close();
        await ac.close();
      }
    },
    {
      gitAccess: false,
      readerIsMember: true,
      liveEvents: true,
      identityAlways: true,
    },
  );
});

test("data update activity follows each reader's access in an open and reopened PR", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, origin, rdb, author, reader, invoke } = fixture;
      await fixture.setDatabasePrivate(true);
      const { requestId: pullId } = await upload(
        fixture,
        "Initial proposal",
        undefined,
        "insert",
        "Review proposals",
      );
      const contexts = await Promise.all([
        browser.newContext(),
        browser.newContext(),
      ]);
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);
        const address = origin + "/#/pull-request/" + pullId;
        await Promise.all([A.goto(address), B.goto(address)]);
        const rows = (page: typeof A) =>
          page
            .getByRole("region", { name: "Data update activity" })
            .locator('[data-slot="activity-row"]');
        await expect(B.getByText("No file changes")).toBeVisible();
        await expect(rows(B)).toHaveCount(0);
        await invoke(b, "thread.follow", { threadId: pullId });
        await author.insert("people", { name: "Added person" });
        const previous = await upload(fixture, "Added proposal", pullId);
        expect(previous.dataVersion).toBe(2);
        const messages = [
          "Updated data in public.people",
          "Updated data in public.web_input",
        ];
        for (const page of [A, B]) {
          await expect(rows(page)).toHaveCount(2);
          await expect(
            rows(page).locator('[data-slot="activity"] > span.truncate'),
          ).toHaveText(messages);
          await expect(rows(page).locator("svg.lucide-table-2")).toHaveCount(2);
        }
        await B.screenshot({ path: info.outputPath("visible-activity.png") });
        const latest = await upload(
          fixture,
          "Latest proposal",
          pullId,
          "insert",
          "Review proposals",
          2,
        );
        expect(latest.dataVersion).toBe(3);
        const focusInput = {
          pullRequestId: pullId,
          updateActivity: { focus: previous.requestId, limit: 1 },
        };
        const activityPage = await invoke(
          b,
          dataPullCommands.get.name,
          focusInput,
        );
        expect(activityPage.updateActivity.entries[0].dataVersion).toBe(3);
        expect(activityPage.updateActivity.focusedEntry).toMatchObject({
          dataVersion: 2,
          message: messages[0],
        });

        await B.getByRole("complementary")
          .getByRole("button", { name: /Notifications/ })
          .click();
        const notices = B.locator(
          '[data-slot="notifications-menu-item"]',
        ).filter({ hasText: /updated data in the pull request/i });
        await expect(notices).toHaveCount(2);
        await notices.last().click();
        const focusedRow = B.locator(
          `[data-activity-id="${previous.requestId}"]`,
        );
        await expect(focusedRow).toContainText(messages[0]);
        await expect(focusedRow).toBeInViewport({ ratio: 0.75 });
        await expect(focusedRow).toHaveAttribute(
          "data-notification-highlight",
          "true",
        );
        await B.screenshot({
          path: info.outputPath("earlier-upload-activity.png"),
        });

        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let waiting = false;
        await B.route("**/pullRequest.getDataChanges", async (route) => {
          if (
            route.request().method() === "POST" &&
            route.request().postDataJSON().updateActivity
          ) {
            waiting = true;
            await gate;
          }
          await route.continue();
        });
        try {
          await invoke(b, "rdb.leave", { rdbId: rdb });
          await expect.poll(() => waiting).toBe(true);
          await expect(rows(B)).toHaveCount(0);
        } finally {
          release();
        }
        const restricted = "Updated data in a database you can't access";
        const masked = async () => {
          await expect(
            rows(B).locator('[data-slot="activity"] > span.truncate'),
          ).toHaveText([restricted, restricted, restricted]);
          await expect(
            B.getByText(/public\.people|web_input|Added person|Added proposal/),
          ).toHaveCount(0);
        };
        await masked();
        await expect(focusedRow).toHaveCount(0);
        const revokedPage = await invoke(
          b,
          dataPullCommands.get.name,
          focusInput,
        );
        expect(revokedPage.updateActivity.focusedEntry).toBeUndefined();
        await B.screenshot({
          path: info.outputPath("open-after-revocation.png"),
        });
        await B.goto(origin + "/#/sent");
        await expect(rows(B)).toHaveCount(0);
        await B.goto(address);
        await masked();
        await expect(
          rows(A).locator('[data-slot="activity"] > span.truncate'),
        ).toHaveText([messages[1], ...messages]);
        await B.screenshot({
          path: info.outputPath("reopened-after-revocation.png"),
        });
      } finally {
        await Promise.all(contexts.map((c) => c.close()));
        await fixture.setDatabasePrivate(false);
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
