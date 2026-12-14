import { writeFile } from "node:fs/promises";
import { expect, type Request, test } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const previous = "select 'Previous revision' as shown";
const next = "select 'New revision' as shown";
const bodyFor = (sql: string) =>
  ["Revision fixture", "", "```sql revision_query", sql, "```"].join("\n");

test("EV-07 hides an old Refresh response while the edited post is arriving", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, origin, channelId, invoke }) => {
      const post = await invoke(a, "thread.create", {
        channelId,
        body: bodyFor(previous),
      });
      const other = await invoke(a, "thread.create", {
        channelId,
        body: "Another discussion",
      });
      const context = await browser.newContext();
      const refreshIsHeld = Promise.withResolvers<(string | null)[][]>();
      const newPostIsHeld = Promise.withResolvers<void>();
      const releaseRefresh = Promise.withResolvers<void>();
      const releasePost = Promise.withResolvers<void>();
      let refreshQueryId: string | undefined;

      const oldRefresh = (request: Request) => {
        if (!request.url().endsWith("/docQuery.run")) return false;
        const input = runDocQuery.input.safeParse(request.postDataJSON());
        return (
          input.success &&
          input.data.source.threadId === post.id &&
          input.data.sql === previous &&
          input.data.fresh === true
        );
      };

      try {
        const page = await openSession(context, origin, b.state.headers);
        let queryRequests = 0;
        page.on("request", (request) => {
          if (request.url().endsWith("/docQuery.run")) queryRequests++;
        });
        await page.route("**/docQuery.run", async (route) => {
          if (!oldRefresh(route.request())) return route.continue();
          refreshQueryId = runDocQuery.input.parse(
            route.request().postDataJSON(),
          ).query_id;
          const saved = await route.fetch();
          const result = runDocQuery.output.parse(await saved.json());
          refreshIsHeld.resolve(result.rows);
          await releaseRefresh.promise;
          await route.fulfill({ response: saved }).catch((error: unknown) => {
            // The browser may already have aborted this held request.
            if (route.request().failure()) return;
            throw error;
          });
        });
        await page.route("**/thread.get", async (route) => {
          if (route.request().postDataJSON().threadId !== post.id)
            return route.continue();
          const response = await route.fetch();
          const thread = conversationCommands.getThread.output.safeParse(
            await response.json(),
          );
          if (thread.success && thread.data.thread.body === bodyFor(next)) {
            newPostIsHeld.resolve();
            await releasePost.promise;
          }
          await route.fulfill({ response });
        });

        await page.goto(`${origin}/#/thread/${post.id}`);
        const root = page.locator(`[data-conversation-thread="${post.id}"]`);
        const header = root.getByRole("button", { name: /revision_query/ });
        await header.click();
        await expect(
          root.getByRole("cell", { name: "Previous revision" }),
        ).toBeVisible();

        const originalRequestCount = queryRequests;
        await page.evaluate((id) => {
          window.addEventListener(
            "work-system:posted-thread-updated",
            (event) => {
              if (event instanceof CustomEvent && event.detail.threadId === id)
                document.documentElement.dataset.otherThreadUpdated = "true";
            },
          );
        }, other.id);
        await invoke(a, "thread.update", {
          threadId: other.id,
          body: "Edited without touching the query post",
        });
        await expect(page.locator("html")).toHaveAttribute(
          "data-other-thread-updated",
          "true",
        );
        await expect(
          root.getByRole("cell", { name: "Previous revision" }),
        ).toBeVisible();
        expect(queryRequests).toBe(originalRequestCount);

        const aborted = page
          .waitForEvent("requestfailed", oldRefresh)
          .then(() => "cancelled" as const);
        await root.getByRole("button", { name: "Query actions" }).click();
        await page.getByRole("menuitem", { name: "Refresh" }).click();
        expect(await refreshIsHeld.promise).toEqual([["Previous revision"]]);
        await invoke(a, "thread.update", {
          threadId: post.id,
          body: bodyFor(next),
        });
        await newPostIsHeld.promise;
        await expect(
          root.getByRole("cell", { name: "Previous revision" }),
        ).toHaveCount(0);

        const repainted = root
          .getByRole("cell", { name: "Previous revision" })
          .waitFor({ state: "visible" })
          .then(() => "repainted" as const);
        releaseRefresh.resolve();
        const outcome = await Promise.race([aborted, repainted]);
        await page.screenshot({
          path: info.outputPath(`older-response-${outcome}.png`),
        });
        releasePost.resolve();
        await expect(
          root.getByRole("cell", { name: "New revision" }),
        ).toBeVisible();
        await expect(
          root.getByRole("cell", { name: "Previous revision" }),
        ).toHaveCount(0);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              threadId: post.id,
              author: a.id,
              reader: b.id,
              refreshQueryId,
              outcome,
              unrelatedThread: { threadId: other.id, queryRequests: 0 },
            },
            null,
            2,
          ),
        );
        expect(outcome).toBe("cancelled");
      } finally {
        releaseRefresh.resolve();
        releasePost.resolve();
        await context.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
