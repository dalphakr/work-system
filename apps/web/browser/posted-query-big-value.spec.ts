import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("EV-08 posted big values share the current reader's named result", async ({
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
        await addOriginalLabel("Selected");
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body: [
            '{% dropdown id="category" data="public.web_input" value_column="label" title="Category" /%}',
            '{% big_value data="sales" value="total" title="Total orders" /%}',
            "```sql sales\nselect count(*) as total, count(*) - count(*) as zero, null::text as missing from public.web_input where 1 = 1 [[ and label = {{ category }} ]]\n```",
            '{% big_value data="sales" value="zero" /%}',
            '{% big_value data="sales" value="missing" /%}',
            '{% big_value data="sales" value="absent" /%}',
            "```sql detail\nselect label from public.web_input where 1 = 1 [[ and label = {{ category }} ]]\n```",
            '{% big_value data="detail" value="label" title="Order label" /%}',
            "```sql empty_rows\nselect label from public.web_input where false\n```",
            '{% big_value data="empty_rows" value="label" /%}',
          ].join("\n\n"),
        });
        const readers = [];
        for (const member of [a, b]) {
          const context = await browser.newContext();
          contexts.push(context);
          const page = await openSession(context, origin, member.state.headers);
          const requests: string[] = [];
          page.on("request", (req) => {
            if (!req.url().endsWith("/api/commands/docQuery.run")) return;
            const input = runDocQuery.input.parse(req.postDataJSON());
            if (
              input.source.kind === "thread" &&
              input.source.threadId === threadId
            )
              requests.push(input.block);
          });
          await page.goto(origin + "/#/thread/" + threadId);
          const root = page.locator(
            '[data-conversation-thread="' + threadId + '"]',
          );
          const frame = (title: string) =>
            root
              .locator('[data-slot="evidence-component"]')
              .filter({ has: page.getByText(title, { exact: true }) });
          await expect(
            frame("Total orders").getByText("2", { exact: true }),
          ).toBeVisible();
          await expect(
            frame("zero").getByText("0", { exact: true }),
          ).toBeVisible();
          await expect(
            frame("missing").getByText("NULL", { exact: true }),
          ).toBeVisible();
          await expect(
            root.getByText("Column not found: absent", { exact: true }),
          ).toBeVisible();
          await expect(
            root.getByText("Big value requires a single result row.", {
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            root.getByText("No data to display", { exact: true }),
          ).toBeVisible();
          expect([...requests].sort()).toEqual([
            "detail",
            "empty_rows",
            "sales",
          ]);
          readers.push({ page, root, frame, requests });
        }
        const [author, reader] = readers;
        await reader.root.getByRole("combobox", { name: "Category" }).click();
        await reader.page
          .getByRole("option", { name: "Selected", exact: true })
          .click();
        await expect(
          reader.frame("Total orders").getByText("1", { exact: true }),
        ).toBeVisible();
        await expect(
          reader.frame("Order label").getByText("Selected", { exact: true }),
        ).toBeVisible();
        expect([...reader.requests].sort()).toEqual([
          "detail",
          "detail",
          "empty_rows",
          "sales",
          "sales",
        ]);
        await reader.page.screenshot({
          path: info.outputPath("reader-selected.png"),
        });
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(
          reader.root
            .getByText("Database not found or you don't have access.", {
              exact: true,
            })
            .first(),
        ).toBeVisible();
        await expect(
          reader.root.locator('[data-slot="evidence-component"]'),
        ).toHaveCount(0);
        await expect(
          reader.root.getByText("Selected", { exact: true }),
        ).toHaveCount(0);
        await expect(
          author.frame("Total orders").getByText("2", { exact: true }),
        ).toBeVisible();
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
