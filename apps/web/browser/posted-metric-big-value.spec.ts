import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

// Same published metric and original amount as the #1763 HTTP integration.
const revenue = `base: public.orders
date: placed
dimensions:
  day: placed
metrics:
  revenue:
    sql: sum(amount)
    label: Revenue
    description: Paid orders
`;
const declaration = '{% big_value metric="revenue" /%}';
const metricPath = "/api/commands/docQuery.runMetric";

test("10.5 both readers see the published metric and a revoked reader loses its value", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      db,
      rdb,
      origin,
      channelId,
      invoke,
      setDatabasePrivate,
      setRequireReview,
    }) => {
      const pg = db.$client;
      await setDatabasePrivate(true);
      await setRequireReview(false);
      const contexts = [];
      const release = Promise.withResolvers<void>();
      try {
        await pg.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`create table public.orders (id bigint primary key, placed date, amount numeric)`;
          await tx`insert into public.orders values (1, '2026-11-30', 9)`;
        });
        const {
          changes: [draft],
        } = await invoke(a, "metricView.save", {
          rdb,
          branch: "original",
          local_changes: [],
          name: "Orders",
          yaml: revenue,
        });
        const { branch, ...fields } = draft;
        expect(branch).toBe("original");
        const [{ request, target }] = await pg`
          select uuidv7() request, uuidv7() target
        `;
        const saved = await invoke(a, "data.apply", {
          rdb,
          requestId: request,
          dataChanges: [
            {
              ...fields,
              id: randomUUID(),
              version: 1,
              seq: 1,
              targetId: target,
              recordedBy: a.id,
              recordedAgent: null,
              recordedAt: new Date().toISOString(),
            },
          ],
        });
        expect(saved.state).toBe("applied");
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body: declaration,
        });
        const readers = [];
        for (const [role, member] of [
          ["author", a],
          ["reader", b],
        ] as const) {
          const { thread } = await invoke(member, "thread.get", { threadId });
          expect(thread.body).toBe(declaration);
          const [{ id }] = await pg`select uuidv7() id`;
          const sum = await invoke(member, "metric.query", {
            rdb,
            query_id: id,
            metrics: ["revenue"],
            branch: "original",
            local_changes: [],
          });
          expect(sum.rows).toEqual([["9"]]);

          const context = await browser.newContext({
            viewport: { width: 1424, height: 900 },
          });
          contexts.push(context);
          const page = await openSession(context, origin, member.state.headers);
          const metricRequests: unknown[] = [];
          page.on("request", (request) => {
            if (new URL(request.url()).pathname === metricPath)
              metricRequests.push(request.postDataJSON());
          });
          await page.goto(`${origin}/#/thread/${threadId}`);
          const root = page.locator(`[data-conversation-thread="${threadId}"]`);
          const value = root
            .locator('[data-slot="evidence-component"]')
            .getByText("9", { exact: true });
          await expect(value).toBeVisible();
          await expect(
            root.getByText(declaration, { exact: true }),
          ).toHaveCount(0);
          expect(metricRequests).toContainEqual({
            source: { kind: "thread", threadId },
            metric: "revenue",
            query_id: expect.any(String),
          });
          await page.screenshot({ path: info.outputPath(`${role}-total.png`) });
          readers.push({ page, root, value, id: member.id, metricRequests });
        }
        const [author, reader] = readers;
        let delayed: { status: number; value?: unknown } | undefined;
        let lateDelivery: "fulfilled" | "canceled" | undefined;
        let holdNext = true;
        await reader.page.route(`**${metricPath}`, async (route) => {
          if (!holdNext) return route.continue();
          holdNext = false;
          const response = await route.fetch();
          const { value } = await response.json();
          delayed = { status: response.status(), value };
          await release.promise;
          try {
            await route.fulfill({ response });
            lateDelivery = "fulfilled";
          } catch {
            lateDelivery = "canceled";
          }
        });
        // Ask the open page to recheck access while the real server can still read the post.
        await reader.page.evaluate(() =>
          window.dispatchEvent(new Event("work-system:history-access-changed")),
        );
        await expect.poll(() => delayed).toEqual({ status: 200, value: "9" });

        const denied = reader.page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === metricPath &&
            response.status() === 404,
        );
        await invoke(b, "rdb.leave", { rdbId: rdb });
        expect((await denied).status()).toBe(404);
        const warning = reader.root.getByText(
          "Database not found or you don't have access.",
          { exact: true },
        );
        await expect(warning).toBeVisible();
        await expect(reader.value).toHaveCount(0);
        release.resolve();
        await expect.poll(() => lateDelivery).toBeDefined();
        await expect(warning).toBeVisible();
        await expect(reader.value).toHaveCount(0);
        await expect(author.value).toBeVisible();
        expect((await invoke(b, "thread.get", { threadId })).thread.body).toBe(
          declaration,
        );
        await reader.page.screenshot({
          path: info.outputPath("reader-revoked.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              threadId,
              rdb,
              declaration,
              readers: readers.map(({ id, metricRequests }) => ({
                id,
                metricRequests,
              })),
              sourceTotals: { author: "9", reader: "9" },
              revokedStatus: 404,
              delayed,
              lateDelivery,
            },
            null,
            2,
          ),
        );
      } finally {
        release.resolve();
        await Promise.all(contexts.map((context) => context.close()));
        await setDatabasePrivate(false);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
