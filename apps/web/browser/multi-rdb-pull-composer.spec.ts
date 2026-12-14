import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { withMultiRdbDevicePull } from "../../../tests/e2e/multi-rdb-device-pull.fixture.mjs";
import { listen } from "../../local/src/http.ts";
import { attachEvents } from "../../server/src/realtime.ts";
import { webClient } from "../../server/src/web-client.ts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import {
  addExternalIssueOrder,
  warehouseOrdersPath,
} from "./external-table-issue-insert";

test("12.5 records an external Issue row and opens both RDB diffs from one submission", async ({
  browser,
}, info) => {
  const cleanup: (() => void | Promise<void>)[] = [];
  try {
    await withMultiRdbDevicePull(
      { after: (dispose: () => void | Promise<void>) => cleanup.push(dispose) },
      async ({
        a,
        b,
        command,
        databaseDir,
        db,
        external,
        host,
        invoke,
        registry,
        restart,
        secret,
        stageIssue,
        transport,
        workspace,
      }) => {
        const { origin, server } = transport;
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
        // Seed the private owner so B can revoke A through the real membership command.
        await db.$client.begin(async (sql) => {
          await sql`update work_system_internal.external_rdb set private=true, owner_id=${b.id} where id=${external}`;
          await sql`insert into work_system_internal.external_rdb_member (rdb_id, member_id) values (${external}, ${a.id}) on conflict do nothing`;
        });
        const issue = await stageIssue({ stageOrder: false });
        const { identifier: issueKey } = await invoke(a, "projects.issue.get", {
          threadId: issue.issueId,
        });
        const authorLocal = await listen(origin, command);
        const aContext = await browser.newContext();
        const bContext = await browser.newContext();
        try {
          const A = await openSession(
            aContext,
            origin,
            a.state.headers,
            authorLocal.discovery,
          );
          const B = await openSession(bContext, origin, b.state.headers);
          const inserts: unknown[] = [];
          const records: unknown[] = [];
          const uploads: unknown[] = [];
          A.on("request", (request) => {
            if (request.method() !== "POST") return;
            if (request.url().endsWith("/row.insert"))
              inserts.push(request.postDataJSON());
            if (request.url().endsWith("/local.data.record"))
              records.push(request.postDataJSON());
            if (request.url().endsWith("/local.data.upload"))
              uploads.push(request.postDataJSON());
          });
          const customer = A.getByRole("checkbox", {
            name: "Include customers",
            exact: true,
          });
          const order = A.getByRole("checkbox", {
            name: "Include orders",
            exact: true,
          });
          async function openComposer() {
            await A.getByRole("textbox", { name: "Reply..." }).click();
            await A.getByRole("tab", { name: "PR", exact: true }).click();
            await expect(customer).toBeChecked();
            await expect(order).toBeChecked();
          }
          expect((await issue.snapshot(external)).changes).toEqual([]);
          await Promise.all([
            A.goto(origin + warehouseOrdersPath),
            B.goto(origin + warehouseOrdersPath),
          ]);
          const original = B.locator('[data-slot="data-grid"]').getByRole(
            "table",
          );
          await expect(original).toHaveAttribute("aria-rowcount", "3");
          await addExternalIssueOrder(
            A,
            { issueIdentifier: issueKey, id: "4", label: "reviewed order" },
            async (dialog) => {
              for (const width of [1424, 710, 480]) {
                await A.setViewportSize({ width, height: 820 });
                await expect(dialog).toBeVisible();
                await A.screenshot({
                  path: info.outputPath(`insert-${width}.png`),
                });
              }
              await previewDarkTokens(A, true);
              await expect(
                dialog.getByRole("button", { name: "Insert", exact: true }),
              ).toBeEnabled();
              await A.screenshot({
                path: info.outputPath("insert-480-dark.png"),
              });
              await previewDarkTokens(A, false);
              await A.setViewportSize({ width: 1424, height: 820 });
            },
          );
          expect(inserts).toEqual([
            {
              rdb: external,
              schema: "sales",
              table: "orders",
              branch: issue.issueId,
              local_changes: [],
              values: { id: "4", label: "reviewed order" },
            },
          ]);
          expect(records).toHaveLength(1);
          const saved = await issue.snapshot(external);
          expect(saved.changes).toHaveLength(1);
          const [recorded] = saved.changes;
          expect(recorded).toMatchObject({
            op: "insert",
            version: 1,
            rdbId: external,
            schemaName: "sales",
            tableName: "orders",
            after: { id: { text: "4" }, label: { text: "reviewed order" } },
          });
          await restart();
          await A.reload();
          await expect(
            A.getByText("reviewed order", { exact: true }),
          ).toBeVisible();
          expect((await issue.snapshot(external)).changes).toEqual(
            saved.changes,
          );
          const deviceOrder = {
            rdb: external,
            branch: issue.issueId,
            id: recorded.id,
            version: recorded.version,
            targetId: recorded.targetId,
            insertRequests: inserts.length,
            recordRequests: records.length,
            readerOriginalRows: 3,
          };
          await writeFile(
            info.outputPath("device-order.json"),
            JSON.stringify(deviceOrder),
          );
          await expect(original).toHaveAttribute("aria-rowcount", "3");
          await expect(
            B.getByText("reviewed order", { exact: true }),
          ).toHaveCount(0);
          await A.getByRole("button", {
            name: "Review changes",
            exact: true,
          }).click();
          const ordersDiff = A.locator('[data-slot="local-changes-screen"]');
          await expect(
            ordersDiff.getByText("reviewed order", { exact: true }),
          ).toBeVisible();
          await A.screenshot({
            path: info.outputPath("device-review-changes.png"),
          });
          await ordersDiff
            .getByRole("button", { name: "Open issue", exact: true })
            .click();
          await openComposer();
          await customer.click();
          await order.click();
          await expect(customer).not.toBeChecked();
          await expect(order).not.toBeChecked();
          await customer.click();
          await order.click();
          await expect(customer).toBeChecked();
          await expect(order).toBeChecked();
          await A.getByRole("textbox", { name: "Reply..." }).fill(
            "Review customers and Warehouse orders",
          );
          const ready = A.getByRole("tab", {
            name: "Ready for review",
            exact: true,
          });
          await ready.click();
          await expect(ready).toHaveAttribute("aria-selected", "true");
          await A.screenshot({ path: info.outputPath("composer.png") });
          const uploading = A.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              response.url().endsWith("/local.data.upload"),
          );
          const plan = await issue.plan();
          expect(plan.selections.find(({ rdb }) => rdb === external)).toEqual({
            rdb: external,
            baseHash: saved.hash,
            targetIds: [recorded.targetId],
          });
          await A.getByRole("button", { name: "Send", exact: true }).click();
          const receiptResponse = await uploading;
          expect(receiptResponse.ok()).toBe(true);
          expect(uploads).toEqual([
            expect.objectContaining({
              branch: issue.issueId,
              expectedWorkspaceId: workspace,
              expectedMemberId: a.id,
              destination: "create_pull_request",
              draft: false,
              selections: expect.arrayContaining(plan.selections),
            }),
          ]);
          expect(uploads[0]).toHaveProperty("selections.length", 2);
          expect(uploads[0]).not.toHaveProperty("rdb");
          const receipt = dataUploadReceipt.parse(await receiptResponse.json());
          expect(receipt.accepted).toHaveLength(2);
          expect(receipt.accepted).toContainEqual({
            id: recorded.id,
            version: recorded.version,
          });
          await expect(
            A.getByText("No file changes", { exact: true }),
          ).toBeVisible();
          await B.goto(`${origin}/#/pull-request/${receipt.requestId}`);
          const readerChanges = B.getByRole("region", {
            name: "Data changes",
            exact: true,
          });
          const diff = B.locator('[data-slot="data-diff"]');
          await readerChanges
            .getByRole("button", {
              name: "customers",
              exact: true,
            })
            .click();
          await expect(diff).toContainText("reviewed update");
          await B.screenshot({ path: info.outputPath("customers.png") });
          await readerChanges
            .getByRole("button", { name: "orders", exact: true })
            .click();
          await expect(diff).toContainText("reviewed order");
          await B.screenshot({ path: info.outputPath("orders.png") });
          const next = await stageIssue({ orderId: "5" });
          await A.goto(`${origin}/#/thread/${next.issueId}`);
          await openComposer();
          const { identifier } = await invoke(a, "projects.issue.get", {
            threadId: next.issueId,
          });
          const deviceDiff = await aContext.newPage();
          await deviceDiff.goto(
            `${origin}/data/warehouse/local-changes/${encodeURIComponent(identifier)}`,
          );
          await expect(deviceDiff.getByText("reviewed order")).toBeVisible();
          await deviceDiff.screenshot({
            path: info.outputPath("device-orders.png"),
          });
          await invoke(b, "rdb.removeMember", {
            rdbId: external,
            memberId: a.id,
          });
          await expect(order).toHaveCount(0);
          await expect(customer).toBeChecked();
          await expect(
            A.getByRole("region", { name: "Data changes" }),
          ).not.toContainText("Warehouse");
          await expect(
            deviceDiff.getByText(
              "This page doesn't exist or you don't have access.",
              {
                exact: true,
              },
            ),
          ).toBeVisible();
          await expect(deviceDiff.getByText("reviewed order")).toHaveCount(0);
          await A.screenshot({
            path: info.outputPath("composer-after-revocation.png"),
          });
          expect((await next.snapshot(external)).changes).toHaveLength(1);
          expect(uploads).toHaveLength(1);
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify({
              completedAt: new Date().toISOString(),
              issueId: issue.issueId,
              pullId: receipt.requestId,
              dataVersion: receipt.dataVersion,
              accepted: receipt.accepted,
              deviceOrder,
              selections: plan.selections,
              revoked: { memberId: a.id, rdb: external },
            }),
          );
        } finally {
          await Promise.all([aContext.close(), bContext.close()]);
          await new Promise<void>((resolve) =>
            authorLocal.server.close(() => resolve()),
          );
        }
      },
      { stoppable: false },
    );
  } finally {
    for (const dispose of cleanup.reverse()) await dispose();
  }
});
