import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("move one retained table, recover its receipt and reopen both branches", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (f) => {
      const { a, b, reader, invoke, branch, rdb, origin } = f;
      const destination = await invoke(a, "projects.issue.create", {
        channelId: f.channelId,
        title: "Move destination",
        body: "Review the moved rows",
      });
      await reader.insert("people", { name: "Retained person" });
      await reader.insert("web_input", {
        label: "Move this table",
        note: null,
      });
      const source = await reader.list();
      const target = await reader.list(destination.threadId);
      const readOriginal = () =>
        invoke(a, "table.rows", { rdb, schema: "public", table: "web_input" });
      const before = await readOriginal();
      await invoke(a, "projects.issue.remove", { threadId: branch });
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await page.goto(origin + "/data/workspace");
        const picker = page
          .locator('[data-slot="data-branch-selector"]')
          .first();
        if (!(await picker.isVisible()))
          await page
            .getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await picker.getByRole("button", { name: "Original" }).click();
        await page
          .getByRole("option", { name: /Review local changes/ })
          .click();
        const screen = page.locator('[data-slot="local-changes-screen"]');
        const table = screen
          .locator('[data-slot="data-diff"]')
          .filter({ hasText: "Move this table" });
        const dest = page.getByRole("option", { name: /Move destination/ });
        const menu = page.getByRole("menuitem", {
          name: "Move to…",
          exact: true,
        });
        const openMove = async () => {
          await table
            .getByRole("button", { name: "More", exact: true })
            .click();
          await menu.click();
          await expect(dest).toBeVisible();
          await expect(
            page.getByRole("option", { name: "Original", exact: true }),
          ).toHaveCount(0);
        };
        const sends: unknown[] = [];
        page.on("request", (req) => {
          if (req.method() === "POST" && req.url().endsWith("/local.data.move"))
            sends.push(req.postDataJSON());
        });
        await screen
          .getByRole("button", { name: "More", exact: true })
          .first()
          .click();
        await menu.click();
        await expect(dest).toBeVisible();
        await page.keyboard.press("Escape");
        expect(sends).toHaveLength(0);

        await openMove();
        f.dropNextMoveCheck();
        const offline = page.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.move") &&
            r.request().method() === "POST",
        );
        await dest.click();
        expect((await offline).ok()).toBe(false);
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(table).toBeVisible();
        await expect(
          screen.getByText("Retained person", { exact: true }),
        ).toBeVisible();
        expect(await reader.list()).toEqual(source);
        expect(await reader.list(destination.threadId)).toEqual(target);

        await openMove();
        await page.screenshot({
          path: info.outputPath("retained-table-move.png"),
        });
        await page.route(
          "**/local.data.move",
          async (route) => {
            const ack = await route.fetch();
            expect(ack.status()).toBe(200);
            await route.abort("failed");
          },
          { times: 1 },
        );
        await dest.click();
        await expect(page.getByRole("dialog")).toContainText(
          "Couldn't confirm the move.",
        );
        const replay = page.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.move") &&
            r.request().method() === "POST",
        );
        await page.getByRole("button", { name: "Try again" }).click();
        expect((await replay).status()).toBe(200);
        expect(sends).toHaveLength(3);
        expect(sends[2]).toEqual(sends[1]);
        expect(sends[1]).toMatchObject({
          baseHash: source.hash,
          destinationHash: target.hash,
          destinationBranch: destination.threadId,
          changes: source.changes
            .filter((c) => c.tableName === "web_input")
            .map(({ id, version }) => ({ id, version })),
        });
        await expect(table).toHaveCount(0);
        await expect(
          screen.getByText("Retained person", { exact: true }),
        ).toBeVisible();
        await reader.restart();
        await page.reload();
        await expect(
          screen.getByText("Retained person", { exact: true }),
        ).toBeVisible();
        expect((await reader.list()).changes.map((c) => c.tableName)).toEqual([
          "people",
        ]);
        await page.goto(
          origin + "/data/workspace/local-changes/" + destination.identifier,
        );
        await expect(
          screen.getByText("Move this table", { exact: true }),
        ).toBeVisible();
        await expect(
          screen.getByText("Retained person", { exact: true }),
        ).toHaveCount(0);
        expect(
          (await reader.list(destination.threadId)).changes.map(
            (c) => c.tableName,
          ),
        ).toEqual(["web_input"]);
        expect((await readOriginal()).rows).toEqual(before.rows);
        await page.screenshot({
          path: info.outputPath("destination-after-restart.png"),
        });
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
