import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { afterDefinitions, expectDefinitionsToFit } from "./column-definitions";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

type Fixture = Parameters<Parameters<typeof withInsertFixture>[0]>[0];

function uuidv7() {
  const time = Date.now().toString(16).padStart(12, "0");
  const tail = randomUUID().slice(15);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${tail}`;
}

async function openNewTableDialog(page: Page) {
  const screen = page.locator('[data-slot="schema-screen"]');
  await screen.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New table", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New table in public" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function postLocal(
  discovery: { baseUrl: string; token: string },
  origin: string,
  command: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(`${discovery.baseUrl}/api/commands/${command}`, {
    method: "POST",
    headers: {
      Origin: origin,
      Authorization: `Bearer ${discovery.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

async function recordTableOnBranch(
  fixture: Fixture,
  branch: string,
  spec: {
    table: string;
    description: string;
    columns: {
      name: string;
      type: string;
      defaultValue?: string;
      nullable?: boolean;
      primaryKey?: boolean;
      unique?: boolean;
    }[];
  },
) {
  const { a, author, rdb, origin, invoke } = fixture;
  const snapshot = await author.list(branch);
  const { changes } = await invoke(a, "table.create", {
    rdb,
    branch,
    schema: "public",
    table: spec.table,
    description: spec.description,
    columns: spec.columns,
    local_changes: snapshot.changes,
  });
  await postLocal(author.discovery, origin, "local.data.record", {
    rdb,
    branch,
    expectedMemberId: a.id,
    expectedWorkspaceId: rdb,
    requestId: uuidv7(),
    baseHash: snapshot.hash,
    changes,
  });
}

test("create a new table on an Issue, inspect Local changes structure diff & Show SQL after restart, Move/Discard another table, selectively upload only the created table, and match PR diff across two logins", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, rdb, branch, origin, author, reader, invoke } = fixture;
      const moveTarget = await invoke(a, "projects.issue.create", {
        channelId: fixture.channelId,
        title: "Move destination",
        body: "Receive a moved new table proposal",
      });
      await author.insert("web_input", {
        label: "Keep on device row",
        note: null,
      });

      const authorContext = await browser.newContext();
      const readerContext = await browser.newContext();
      const recordedRequests: { url: string; body: unknown }[] = [];
      try {
        const A = await openSession(
          authorContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          readerContext,
          origin,
          b.state.headers,
          reader.discovery,
        );
        A.on("request", (req) => {
          if (
            req.method() === "POST" &&
            /\/(table\.create|local\.data\.(record|move|discard|upload))$/.test(
              req.url(),
            )
          ) {
            recordedRequests.push({
              url: new URL(req.url()).pathname,
              body: req.postDataJSON(),
            });
          }
        });

        // 1. Select Issue FLOW-001 and create "Order Items" via Schema -> New table dialog (#1682).
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(`${origin}/data/workspace/schemas/public`);
        await expect(A.locator('[data-slot="schema-screen"]')).toContainText(
          "web_input",
        );
        const selector = A.locator(
          '[data-slot="data-branch-selector"]',
        ).first();
        if (!(await selector.isVisible())) {
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        }
        await selector.getByRole("button", { name: "Original" }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        // The same Issue can be listed under both local changes and the search results.
        await A.getByRole("option", {
          name: "FLOW-001 Preview",
          exact: true,
        }).click();

        const dialog = await openNewTableDialog(A);
        await dialog.getByLabel("Name", { exact: true }).fill("Order Items");
        await dialog.getByLabel(/Description/).fill("Customer's line items");

        const colNames = dialog.getByLabel("Column name");
        const colTypes = dialog.getByLabel("Type");
        const colDefaults = dialog.getByLabel("Default");
        const nullableButtons = dialog.getByRole("button", {
          name: "Nullable",
          exact: true,
        });
        const uniqueButtons = dialog.getByRole("button", {
          name: "Unique",
          exact: true,
        });

        // Column 3: "Owner ID" (text, Nullable, FK -> work_system.members(id) ON DELETE SET NULL)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(2).fill("Owner ID");
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        const popover = A.locator('[data-slot="popover-content"]');
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await A.getByRole("option", {
          name: "work_system.members",
          exact: true,
        }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await A.getByRole("option", { name: "Set null", exact: true }).click();
        await A.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);

        // Column 4: web_input_id (bigint, Nullable, FK -> public.web_input(id) ON DELETE CASCADE)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(3).fill("web_input_id");
        await colTypes.nth(3).fill("bigint");
        await A.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await A.getByRole("option", {
          name: "public.web_input",
          exact: true,
        }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await A.getByRole("option", { name: "Cascade", exact: true }).click();
        await A.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);

        // Column 5: order (text, NOT NULL, DEFAULT 'Open', UNIQUE)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(4).fill("order");
        await colDefaults.nth(4).fill("'Open'");
        await nullableButtons.nth(4).click();
        await uniqueButtons.nth(4).click();

        const recordOrder = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.record") &&
            r.request().method() === "POST",
        );
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect((await recordOrder).status()).toBe(200);
        await expect(dialog).toHaveCount(0);

        // Create a second table "temp_notes" on FLOW-001 to verify per-table Move and Discard.
        const tempDialog = await openNewTableDialog(A);
        await tempDialog.getByLabel("Name", { exact: true }).fill("temp_notes");
        await tempDialog
          .getByLabel(/Description/)
          .fill("Temporary scratch table");
        await tempDialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await tempDialog.getByLabel("Column name").nth(2).fill("title");
        await tempDialog.getByLabel("Default").nth(2).fill("'Draft'");
        await tempDialog
          .getByRole("button", { name: "Nullable", exact: true })
          .nth(2)
          .click();
        const recordTemp = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.record") &&
            r.request().method() === "POST",
        );
        await tempDialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect((await recordTemp).status()).toBe(200);
        await expect(tempDialog).toHaveCount(0);

        // 2. Restart Author A's local runtime and reload: created tables survive in SQLite.
        await author.restart();
        await A.reload();
        const schemaScreen = A.locator('[data-slot="schema-screen"]');
        const orderRow = schemaScreen
          .locator('[data-slot="item"]')
          .filter({ has: A.getByText("Order Items", { exact: true }) });
        await expect(orderRow).toBeVisible();
        await expect(
          orderRow.getByText("Added", { exact: true }),
        ).toBeVisible();

        // 3. Open Local changes and inspect "Order Items" structure diff, collapse/expand, and Show SQL.
        await orderRow.click();
        await A.getByRole("button", {
          name: "Review changes",
          exact: true,
        }).click();
        const screen = A.locator('[data-slot="local-changes-screen"]');
        await expect(
          screen.getByText("Saved on this device only", { exact: true }),
        ).toBeVisible();

        const orderDiff = screen.locator('[data-slot="data-diff"]').filter({
          has: A.locator('[data-slot="item-title"]').getByText("Order Items", {
            exact: true,
          }),
        });
        const orderStructure = orderDiff.locator(
          '[data-slot="data-structure-diff"]',
        );
        await expect(orderStructure).toBeVisible();
        await expect(
          orderDiff.getByText("Schema", { exact: true }),
        ).toBeVisible();
        await expect(
          orderDiff.getByRole("region", { name: "Structure change" }),
        ).toHaveCount(0);
        await expect(
          orderDiff.getByText("No rows", { exact: true }),
        ).toHaveCount(0);
        await expect(
          orderDiff.locator('[data-slot="data-diff-toolbar"]'),
        ).toHaveCount(0);

        // Collapse and re-expand the created table card in Local changes.
        const toggleOrder = orderDiff.getByRole("button", {
          name: "Toggle diff",
          exact: true,
        });
        await toggleOrder.click();
        await expect(orderStructure).not.toBeVisible();
        await toggleOrder.click();
        await expect(orderStructure).toBeVisible();

        await expect(
          orderStructure
            .getByText("Before", { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();
        await expect(
          orderStructure
            .getByText("After", { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();
        const localColumnRows =
          await afterDefinitions(orderStructure).allTextContents();
        expect(localColumnRows).toHaveLength(5);
        for (const expectedText of [
          "id",
          "bigint PRIMARY KEY NOT NULL GENERATED BY DEFAULT AS IDENTITY",
          "created_at",
          "timestamp with time zone NOT NULL DEFAULT now()",
          "Owner ID",
          "text REFERENCES work_system.members(id) ON DELETE SET NULL",
          "web_input_id",
          "bigint REFERENCES public.web_input(id) ON DELETE CASCADE",
          "order",
          "text NOT NULL DEFAULT 'Open' UNIQUE",
        ]) {
          await expect(orderStructure).toContainText(expectedText);
        }
        await expect(orderStructure).not.toContainText("work_system_ref");

        await orderStructure
          .getByRole("button", { name: "Show SQL", exact: true })
          .click();
        const localSqlBlock = orderStructure.locator("pre");
        await expect(localSqlBlock).toBeVisible();
        const localSqlText = await localSqlBlock.textContent();
        expect(localSqlText).toBe(
          [
            'CREATE TABLE public."Order Items" (',
            "  id bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,",
            "  created_at timestamp with time zone NOT NULL DEFAULT now(),",
            '  "Owner ID" text REFERENCES work_system.members(id) ON DELETE SET NULL,',
            "  web_input_id bigint REFERENCES public.web_input(id) ON DELETE CASCADE,",
            "  \"order\" text NOT NULL DEFAULT 'Open' UNIQUE,",
            "  PRIMARY KEY (id)",
            ");",
            "COMMENT ON TABLE public.\"Order Items\" IS 'Customer''s line items';",
          ].join("\n"),
        );
        expect(localSqlText).not.toContain("work_system_ref");

        // Verify existing row changes on web_input display alongside the created table.
        const rowDiff = screen.locator('[data-slot="data-diff"]').filter({
          has: A.locator('[data-slot="item-title"]').getByText("web_input", {
            exact: true,
          }),
        });
        await expect(rowDiff).toContainText("Keep on device row");

        // Capture normal (1424px) and narrow (480px) screenshots in light & dark mode and check overflow.
        for (const width of [1424, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await expect(localSqlBlock).toBeVisible();
          if (width === 480) {
            await expectDefinitionsToFit(orderStructure);
          }
          await A.screenshot({
            path: info.outputPath(`local-changes-structure-light-${width}.png`),
          });
        }
        await previewDarkTokens(A, true);
        for (const width of [1424, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await expect(localSqlBlock).toBeVisible();
          await A.screenshot({
            path: info.outputPath(`local-changes-structure-dark-${width}.png`),
          });
        }
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });

        await orderStructure
          .getByRole("button", { name: "Hide SQL", exact: true })
          .click();
        await expect(localSqlBlock).toHaveCount(0);

        // 4. Per-table Move & Discard on created table "temp_notes".
        const tempDiff = screen.locator('[data-slot="data-diff"]').filter({
          has: A.locator('[data-slot="item-title"]').getByText("temp_notes", {
            exact: true,
          }),
        });
        await expect(tempDiff).toBeVisible();
        await tempDiff
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Move to…",
          exact: true,
        }).click();
        const moveDone = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.move") &&
            r.request().method() === "POST",
        );
        await A.getByRole("option", { name: /Move destination/ }).click();
        expect((await moveDone).status()).toBe(200);
        await expect(tempDiff).toHaveCount(0);
        await expect(orderDiff).toBeVisible();
        await expect(rowDiff).toBeVisible();

        // Confirm moved table survives restart on destination Issue, then test per-table Discard.
        await author.restart();
        await A.goto(
          `${origin}/data/workspace/local-changes/${moveTarget.identifier}`,
        );
        const movedTempDiff = screen.locator('[data-slot="data-diff"]').filter({
          has: A.locator('[data-slot="item-title"]').getByText("temp_notes", {
            exact: true,
          }),
        });
        const movedTempStructure = movedTempDiff.locator(
          '[data-slot="data-structure-diff"]',
        );
        await expect(movedTempStructure).toContainText(
          "text NOT NULL DEFAULT 'Draft'",
        );
        await movedTempStructure
          .getByRole("button", { name: "Show SQL", exact: true })
          .click();
        await expect(movedTempStructure.locator("pre")).toContainText(
          "CREATE TABLE public.temp_notes",
        );
        await movedTempDiff
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Discard changes to this table…",
          exact: true,
        }).click();
        const alert = A.getByRole("alertdialog");
        await alert
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(movedTempDiff).toBeVisible();

        await movedTempDiff
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Discard changes to this table…",
          exact: true,
        }).click();
        const discardDone = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.discard") &&
            r.request().method() === "POST",
        );
        await alert
          .getByRole("button", { name: "Discard", exact: true })
          .click();
        expect((await discardDone).status()).toBe(200);
        await expect(
          screen.getByText("No local changes", { exact: true }),
        ).toBeVisible();
        expect((await author.list(moveTarget.threadId)).changes).toHaveLength(
          0,
        );

        // 5. Select ONLY "Order Items" in the Issue PR composer and upload it.
        const beforeUploadSnapshot = await author.list();
        const orderTargetId = beforeUploadSnapshot.changes.find(
          (c) => c.op === "structure" && c.tableName === "Order Items",
        )?.targetId;
        expect(orderTargetId).toBeTruthy();

        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", {
          name: "PR",
          exact: true,
        }).click();
        const includeOrder = A.getByRole("checkbox", {
          name: "Include Order Items",
        });
        const includeRow = A.getByRole("checkbox", {
          name: "Include web_input",
        });
        await expect(includeOrder).toBeChecked();
        await expect(includeRow).toBeChecked();
        await includeRow.click();
        await expect(includeOrder).toBeChecked();
        await expect(includeRow).not.toBeChecked();
        await A.getByRole("textbox", { name: "Reply..." }).fill(
          "Upload only Order Items table",
        );

        for (const width of [480, 1424]) {
          await A.setViewportSize({ width, height: 820 });
          await expect(includeOrder).toBeVisible();
          await A.screenshot({
            path: info.outputPath(`selective-upload-picker-${width}.png`),
          });
        }

        const uploadResponse = A.waitForResponse(
          (r) =>
            r.url().endsWith("/local.data.upload") &&
            r.request().method() === "POST",
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await uploadResponse;
        expect(uploaded.status()).toBe(200);
        expect(uploaded.request().postDataJSON()).toMatchObject({
          destination: "create_pull_request",
          targetIds: [orderTargetId],
        });
        const { requestId: pullId } = dataUploadReceipt.parse(
          await uploaded.json(),
        );

        // Only web_input stays on Author A's device after restart; Order Items was cleared.
        await expect
          .poll(async () =>
            (await author.list()).changes.map((c) => c.tableName),
          )
          .toEqual(["web_input"]);
        await author.restart();
        expect((await author.list()).changes.map((c) => c.tableName)).toEqual([
          "web_input",
        ]);

        // 6. Second login (Member B) opens the PR and matches structure diff & Show SQL identically.
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const prTableButton = B.getByRole("button", {
          name: "Order Items",
          exact: true,
        });
        await expect(prTableButton).toBeVisible();
        await expect(
          B.getByRole("button", { name: "web_input", exact: true }),
        ).toHaveCount(0);
        await prTableButton.click();

        const prDiff = B.locator('[data-slot="data-diff"]');
        const prStructure = prDiff.locator('[data-slot="data-structure-diff"]');
        await expect(prStructure).toBeVisible();
        await expect(prDiff.getByText("Schema", { exact: true })).toBeVisible();
        const prColumnRows =
          await afterDefinitions(prStructure).allTextContents();
        expect(prColumnRows).toEqual(localColumnRows);

        await prStructure
          .getByRole("button", { name: "Show SQL", exact: true })
          .click();
        const prSqlBlock = prStructure.locator("pre");
        await expect(prSqlBlock).toBeVisible();
        expect(await prSqlBlock.textContent()).toBe(localSqlText);
        await B.screenshot({
          path: info.outputPath("pr-uploaded-structure-match-1424.png"),
        });

        // 7. Second registration isolation & original database preservation.
        const originalTables = await invoke(b, "table.list", {
          rdb,
          schema: "public",
        });
        expect(originalTables.tables.map((t) => t.name)).not.toContain(
          "Order Items",
        );
        expect(originalTables.tables.map((t) => t.name)).not.toContain(
          "temp_notes",
        );
        const originalRows = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(originalRows.rows.map((r) => r.values.label)).toEqual([
          "Existing",
        ]);
        expect((await reader.list()).changes).toHaveLength(0);

        await B.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await expect(
          B.locator('[data-slot="local-changes-screen"]').getByText(
            "No local changes",
            { exact: true },
          ),
        ).toBeVisible();

        await info.attach("device-created-table-receipt.json", {
          contentType: "application/json",
          body: JSON.stringify(
            {
              branch,
              moveDestination: moveTarget.identifier,
              pullId,
              orderTargetId,
              localColumnRows,
              prColumnRows,
              sqlMatchesPr: true,
              remainingAuthorTables: (await author.list()).changes.map(
                (c) => c.tableName,
              ),
              readerChangeCount: (await reader.list()).changes.length,
              originalTables: originalTables.tables.map((t) => t.name),
              requests: recordedRequests,
            },
            null,
            2,
          ),
        });
      } finally {
        await readerContext.close();
        await authorContext.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});

