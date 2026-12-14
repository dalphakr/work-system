import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect, type Page, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { checkExternalDatabases } from "../../server/src/modules/structured-data/external-rdb-health";
import { openStoppableExternalRdbFixture } from "../../server/test/external-rdb-outage.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const sql = "select id,label from sales.orders order by id";
const body = ["```sql orders connection=warehouse", sql, "```"].join("\n");

function waitForQuery(page: Page, threadId: string, fresh: boolean) {
  return page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/commands/docQuery.run")) return false;
    const input = runDocQuery.input.parse(response.request().postDataJSON());
    return input.source.threadId === threadId && !!input.fresh === fresh;
  });
}

test("08 8.3/8.4/8.6 restores the same saved query after an external PostgreSQL outage and reconnect", async ({
  browser,
}, info) => {
  const warehouse = await openStoppableExternalRdbFixture();
  try {
    const postgres = createRequire(
      new URL("../../../packages/db/package.json", import.meta.url),
    )("postgres").default;
    async function write(label: string) {
      const source = postgres({ ...warehouse.writer, ssl: false, max: 1 });
      try {
        await source`update sales.orders set label=${label} where id=1`;
      } finally {
        await source.end();
      }
    }

    await withInsertFixture(
      async ({ a, b, channelId, db, invoke, origin }) => {
        const { rdbId } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Order warehouse",
          visibility: "public",
          connection: warehouse.reader,
          included_schemas: ["sales"],
        });
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body,
        });
        const url = `${origin}/#/thread/${threadId}`;
        const observed: unknown[] = [];
        const contexts = await Promise.all(
          [a, b].map(() =>
            browser.newContext({ viewport: { width: 1424, height: 900 } }),
          ),
        );
        try {
          const pages = await Promise.all(
            [a, b].map((actor, i) =>
              openSession(contexts[i], origin, actor.state.headers),
            ),
          );
          function post(page: Page) {
            return page.locator(`[data-conversation-thread="${threadId}"]`);
          }
          const both = (fresh: boolean) =>
            Promise.all(
              pages.map((page) => waitForQuery(page, threadId, fresh)),
            );
          async function ready(
            responses: ReturnType<typeof both>,
            label: string,
            stage: string,
          ) {
            for (const [i, response] of (await responses).entries()) {
              const input = runDocQuery.input.parse(
                response.request().postDataJSON(),
              );
              expect(input).toMatchObject({
                block: "orders",
                rdb: "warehouse",
                sql,
              });
              const output = await response.json();
              observed.push({
                stage,
                memberId: [a, b][i].id,
                status: response.status(),
                rows: output.rows,
                error: output.error,
                fresh: !!input.fresh,
              });
              expect(response.status(), output.error?.message).toBe(200);
              const result = runDocQuery.output.parse(output);
              expect(result.branch).toBe("original");
              expect(result.databaseName).toBe("Order warehouse");
              expect(
                result.rows.map(([id, value]) => [String(id), value]),
              ).toEqual([
                ["1", label],
                ["2", null],
                ["3", "last"],
              ]);
              const scope = post(pages[i]);
              const heading = scope.getByRole("button", { name: /orders/ });
              await expect(heading.getByText("Order warehouse")).toBeVisible();
              if ((await heading.getAttribute("aria-expanded")) !== "true")
                await heading.click();
              await expect(
                scope.getByRole("cell", { name: label }),
              ).toBeVisible();
              await expect(
                scope.getByRole("cell", { name: "NULL", exact: true }),
              ).toBeVisible();
            }
            await pages[0].screenshot({
              path: info.outputPath(`${stage}.png`),
            });
          }
          async function unavailable(
            responses: ReturnType<typeof both>,
            code: string,
            alert: string,
            previous: string,
            stage: string,
          ) {
            for (const [i, response] of (await responses).entries()) {
              const { error } = await response.json();
              observed.push({
                stage,
                memberId: [a, b][i].id,
                status: response.status(),
                error,
              });
              expect(response.status()).toBe(
                code === "rdb_unavailable" ? 503 : 409,
              );
              expect(error.code).toBe(code);
              const scope = post(pages[i]);
              await expect(
                scope.getByText(alert, { exact: true }),
              ).toBeVisible();
              await expect(
                scope.getByRole("cell", { name: previous }),
              ).toHaveCount(0);
            }
            await pages[0].screenshot({
              path: info.outputPath(`${stage}.png`),
            });
          }
          async function healthCheck() {
            // Advance only the probe's due time. The real checker opens an
            // external connection and emits the same event as its minute tick.
            await db.$client`update work_system_internal.external_rdb set checked_at=null where id=${rdbId}`;
            await checkExternalDatabases(db);
          }

          const opened = both(false);
          await Promise.all(pages.map((page) => page.goto(url)));
          await ready(opened, "first", "initial");

          await write("Refreshed order");
          const refreshed = both(true);
          for (const page of pages) {
            await post(page)
              .getByRole("button", { name: "Query actions" })
              .click();
            await page.getByRole("menuitem", { name: "Refresh" }).click();
          }
          await ready(refreshed, "Refreshed order", "refresh");

          const stopped = both(true);
          await warehouse.stop();
          await healthCheck();
          await unavailable(
            stopped,
            "rdb_unavailable",
            "Can't reach Order warehouse.",
            "Refreshed order",
            "unavailable",
          );

          const resumed = both(true);
          await warehouse.start();
          await write("Order after restart");
          await healthCheck();
          await ready(resumed, "Order after restart", "restart");

          const disconnected = both(true);
          await invoke(a, "rdb.disconnect", { rdbId });
          await unavailable(
            disconnected,
            "rdb_disconnected",
            "This database is disconnected.",
            "Order after restart",
            "disconnect",
          );

          const archivedVisit = waitForQuery(pages[1], threadId, false);
          await pages[1].reload();
          const archived = await archivedVisit;
          expect(archived.status()).toBe(409);
          expect((await archived.json()).error.code).toBe("rdb_disconnected");
          await expect(
            post(pages[1]).getByText("This database is disconnected.", {
              exact: true,
            }),
          ).toBeVisible();

          await write("Order after reconnect");
          const reconnected = both(true);
          expect(await invoke(a, "rdb.reconnect", { rdbId })).toEqual({
            rdbId,
          });
          await ready(reconnected, "Order after reconnect", "reconnect");

          for (const [i, page] of pages.entries()) {
            expect(page.url()).toBe(url);
            const { thread } = await invoke([a, b][i], "thread.get", {
              threadId,
            });
            expect(thread).toMatchObject({ id: threadId, body });
          }
        } finally {
          await Promise.all(contexts.map((context) => context.close()));
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify({ threadId, rdbId, sql, observed }, null, 2),
          );
        }
      },
      { liveEvents: true },
    );
  } finally {
    await warehouse.close();
  }
});
