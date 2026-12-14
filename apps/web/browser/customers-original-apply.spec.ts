import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataApply } from "@work-system/protocol/data-apply";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { postId } from "../../../apps/local/src/post-id";
import { createReviewedCustomers } from "../../../tests/e2e/reviewed-customers.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/commands/${command}`) &&
      response.request().method() === "POST",
  );
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const cell = (page: Page, customerId: string, column: string) =>
  page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="id"]')
        .getByText(customerId, { exact: true }),
    })
    .locator(`[data-slot="data-cell"][data-column="${column}"]`);

test("08 4.3–4.5 refreshes an open reader Table after direct apply and moves the next edit to an Issue", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      branch,
      db,
      origin,
      channelId,
      author,
      reader,
      invoke,
      prepareRowTracking,
      applyAttempts,
    }) => {
      const scope = {
        rdb,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      };
      async function command(name: string, input: unknown) {
        const response = await fetch(
          `${author.discovery.baseUrl}/api/commands/${name}`,
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: `Bearer ${author.discovery.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(input),
          },
        );
        expect(response.ok, `${name}: ${await response.clone().text()}`).toBe(
          true,
        );
        return response.json();
      }
      const { addr, original, rows, relationOid } =
        await createReviewedCustomers({
          a,
          b,
          base: { rdb, branch },
          invoke,
          scope: { ...scope, branch },
          snapshot: () => author.list(),
          command,
        });
      await prepareRowTracking("customers", relationOid);
      await invoke(b, "rdb.leave", { rdbId: rdb });
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const readerDatabase = await invoke(b, "rdb.get", { rdbId: rdb });
      expect(readerDatabase.my_role).toBeFalsy();
      expect(await original()).toEqual(rows);
      const issue = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Review the fifth customer",
        body: "Move the pending edit here.",
      });
      const originalUrl = `${origin}/data/workspace/schemas/public/tables/customers`;
      const ac = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      const bc = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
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
        const settings = await ac.newPage();
        await settings.goto(`${origin}/data/workspace/settings`);
        const policy = settings.getByRole("switch", { name: "Require review" });
        await expect(policy).not.toBeChecked();

        const readerEvents: string[] = [];
        const tableEvents = () =>
          new Set(
            readerEvents.filter((event) => event.includes('"data.changed"')),
          );
        B.on("websocket", (socket) => {
          if (new URL(socket.url()).pathname !== "/ws") return;
          socket.on("framereceived", ({ payload }) => {
            if (typeof payload === "string") readerEvents.push(payload);
          });
        });
        await B.goto(originalUrl);
        await A.goto(originalUrl);
        await expect(cell(B, "1", "name")).toHaveText("Customer 1");
        await expect(cell(B, "5", "status")).toHaveText("active");
        await expect
          .poll(() =>
            readerEvents.some((event) => event.includes("events.ready")),
          )
          .toBe(true);
        await B.screenshot({
          path: info.outputPath("reader-before-apply.png"),
        });
        const readerNavigations: string[] = [];
        B.on("framenavigated", (frame) => {
          if (frame === B.mainFrame()) readerNavigations.push(frame.url());
        });

        // Existing Original rows are prepared through the same witnessed Runtime
        // path as the server receipt. The browser starts at the Apply toolbar.
        async function stageEdit(id: string, column: string, value: string) {
          const rowKey = rows.find((row) => row.values.id === id)?.rowKey;
          if (!rowKey) throw new Error(`Missing original row ${id}`);
          const before = await author.list("original");
          const input = {
            ...addr,
            branch: "original",
            relationOid,
            row_key: rowKey,
            local_changes: before.changes,
          };
          const observation = await invoke(a, "row.beginEdit", input);
          expect(observation.originalRowId).toBeTruthy();
          const { changes } = await invoke(a, "row.update", {
            ...input,
            ...observation,
            values: { [column]: value },
          });
          await command("local.data.record", {
            ...scope,
            branch: "original",
            requestId: postId(),
            baseHash: before.hash,
            changes,
          });
          const snapshot = await author.list("original");
          expect(snapshot.changes).toHaveLength(1);
          const [change] = snapshot.changes;
          expect(change).toMatchObject({
            originalRowId: observation.originalRowId,
            after: { [column]: { text: value } },
          });
          await A.reload();
          return change;
        }

        async function apply(screenshot?: string) {
          await button(A, "Apply changes").click();
          const dialog = A.getByRole("dialog", {
            name: "Apply 1 change to Workspace?",
          });
          await expect(
            dialog.getByText("public.customers", { exact: true }),
          ).toBeVisible();
          await expect(dialog.getByText("~1", { exact: true })).toBeVisible();
          if (screenshot)
            await A.screenshot({ path: info.outputPath(screenshot) });
          const response = posted(A, "local.data.apply");
          await dialog
            .getByRole("button", { name: "Apply", exact: true })
            .click();
          const reply = await response;
          expect(reply.ok()).toBe(true);
          return dataApply.output.parse(await reply.json());
        }

        const rename = await stageEdit("1", "name", "Renamed customer");
        await expect(cell(B, "1", "name")).toHaveText("Customer 1");
        const first = await apply("author-apply-confirmation.png");
        if (first.state !== "applied") throw new Error(JSON.stringify(first));
        expect(first.accepted).toEqual([
          { id: rename.id, version: rename.version },
        ]);
        expect(first.history.changes).toMatchObject([
          {
            id: rename.id,
            version: rename.version,
            originalRowId: rename.originalRowId,
          },
        ]);
        await expect(
          A.getByText("Applied 1 change to Workspace", { exact: true }),
        ).toBeVisible();
        await expect(cell(B, "1", "name")).toHaveText("Renamed customer");
        expect(
          readerEvents.some((event) => event.includes("data.changed")),
        ).toBe(true);
        expect(readerNavigations).toEqual([]);
        await B.screenshot({
          path: info.outputPath("reader-after-live-apply.png"),
        });

        const fourth = await stageEdit("4", "status", "inactive");
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          const updated =
            await tx`update public.customers set status='external' where id=4`;
          expect(updated.count).toBe(1);
        });
        const conflict = await apply();
        if (conflict.state !== "conflicts")
          throw new Error(JSON.stringify(conflict));
        expect(conflict.conflicts.map((item) => item.id)).toEqual([fourth.id]);
        await button(A, "Conflict").click();
        const comparison = A.getByRole("table", { name: "Conflict values" });
        for (const value of ["external", "active", "inactive"]) {
          await expect(
            comparison.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        }
        await A.screenshot({
          path: info.outputPath("author-row-conflict.png"),
        });
        expect((await original())[3].values.status).toBe("external");
        await button(A, "Keep mine").click();
        await expect(button(A, "Conflict")).toHaveCount(0);
        const kept = (await author.list("original")).changes;
        expect(kept).toHaveLength(1);
        expect(kept[0]).toMatchObject({
          id: fourth.id,
          version: fourth.version + 1,
          originalRowId: fourth.originalRowId,
        });
        expect((await original())[3].values.status).toBe("external");
        const eventCount = tableEvents().size;
        const second = await apply();
        if (second.state !== "applied") throw new Error(JSON.stringify(second));
        expect(second.accepted).toEqual([
          { id: fourth.id, version: fourth.version + 1 },
        ]);
        expect(second.history.changes).toMatchObject([
          {
            id: fourth.id,
            version: fourth.version + 1,
            originalRowId: fourth.originalRowId,
          },
        ]);
        await expect(cell(B, "4", "status")).toHaveText("inactive");
        expect(tableEvents().size).toBe(eventCount + 1);
        expect(readerNavigations).toEqual([]);

        await A.goto(originalUrl);
        const fifth = await stageEdit("5", "status", "pending");
        const policyUpdate = posted(settings, "rdb.update");
        await policy.click();
        expect((await policyUpdate).ok()).toBe(true);
        await expect(policy).toBeChecked();
        await expect(settings.getByRole("alertdialog")).toHaveCount(0);
        const blockedApply = button(A, "Apply changes");
        await expect(blockedApply).toBeDisabled();
        await A.locator('[data-slot="tooltip-trigger"]')
          .filter({ has: blockedApply })
          .hover();
        await expect(A.getByRole("tooltip")).toHaveText(
          "Move these changes to an issue to open a pull request",
        );
        await A.screenshot({
          path: info.outputPath("author-review-on-tooltip.png"),
        });
        expect(applyAttempts()).toBe(3);

        await button(A, "Review changes").click();
        const diff = A.locator('[data-slot="local-changes-screen"]');
        await diff
          .getByRole("button", { name: "More", exact: true })
          .first()
          .click();
        await A.getByRole("menuitem", {
          name: "Move to…",
          exact: true,
        }).click();
        const moving = posted(A, "local.data.move");
        await A.getByRole("option", {
          name: /Review the fifth customer/,
        }).click();
        const movedReply = await moving;
        expect(movedReply.ok()).toBe(true);
        expect(movedReply.request().postDataJSON()).toMatchObject({
          destinationBranch: issue.threadId,
          changes: [{ id: fifth.id, version: fifth.version }],
        });
        await expect(
          A.getByText("Local changes moved.", { exact: true }),
        ).toBeVisible();
        expect((await author.list("original")).changes).toEqual([]);
        const moved = (await author.list(issue.threadId)).changes;
        expect(moved).toHaveLength(1);
        expect(moved[0]).toMatchObject({
          id: fifth.id,
          originalRowId: fifth.originalRowId,
          after: { status: { text: "pending" } },
        });
        await A.goto(
          `${origin}/data/workspace/local-changes/${issue.identifier}`,
        );
        await expect(diff.getByText("pending", { exact: true })).toBeVisible();
        await A.screenshot({ path: info.outputPath("author-issue-diff.png") });
        await expect(cell(B, "5", "status")).toHaveText("active");
        expect((await original()).map((row) => row.values)).toEqual(
          rows.map((row) => ({
            ...row.values,
            ...(row.values.id === "1" ? { name: "Renamed customer" } : {}),
            ...(row.values.id === "4" ? { status: "inactive" } : {}),
          })),
        );
        expect(readerNavigations).toEqual([]);

        const tableHistory = B.locator('[data-slot="table-screen"]').getByRole(
          "button",
          { name: "History", exact: true },
        );
        const [listing] = await Promise.all([
          posted(B, "dataHistory.list"),
          tableHistory.click(),
        ]);
        const history = dataHistoryCommands.list.output.parse(
          await listing.json(),
        );
        const applied = history.items.filter((item) => item.source === "apply");
        expect(
          applied.map((item) => [item.id, item.actor.id, item.pullRequest]),
        ).toEqual([
          [second.history.id, a.id, null],
          [first.history.id, a.id, null],
        ]);
        expect(applied.map((item) => item.changes)).toEqual([
          second.history.changes,
          first.history.changes,
        ]);
        for (const [index, value] of [
          "inactive",
          "Renamed customer",
        ].entries()) {
          const entry = B.locator('[data-slot="data-history-item"]').nth(index);
          await expect(entry).toContainText(
            `${applied[index]?.actor.name} applied 1 change`,
          );
          await entry.getByRole("button", { name: "Toggle diff" }).click();
          await expect(entry.getByText(value, { exact: true })).toBeVisible();
        }
        await B.screenshot({
          path: info.outputPath("reader-apply-history.png"),
        });

        const sqlPage = await bc.newPage();
        await sqlPage.goto(`${origin}/data/workspace/sql`);
        const editor = sqlPage.locator('[data-slot="sql-editor-screen"]');
        const sql = "select segment from customers";
        await editor.getByRole("textbox", { name: "SQL" }).fill(sql);
        const querying = posted(sqlPage, "data.query");
        await editor.getByRole("button", { name: /^Run/ }).click();
        const badColumn = await querying;
        const { error } = await badColumn.json();
        expect(badColumn.status()).toBe(400);
        expect(badColumn.request().postDataJSON()).toMatchObject({
          rdb,
          branch: "original",
          local_changes: [],
          sql,
        });
        expect(error).toMatchObject({
          code: "sql_error",
          message: 'column "segment" does not exist',
          details: { sqlstate: "42703", line: 1 },
        });
        const result = editor.locator('[data-slot="sql-result"]');
        await expect(
          result.getByText(error.message, { exact: true }),
        ).toBeVisible();
        await expect(result.getByText("Line 1", { exact: true })).toBeVisible();
        await sqlPage.screenshot({
          path: info.outputPath("reader-missing-column.png"),
        });

        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              preparedEdits: "row.beginEdit → row.update → local.data.record",
              readerRole: readerDatabase.my_role ?? null,
              readerNavigations,
              tableEvents: [...tableEvents()].map((event) => JSON.parse(event)),
              accepted: [first.accepted, second.accepted],
              history: applied.map(({ id, actor, source, changes }) => ({
                id,
                actor: actor.id,
                source,
                changes: changes.map((change) =>
                  change.op === "update"
                    ? {
                        id: change.id,
                        version: change.version,
                        originalRowId: change.originalRowId,
                      }
                    : { id: change.id, version: change.version },
                ),
              })),
              conflict: conflict.conflicts,
              issue: {
                identifier: issue.identifier,
                threadId: issue.threadId,
                moved: fifth.id,
                originalRowId: fifth.originalRowId,
              },
              originalValues: ["Renamed customer", "inactive", "active"],
              applyAttempts: applyAttempts(),
              missingColumn: { status: badColumn.status(), error },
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
    { readerIsMember: true, liveEvents: true },
  );
});