test("Original branch with Require review off applies a created table and its rows, then a later row, and both members see the table and History", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async (fixture) => {
      const { a, b, rdb, origin, author, reader, invoke, setRequireReview } =
        fixture;
      await setRequireReview(false);
      await author.insert("web_input", {
        label: "Apply with the new table",
        note: null,
      });
      await recordTableOnBranch(fixture, "original", {
        table: "local_original_table",
        description: "Original branch draft table",
        columns: [
          {
            name: "id",
            type: "bigint",
            primaryKey: true,
            defaultValue: "generated by default as identity",
          },
          {
            name: "status",
            type: "text",
            nullable: false,
            defaultValue: "'pending'",
          },
        ],
      });

      const authorContext = await browser.newContext();
      const readerContext = await browser.newContext();
      try {
        const A = await openSession(
          authorContext,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          readerContext,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(origin + "/data/workspace/schemas/public");
        const readerSchema = B.getByRole("main").getByRole("list");
        const readerTable = readerSchema.getByRole("button", {
          name: /^local_original_table/,
        });
        await expect(
          readerSchema.getByRole("button", { name: /^web_input/ }),
        ).toBeVisible();
        await expect(readerTable).toHaveCount(0);

        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(origin + "/data/workspace/local-changes/original");
        const screen = A.locator('[data-slot="local-changes-screen"]');
        const createdDiff = screen.locator('[data-slot="data-diff"]').filter({
          has: A.locator('[data-slot="item-title"]').getByText(
            "local_original_table",
            { exact: true },
          ),
        });
        const createdStructure = createdDiff.locator(
          '[data-slot="data-structure-diff"]',
        );
        await expect(createdStructure).toContainText(
          "text NOT NULL DEFAULT 'pending'",
        );

        // 08 DE-14: structure changes no longer disable Apply on Original.
        const applyButton = screen.getByRole("button", {
          name: /Apply changes|Apply selected/,
        });
        await expect(applyButton).toHaveText("Apply changes");
        await expect(applyButton).toBeEnabled();
        await screen
          .getByRole("checkbox", { name: "Select local_original_table" })
          .check();
        await expect(applyButton).toHaveText("Apply selected");
        await expect(applyButton).toBeEnabled();
        await screen
          .getByRole("checkbox", { name: "Select local_original_table" })
          .uncheck();
        await expect(applyButton).toHaveText("Apply changes");

        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 820 });
          await expectDefinitionsToFit(createdStructure);
          await A.screenshot({
            path: info.outputPath("original-structure-light-" + width + ".png"),
          });
        }
        await previewDarkTokens(A, true);
        await A.screenshot({
          path: info.outputPath("original-structure-dark-480.png"),
        });

        await applyButton.click();
        const dialog = A.getByRole("dialog");
        await expect(dialog).toContainText(
          "Create table public.local_original_table",
        );
        await expect(dialog).toContainText("public.web_input");
        await A.screenshot({
          path: info.outputPath("apply-dialog-dark-480.png"),
        });
        await previewDarkTokens(A, false);
        for (const width of [1424, 710]) {
          await A.setViewportSize({ width, height: 820 });
          await A.screenshot({
            path: info.outputPath("apply-dialog-light-" + width + ".png"),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);

        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(0);
        const originalTables = await invoke(b, "table.list", {
          rdb,
          schema: "public",
        });
        expect(originalTables.tables.map((t) => t.name)).toContain(
          "local_original_table",
        );
        expect(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows.map((r) => r.values.label),
        ).toContain("Apply with the new table");
        // rdb.schemaChanged refreshes B's open table list without a reload.
        await expect(readerTable).toBeVisible();
        await B.screenshot({ path: info.outputPath("reader-table-list.png") });

        await author.insert("local_original_table", { status: "done" });
        await A.goto(origin + "/data/workspace/local-changes/original");
        await expect(applyButton).toBeEnabled();
        await applyButton.click();
        await expect(dialog).toContainText("public.local_original_table");
        await expect(dialog).not.toContainText("Create table");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect
          .poll(async () => (await author.list("original")).changes.length)
          .toBe(0);
        expect(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "local_original_table",
            })
          ).rows.map((r) => r.values.status),
        ).toEqual(["done"]);

        await readerTable.click();
        await expect(B).toHaveURL(/\/tables\/local_original_table/);
        const [listing] = await Promise.all([
          B.waitForResponse(
            (response) =>
              response.url().endsWith("/api/commands/dataHistory.list") &&
              response.request().method() === "POST",
          ),
          B.locator('[data-slot="table-screen"]')
            .getByRole("button", { name: "History", exact: true })
            .click(),
        ]);
        const history = (await listing.json()) as {
          items: { source: string; actor: { id: string } }[];
        };
        const applied = history.items.filter((item) => item.source === "apply");
        expect(applied.map((item) => item.actor.id)).toEqual([a.id, a.id]);
        await expect(B.locator('[data-slot="data-history-item"]')).toHaveCount(
          history.items.length,
        );
        await B.screenshot({ path: info.outputPath("reader-history.png") });
      } finally {
        await authorContext.close();
        await readerContext.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});
