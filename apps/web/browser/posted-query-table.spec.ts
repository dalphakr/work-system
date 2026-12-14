import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("EV-08 posted tables share their named result across input, refresh and access changes", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      origin,
      channelId,
      invoke,
      addOriginalLabel,
      setDatabasePrivate,
    }) => {
      await setDatabasePrivate(true);
      const contexts = [];
      try {
        const labels = [
          "Existing",
          "Selected",
          ...Array.from({ length: 18 }, (_, i) => "Fixture " + (i + 1)),
        ];
        for (const label of labels.slice(1)) await addOriginalLabel(label);
        const table = '{% table data="sales" /%}';
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body: [
            '{% dropdown id="category" data="public.web_input" value_column="label" title="Category" /%}',
            table,
            [
              "```sql sales",
              "select label from public.web_input where 1 = 1 [[ and label = {{ category }} ]] order by id",
              "```",
            ].join("\n"),
            table,
          ].join("\n\n"),
        });
        const readers = [];
        for (const member of [a, b]) {
          const context = await browser.newContext({
            viewport: { width: 1424, height: 900 },
          });
          contexts.push(context);
          const page = await openSession(context, origin, member.state.headers);
          const requests: { fresh: boolean }[] = [];
          page.on("request", (req) => {
            if (!req.url().endsWith("/api/commands/docQuery.run")) return;
            const input = runDocQuery.input.parse(req.postDataJSON());
            if (
              input.source.kind === "thread" &&
              input.source.threadId === threadId &&
              input.block === "sales"
            )
              requests.push({ fresh: !!input.fresh });
          });
          await page.goto(origin + "/#/thread/" + threadId);
          const root = page.locator(
            '[data-conversation-thread="' + threadId + '"]',
          );
          const tables = root.locator('[data-slot="evidence-component"]');
          const header = root.getByRole("button", { name: /sales/ });
          await expect(header).toContainText(labels.length + " rows");
          await expect(tables).toHaveCount(2);
          for (const t of await tables.all())
            await expect(t.getByRole("cell")).toHaveText(labels);
          expect(requests).toHaveLength(1);
          readers.push({ root, page, tables, header, requests });
        }
        const [A, B] = readers;
        await A.page.bringToFront();
        const sticky = [];
        for (const table of await A.tables.all()) {
          const grid = table.locator('[data-slot="data-grid"]');
          const coordinates = await grid.evaluate((el) => {
            const header = el.querySelector("th");
            if (!header) throw new Error("Missing grid header");
            const before = header.getBoundingClientRect().top;
            el.scrollTop = 128;
            return {
              before,
              after: header.getBoundingClientRect().top,
              scrollTop: el.scrollTop,
            };
          });
          expect(coordinates.scrollTop).toBeGreaterThan(0);
          expect(Math.abs(coordinates.after - coordinates.before)).toBeLessThan(
            2,
          );
          sticky.push(coordinates);
        }
        await A.tables
          .first()
          .getByRole("button", { name: "Component actions" })
          .click();
        await A.page.getByRole("menuitem", { name: "View query" }).click();
        await expect(A.header).toBeFocused();
        await expect(A.header).toHaveAttribute("aria-expanded", "true");
        expect(A.requests).toHaveLength(1);
        await A.tables
          .last()
          .getByRole("button", { name: "Component actions" })
          .click();
        const fresh = A.page.waitForResponse(
          (res) =>
            res.url().endsWith("/api/commands/docQuery.run") &&
            res.request().postDataJSON().fresh === true,
        );
        await A.page.getByRole("menuitem", { name: "Refresh" }).click();
        expect((await fresh).status()).toBe(200);
        await expect(A.tables.first().getByRole("cell")).toHaveCount(
          labels.length,
        );
        expect(A.requests).toEqual([{ fresh: false }, { fresh: true }]);
        await B.root.getByRole("combobox", { name: "Category" }).click();
        await B.page
          .getByRole("option", { name: "Selected", exact: true })
          .click();
        for (const t of await B.tables.all())
          await expect(t.getByRole("cell")).toHaveText(["Selected"]);
        expect(B.requests).toHaveLength(2);
        await B.page.screenshot({
          path: info.outputPath("reader-selected.png"),
        });
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(B.root.getByRole("cell")).toHaveCount(0);
        await expect(
          B.root.getByText("Database not found or you don't have access.", {
            exact: true,
          }),
        ).toHaveCount(3);
        for (const t of await A.tables.all())
          await expect(t.getByRole("cell")).toHaveText(labels);
        await B.page.screenshot({
          path: info.outputPath("reader-revoked.png"),
        });
        await A.page.screenshot({
          path: info.outputPath("author-retained.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              threadId,
              author: a.id,
              reader: b.id,
              tables: 2,
              sticky,
              initialRequestsPerReader: 1,
              readerRequestsAfterSelection: 2,
              authorRefreshRequests: 1,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((c) => c.close()));
        await setDatabasePrivate(false);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
