import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

const editor = (page: Page) => page.locator('[data-slot="sql-editor-screen"]');
const sqlInput = (page: Page) =>
  editor(page).getByRole("textbox", { name: "SQL" });
const run = (page: Page) => editor(page).getByRole("button", { name: /^Run/ });

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/commands/${command}`) &&
      response.request().method() === "POST",
  );
}

async function shots(page: Page, path: (name: string) => string, name: string) {
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 860 });
    await page.screenshot({ path: path(`${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1424, height: 860 });
}

async function runSql(page: Page, sql: string) {
  await sqlInput(page).fill(sql);
  const recorded = posted(page, "local.data.record");
  await run(page).click();
  expect((await recorded).ok()).toBe(true);
}

// 08 DE-09, DE-14, DH-03: the SQL editor records CREATE VIEW and DROP VIEW as
// structure changes, Apply changes applies them on Original, the other member
// reads the view, and History reverts it.
test("08 DE-09 SQL editor view DDL applies on Original and reverts from History", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke, setRequireReview }) => {
      await setRequireReview(false);
      const writer = await browser.newContext();
      const other = await browser.newContext();
      const path = (name: string) => info.outputPath(name);
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          other,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(database + "/sql");
        await runSql(
          A,
          "create view public.label_view as select id, label from public.web_input;",
        );
        const recorded = (await author.list("original")).changes;
        expect(recorded).toHaveLength(1);
        expect(recorded[0]).toMatchObject({
          op: "structure",
          before: null,
          after: { kind: "view", schema: "public", name: "label_view" },
        });
        await shots(A, path, "sql-create-view");

        // The editor in a floating tab records the same way.
        await A.locator(".ws-top [data-slot=tab]")
          .last()
          .click({ button: "right" });
        await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = A.locator('[data-slot="floating-tab-dialog"]');
        await expect(floating).toBeVisible();
        await floating
          .getByRole("textbox", { name: "SQL" })
          .fill("comment on view public.label_view is 'Labels';");
        const commented = posted(A, "local.data.record");
        await floating.getByRole("button", { name: /^Run/ }).click();
        expect((await commented).ok()).toBe(true);
        await shots(A, path, "sql-floating-comment");
        await floating
          .getByRole("button", { name: "Close", exact: true })
          .click();
        expect((await author.list("original")).changes).toHaveLength(2);

        await A.goto(database + "/schemas/public");
        const schema = A.locator('[data-slot="schema-screen"]');
        await expect(schema).toContainText("label_view");
        await shots(A, path, "schema-added-view");

        await A.goto(database + "/local-changes/original");
        const screen = A.locator('[data-slot="local-changes-screen"]');
        await expect(screen).toContainText("label_view");
        await shots(A, path, "local-changes-view");
        await screen
          .getByRole("button", { name: "Apply changes", exact: true })
          .click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText("Create view public.label_view");
        await shots(A, path, "apply-create-view");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(0);

        const read = await invoke(b, "data.query", {
          rdb,
          query_id: postId(),
          sql: "select label from public.label_view order by id",
        });
        expect(read.rows).toEqual([["Existing"]]);
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(database + "/schemas/public");
        await expect(B.locator('[data-slot="schema-screen"]')).toContainText(
          "label_view",
        );
        await B.screenshot({ path: path("reader-schema-1424.png") });

        // History of the view reverts the creation as a recorded deletion.
        await A.goto(database + "/schemas/public/tables/label_view");
        await A.getByRole("main")
          .getByRole("button", { name: "History", exact: true })
          .click();
        const entry = A.locator('[data-slot="data-history-item"]').first();
        await expect(entry).toBeVisible();
        await shots(A, path, "view-history");
        await entry.getByRole("button", { name: "More", exact: true }).click();
        const reverting = posted(A, "dataHistory.revert");
        await A.getByRole("menuitem", { name: "Revert", exact: true }).click();
        expect((await reverting).ok()).toBe(true);
        const revert = A.getByRole("dialog", {
          name: "Revert history changes",
        });
        await expect(revert).toContainText("Delete view public.label_view");
        await shots(A, path, "revert-view");
        await revert
          .getByRole("button", { name: "Add to local changes", exact: true })
          .click();
        await expect(revert).toHaveCount(0);
        await expect
          .poll(async () =>
            (await author.list("original")).changes.map(
              (c) => c.after?.description ?? null,
            ),
          )
          .toEqual([null, null]);
        const reverse = (await author.list("original")).changes;
        expect(reverse[0].before.description).toBe("Labels");
        expect(reverse[0].after.kind).toBe("view");
        expect(reverse[1].after).toBeNull();

        await A.goto(database + "/local-changes/original");
        await screen
          .getByRole("button", { name: "Apply changes", exact: true })
          .click();
        await expect(dialog).toContainText("Delete view public.label_view");
        await shots(A, path, "apply-delete-view");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(
          invoke(b, "data.query", {
            rdb,
            query_id: postId(),
            sql: "select label from public.label_view",
          }),
        ).rejects.toThrow();
      } finally {
        await writer.close();
        await other.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});

