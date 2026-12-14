import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function signedPage(
  context: BrowserContext,
  origin: string,
  cookie: string | null,
  path: string,
  discovery?: { baseUrl: string; token: string },
) {
  if (!cookie) throw new Error("Missing fixture session");
  const at = cookie.indexOf("=");
  await context.addCookies([
    { url: origin, name: cookie.slice(0, at), value: cookie.slice(at + 1) },
  ]);
  if (discovery)
    await context.addInitScript((info) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => info },
      });
    }, discovery);
  const page = await context.newPage();
  await page.goto(origin + path);
  return page;
}

async function openNewTableMenuItem(page: Page) {
  const screen = page.locator('[data-slot="schema-screen"]');
  await screen.getByRole("button", { name: "More", exact: true }).click();
  return page.getByRole("menuitem", { name: "New table", exact: true });
}

test("DE-06 Schema -> New table -> Issue device record, DB-06 anchors, errors, cancel, restart, and two-account isolation", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, branch, origin, author, reader }) => {
      const owner = await browser.newContext();
      const member = await browser.newContext();
      const disconnected = await browser.newContext();
      try {
        const A = await signedPage(
          owner,
          origin,
          a.state.headers.get("cookie"),
          "/data/workspace/schemas/public",
          author.discovery,
        );
        const B = await signedPage(
          member,
          origin,
          b.state.headers.get("cookie"),
          "/data/workspace/schemas/public",
          reader.discovery,
        );
        const offline = await signedPage(
          disconnected,
          origin,
          b.state.headers.get("cookie"),
          "/data/workspace/schemas/public",
        );

        // 1. Disconnected client: New table disabled with DE-13 runtime-disconnected hint.
        await expect(
          offline.locator('[data-slot="schema-screen"]'),
        ).toContainText("web_input");
        const offlineNew = await openNewTableMenuItem(offline);
        await expect(offlineNew).toHaveAttribute("aria-disabled", "true");
        await offlineNew.hover({ force: true });
        await expect(
          offline.getByText(
            "Editing is unavailable. Restart Work System to edit.",
          ),
        ).toBeVisible();

        // 2. Non-member B: New table disabled with DE-13 not-member hint.
        await expect(B.locator('[data-slot="schema-screen"]')).toContainText(
          "web_input",
        );
        const memberNew = await openNewTableMenuItem(B);
        await expect(memberNew).toHaveAttribute("aria-disabled", "true");
        await memberNew.hover({ force: true });
        await expect(B.getByText("Join this database to edit")).toBeVisible();

        // 3. Member A on work_system schema: disabled with product-data hint.
        await A.goto(`${origin}/data/workspace/schemas/work_system`);
        await expect(A.locator('[data-slot="schema-screen"]')).toContainText(
          "members",
        );
        const productNew = await openNewTableMenuItem(A);
        await expect(productNew).toHaveAttribute("aria-disabled", "true");
        await productNew.hover({ force: true });
        await expect(A.getByText("Product data is read-only.")).toBeVisible();

        // 4. Member A on public + Original (Require review ON): New table is
        // enabled and asks for an issue first (P-240, DE-13 6).
        await A.goto(`${origin}/data/workspace/schemas/public`);
        await expect(A.locator('[data-slot="schema-screen"]')).toContainText(
          "web_input",
        );
        const reviewNew = await openNewTableMenuItem(A);
        await expect(reviewNew).not.toHaveAttribute("aria-disabled", "true");
        await reviewNew.click();
        const chooseIssue = A.getByRole("dialog", { name: "New table" });
        await expect(chooseIssue).toBeVisible();

        // 5. Choose issue opens the branch picker; select Issue FLOW-001.
        await chooseIssue
          .getByRole("button", { name: "Choose issue", exact: true })
          .click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();

        // 6. Open New table dialog and verify DE-06 defaults (id bigint identity PK, created_at timestamptz now()).
        const enabledNew = await openNewTableMenuItem(A);
        await expect(enabledNew).not.toHaveAttribute("aria-disabled", "true");
        await enabledNew.click();

        const dialog = A.getByRole("dialog", { name: "New table in public" });
        await expect(
          dialog.getByRole("heading", { name: "New table in public" }),
        ).toBeVisible();
        await expect(
          dialog.getByText(
            "The table is added to your local changes. Apply them or add them to a pull request to create it.",
          ),
        ).toBeVisible();

        const colNames = dialog.getByLabel("Column name");
        const colTypes = dialog.getByLabel("Type");
        const colDefaults = dialog.getByLabel("Default");
        const primaryButtons = dialog.getByRole("button", {
          name: "Primary",
          exact: true,
        });
        const nullableButtons = dialog.getByRole("button", {
          name: "Nullable",
          exact: true,
        });
        const uniqueButtons = dialog.getByRole("button", {
          name: "Unique",
          exact: true,
        });

        await expect(colNames).toHaveCount(2);
        await expect(colNames.nth(0)).toHaveValue("id");
        await expect(colTypes.nth(0)).toHaveValue("bigint");
        await expect(colDefaults.nth(0)).toHaveValue(
          "generated by default as identity",
        );
        await expect(primaryButtons.nth(0)).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(nullableButtons.nth(0)).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await expect(uniqueButtons.nth(0)).toHaveAttribute(
          "aria-pressed",
          "false",
        );

        await expect(colNames.nth(1)).toHaveValue("created_at");
        await expect(colTypes.nth(1)).toHaveValue("timestamptz");
        await expect(colDefaults.nth(1)).toHaveValue("now()");
        await expect(primaryButtons.nth(1)).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await expect(nullableButtons.nth(1)).toHaveAttribute(
          "aria-pressed",
          "false",
        );

        // 7. Cancel discards draft cleanly without recording anything.
        await dialog.getByLabel("Name", { exact: true }).fill("draft_cancel");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect((await author.list()).changes).toHaveLength(0);

        // Reopen and confirm fresh state.
        await (await openNewTableMenuItem(A)).click();
        await expect(
          dialog.getByRole("heading", { name: "New table in public" }),
        ).toBeVisible();
        await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
          "",
        );
        await expect(colNames).toHaveCount(2);

        // 8. Duplicate table name triggers real server error and stays open.
        await dialog.getByLabel("Name", { exact: true }).fill("web_input");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(
          dialog.getByText("A relation with this name already exists."),
        ).toBeVisible();

        // 9. Fill valid table name, description, and additional columns with SQL NULL + 5-anchor references.
        await dialog.getByLabel("Name", { exact: true }).fill("customers");
        await dialog.getByLabel(/Description/).fill("Companies we sell to");

        // Column 3: name (text, NOT NULL, UNIQUE)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(2).fill("name");
        await nullableButtons.nth(2).click();
        await uniqueButtons.nth(2).click();

        // Column 4: note (text, Nullable, explicit SQL NULL default)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(3).fill("note");
        await colDefaults.nth(3).fill("NULL");

        // Column 5: owner_id (text, references work_system.members(id))
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(4).fill("owner_id");
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(4)
          .click();

        // Verify all 5 DB-06 anchors and real user tables are offered (and not non-anchor views).
        const popover = A.locator('[data-slot="popover-content"]');
        const tableSelect = popover
          .locator('[data-slot="select-trigger"]')
          .nth(0);
        await tableSelect.click();
        for (const anchor of [
          "work_system.members",
          "work_system.projects",
          "work_system.channels",
          "work_system.threads",
          "work_system.issues",
          "public.web_input",
        ]) {
          await expect(
            A.getByRole("option", { name: anchor, exact: true }),
          ).toBeVisible();
        }
        await expect(
          A.getByRole("option", { name: "work_system.pull_requests" }),
        ).toHaveCount(0);
        await expect(
          A.getByRole("option", { name: "work_system.project_members" }),
        ).toHaveCount(0);

        await A.getByRole("option", {
          name: "work_system.members",
          exact: true,
        }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await A.getByRole("option", { name: "Restrict", exact: true }).click();
        await A.keyboard.press("Escape");

        // 10. DB-06 server error: RESTRICT on work_system anchor.
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(
          dialog.getByText(
            "References to work_system must use ON DELETE SET NULL or CASCADE.",
          ),
        ).toBeVisible();

        // Switch On delete to Set null and turn Nullable OFF -> DB-06 NOT NULL error.
        await dialog
          .getByRole("button", {
            name: "References work_system.members.id",
            exact: true,
          })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await A.getByRole("option", { name: "Set null", exact: true }).click();
        await A.keyboard.press("Escape");
        await nullableButtons.nth(4).click();
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(
          dialog.getByText(
            "A column that references work_system with ON DELETE SET NULL must allow NULL.",
          ),
        ).toBeVisible();

        // Turn Nullable back ON on owner_id.
        await nullableButtons.nth(4).click();

        // Column 6: channel_id (text, NOT NULL, references work_system.channels(id) ON DELETE CASCADE)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await colNames.nth(5).fill("channel_id");
        await nullableButtons.nth(5).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(4)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await A.getByRole("option", {
          name: "work_system.channels",
          exact: true,
        }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await A.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await A.getByRole("option", { name: "Cascade", exact: true }).click();
        await A.keyboard.press("Escape");
        await expect(popover).toHaveCount(0);

        // 11. Capture screenshots at 1424, 710, and 480 widths and verify dialog stays inside viewport.
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          const box = await dialog.boundingBox();
          if (!box) throw new Error(`Missing dialog bounding box at ${width}`);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
          await A.screenshot({
            path: info.outputPath(`new-table-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });

        // 12. Submit Create and verify actual table.create + local.data.record payload.
        const tableCreateCall = A.waitForRequest((r) =>
          r.url().endsWith("/api/commands/table.create"),
        );
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const sent = (await tableCreateCall).postDataJSON();
        expect(sent).toMatchObject({
          rdb,
          branch,
          schema: "public",
          table: "customers",
          description: "Companies we sell to",
          local_changes: [],
        });
        expect(sent.columns).toMatchObject([
          {
            name: "id",
            type: "bigint",
            defaultValue: "generated by default as identity",
            primaryKey: true,
            nullable: false,
          },
          {
            name: "created_at",
            type: "timestamptz",
            defaultValue: "now()",
            nullable: false,
          },
          { name: "name", type: "text", nullable: false, unique: true },
          { name: "note", type: "text", defaultValue: "NULL", nullable: true },
          {
            name: "owner_id",
            type: "text",
            nullable: true,
            references: {
              schema: "work_system",
              table: "members",
              column: "id",
              onDelete: "SET NULL",
            },
          },
          {
            name: "channel_id",
            type: "text",
            nullable: false,
            references: {
              schema: "work_system",
              table: "channels",
              column: "id",
              onDelete: "CASCADE",
            },
          },
        ]);

        await expect(dialog).toHaveCount(0);
        const schemaScreen = A.locator('[data-slot="schema-screen"]');
        const addedRow = schemaScreen
          .locator('[data-slot="item"]')
          .filter({ has: A.getByText("customers", { exact: true }) });
        await expect(addedRow).toBeVisible();
        await expect(
          addedRow.getByText("Added", { exact: true }),
        ).toBeVisible();
        await expect(addedRow).toContainText("Companies we sell to");

        // 13. Restart Member A's local runtime and reload: change survives on A's device.
        await author.restart();
        await A.reload();
        await expect(addedRow).toBeVisible();
        await expect(
          addedRow.getByText("Added", { exact: true }),
        ).toBeVisible();
        await A.screenshot({
          path: info.outputPath("schema-added-restarted-1424.png"),
        });
        await A.setViewportSize({ width: 480, height: 860 });
        await A.screenshot({
          path: info.outputPath("schema-added-restarted-480.png"),
        });
        await A.setViewportSize({ width: 1424, height: 860 });

        // Clicking the added table opens it on the Issue branch (#1742).
        await addedRow.click();
        await expect(A).toHaveURL(
          /\/data\/workspace\/schemas\/public\/tables\/customers(\?|$)/,
        );

        const authorSaved = await author.list();
        expect(authorSaved.changes).toHaveLength(1);
        expect(authorSaved.changes[0]).toMatchObject({
          op: "structure",
          targetKind: "table",
          schemaName: "public",
          tableName: "customers",
          name: "customers",
          before: null,
          after: {
            name: "customers",
            description: "Companies we sell to",
            columns: [
              {
                name: "id",
                type: "bigint",
                defaultValue: "generated by default as identity",
                nullable: false,
                primaryKey: true,
              },
              {
                name: "created_at",
                type: "timestamp with time zone",
                defaultValue: "now()",
                nullable: false,
              },
              { name: "name", type: "text", nullable: false, unique: true },
              {
                name: "note",
                type: "text",
                defaultValue: "NULL",
                nullable: true,
              },
              {
                name: "owner_id",
                type: "text",
                nullable: true,
                references: {
                  schema: "work_system",
                  table: "members",
                  column: "id",
                  onDelete: "SET NULL",
                },
              },
              {
                name: "channel_id",
                type: "text",
                nullable: false,
                references: {
                  schema: "work_system",
                  table: "channels",
                  column: "id",
                  onDelete: "CASCADE",
                },
              },
            ],
          },
        });

        // 14. Two-account isolation: Member B sees unchanged original schema and 0 local changes.
        await B.reload();
        await expect(B.locator('[data-slot="schema-screen"]')).toContainText(
          "web_input",
        );
        await expect(
          B.locator('[data-slot="schema-screen"]'),
        ).not.toContainText("customers");
        const bListRes = await B.request.post(
          `${origin}/api/commands/table.list`,
          { data: { rdb, schema: "public" } },
        );
        expect(bListRes.ok()).toBe(true);
        const bTables = (await bListRes.json()) as {
          tables: { name: string }[];
        };
        expect(bTables.tables.map((t) => t.name)).not.toContain("customers");
        expect((await reader.list()).changes).toHaveLength(0);
      } finally {
        await Promise.all([
          owner.close(),
          member.close(),
          disconnected.close(),
        ]);
      }
    },
  );
});
