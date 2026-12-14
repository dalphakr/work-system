import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { issueCommands } from "@work-system/protocol/projects";
import { withMultiRdbDevicePull } from "../../../tests/e2e/multi-rdb-device-pull.fixture.mjs";
import { attachEvents } from "../../server/src/realtime";
import { webClient } from "../../server/src/web-client";
import { openSession } from "./device-data-session";

test("12.5–12.6 Apply the failed RDB once and complete the data-only PR", async ({
  browser,
}, info) => {
  const cleanup: (() => void | Promise<void>)[] = [];
  try {
    await withMultiRdbDevicePull(
      { after: (dispose: () => void | Promise<void>) => cleanup.push(dispose) },
      async ({
        a,
        b,
        transport,
        invoke,
        db,
        databaseDir,
        host,
        registry,
        secret,
        warehouse,
        workspace,
        external,
        customers,
        orders,
        stageIssue,
      }) => {
        const { origin, server, beforeNextCommand } = transport;
        const site = await webClient(
          process.env.WORK_SYSTEM_PARTIAL_DATA_PULL_WEB_DIST ??
            fileURLToPath(new URL("../dist/", import.meta.url)),
          join(databaseDir, "web-assets"),
        );
        const { getRequestListener } = createRequire(
          new URL("../../server/package.json", import.meta.url),
        )("@hono/node-server");
        const servePage = getRequestListener(site.fetch);
        const [serveCommands] = server.listeners("request");
        server.off("request", serveCommands);
        server.on("request", (req, res) =>
          req.method === "GET" && !req.url?.startsWith("/api/")
            ? servePage(req, res)
            : serveCommands(req, res),
        );
        cleanup.push(attachEvents(server, db, registry, secret, host.listen));
        const issue = await stageIssue({
          title: "Review customers and orders",
        });
        const { pullId, dataVersion, accepted } = await issue.publish();
        expect(accepted).toHaveLength(2);
        await issue.approve({ pullId, dataVersion });

        const aContext = await browser.newContext();
        const bContext = await browser.newContext();
        const startRetry = Promise.withResolvers<void>();
        try {
          const A = await openSession(aContext, origin, a.state.headers);
          const B = await openSession(bContext, origin, b.state.headers);
          const issuePage = await bContext.newPage();
          const pull = `${origin}/#/pull-request/${pullId}`;
          const issueUrl = `${origin}/#/thread/${issue.issueId}`;
          const dataSummary = async () =>
            dataPullCommands.get.output.parse(
              await invoke(b, dataPullCommands.get.name, {
                pullRequestId: pullId,
                includeReviewState: true,
              }),
            );
          const originals = async () =>
            (await customers.original()).map(({ values }) => [
              values.id,
              values.status,
            ]);
          const readOrders = async () =>
            (await invoke(b, "table.rows", orders)).rows.map(({ values }) => [
              values.id,
              values.label,
            ]);
          const customerHistory = async () =>
            dataHistoryCommands.list.output
              .parse(
                await invoke(b, dataHistoryCommands.list.name, customers.addr),
              )
              .items.filter((item) => item.pullRequest?.id === pullId);
          const readIssue = async () =>
            issueCommands.get.output.parse(
              await invoke(b, issueCommands.get.name, {
                threadId: issue.issueId,
              }),
            );
          const initialCustomers = await originals();
          const initialOrders = await readOrders();
          const initialIssue = (await readIssue()).status;
          expect(initialIssue).not.toBe("completed");
          expect(initialCustomers).toContainEqual(["2", "active"]);
          expect(initialOrders).toHaveLength(3);
          expect(await customerHistory()).toHaveLength(0);

          await Promise.all([
            A.goto(pull),
            B.goto(pull),
            issuePage.goto(issueUrl),
          ]);
          const issueStatus = issuePage
            .locator('[data-slot="issue-item"]')
            .locator('[aria-label^="Status:"]');
          await expect(issueStatus).toBeVisible();
          const initialStatusText =
            await issueStatus.getAttribute("aria-label");
          expect(initialStatusText).not.toBe("Status: Completed");
          await A.getByRole("button", {
            name: "customers",
            exact: true,
          }).click();
          await expect(
            A.getByText(`Data version ${dataVersion}`, { exact: true }),
          ).toBeVisible();
          const merge = A.getByRole("button", {
            name: "Merge pull request",
            exact: true,
          });
          const requestBody = {
            pullRequestId: pullId,
            expectedDataVersion: dataVersion,
          };
          const mergePath = "/api/commands/pullRequest.merge";
          const attempts: unknown[] = [];
          A.on("request", (request) => {
            if (new URL(request.url()).pathname === mergePath)
              attempts.push(request.postDataJSON());
          });
          await expect(merge).toBeEnabled();
          const pg = db.$client;
          const gate = await pg.reserve();
          const merging = A.waitForResponse(
            (response) => new URL(response.url()).pathname === mergePath,
          );
          try {
            // Same isolated witness gate as the server's DR-23 test.
            await gate`select pg_advisory_lock(12051206)`;
            await pg`create function public.qa_hold_witness() returns trigger language plpgsql as $$begin perform pg_advisory_xact_lock(12051206); return new; end$$`;
            await pg`create trigger qa_hold_witness before update of witness on work_system_internal.data_pull_rdb_apply for each row when (new.witness is not null) execute function public.qa_hold_witness()`;
            await merge.click();
            await expect
              .poll(async () => {
                const rows =
                  await pg`select id from work_system_internal.data_pull_history where pull_id=${pullId} and rdb_id=${workspace}`;
                return rows.length;
              })
              .toBe(1);
            await warehouse.stop();
          } finally {
            await gate`select pg_advisory_unlock(12051206)`;
            gate.release();
          }
          const first = await merging;
          expect(first.status()).toBe(409);
          expect(await first.json()).toMatchObject({
            error: {
              code: "not_mergeable",
              message: "Couldn't apply data to Warehouse",
            },
          });
          expect(first.request().postDataJSON()).toEqual(requestBody);
          await expect(
            A.getByText("Applied to Workspace", { exact: true }),
          ).toBeVisible();
          const warehouseStatus = A.locator(
            '[data-slot="data-changes-status"]',
          ).filter({ hasText: "Warehouse" });
          await expect(warehouseStatus.getByText("Not applied")).toBeVisible();
          const failure = A.locator('[data-slot="merge-failure"]');
          await expect(failure).toContainText(
            "Couldn't apply data to Warehouse",
          );
          await expect(B.locator('[data-slot="merge-failure"]')).toHaveCount(0);
          await expect(issueStatus).toHaveAttribute(
            "aria-label",
            initialStatusText,
          );
          const partial = await dataSummary();
          expect(partial.reviewState?.state).toBe("open");
          expect((await readIssue()).status).toBe(initialIssue);
          const applied = partial.databases.find(
            (entry) => entry.access === "visible" && entry.rdbId === workspace,
          );
          const failed = partial.databases.find(
            (entry) => entry.access === "visible" && entry.rdbId === external,
          );
          expect(applied).toMatchObject({
            state: "applied",
            applyId: expect.any(String),
          });
          expect(failed).toMatchObject({ state: "failed" });
          if (applied?.access !== "visible")
            throw new Error("Missing applied RDB.");
          const partialCustomers = initialCustomers.map(([id, status]) => [
            id,
            id === "2" ? "reviewed update" : status,
          ]);
          expect(await originals()).toEqual(partialCustomers);
          const partialHistory = await customerHistory();
          expect(partialHistory).toHaveLength(1);
          expect(partialHistory[0].id).toBe(applied.applyId);
          await A.screenshot({ path: info.outputPath("partly-applied.png") });
          await issuePage.screenshot({
            path: info.outputPath("issue-still-open.png"),
          });

          await warehouse.start();
          expect(await readOrders()).toEqual(initialOrders);
          const retry = failure.getByRole("button", {
            name: "Try again",
            exact: true,
          });
          await expect(retry).toBeEnabled();
          beforeNextCommand(
            dataPullCommands.merge.name,
            () => startRetry.promise,
          );
          const retryResponse = A.waitForResponse(
            (response) => new URL(response.url()).pathname === mergePath,
          );
          try {
            await retry.dblclick();
          } finally {
            startRetry.resolve();
          }
          expect((await retryResponse).ok()).toBe(true);
          await expect(
            A.locator('[data-slot="pr-status"]').getByText("Merged", {
              exact: true,
            }),
          ).toBeVisible();
          await expect(issueStatus).toHaveAttribute(
            "aria-label",
            "Status: Completed",
          );
          expect((await readIssue()).status).toBe("completed");
          const after = await dataSummary();
          expect(after.reviewState?.state).toBe("merged");
          expect(after.databases).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                rdbId: workspace,
                state: "applied",
                applyId: applied.applyId,
              }),
              expect.objectContaining({ rdbId: external, state: "applied" }),
            ]),
          );
          expect(await originals()).toEqual(partialCustomers);
          expect(await customerHistory()).toEqual(partialHistory);
          const finalOrders = await readOrders();
          expect(finalOrders).toHaveLength(initialOrders.length + 1);
          expect(finalOrders).toEqual(
            expect.arrayContaining([...initialOrders, ["4", "reviewed order"]]),
          );
          expect(attempts).toEqual([requestBody, requestBody]);
          await A.screenshot({ path: info.outputPath("merged.png") });
          await issuePage.screenshot({
            path: info.outputPath("issue-completed.png"),
          });
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify({
              pullId,
              dataVersion,
              firstStatus: first.status(),
              attempts,
              customersApplyIdBeforeAndAfter: applied.applyId,
              warehouseRowsBeforeAndAfter: [
                initialOrders.length,
                finalOrders.length,
              ],
              orderId: "4",
              issueStates: [initialIssue, "completed"],
            }),
          );
        } finally {
          startRetry.resolve();
          await Promise.all([aContext.close(), bContext.close()]);
        }
      },
    );
  } finally {
    for (const dispose of cleanup.reverse()) await dispose();
  }
});