// 08 DE-09, DV-20, DR-15: on an Issue branch a view reads a column the same
// batch adds, goes out in a data PR, and the other member reviews its Diff
// and merges it.
test("08 DE-09 SQL editor view DDL on an Issue goes through a data PR", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke, branch }) => {
      const writer = await browser.newContext();
      const other = await browser.newContext();
      const path = (name: string) => info.outputPath(name);
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          other,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(
          database + "/schemas/public/tables/web_input?branch=FLOW-001",
        );
        await A.locator("[data-frame-menu-header]")
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Open in SQL editor" }).click();
        const before = (await author.list()).changes.length;
        await runSql(
          A,
          "alter table public.web_input add column tier text;\n" +
            "create view public.tier_view as select id, label, tier from public.web_input;",
        );
        const recorded = (await author.list()).changes.slice(before);
        expect(recorded.map((c) => c.after?.kind ?? c.op)).toEqual([
          "structure",
          "view",
        ]);
        await shots(A, path, "issue-sql-view");

        await A.goto(database + "/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        await A.getByRole("button", {
          name: "Open data PR composer",
          exact: true,
        }).click();
        await A.getByRole("textbox", { name: "Reply..." }).fill("Tier view");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const receipt = await upload;
        expect(receipt.ok()).toBe(true);
        const { requestId, dataVersion } = await receipt.json();

        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(origin + "/#/pull-request/" + requestId);
        await B.getByRole("button", { name: /tier_view/ }).click();
        const diff = B.locator('[data-slot="data-diff"]');
        await expect(diff).toContainText("tier_view");
        await shots(B, path, "reader-view-diff");
        // The same pull request opens in a drawer from the Issue thread.
        await B.goto(origin + "/#/thread/" + branch);
        await B.getByRole("link", { name: "Open pull request", exact: true })
          .first()
          .click({ button: "right" });
        await chooseOpenPlacement(B, "Drawer");
        const drawer = B.locator('[data-slot="drawer-tab"]').last();
        await expect(drawer).toBeVisible();
        await drawer.getByRole("button", { name: /tier_view/ }).click();
        await expect(drawer.locator('[data-slot="data-diff"]')).toContainText(
          "tier_view",
        );
        await shots(B, path, "reader-view-diff-drawer");
        await invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: requestId,
          body: "Approved",
          review: { data_version: dataVersion, verdict: "approve" },
        });
        const merged = await invoke(b, "pullRequest.merge", {
          pullRequestId: requestId,
          expectedDataVersion: dataVersion,
        });
        expect(merged.state).toBe("merged");
        const read = await invoke(b, "data.query", {
          rdb,
          query_id: postId(),
          sql: "select label, tier from public.tier_view order by id",
        });
        expect(read.rows[0]).toEqual(["Existing", null]);
        await writeFile(
          path("receipt.json"),
          JSON.stringify(
            { requestId, dataVersion, merged: merged.state },
            null,
            2,
          ),
        );
      } finally {
        await writer.close();
        await other.close();
      }
    },
    { readerIsMember: true, gitAccess: false, liveEvents: true },
  );
});
