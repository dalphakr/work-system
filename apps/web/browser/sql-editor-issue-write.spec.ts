import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { executeData } from "@work-system/protocol/data-execute";
import { recordDeviceChanges } from "@work-system/protocol/device-data";
import { postId } from "../../../apps/local/src/post-id";
import { createReviewedCustomers } from "../../../tests/e2e/reviewed-customers.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const editor = (page: Page) => page.locator('[data-slot="sql-editor-screen"]');
const result = (page: Page) => editor(page).locator('[data-slot="sql-result"]');
const sql = (page: Page) => editor(page).getByRole("textbox", { name: "SQL" });
const run = (page: Page) => editor(page).getByRole("button", { name: /^Run/ });
const updateSegment = "update customers set segment = 'smb'";
const updateAndRead = `${updateSegment};\nselect segment from customers order by id`;

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/commands/${command}`) &&
      response.request().method() === "POST",
  );
}

test("08 3.1 calculates the Issue's SQL update and records the displayed changes once", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const {
        a,
        b,
        author,
        reader,
        branch: prepBranch,
        db,
        rdb,
        channelId,
        origin,
        invoke,
        prepareRowTracking,
      } = fixture;
      const makeScope = (branch: string) => ({
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      });
      async function local(name: string, args: unknown) {
        const response = await fetch(
          `${author.discovery.baseUrl}/api/commands/${name}`,
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: `Bearer ${author.discovery.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(args),
          },
        );
        expect(response.ok, `${name}: ${await response.clone().text()}`).toBe(
          true,
        );
        return response.json();
      }
      const { addr, relationOid, rows, original } =
        await createReviewedCustomers({
          a,
          b,
          base: { rdb, branch: prepBranch },
          invoke,
          scope: makeScope(prepBranch),
          snapshot: () => author.list(),
          command: local,
        });
      await prepareRowTracking("customers");
      const issue = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Segment customers",
        body: "Edit the reviewed customers",
      });
      const branch = issue.threadId;
      const editIssue = await invoke(a, "projects.issue.get", {
        threadId: branch,
      });
      const snapshot = () => author.list(branch);
      const scope = makeScope(branch);
      const rowKey = rows[1].rowKey;
      expect(rowKey).not.toBeNull();
      const rowInput = {
        ...addr,
        branch,
        row_key: rowKey,
        relationOid,
        local_changes: [],
      };
      const observed = await invoke(a, "row.beginEdit", rowInput);
      const update = await invoke(a, "row.update", {
        ...rowInput,
        before: observed.before,
        originalRowId: observed.originalRowId,
        values: { status: "inactive" },
      });
      async function record(changes: unknown) {
        return local("local.data.record", {
          ...scope,
          requestId: postId(),
          baseHash: (await snapshot()).hash,
          changes,
        });
      }
      await record(update.changes);
      const column = await invoke(a, "table.alter", {
        ...addr,
        branch,
        local_changes: (await snapshot()).changes,
        addColumn: { name: "segment", type: "text" },
      });
      await record(column.changes);
      const initial = await snapshot();
      expect(initial.changes).toHaveLength(2);

      const contexts = await Promise.all([
        browser.newContext(),
        browser.newContext(),
      ]);
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);
        const recordRequests: unknown[] = [];
        A.on("request", (request) => {
          if (
            request.url().endsWith("/api/commands/local.data.record") &&
            request.method() === "POST"
          )
            recordRequests.push(request.postDataJSON());
        });
        const executeRequests: unknown[] = [];
        A.on("request", (request) => {
          if (
            request.url().endsWith("/api/commands/data.execute") &&
            request.method() === "POST"
          )
            executeRequests.push(request.postDataJSON());
        });
        await A.goto(
          `${origin}/data/workspace/schemas/public/tables/customers?branch=${editIssue.identifier}`,
        );
        await A.locator("[data-frame-menu-header]")
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Open in SQL editor" }).click();
        await expect(
          editor(A)
            .getByText(editIssue.identifier, { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();

        await sql(A).fill(`${updateSegment};\nselect 1/0`);
        const failed = posted(A, "data.execute");
        await run(A).click();
        expect((await (await failed).json()).error.code).toBe("sql_error");
        await expect(result(A).getByText(/division by zero/i)).toBeVisible();
        expect(await snapshot()).toEqual(initial);
        expect(recordRequests).toHaveLength(0);

        await sql(A).fill(updateAndRead);
        const blocker = await db.$client.reserve();
        try {
          // Hold the signed viewer after the execute command is dispatched.
          await A.route(
            "**/api/commands/data.execute",
            async (route) => {
              await blocker`begin`;
              await blocker`lock table work_system_internal.sql_viewer_key in access exclusive mode`;
              await route.continue();
            },
            { times: 1 },
          );
          const executing = posted(A, "data.execute");
          await run(A).click();
          await expect
            .poll(async () => {
              const [{ waiting }] =
                await db.$client`select exists(select from pg_locks where relation='work_system_internal.sql_viewer_key'::regclass and not granted) as waiting`;
              return waiting;
            })
            .toBe(true);
          const canceled = posted(A, "data.cancel");
          await result(A)
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          const cancel = await canceled;
          expect(cancel.ok()).toBe(true);
          expect(cancel.request().postDataJSON()).toEqual({
            query_id: executeData.input.parse(executeRequests[1]).query_id,
          });
          expect((await (await executing).json()).error.code).toBe(
            "query_cancelled",
          );
          await expect(result(A).getByText("Query canceled.")).toBeVisible();
          expect(await snapshot()).toEqual(initial);
          expect(recordRequests).toHaveLength(0);
        } finally {
          await blocker`rollback`;
          blocker.release();
        }

        const recordRoute = "**/api/commands/local.data.record";
        let recordAck: number | undefined;
        let dropReply = () => {};
        const allowDrop = new Promise<void>((resolve) => {
          dropReply = resolve;
        });
        try {
          await A.route(recordRoute, async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            const response = await route.fetch();
            recordAck = response.status();
            await allowDrop;
            await route.abort("failed");
          });
          await result(A).getByRole("button", { name: "Run again" }).click();
          await expect.poll(() => recordAck).toBe(200);
          await expect(
            result(A).getByRole("button", { name: "Cancel", exact: true }),
          ).toHaveCount(0);
          await expect(result(A).getByText(/changes added/i)).toHaveCount(0);
        } finally {
          dropReply();
        }
        await expect(
          result(A).getByText(/Couldn't confirm the changes were recorded/),
        ).toBeVisible();
        await A.unroute(recordRoute);
        const written = await snapshot();
        expect(written.hash).not.toBe(initial.hash);
        expect(
          written.changes.filter((change) => change.op === "update"),
        ).toHaveLength(5);
        expect(written.changes).toHaveLength(6);
        const firstRecord = recordDeviceChanges.parse(recordRequests[0]);
        expect(firstRecord).toMatchObject({ ...scope, baseHash: initial.hash });
        expect(firstRecord.changes).toHaveLength(5);
        expect(firstRecord.changes).toContainEqual(
          expect.objectContaining({
            originalRowId: observed.originalRowId,
            before: expect.objectContaining({
              status: { type: "text", text: "inactive" },
            }),
            after: { segment: { type: "text", text: "smb" } },
          }),
        );
        expect(executeData.input.parse(executeRequests[2])).toMatchObject({
          branch,
          rdb,
          local_changes: initial.changes,
          sql: updateAndRead,
        });

        const retried = posted(A, "local.data.record");
        await run(A).click();
        expect((await retried).ok()).toBe(true);
        expect(recordRequests).toEqual([firstRecord, firstRecord]);
        expect(executeRequests).toHaveLength(3);
        expect(await snapshot()).toEqual(written);
        await expect(
          result(A).getByText("5 changes added to local changes"),
        ).toBeVisible();
        await expect(
          result(A).getByText(
            `Add them to a pull request on ${editIssue.identifier}.`,
          ),
        ).toBeVisible();
        await expect(result(A).getByRole("cell")).toHaveText(
          Array(5).fill("smb"),
        );
        await expect(result(A).getByText(/^5 rows ·/)).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(
            result(A).getByRole("button", { name: "Review changes" }),
          ).toBeInViewport({ ratio: 1 });
          await A.screenshot({
            path: info.outputPath(`sql-write-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        await B.goto(`${origin}/data/workspace/sql`);
        await sql(B).fill("select segment from customers");
        const originalRead = posted(B, "data.query");
        await run(B).click();
        const deniedColumn = await originalRead;
        expect(deniedColumn.status()).toBe(400);
        expect(deniedColumn.request().postDataJSON()).toMatchObject({
          rdb,
          branch: "original",
          local_changes: [],
          sql: "select segment from customers",
        });
        const { error } = await deniedColumn.json();
        expect(error).toMatchObject({
          code: "sql_error",
          message: 'column "segment" does not exist',
          details: { sqlstate: "42703", line: 1 },
        });
        await expect(
          result(B).getByText(error.message, { exact: true }),
        ).toBeVisible();
        await expect(
          result(B).getByText("Line 1", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("sql-original-missing-column.png"),
        });
        const originalTable = await invoke(b, "table.describe", addr);
        expect(
          originalTable.columns.map((column: { name: string }) => column.name),
        ).not.toContain("segment");
        expect(await original()).toEqual(rows);

        const editorUrl = A.url();
        await result(A).getByRole("button", { name: "Review changes" }).click();
        await expect(
          A.getByRole("button", { name: "Open issue", exact: true }),
        ).toBeVisible();
        await expect(
          A.getByText("customers", { exact: true }).first(),
        ).toBeVisible();
        await A.goto(editorUrl);
        await expect(sql(A)).toHaveValue(updateAndRead);
        const noop = posted(A, "data.execute");
        await run(A).click();
        expect(
          executeData.output.parse(await (await noop).json()).changes,
        ).toHaveLength(0);
        await expect(
          result(A).getByText("0 changes added to local changes"),
        ).toBeVisible();
        await expect(
          result(A).getByRole("button", { name: "Review changes" }),
        ).toHaveCount(0);
        await expect(
          result(A).getByText(/Add them to a pull request/),
        ).toHaveCount(0);
        expect(recordRequests).toHaveLength(2);
        expect(await snapshot()).toEqual(written);
        const staleSql =
          "update customers set segment = 'mid-market' where id = 1";
        let resumeExecute = () => {};
        const allowExecute = new Promise<void>((resolve) => {
          resumeExecute = resolve;
        });
        let calculated = false;
        await A.route(
          "**/api/commands/data.execute",
          async (route) => {
            const response = await route.fetch();
            calculated = response.ok();
            await allowExecute;
            await route.fulfill({ response });
          },
          { times: 1 },
        );
        const staleRecord = posted(A, "local.data.record");
        let concurrent: Awaited<ReturnType<typeof snapshot>>;
        try {
          await sql(A).fill(staleSql);
          await run(A).click();
          await expect.poll(() => calculated).toBe(true);
          const concurrentEdit = await invoke(a, "data.execute", {
            rdb,
            branch,
            query_id: postId(),
            local_changes: (await snapshot()).changes,
            sql: "update customers set segment = 'enterprise' where id = 2",
          });
          expect(concurrentEdit.changes).toHaveLength(1);
          await record(concurrentEdit.changes);
          concurrent = await snapshot();
        } finally {
          resumeExecute();
        }
        expect((await staleRecord).status()).toBe(409);
        await expect(
          result(A).getByText(/Local changes have changed/),
        ).toBeVisible();
        expect(await snapshot()).toEqual(concurrent);
        expect(recordDeviceChanges.parse(recordRequests[2]).baseHash).toBe(
          written.hash,
        );
        expect(concurrent.hash).not.toBe(written.hash);
        expect(await original()).toEqual(rows);

        await writeFile(
          info.outputPath("sql-write-receipt.json"),
          JSON.stringify(
            {
              author: a.id,
              originalReader: b.id,
              rdb,
              branch,
              issue: editIssue.identifier,
              queryIds: executeRequests.map(
                (input) => executeData.input.parse(input).query_id,
              ),
              requestId: firstRecord.requestId,
              baseHash: initial.hash,
              finalHash: written.hash,
              recordedRows: firstRecord.changes.length,
              sameRequestAttempts: 2,
              staleRecordStatus: 409,
              concurrentHash: concurrent.hash,
              recordAck,
              canceledCode: "query_cancelled",
              originalColumnMissing: true,
              originalColumnQuery: {
                status: deniedColumn.status(),
                code: error.code,
                message: error.message,
                details: error.details,
              },
              zeroChangesRecorded: 0,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { readerIsMember: true },
  );
});
