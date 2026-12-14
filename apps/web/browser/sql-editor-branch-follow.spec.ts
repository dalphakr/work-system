import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { executeData } from "@work-system/protocol/data-execute";
import { createReviewedCustomers } from "../../../tests/e2e/reviewed-customers.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";
import { showWorkspaceSidebar } from "./workspace-sidebar-fixture";

// 08 DV-10 and DE-09 (P-307): the SQL editor's address has no branch, so each
// run and the header badge follow the data branch selected at that moment.
const editor = (page: Page) => page.locator('[data-slot="sql-editor-screen"]');
const result = (page: Page) => editor(page).locator('[data-slot="sql-result"]');
const sql = (page: Page) => editor(page).getByRole("textbox", { name: "SQL" });
const run = (page: Page) => editor(page).getByRole("button", { name: /^Run/ });
const reviewRequired =
  /go through pull requests\. Choose an issue to run them\./;

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/commands/${command}`) &&
      response.request().method() === "POST",
  );
}

async function sidebarPick(page: Page, option: RegExp, search?: string) {
  const sidebar = await showWorkspaceSidebar(page);
  const picker = sidebar.locator('[data-slot="data-branch-selector"]');
  if (!(await picker.isVisible()))
    await sidebar
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
  await picker.getByRole("button").first().click();
  if (search) await page.getByPlaceholder("Search issues").fill(search);
  await page.getByRole("option", { name: option }).click();
  await expect(page.getByRole("option", { name: option })).toBeHidden();
  if (await page.getByRole("button", { name: "Dismiss sidebar" }).isVisible())
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
}

test("P-307 SQL editor runs on the branch selected at run time", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async (fixture) => {
      const {
        a,
        b,
        author,
        branch: prepBranch,
        rdb,
        channelId,
        origin,
        invoke,
        prepareRowTracking,
        setRequireReview,
      } = fixture;
      const makeScope = (branch: string) => ({
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: a.id,
      });
      async function local(name: string, args: unknown) {
        const response = await fetch(
          `${author.discovery.baseUrl}/api/commands/${name}`,
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: `Bearer ${author.discovery.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(args),
          },
        );
        expect(response.ok, `${name}: ${await response.clone().text()}`).toBe(
          true,
        );
        return response.json();
      }
      await createReviewedCustomers({
        a,
        b,
        base: { rdb, branch: prepBranch },
        invoke,
        scope: makeScope(prepBranch),
        snapshot: () => author.list(),
        command: local,
      });
      await prepareRowTracking("customers");
      await setRequireReview(true);
      const issue = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Deactivate a customer",
        body: "Run SQL on the selected branch",
      });
      const { identifier } = await invoke(a, "projects.issue.get", {
        threadId: issue.threadId,
      });
      const update = "update customers set status = 'inactive' where id = 1";

      const context = await browser.newContext();
      try {
        const A = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const executes: unknown[] = [];
        A.on("request", (request) => {
          if (
            request.url().endsWith("/api/commands/data.execute") &&
            request.method() === "POST"
          )
            executes.push(request.postDataJSON());
        });
        const badge = () =>
          editor(A).getByText(identifier, { exact: true }).filter({
            visible: true,
          });

        // Opened on Original with Require review on: the write waits for an issue.
        await A.goto(`${origin}/data/workspace/sql`);
        await sql(A).fill(update);
        await expect(badge()).toHaveCount(0);
        const readOnly = posted(A, "data.query");
        await run(A).click();
        expect((await (await readOnly).json()).error.code).toBe("read_only");
        await expect(result(A).getByText(reviewRequired)).toBeVisible();
        expect(executes).toHaveLength(0);
        for (const width of [1424, 1014, 784]) {
          await A.setViewportSize({ width, height: 900 });
          await expect(
            result(A).getByRole("button", { name: "Choose issue" }),
          ).toBeInViewport({ ratio: 1 });
          await A.screenshot({
            path: info.outputPath(`sql-review-required-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        // Choose issue opens the branch selector and the badge follows it.
        await result(A).getByRole("button", { name: "Choose issue" }).click();
        await A.getByPlaceholder("Search issues").fill(identifier);
        await A.getByRole("option", { name: new RegExp(identifier) }).click();
        await expect(badge()).toBeVisible();
        await expect(result(A).getByText(reviewRequired)).toHaveCount(0);
        const written = posted(A, "data.execute");
        await run(A).click();
        const output = executeData.output.parse(await (await written).json());
        expect(output.changes).toHaveLength(1);
        expect(executeData.input.parse(executes[0])).toMatchObject({
          rdb,
          branch: issue.threadId,
          sql: update,
        });
        await expect(
          result(A).getByText(/1 change added to local changes/),
        ).toBeVisible();
        expect((await author.list(issue.threadId)).changes).toHaveLength(1);
        await A.screenshot({ path: info.outputPath("sql-issue-written.png") });

        // The sidebar selector moves the open tab back to Original and again to
        // the issue (the 0.1.1571 report).
        await sidebarPick(A, /^Original/);
        await expect(badge()).toHaveCount(0);
        await expect(result(A).getByText(/added to local changes/)).toHaveCount(
          0,
        );
        await run(A).click();
        await expect(result(A).getByText(reviewRequired)).toBeVisible();
        expect(executes).toHaveLength(1);
        await sidebarPick(A, new RegExp(identifier), identifier);
        await expect(badge()).toBeVisible();
        await A.screenshot({ path: info.outputPath("sql-sidebar-issue.png") });

        // DE-09: INSERT and DELETE on the issue branch record row changes.
        const insert =
          "insert into customers (name, status) values ('Customer 6', 'active')";
        const remove = "delete from customers where id = 2";
        for (const [index, statement] of [insert, remove].entries()) {
          await sql(A).fill(statement);
          const rowWrite = posted(A, "data.execute");
          await run(A).click();
          const rowOutput = executeData.output.parse(
            await (await rowWrite).json(),
          );
          expect(rowOutput.changes).toHaveLength(1);
          expect(executeData.input.parse(executes[index + 1])).toMatchObject({
            rdb,
            branch: issue.threadId,
            sql: statement,
          });
          await expect(
            result(A).getByText(/1 change added to local changes/),
          ).toBeVisible();
        }
        expect((await author.list(issue.threadId)).changes).toHaveLength(3);
        await A.screenshot({ path: info.outputPath("sql-issue-delete.png") });

        // Without Require review, a write on Original records on Original (DV-04).
        await setRequireReview(false);
        await sidebarPick(A, /^Original/);
        await A.reload();
        await expect(badge()).toHaveCount(0);
        await sql(A).fill(update);
        const originalWrite = posted(A, "data.execute");
        await run(A).click();
        expect((await originalWrite).ok()).toBe(true);
        expect(executeData.input.parse(executes[3])).toMatchObject({
          rdb,
          branch: "original",
          sql: update,
        });
        await expect(
          result(A).getByText(/1 change added to local changes/),
        ).toBeVisible();
        expect((await author.list("original")).changes).toHaveLength(1);
        await A.screenshot({
          path: info.outputPath("sql-original-written.png"),
        });

        // The badge follows the sidebar in a floating tab and in a Drawer.
        await A.locator(".ws-top .ws-tab")
          .filter({ hasText: /SQL/ })
          .last()
          .getByRole("button")
          .first()
          .click({ button: "right" });
        await A.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = A.locator('[data-slot="floating-tab-dialog"]:visible');
        await expect(floating.locator(editor(A))).toBeVisible();
        for (const [width, height] of [
          [1424, 900],
          [1014, 900],
          [784, 900],
        ]) {
          await A.setViewportSize({ width, height });
          await sidebarPick(A, new RegExp(identifier), identifier);
          await expect(badge()).toBeVisible();
          await A.screenshot({
            path: info.outputPath(`sql-floating-issue-${width}.png`),
          });
          await sidebarPick(A, /^Original/);
          await expect(badge()).toHaveCount(0);
        }
        await A.setViewportSize({ width: 1424, height: 900 });
        const toolTab = A.getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .last()
          .getByRole("button")
          .first();
        await toolTab.click();
        await expect(floating).toBeHidden();
        const source = await toolTab.boundingBox(),
          pane = await A.locator(".ws-pane:visible").first().boundingBox();
        if (!source || !pane) throw Error("Missing floating tab or main pane");
        await A.mouse.move(
          source.x + source.width / 2,
          source.y + source.height / 2,
        );
        await A.mouse.down();
        await A.mouse.move(
          pane.x + pane.width * 0.995,
          pane.y + pane.height / 2,
          {
            steps: 18,
          },
        );
        await A.mouse.up();
        const drawer = A.locator('[data-slot="drawer-tab"]:visible');
        await expect(drawer.locator(editor(A))).toBeVisible();
        for (const [width, height] of [
          [1424, 900],
          [1014, 900],
          [784, 900],
        ]) {
          await A.setViewportSize({ width, height });
          await sidebarPick(A, new RegExp(identifier), identifier);
          await expect(badge()).toBeVisible();
          await A.screenshot({
            path: info.outputPath(`sql-drawer-issue-${width}.png`),
          });
          await sidebarPick(A, /^Original/);
          await expect(badge()).toHaveCount(0);
        }

        await sql(A).fill("update customers set status = 'reviewed'");
        await run(A).click();
        await expect(
          result(A).getByText(/5 changes added to local changes/),
        ).toBeVisible();
        const table = await context.newPage();
        await table.goto(
          `${origin}/data/workspace/schemas/public/tables/customers`,
        );
        await table
          .getByRole("button", { name: "Apply changes", exact: true })
          .click();
        const confirm = table.getByRole("dialog", {
          name: "Apply 5 changes to Workspace?",
        });
        for (const width of [1424, 1014, 784]) {
          await table.setViewportSize({ width, height: 900 });
          await expect(
            confirm.getByText("Update all 5 rows in public.customers", {
              exact: true,
            }),
          ).toBeVisible();
          await table.screenshot({
            path: info.outputPath(`sql-update-all-${width}.png`),
          });
        }

        await writeFile(
          info.outputPath("sql-branch-follow.json"),
          JSON.stringify(
            {
              issue: identifier,
              executes: executes.map((input) => {
                const parsed = executeData.input.parse(input);
                return { branch: parsed.branch, sql: parsed.sql };
              }),
            },
            null,
            2,
          ),
        );
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true },
  );
});
