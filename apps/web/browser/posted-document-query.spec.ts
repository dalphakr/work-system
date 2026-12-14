import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const sql = "select label from public.web_input order by id";
const staticQuery = ["```sql fixture_labels", sql, "```"].join("\n");
const body = [
  "Posted document query fixture",
  "",
  '{% dropdown id="label_filter" data="public.web_input" value_column="label" /%}',
  "",
  "```sql fixture_orders",
  "select label from {{ fixture_labels }} as items where 1 = 1",
  "[[ and label = {{ label_filter | 'Existing' }} ]]",
  "[[ and label <> {{ label_filter }} ]]",
  "```",
  "",
  staticQuery,
].join("\n");
const queryPath = "/api/commands/docQuery.run";

function queryResponse(
  page: Page,
  threadId: string,
  fresh = false,
  block = "fixture_labels",
) {
  return page.waitForResponse((response) => {
    if (!response.url().endsWith(queryPath)) return false;
    const input = runDocQuery.input.parse(response.request().postDataJSON());
    return (
      input.source.threadId === threadId &&
      input.block === block &&
      !!input.fresh === fresh
    );
  });
}

test("EV-03/04/07 posted queries use the current reader and stored conversation UUID", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, origin, channelId, branch, rdb, author, invoke } = fixture;
      const post = await invoke(a, "thread.create", { channelId, body });
      const issue = await invoke(a, "projects.issue.get", { threadId: branch });
      await invoke(a, "thread.update", {
        threadId: branch,
        body: [issue.title, staticQuery].join("\n\n"),
      });
      await author.insert("web_input", { label: "On the Issue branch" });
      const working = await author.list();
      const upload = await fetch(
        `${author.discovery.baseUrl}/api/commands/local.data.upload`,
        {
          method: "POST",
          headers: {
            Origin: origin,
            Authorization: `Bearer ${author.discovery.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            branch,
            rdb,
            expectedMemberId: a.id,
            expectedWorkspaceId: rdb,
            baseHash: working.hash,
            targetIds: [
              ...new Set(working.changes.map((change) => change.targetId)),
            ],
            destination: "create_pull_request",
            draft: false,
            title: "Posted query pull request",
            body: ["Posted query pull request", staticQuery].join("\n\n"),
          }),
        },
      );
      expect(upload.status).toBe(200);
      const { requestId: pullId } = dataUploadReceipt.parse(
        await upload.json(),
      );

      const contexts = await Promise.all([
        browser.newContext({ viewport: { width: 1424, height: 900 } }),
        browser.newContext({ viewport: { width: 1424, height: 900 } }),
      ]);
      try {
        await fixture.setDatabasePrivate(true);
        await contexts[0].grantPermissions(
          ["clipboard-read", "clipboard-write"],
          {
            origin,
          },
        );
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers),
          openSession(contexts[1], origin, b.state.headers),
        ]);
        const cases = [
          {
            name: "post",
            threadId: post.id,
            kind: "thread",
            sqlBranch: "original",
          },
          {
            name: "issue",
            threadId: branch,
            kind: "thread",
            sqlBranch: "original",
          },
          {
            name: "pr",
            threadId: pullId,
            kind: "pull-request",
            sqlBranch: branch,
          },
        ];
        const observations = [];
        for (const location of cases) {
          const dataBranch = location.kind === "pull-request";
          const expectedLabels = dataBranch
            ? ["Existing", "On the Issue branch"]
            : ["Existing"];
          for (const { account, name, page } of [
            { account: a, name: "author", page: A },
            { account: b, name: "reader", page: B },
          ]) {
            const done = queryResponse(page, location.threadId);
            const compiled =
              location.name === "post"
                ? queryResponse(page, post.id, false, "fixture_orders")
                : undefined;
            await page.goto(
              `${origin}/#/${location.kind}/${location.threadId}`,
            );
            const response = await done;
            expect(response.status()).toBe(200);
            const request = runDocQuery.input.parse(
              response.request().postDataJSON(),
            );
            expect(request.sql).toBe(sql);
            const result = runDocQuery.output.parse(await response.json());
            expect(result.branch).toBe(location.sqlBranch);
            expect(result.rows).toEqual(expectedLabels.map((label) => [label]));

            const scope = dataBranch
              ? page
              : page.locator(
                  `[data-conversation-thread="${location.threadId}"]`,
                );
            const queryHeader = page.getByRole("button", {
              name: /fixture_labels/,
            });
            const block = scope
              .locator('[data-slot="query-block"]')
              .filter({ has: queryHeader });
            const header = block.getByRole("button", {
              name: /fixture_labels/,
            });
            await expect(header).toBeVisible();
            await header.click();
            await expect(block.getByRole("cell")).toHaveText(expectedLabels);
            if (dataBranch)
              await expect(header).toContainText(issue.identifier);
            else await expect(header).not.toContainText(issue.identifier);
            if (compiled) {
              const response = await compiled;
              expect(response.status()).toBe(200);
              const input = runDocQuery.input.parse(
                response.request().postDataJSON(),
              );
              const result = runDocQuery.output.parse(await response.json());
              expect(input.sql).toBe(
                `select label from (${sql}\n) as items where 1 = 1\n and label = 'Existing' \n`,
              );
              expect(result.sql).toBe(input.sql);
              expect(result.rows).toEqual([["Existing"]]);
              observations.push({
                account: name,
                memberId: account.id,
                threadId: post.id,
                branch: result.branch,
                block: input.block,
                sql: input.sql,
                values: result.rows,
              });
              const root = page.locator(
                `[data-conversation-thread="${post.id}"]`,
              );
              const dependent = root
                .locator('[data-slot="query-block"]')
                .filter({
                  has: page.getByRole("button", { name: /fixture_orders/ }),
                });
              await dependent
                .getByRole("button", { name: /fixture_orders/ })
                .click();
              await expect(dependent.getByRole("cell")).toHaveText([
                "Existing",
              ]);
              await expect(
                root.getByRole("combobox", { name: "label_filter" }),
              ).toBeVisible();
            }

            if (location.name === "post" && name === "author") {
              await page.bringToFront();
              const menu = block.getByRole("button", { name: "Query actions" });
              await menu.click();
              await expect(
                page.getByRole("menuitem", { name: "Open in SQL editor" }),
              ).toBeEnabled();
              await page.getByRole("menuitem", { name: "Copy SQL" }).click();
              await expect
                .poll(() => page.evaluate(() => navigator.clipboard.readText()))
                .toBe(sql);
              await menu.click();
              const refreshed = queryResponse(page, location.threadId, true);
              await page.getByRole("menuitem", { name: "Refresh" }).click();
              const next = await refreshed;
              expect(next.status()).toBe(200);
              const nextRequest = runDocQuery.input.parse(
                next.request().postDataJSON(),
              );
              expect(nextRequest.query_id).not.toBe(request.query_id);
              await expect(block.getByRole("cell")).toHaveText(expectedLabels);
              await expect(header).toContainText("Updated");
            }

            await page.screenshot({
              path: info.outputPath(`${name}-${location.name}.png`),
            });
            observations.push({
              account: name,
              memberId: account.id,
              threadId: location.threadId,
              branch: result.branch,
              block: request.block,
              values: expectedLabels,
            });
          }
        }
        // Keep each reader's existing PR open while only B loses RDB membership.
        const revoked = queryResponse(B, pullId);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        const denied = await revoked;
        expect(denied.status()).toBe(404);
        await expect(
          B.getByText("Database not found or you don't have access."),
        ).toBeVisible();
        await expect(B.locator('[data-slot="query-block"]')).toHaveCount(0);
        await expect(
          B.getByText("On the Issue branch", { exact: true }),
        ).toHaveCount(0);
        const authorBlock = A.locator('[data-slot="query-block"]');
        const authorHeader = authorBlock.getByRole("button", {
          name: /fixture_labels/,
        });
        await expect(authorHeader).toContainText("2 rows");
        if ((await authorHeader.getAttribute("aria-expanded")) === "false")
          await authorHeader.click();
        await expect(
          authorBlock.getByRole("cell", { name: "On the Issue branch" }),
        ).toBeVisible();

        const visible = await contexts[1].request.post(
          `${origin}/api/commands/thread.get`,
          {
            data: { threadId: pullId },
          },
        );
        expect(visible.status()).toBe(200);
        expect(
          conversationCommands.getThread.output.parse(await visible.json())
            .thread.body,
        ).toContain(staticQuery);
        await B.screenshot({
          path: info.outputPath("reader-after-rdb-revocation.png"),
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              observations,
              revocation: {
                threadId: pullId,
                memberId: b.id,
                query: denied.status(),
                thread: visible.status(),
              },
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
        await fixture.setDatabasePrivate(false);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
