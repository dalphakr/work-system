import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const sql = "select label from public.web_input order by id";
const body = [
  "Review selected file and device data",
  "",
  "```sql posted_rows",
  sql,
  "```",
].join("\n");

function queryResponse(page: Page, threadId: string, fresh = false) {
  return page.waitForResponse((res) => {
    if (!res.url().endsWith("/api/commands/docQuery.run")) return false;
    const input = runDocQuery.input.parse(res.request().postDataJSON());
    return (
      input.source.kind === "thread" &&
      input.source.threadId === threadId &&
      input.block === "posted_rows" &&
      Boolean(input.fresh) === fresh
    );
  });
}

test("08 3.5 replaces the mixed PR query result in both open windows", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      branch,
      author,
      reader,
      origin,
      invoke,
      rdb,
      selectedPath,
      excludedPath,
      providerActions,
    }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const composer = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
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
        const pullEventSequences = [A, B].map((page) => {
          const events = new Map<number, string>();
          page.on("websocket", (socket) => {
            if (new URL(socket.url()).pathname !== "/ws") return;
            socket.on("framereceived", ({ payload }) => {
              const event = JSON.parse(payload.toString());
              if (event.type === "projects.pull.updated") {
                events.set(event.sequence, event.payload.threadId);
              }
            });
          });
          return events;
        });
        async function prepare() {
          await composer.goto(`${origin}/#/thread/${branch}`);
          await composer.getByRole("textbox", { name: "Reply..." }).click();
          await composer.getByRole("tab", { name: "PR", exact: true }).click();
          for (const name of [excludedPath, "people"]) {
            await composer
              .getByRole("checkbox", { name: `Include ${name}`, exact: true })
              .uncheck();
          }
        }
        function upload() {
          return composer.waitForResponse(
            (r) =>
              r.url().endsWith("/local.data.upload") &&
              r.request().method() === "POST",
          );
        }
        await author.updateLabel("Published version one");
        await prepare();
        await composer
          .getByRole("textbox", { name: "Reply..." })
          .fill("Review selected file and device data");
        await composer
          .getByRole("tab", { name: "Ready for review", exact: true })
          .click();
        const creating = upload();
        await composer
          .getByRole("button", { name: "Send", exact: true })
          .click();
        const created = await creating;
        expect(created.status()).toBe(200);
        const { pullId, headSha, dataUpload } = await created.json();
        expect(dataUpload).toMatchObject({ dataVersion: 1 });
        expect(
          await invoke(a, "thread.update", { threadId: pullId, body }),
        ).toMatchObject({ id: pullId, body });
        const address = `${origin}/#/pull-request/${pullId}`;
        const first = [["Published version one"], ["Selected device row"]];
        const second = [["Published version two"], ["Selected device row"]];
        async function showRows(page: Page, rows: string[][]) {
          const header = page.getByRole("button", { name: /posted_rows/ });
          await expect(header).toContainText("FLOW-001");
          await expect(header).toContainText("2 rows");
          if ((await header.getAttribute("aria-expanded")) !== "true")
            await header.click();
          const result = page
            .locator('[data-slot="query-block"]')
            .filter({ has: page.getByRole("button", { name: /posted_rows/ }) });
          await expect(result.getByRole("cell")).toHaveText(rows.flat());
          // The wrapper has display: contents. Measure the visible SQL border.
          const gap = await result.evaluate((block) => {
            const prose = block
              .closest(".work-markdown-body")
              ?.querySelector("p");
            if (!prose) throw Error("Missing PR description");
            return (
              block.getBoundingClientRect().top -
              prose.getBoundingClientRect().bottom
            );
          });
          expect(gap).toBe(14);
        }
        const observed = [];
        async function read(
          page: Page,
          expected: string[][],
          fresh: boolean,
          phase: string,
          member: string,
          open: () => Promise<unknown>,
        ) {
          const next = queryResponse(page, pullId, fresh);
          await open();
          const response = await next;
          expect(response.status()).toBe(200);
          const input = runDocQuery.input.parse(
            response.request().postDataJSON(),
          );
          const value = runDocQuery.output.parse(await response.json());
          expect(input.sql).toBe(sql);
          expect(value.branch).toBe(branch);
          expect(value.rows).toEqual(expected);
          await showRows(page, expected);
          observed.push({
            phase,
            member,
            query: input.query_id,
            branch: value.branch,
            rows: value.rows,
            fresh,
          });
        }
        for (const [page, member] of [
          [A, a.id],
          [B, b.id],
        ] as const) {
          await read(page, first, false, "v1", member, () =>
            page.goto(address),
          );
        }
        await expect(
          B.getByRole("region", { name: "Files changed" }).getByText(
            selectedPath,
            { exact: true },
          ),
        ).toBeVisible();
        await expect(B.locator('[data-slot="data-changes"]')).toBeVisible();
        await author.updateLabel("Published version two");
        const pending = (await author.list()).changes;
        const local = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "web_input",
          local_changes: pending,
        });
        expect(local.rows.map((row) => row.values.label)).toEqual(
          second.flat(),
        );
        for (const [page, member] of [
          [A, a.id],
          [B, b.id],
        ] as const) {
          await read(
            page,
            first,
            true,
            "device-only edit",
            member,
            async () => {
              await page
                .getByRole("button", { name: "Query actions", exact: true })
                .click();
              await page.getByRole("menuitem", { name: "Refresh" }).click();
            },
          );
        }
        await B.screenshot({
          path: info.outputPath("reader-v1-after-device-edit.png"),
        });
        await prepare();
        for (const events of pullEventSequences) events.clear();
        const documents = await Promise.all(
          [A, B].map((page) => page.evaluateHandle(() => document)),
        );
        const live = [A, B].map((page) => {
          const block = page.locator('[data-slot="query-block"]').filter({
            has: page.getByRole("button", { name: /posted_rows/ }),
          });
          const responses: unknown[] = [];
          page.on("response", async (response) => {
            if (response.url().endsWith("/api/commands/docQuery.run")) {
              responses.push({
                status: response.status(),
                result: await response.json().catch(() => null),
              });
            }
          });
          return { block, responses };
        });
        await Promise.all(
          [A, B].map((page) =>
            page.evaluate((threadId) => {
              window.addEventListener(
                "work-system:posted-thread-updated",
                (event) => {
                  if (
                    event instanceof CustomEvent &&
                    event.detail.threadId === threadId
                  ) {
                    Object.assign(document.documentElement.dataset, {
                      observedPullUpdate: threadId,
                    });
                  }
                },
              );
            }, pullId),
          ),
        );
        const updating = upload();
        await composer
          .getByRole("button", { name: "Send", exact: true })
          .click();
        const updated = await updating;
        expect(updated.status()).toBe(200);
        expect(await updated.json()).toMatchObject({ dataVersion: 2 });
        expect(updated.request().postDataJSON()).toMatchObject({
          pullRequestId: pullId,
          expectedDataVersion: 1,
        });
        try {
          await expect
            .poll(
              () =>
                Promise.all(
                  live.map(({ block }) =>
                    block.getByRole("cell").allTextContents(),
                  ),
                ),
              { timeout: 10_000 },
            )
            .toEqual([second.flat(), second.flat()]);
          for (const events of pullEventSequences) {
            expect(Array.from(events.values())).toContain(pullId);
          }
          for (const [index, page] of [A, B].entries()) {
            const sameDocument = await page.evaluate(
              (before) => before === document,
              documents[index],
            );
            expect(sameDocument).toBe(true);
          }
        } finally {
          await writeFile(
            info.outputPath("open-windows.json"),
            JSON.stringify(
              {
                pullId,
                rows: await Promise.all(
                  live.map(({ block }) =>
                    block.getByRole("cell").allTextContents(),
                  ),
                ),
                responses: live.map(({ responses }) => responses),
                pullEventSequences: pullEventSequences.map((events) =>
                  Array.from(events).filter(([, id]) => id === pullId),
                ),
                observedThreadUpdate: await Promise.all(
                  [A, B].map((page) =>
                    page
                      .locator("html")
                      .getAttribute("data-observed-pull-update"),
                  ),
                ),
              },
              null,
              2,
            ),
          );
        }
        await B.screenshot({ path: info.outputPath("reader-v2.png") });
        const original = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(original.rows.map((row) => row.values.label)).toEqual([
          "Existing",
        ]);
        const contextEvidence = [];
        for (const member of [a, b]) {
          const assembled = await invoke(member, "context.assemble", {
            threadId: pullId,
          });
          const part = await invoke(member, "context.getThread", {
            threadId: pullId,
            parts: ["body"],
          });
          for (const context of [assembled.context, part.body]) {
            expect(context).toContain(body);
            for (const label of new Set([...first.flat(), ...second.flat()])) {
              expect(context).not.toContain(label);
            }
          }
          contextEvidence.push({
            member: member.id,
            assembledSourceMatches: true,
            threadBodySourceMatches: true,
            queryValuesFound: 0,
          });
        }
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              pullId,
              headSha,
              branch,
              projectFile: selectedPath,
              observed,
              original: original.rows.map((row) => row.values.label),
              providerActions: providerActions.map((action) => action.action),
              gitHub: "isolated HTTP fixture with real Git objects",
              contextEvidence,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { liveEvents: true },
  );
});
