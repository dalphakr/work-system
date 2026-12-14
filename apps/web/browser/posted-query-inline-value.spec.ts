import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("EV-08 inline values share the readable named query and preserve the sentence", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, channelId, invoke, setDatabasePrivate }) => {
      await setDatabasePrivate(true);
      const contexts = [];
      try {
        const directive = '{% value data="metrics" value="total" /%}';
        const { id: threadId } = await invoke(a, "thread.create", {
          channelId,
          body: [
            `Available ${directive} items.`,
            'Nullable {% value data="metrics" value="nullable" /%} text.',
            'Empty {% value data="empty_rows" value="label" /%} text.',
            `Code example: \`${directive}\`.`,
            [
              "```sql metrics",
              "select count(*) - count(*) as total, null::text as nullable from public.web_input",
              "```",
            ].join("\n"),
            "```sql empty_rows\nselect label from public.web_input where false\n```",
          ].join("\n\n"),
        });
        const readers = [];
        for (const member of [a, b]) {
          const context = await browser.newContext();
          contexts.push(context);
          const page = await openSession(context, origin, member.state.headers);
          const requests: string[] = [];
          page.on("request", (request) => {
            if (!request.url().endsWith("/api/commands/docQuery.run")) return;
            const input = runDocQuery.input.parse(request.postDataJSON());
            if (
              input.source.kind === "thread" &&
              input.source.threadId === threadId
            )
              requests.push(input.block);
          });
          await page.goto(`${origin}/#/thread/${threadId}`);
          const post = page.locator(`[data-conversation-thread="${threadId}"]`);
          const paragraph = (prefix: string) =>
            post.locator("p").filter({ hasText: new RegExp(`^${prefix} `) });
          const codeExample = post.locator("p > code").filter({ hasText: directive });
          await expect(paragraph("Available")).toHaveText("Available 0 items.");
          await expect(
            paragraph("Available").locator("[data-document-query-value]"),
          ).toHaveAttribute("data-document-query-value", "ready");
          await expect(
            paragraph("Nullable").locator("[data-document-query-value]"),
          ).toHaveAttribute("data-document-query-value", "null");
          await expect(
            paragraph("Empty").locator("[data-document-query-value]"),
          ).toHaveAttribute("data-document-query-value", "empty");
          await expect(paragraph("Nullable")).toHaveText("Nullable NULL text.");
          await expect(paragraph("Empty")).toHaveText("Empty No result text.");
          await expect(codeExample).toHaveText(directive);
          expect([...requests].sort()).toEqual(["empty_rows", "metrics"]);
          readers.push({ page, paragraph, codeExample, requests });
        }
        const [author, reader] = readers;
        await reader.page.screenshot({
          path: info.outputPath("inline-values.png"),
        });
        await invoke(b, "rdb.leave", { rdbId: rdb });
        for (const [prefix, suffix] of [
          ["Available", "items."],
          ["Nullable", "text."],
          ["Empty", "text."],
        ]) {
          await expect(reader.paragraph(prefix)).toHaveText(
            `${prefix} Unavailable ${suffix}`,
          );
        }
        await expect(reader.codeExample).toHaveText(directive);
        await expect(author.paragraph("Available")).toHaveText(
          "Available 0 items.",
        );
        await expect(author.paragraph("Nullable")).toHaveText(
          "Nullable NULL text.",
        );
        await reader.page.screenshot({
          path: info.outputPath("inline-values-revoked.png"),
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
              measured: [0, null, "No result"],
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
