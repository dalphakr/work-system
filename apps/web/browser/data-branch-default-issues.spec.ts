import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/" + command),
  );
}

async function openPicker(page: Page, url: string) {
  await page.goto(url);
  const picker = page.locator('[data-slot="data-branch-selector"]').first();
  if (!(await picker.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .first()
      .click();
  const listed = response(page, "projects.issue.list");
  await picker.getByRole("button", { name: /Original|FLOW-/ }).click();
  const input = (await listed).request().postDataJSON();
  expect(input).toMatchObject({ open: true, order: "recent" });
  return page;
}

test("the branch selector lists recent open issues without search text (P-268)", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, channelId, origin, author, invoke, db }) => {
      const long =
        "Clean up the quarterly import so every customer record keeps its original owner and region";
      const created = await invoke(a, "projects.issue.create", {
        channelId,
        body: long,
        title: long,
      });
      const hidden = await invoke(a, "projects.issue.create", {
        channelId,
        visibility: "private",
        body: "Private plan",
        title: "Private plan",
      });
      const done = await invoke(a, "projects.issue.create", {
        channelId,
        body: "Finished work",
        title: "Finished work",
      });
      await invoke(a, "projects.issue.update", {
        threadId: done.threadId,
        status: "completed",
      });
      const writer = await browser.newContext(),
        reader = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        // B has no local runtime, like an app that is not connected.
        const B = await openSession(reader, origin, b.state.headers);
        const database = origin + "/data/workspace";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.route(
          "**/api/commands/projects.issue.list",
          (route) =>
            route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "internal", message: "down" },
              }),
            }),
          { times: 1 },
        );
        const list = await openPicker(A, database);
        await expect(A.getByText("Couldn't load issues.")).toBeVisible();
        await expect(A.getByText(/No issues yet/)).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("author-issues-error.png"),
        });
        const retried = response(A, "projects.issue.list");
        await A.getByRole("button", { name: "Try again" }).click();
        expect((await retried).ok()).toBe(true);
        const issues = list;
        await expect(
          issues.getByRole("option", { name: new RegExp(created.identifier) }),
        ).toBeVisible();
        await expect(
          issues.getByRole("option", { name: new RegExp(hidden.identifier) }),
        ).toBeVisible();
        await expect(issues.getByText("Finished work")).toHaveCount(0);
        await expect(list.getByText(/No issues yet/)).toHaveCount(0);
        const order = await issues.getByRole("option").allInnerTexts();
        const position = (key: string) =>
          order.findIndex((t) => t.includes(key));
        expect(position(hidden.identifier)).toBeGreaterThan(0);
        expect(position(created.identifier)).toBe(
          position(hidden.identifier) + 1,
        );
        expect(position("FLOW-001")).toBeGreaterThan(
          position(created.identifier),
        );
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: info.outputPath("author-" + width + ".png"),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await issues
          .getByRole("option", { name: new RegExp(created.identifier) })
          .click();
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        await expect(picker.getByRole("button")).toContainText(
          created.identifier,
        );
        const screen = A.locator('[data-slot="database-screen"]');
        await screen.getByRole("button", { name: /public/ }).click();
        const schema = A.locator('[data-slot="schema-screen"]');
        await schema.getByRole("button", { name: "More", exact: true }).click();
        await A.getByRole("menuitem", {
          name: "New table",
          exact: true,
        }).click();
        const dialog = A.getByRole("dialog", { name: "New table in public" });
        await dialog.getByLabel("Name", { exact: true }).fill("import_runs");
        const recorded = response(A, "local.data.record");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const record = await recorded;
        expect(record.ok()).toBe(true);
        expect(record.request().postDataJSON().branch).toBe(created.threadId);
        const { changes } = await author.list(created.threadId);
        expect(changes).toEqual([
          expect.objectContaining({
            targetKind: "table",
            tableName: "import_runs",
          }),
        ]);
        await A.screenshot({ path: info.outputPath("author-created.png") });

        // 08 DV-01/DV-05: a device Entity shows in the Entities list of a branch that also has a new table.
        const entitiesPath = database + "/entities";
        await A.getByRole("button", { name: "Entities", exact: true })
          .first()
          .click();
        await expect(A).toHaveURL(entitiesPath);
        const entities = A.locator('[data-slot="entities-screen"]');
        await entities
          .getByRole("button", { name: "New entity", exact: true })
          .first()
          .click();
        const entityDialog = A.getByRole("dialog", {
          name: "New entity",
          exact: true,
        });
        await entityDialog
          .getByLabel("Name", { exact: true })
          .fill("web_entry");
        await entityDialog
          .getByLabel("Display name", { exact: true })
          .fill("Web entry");
        await entityDialog
          .getByRole("combobox", { name: "Key table", exact: true })
          .fill("public.web_input");
        await A.getByRole("option", {
          name: "public.web_input",
          exact: true,
        }).click();
        await entityDialog.locator("#new-entity-key-columns").fill("id");
        await A.getByRole("option", { name: "id", exact: true }).click();
        const entityRecorded = response(A, "local.data.record");
        await entityDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const entityLists: unknown[] = [];
        A.on("response", async (r) => {
          const name = r.url().split("/").pop() ?? "";
          if (
            name !== "entity.list" &&
            name !== "local.data.getChanges" &&
            name !== "local.data.listBranches"
          )
            return;
          entityLists.push({
            name,
            request: r.request().postDataJSON(),
            status: r.status(),
            body: await r.json().catch(() => null),
          });
        });
        expect((await entityRecorded).ok()).toBe(true);
        await A.waitForTimeout(1500);
        await A.screenshot({ path: info.outputPath("author-entities.png") });
        await A.getByRole("button", { name: "Overview", exact: true })
          .first()
          .click();
        await A.getByRole("button", { name: "Entities", exact: true })
          .first()
          .click();
        await expect(A).toHaveURL(entitiesPath);
        await A.waitForTimeout(3000);
        await writeFile(
          info.outputPath("entity-list.json"),
          JSON.stringify(entityLists, null, 2),
        );
        await A.screenshot({ path: info.outputPath("author-entities-2.png") });
        await expect(entities.getByText("No entities yet")).toHaveCount(0);
        await entities.getByText("Web entry", { exact: true }).first().click();
        await expect(A).toHaveURL(entitiesPath + "/web_entry");
        const definition = A.locator('[data-slot="entity-definition-screen"]');
        await expect(
          definition.getByRole("button", { name: "Link a column…" }),
        ).toBeEnabled();
        await A.screenshot({ path: info.outputPath("author-entity.png") });

        // Choosing Original in the branch selector returns to the original data.
        await picker.getByRole("button", { name: /FLOW-/ }).click();
        await A.getByRole("option", { name: "Original", exact: true }).click();
        await expect(picker.getByRole("button")).toContainText("Original");
        await A.getByRole("button", { name: "Entities", exact: true })
          .first()
          .click();
        await expect(entities.getByText("No entities yet")).toBeVisible();
        await A.screenshot({ path: info.outputPath("author-original.png") });

        await B.setViewportSize({ width: 1424, height: 860 });
        const readerList = await openPicker(B, database);
        const readerIssues = readerList;
        await expect(
          readerIssues.getByRole("option", {
            name: new RegExp(created.identifier),
          }),
        ).toBeVisible();
        await expect(readerIssues.getByText("Private plan")).toHaveCount(0);
        await expect(readerIssues.getByText("Finished work")).toHaveCount(0);
        await B.waitForTimeout(1500);
        await expect(B.getByPlaceholder("Search issues")).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-1424.png") });
        await B.keyboard.press("Escape");

        await db.$client`update work_system_internal.project_issues set status='completed'`;
        const empty = await openPicker(B, database);
        await expect(
          empty.getByText(
            "No issues yet. Data is edited on an issue's branch.",
          ),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-no-issues.png") });
        await empty.getByPlaceholder("Search issues").fill(done.identifier);
        await expect(
          empty.getByRole("option", { name: new RegExp(done.identifier) }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-search-done.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ created, hidden, done, changes }, null, 2),
        );
      } finally {
        await writer.close();
        await reader.close();
      }
    },
    { readerIsMember: true },
  );
});
