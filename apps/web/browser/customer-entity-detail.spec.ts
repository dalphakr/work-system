import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { getEntity } from "@work-system/protocol/entities";
import { postId } from "../../local/src/post-id";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function requestedDetail(page: Page) {
  return page.waitForResponse((response) =>
    response.url().endsWith("/entity.get"),
  );
}

test("08 10.2 opens the same approved Entity from its key and linked row", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      branch,
      origin,
      author,
      reader,
      invoke,
      setDatabasePrivate,
    }) => {
      await author.stageCustomerDeals();
      const [definition] = (
        await invoke(a, "entity.save", {
          rdb,
          branch,
          local_changes: (await author.list()).changes,
          name: "customer",
          definition: {
            display_name: "Customer",
            description: "Customer directory",
            synonyms: [],
            key_schema: "public",
            key_table: "customers",
            key_columns: ["id"],
            label_column: "name",
          },
        })
      ).changes;
      await author.recordCalculated([definition]);
      const { requestId: pullId, dataVersion } =
        await author.uploadNewPull("Customer and deals");
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: "Reviewed",
        review: { data_version: dataVersion, verdict: "approve" },
      });
      await invoke(b, "pullRequest.merge", {
        pullRequestId: pullId,
        expectedDataVersion: dataVersion,
      });
      const address = { rdb, schema: "public", table: "customers" };
      const [customer] = (await invoke(a, "table.rows", address)).rows;
      expect(customer.row_anchor).toBeTruthy();
      const shared = await invoke(a, "thread.create", {
        id: postId(),
        data_channel: address,
        row_anchor: customer.row_anchor,
        visibility: "public",
        body: "Call Ada\n\nLater",
      });
      const secret = await invoke(a, "thread.create", {
        id: postId(),
        data_channel: address,
        row_anchor: customer.row_anchor,
        visibility: "private",
        body: "Private note",
      });

      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        const tables = database + "/schemas/public/tables/";
        const expectedPath = database + "/entities/customer/keys/7";
        await B.setViewportSize({ width: 480, height: 860 });
        await B.goto(database + "/entities/customer");
        // Keep the former narrow content widths while the sidebar overlays the Tab Area.
        await B.addStyleTag({
          content: `
            @media (width < 1024px) {
              .ws-pane:has([data-slot="entity-definition-screen"]) {
                max-width: calc(100vw - 304px);
              }
            }
          `,
        });
        const keyAddress = B.locator(
          '[data-slot="entity-definition-screen"]',
        ).getByText("public.customers", { exact: true });
        const keyDefinition = keyAddress.locator("xpath=ancestor::dd[1]");
        await expect(keyAddress).toBeVisible();
        await expect(
          keyDefinition.getByText("(id)", { exact: true }),
        ).toBeVisible();
        const paintedKey = await keyDefinition.evaluate((box) => {
          const bounds = box.closest("dl")?.getBoundingClientRect();
          if (!bounds) throw new Error("Missing Key definition");
          const labels = Array.from(box.querySelectorAll("span"));
          return labels.map((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            const lines = [...range.getClientRects()];
            const painted =
              lines.length > 0 &&
              lines.every(
                (line) =>
                  line.left >= bounds.left - 1 &&
                  line.right <= bounds.right + 1 &&
                  [0.1, 0.5, 0.9].every((point) =>
                    label.contains(
                      document.elementFromPoint(
                        line.left + point * line.width,
                        line.top + line.height / 2,
                      ),
                    ),
                  ),
              );
            return { text: label.textContent, lines: lines.length, painted };
          });
        });
        expect(paintedKey).toEqual([
          {
            text: "public.customers",
            lines: expect.any(Number),
            painted: true,
          },
          { text: "(id)", lines: expect.any(Number), painted: true },
        ]);
        await B.screenshot({ path: info.outputPath("customer-key-480.png") });
        const openByKey = B.getByRole("textbox", { name: "Open by key" });
        await openByKey.fill("7");
        const keyResponse = requestedDetail(B);
        await openByKey.press("Enter");
        const openedByKey = await keyResponse;
        expect(openedByKey.status()).toBe(200);
        expect(openedByKey.request().postDataJSON()).toMatchObject({
          rdb,
          entity: "customer",
          entityId: definition.after.id,
          key: ["7"],
        });
        await expect(B).toHaveURL(expectedPath);
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });

        const selected = [];
        for (const [page, table, column, privateThreads] of [
          [A, "customers", "id", true],
          [B, "deals", "customer_id", false],
        ] as const) {
          await page.goto(tables + table);
          const result = requestedDetail(page);
          await page
            .locator(`[data-slot="data-cell"][data-column="${column}"]`)
            .getByRole("link", { name: "7", exact: true })
            .click();
          const response = await result;
          expect(response.status()).toBe(200);
          expect(response.request().postDataJSON()).toMatchObject({
            rdb,
            entity: "customer",
            entityId: definition.after.id,
            key: ["7"],
            branch: "original",
          });
          const detail = getEntity.output.parse(await response.json());
          expect(detail.row?.values).toEqual({ id: "7", name: "Ada" });
          expect(detail.linked[0]?.rows[0]?.values).toEqual({
            id: "1",
            customer_id: "7",
          });
          expect(detail.threads.map((thread) => thread.id).sort()).toEqual(
            (privateThreads ? [shared.id, secret.id] : [shared.id]).sort(),
          );
          const screen = page.locator('[data-slot="entity-detail-screen"]');
          await expect(
            screen.getByRole("button", { name: "Ada", exact: true }),
          ).toBeVisible();
          await expect(
            screen.getByRole("definition").filter({ hasText: /^Ada$/ }),
          ).toBeVisible();
          await expect(
            screen.getByText("public.deals", { exact: true }),
          ).toBeVisible();
          await expect(
            screen.locator(
              '[data-slot="data-cell"][data-column="customer_id"]',
            ),
          ).toHaveText("7");
          await expect(
            screen.getByRole("button", { name: "Call Ada", exact: true }),
          ).toBeVisible();
          await expect(
            screen.getByRole("button", { name: "Private note", exact: true }),
          ).toHaveCount(privateThreads ? 1 : 0);
          await page.screenshot({
            path: info.outputPath(`customer-from-${table}.png`),
          });
          selected.push({
            table,
            column,
            entityId: detail.entity.id,
            linked: detail.linked[0]?.row_count,
            threads: detail.threads,
          });
        }

        await B.goto(expectedPath);
        const restored = B.locator('[data-slot="entity-detail-screen"]');
        await expect(
          restored.getByRole("button", { name: "Call Ada", exact: true }),
        ).toBeVisible();
        await restored
          .getByRole("button", { name: "Call Ada", exact: true })
          .click();
        await expect(
          B.locator('[data-slot="thread-body"]').getByText("Later", {
            exact: true,
          }),
        ).toBeVisible();
        await B.goto(expectedPath);
        await expect(
          restored.getByRole("button", { name: "Call Ada", exact: true }),
        ).toBeVisible();
        await setDatabasePrivate(true);
        try {
          await invoke(b, "rdb.leave", { rdbId: rdb });
          await expect(restored).toHaveCount(0);
          await expect(
            B.getByText("This page doesn't exist or you don't have access."),
          ).toBeVisible();
          await expect(
            A.locator('[data-slot="entity-detail-screen"]')
              .getByText("Ada", { exact: true })
              .and(A.getByRole("definition")),
          ).toBeVisible();
          await B.screenshot({
            path: info.outputPath("customer-access-revoked.png"),
          });
        } finally {
          // The shared fixture rejoins B after the scenario.
          await setDatabasePrivate(false);
        }
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            pullId,
            dataVersion,
            address: new URL(expectedPath).pathname,
            selected,
            paintedKey,
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
