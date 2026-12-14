import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const table = "public.web_input";
const message = "Keep this discussion when the reviewed row is deleted";

function response(page: Page, command: string) {
  return page.waitForResponse((res) =>
    res.url().endsWith(`/api/commands/${command}`),
  );
}

test("08 6.5 a reviewed row deletion updates both open comment views", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, addOriginalLabel, invoke }) => {
      await addOriginalLabel("Another original row");
      const owner = await browser.newContext();
      const member = await browser.newContext();
      try {
        const A = await openSession(
          owner,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          member,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const views = [A, B].map((page, i) => {
          const changes: unknown[] = [];
          page.on("websocket", (socket) => {
            if (new URL(socket.url()).pathname !== "/ws") return;
            socket.on("framereceived", ({ payload }) => {
              const event = JSON.parse(payload.toString());
              if (
                event.type === "data.changed" &&
                event.payload.rdbId === rdb &&
                `${event.payload.schema}.${event.payload.table}` === table
              )
                changes.push(event);
            });
          });
          const drawer = page.getByRole("dialog", {
            name: "web_input | Comments",
          });
          return {
            page,
            drawer,
            member: i === 0 ? a : b,
            original: page.getByText("Existing", { exact: true }),
            pin: drawer.locator('[data-slot="row-thread-label"]'),
            changes,
          };
        });
        await Promise.all(
          views.map(async ({ page, original }) => {
            await page.goto(
              `${origin}/data/workspace/schemas/public/tables/web_input`,
            );
            await expect(original).toBeVisible();
          }),
        );
        const [writer, other] = views;
        await writer.original.click({ button: "right" });
        await A.getByRole("menuitem", {
          name: "Comment on row",
          exact: true,
        }).click();
        await expect(writer.drawer).toBeVisible();
        await writer.drawer
          .getByRole("textbox", { name: "Comment on web_input", exact: true })
          .fill(message);
        const posting = response(A, "thread.create");
        await writer.drawer
          .getByRole("button", { name: "Send", exact: true })
          .click();
        const posted = await posting;
        expect(posted.ok()).toBe(true);
        const { id: threadId } = conversationCommands.createThread.output.parse(
          await posted.json(),
        );
        await other.page
          .locator('[data-slot="table-screen"]')
          .getByRole("button", { name: "Comments", exact: true })
          .click();
        const documents = await Promise.all(
          views.map(async ({ page, drawer, pin }) => {
            await expect(
              drawer.getByText(message, { exact: true }),
            ).toBeVisible();
            await expect(
              pin.getByRole("button", { name: "web_input · 1", exact: true }),
            ).toBeEnabled();
            await expect(
              pin.getByText("Row deleted", { exact: true }),
            ).toHaveCount(0);
            const card = drawer.getByRole("link", {
              name: "Open thread details",
              exact: true,
            });
            await expect(card).toHaveAttribute(
              "href",
              new RegExp(`/thread/${threadId}$`),
            );
            return page.evaluateHandle(() => document);
          }),
        );
        await B.screenshot({ path: info.outputPath("before-merge.png") });

        await reader.updateLabel(null);
        const { changes: recorded } = await reader.list();
        expect(recorded).toHaveLength(1);
        expect(recorded[0]).toMatchObject({
          op: "delete",
          recordedBy: b.id,
          tableName: "web_input",
        });
        const { requestId: pullId, dataVersion } = await reader.uploadNewPull(
          "Delete reviewed original row",
        );
        expect(dataVersion).toBe(1);
        const approvalId = randomUUID();
        const approval = await invoke(a, "thread.create", {
          id: approvalId,
          parentThreadId: pullId,
          body: "Approved",
          review: { verdict: "approve", data_version: dataVersion },
        });
        expect(approval.id).toBe(approvalId);
        for (const { pin, original } of views) {
          await expect(original).toBeVisible();
          await expect(
            pin.getByText("Row deleted", { exact: true }),
          ).toHaveCount(0);
        }
        const { applyId, state } = await invoke(a, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: dataVersion,
        });
        expect(state).toBe("merged");

        const observations = [];
        try {
          for (const [
            i,
            { page, drawer, pin, original, member, changes },
          ] of views.entries()) {
            await expect(
              pin.getByText("Row deleted", { exact: true }),
            ).toBeVisible();
            await expect(
              pin.getByRole("button", { name: "web_input · 1", exact: true }),
            ).toBeDisabled();
            await expect(original).toHaveCount(0);
            await expect(
              page.getByText("Another original row", { exact: true }),
            ).toBeVisible();
            await expect(
              page.locator('[data-slot="data-row"][data-highlighted="true"]'),
            ).toHaveCount(0);
            expect(
              await page.evaluate(
                (before) => before === document,
                documents[i],
              ),
            ).toBe(true);
            expect(changes.length).toBeGreaterThan(0);
            await page.screenshot({
              path: info.outputPath(`deleted-${i + 1}.png`),
            });

            const card = drawer.getByRole("link", {
              name: "Open thread details",
              exact: true,
            });
            await expect(card).toHaveAttribute(
              "href",
              new RegExp(`/thread/${threadId}$`),
            );
            const opening = page.waitForResponse(
              (res) =>
                res.url().endsWith("/api/commands/thread.get") &&
                res.request().postDataJSON().threadId === threadId,
            );
            await card.click();
            const opened = await opening;
            const { thread } = conversationCommands.getThread.output.parse(
              await opened.json(),
            );
            expect(thread).toMatchObject({
              id: threadId,
              body: message,
              row_deleted: true,
            });
            const details = page.locator(
              `[data-conversation-thread="${threadId}"]`,
            );
            await expect(
              details.getByText(message, { exact: true }),
            ).toBeVisible();
            await expect(
              details.getByText("Row deleted", { exact: true }),
            ).toBeVisible();
            observations.push({
              member: member.id,
              opened: thread.id,
              status: opened.status(),
              changes,
            });
          }
        } finally {
          await writeFile(
            info.outputPath("receipt.json"),
            JSON.stringify(
              {
                pullId,
                dataVersion,
                approvalId,
                applyId,
                threadId,
                deletion: recorded[0].id,
                observed: observations,
                views: await Promise.all(
                  views.map(async ({ member, drawer, pin, changes }) => ({
                    member: member.id,
                    changes,
                    drawer: await drawer.count(),
                    pins: await pin.allTextContents(),
                  })),
                ),
              },
              null,
              2,
            ),
          );
        }
        const surviving = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(surviving.rows.map(({ values }) => values.label)).toEqual([
          "Another original row",
        ]);
      } finally {
        await Promise.all([owner.close(), member.close()]);
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
