import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("an open Apply dialog receives the changed review policy and its selection can move", async ({
  browser,
}) => {
  await withInsertFixture(
    async (f) => {
      const { a, b, origin, rdb, reader, author, invoke } = f;
      const issue = await invoke(a, "projects.issue.create", {
        channelId: f.channelId,
        title: "Policy race destination",
        body: "Move the retained change for review.",
      });
      await f.seedReaderAdmin();
      const policy = (require_review: boolean) =>
        invoke(b, "rdb.update", { rdbId: rdb, require_review });
      await policy(false);
      await author.updateLabel("Selected before policy change");
      await reader.insert("people", { name: "Other registration" });
      const other = await reader.list();
      const before = await author.list();
      const rows = () =>
        invoke(b, "table.rows", { rdb, schema: "public", table: "web_input" });
      const history = () =>
        invoke(b, "dataHistory.list", {
          rdb,
          schema: "public",
          table: "web_input",
        });
      const original = await rows();
      const previous = await history();
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        await page.goto(origin + "/data/workspace/local-changes/original");
        const open = page.getByRole("button", {
          name: "Apply changes",
          exact: true,
        });
        await expect(open).toBeEnabled();
        await open.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("Apply 1 change");
        f.beforeNextApply(async () => {
          await policy(true);
        });
        const responseTo = (name: string) =>
          page.waitForResponse(
            (r) =>
              r.request().method() === "POST" && r.url().endsWith("/" + name),
          );
        const rejected = responseTo("local.data.apply");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        const apply = await rejected;
        const error = (await apply.json()).error;
        console.log("Apply after policy change", apply.status(), error.code);
        expect(apply.status()).toBe(409);
        expect(error.code).toBe("review_required");
        const refused = await author.list();
        expect(refused.changes).toEqual(before.changes);
        await page.reload();
        const screen = page.locator('[data-slot="local-changes-screen"]');
        await screen
          .getByRole("button", { name: "More", exact: true })
          .first()
          .click();
        await page
          .getByRole("menuitem", { name: "Move to…", exact: true })
          .click();
        const moved = responseTo("local.data.move");
        await page
          .getByRole("option", { name: /Policy race destination/ })
          .click();
        const move = await moved;
        const result = await move.json();
        console.log(
          "Move after refusal",
          move.status(),
          result.error?.message,
          "pending",
          refused.pendingApplies.length,
        );
        expect(move.status()).toBe(200);
        expect(refused.pendingApplies).toEqual([]);
        expect((await author.list()).changes).toEqual([]);
        expect(
          (await author.list(issue.threadId)).changes.map((c) => c.id),
        ).toEqual(before.changes.map((c) => c.id));
        expect(await reader.list()).toEqual(other);
        expect((await rows()).rows).toEqual(original.rows);
        expect((await history()).items).toEqual(previous.items);
      } finally {
        await context.close();
      }
    },
    { original: true, readerIsMember: true },
  );
});
