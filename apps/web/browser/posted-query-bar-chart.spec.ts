import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("EV-08 posted bar, line, and area charts share the table query for each reader", async ({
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
        await addOriginalLabel("Existing");
        await addOriginalLabel("Selected");
        await addOriginalLabel("Selected");
        await addOriginalLabel("Empty");
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body: [
            '{% dropdown id="category" data="public.web_input" value_column="label" title="Category" /%}',
            '{% table data="sales" /%}',
            '{% bar_chart data="sales" x="label" y="sum(id)" title="Orders by category" /%}',
            '{% line_chart data="sales" x="label" y="sum(id)" title="Orders line" /%}',
            "Which categories account for these orders?",
            [
              "```sql sales",
              "select label, id from public.web_input",
              "where label <> 'Empty' [[ and label = {{ category }} ]] order by label, id",
              "```",
            ].join("\n"),
            '{% area_chart data="sales" x="label" y="sum(id)" title="Orders area" /%}',
            "The area chart uses the same selection.",
            "Choose another category to compare.",
            '{% bar_chart data="sales" x="missing_column" y="id" /%}',
          ].join("\n\n"),
        });

        const readers = [];
        for (const member of [a, b]) {
          const context = await browser.newContext({
            viewport: { width: 1424, height: 900 },
            reducedMotion: "reduce",
          });
          contexts.push(context);
          const page = await openSession(context, origin, member.state.headers);
          const requests: boolean[] = [];
          page.on("request", (req) => {
            if (!req.url().endsWith("/api/commands/docQuery.run")) return;
            const input = runDocQuery.input.parse(req.postDataJSON());
            if (
              input.source.kind === "thread" &&
              input.source.threadId === threadId
            ) {
              expect(input.block).toBe("sales");
              requests.push(!!input.fresh);
            }
          });
          await page.goto(`${origin}/#/thread/${threadId}`);
          const root = page.locator(`[data-conversation-thread="${threadId}"]`);
          const chart = root
            .locator("figure")
            .filter({ hasText: "Orders by category" });
          const bars = chart.locator(".recharts-bar-rectangle path");
          const line = root
            .locator("figure")
            .filter({ hasText: "Orders line" });
          const area = root
            .locator("figure")
            .filter({ hasText: "Orders area" });
          const table = root
            .locator('[data-slot="evidence-component"]')
            .filter({
              has: page.getByRole("table"),
            });
          const chartMenu = root
            .locator('[data-slot="evidence-component"]')
            .filter({
              has: page.getByText("Orders line", { exact: true }),
            });
          const header = root.getByRole("button", { name: /sales/ });
          await expect(bars).toHaveCount(2);
          await expect(line.locator(".recharts-line-curve")).toBeVisible();
          await expect(area.locator(".recharts-area-area")).toBeVisible();
          const blockGaps = () =>
            area.evaluate((plot) => {
              const markdown = plot.closest(".work-markdown-body");
              const question = markdown?.querySelector(":scope > p");
              const query = markdown?.querySelector(
                '[data-slot="query-block"]',
              );
              const chart = plot.closest('[data-slot="evidence-component"]');
              const note = chart?.nextElementSibling;
              const next = note?.nextElementSibling;
              if (!question || !query || !note || !next || !chart)
                throw Error("Missing posted chart or prose");
              const gap = (a: Element, b: Element) =>
                b.getBoundingClientRect().top -
                a.getBoundingClientRect().bottom;
              return [
                gap(question, query),
                gap(query, chart),
                gap(chart, note),
                gap(note, next),
                getComputedStyle(plot).rowGap,
              ];
            });
          await expect.poll(blockGaps).toEqual([14, 14, 14, 8, "8px"]);
          await expect(
            chart.getByText("Existing", { exact: true }),
          ).toBeVisible();
          await expect(
            chart.getByText("Selected", { exact: true }),
          ).toBeVisible();
          await expect(table.getByRole("row")).toHaveCount(5);
          await expect(
            root.getByText("Column not found: missing_column"),
          ).toBeVisible();
          expect(requests).toEqual([false]);
          readers.push({
            page,
            root,
            chart,
            bars,
            line,
            area,
            table,
            chartMenu,
            header,
            requests,
          });
        }

        const [author, reader] = readers;
        await author.page.bringToFront();
        await author.bars.first().hover();
        await expect(
          author.chart.getByText("sum(id)", { exact: true }),
        ).toBeVisible();
        await expect(
          author.chart
            .locator(".recharts-tooltip-wrapper")
            .getByText("3", { exact: true }),
        ).toBeVisible();
        await author.chartMenu
          .getByRole("button", { name: "Component actions" })
          .click();
        await author.page.getByRole("menuitem", { name: "View query" }).click();
        await expect(author.header).toBeFocused();
        await expect(author.header).toHaveAttribute("aria-expanded", "true");
        expect(author.requests).toEqual([false]);
        await addOriginalLabel("Third");
        await addOriginalLabel("Third");
        await author.table
          .getByRole("button", { name: "Component actions" })
          .click();
        const fresh = author.page.waitForResponse(
          (res) =>
            res.url().endsWith("/api/commands/docQuery.run") &&
            res.request().postDataJSON().fresh === true,
        );
        await author.page.getByRole("menuitem", { name: "Refresh" }).click();
        expect((await fresh).status()).toBe(200);
        await expect(author.bars).toHaveCount(3);
        await expect(
          author.chart.getByText("Third", { exact: true }),
        ).toBeVisible();
        for (const [kind, chart, shape] of [
          ["line", author.line, ".recharts-line-curve"],
          ["area", author.area, ".recharts-area-area"],
        ] as const) {
          const tick = chart.getByText("Third", { exact: true });
          await expect(tick).toBeVisible();
          await expect
            .poll(async () => {
              const label = await tick.boundingBox();
              const path = await chart.locator(shape).boundingBox();
              return !!label && !!path && path.x + path.width >= label.x;
            })
            .toBe(true);
          await chart.screenshot({
            path: info.outputPath(`${kind}-refreshed.png`),
          });
        }
        await expect(author.table.getByRole("row")).toHaveCount(7);
        expect(author.requests).toEqual([false, true]);

        await author.root.getByRole("combobox", { name: "Category" }).click();
        await author.page
          .getByRole("option", { name: "Selected", exact: true })
          .click();
        await expect(author.bars).toHaveCount(1);
        await expect(
          author.chart.getByText("Selected", { exact: true }),
        ).toBeVisible();
        for (const chart of [author.line, author.area]) {
          await expect(
            chart.getByText("Selected", { exact: true }),
          ).toBeVisible();
          await expect(chart.getByText("Third", { exact: true })).toHaveCount(
            0,
          );
        }
        await expect(author.table.getByRole("row")).toHaveCount(3);
        expect(author.requests).toEqual([false, true, false]);

        await reader.root.getByRole("combobox", { name: "Category" }).click();
        await reader.page
          .getByRole("option", { name: "Empty", exact: true })
          .click();
        await expect(
          reader.root.getByText("No data to display", { exact: true }),
        ).toHaveCount(3);
        await expect(
          reader.root.getByText("No results", { exact: true }),
        ).toBeVisible();
        expect(reader.requests).toEqual([false, false]);
        await reader.page.screenshot({
          path: info.outputPath("reader-empty.png"),
        });

        await reader.root.getByRole("combobox", { name: "Category" }).click();
        await reader.page
          .getByRole("option", { name: "Existing", exact: true })
          .click();
        await expect(reader.bars).toHaveCount(1);
        await expect(
          reader.chart.getByText("Existing", { exact: true }),
        ).toBeVisible();
        for (const chart of [reader.line, reader.area]) {
          await expect(
            chart.getByText("Existing", { exact: true }),
          ).toBeVisible();
        }
        expect(reader.requests).toEqual([false, false, false]);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(
          reader.root.getByText(
            "Database not found or you don't have access.",
            { exact: true },
          ),
        ).toHaveCount(6);
        await expect(reader.root.locator("figure")).toHaveCount(0);
        await expect(reader.table.getByRole("cell")).toHaveCount(0);
        await expect(author.bars).toHaveCount(1);
        await expect(
          author.chart.getByText("Selected", { exact: true }),
        ).toBeVisible();
        for (const chart of [author.line, author.area]) {
          await expect(
            chart.getByText("Selected", { exact: true }),
          ).toBeVisible();
        }

        await author.page.screenshot({
          path: info.outputPath("author-retained.png"),
        });
        await reader.page.screenshot({
          path: info.outputPath("reader-revoked.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              threadId,
              author: a.id,
              reader: b.id,
              existingBarTotal: 3,
              chartTypes: ["bar", "line", "area"],
              beforeSelection: { author: 2, reader: 2 },
              observedBeforeRevocation: {
                author: "Selected",
                reader: "Existing",
                readerEmptyBeforeExisting: true,
              },
              authorRequests: author.requests,
              readerRequests: reader.requests,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
        await setDatabasePrivate(false);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
