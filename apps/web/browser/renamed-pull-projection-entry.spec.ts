import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { renameTable } from "@work-system/protocol/table-rename";
import { postId } from "../../local/src/post-id.ts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

type NetworkRecord = {
  actor: "A" | "B";
  command: string;
  url: string;
  schema?: unknown;
  table?: unknown;
  branch?: unknown;
  localChangesCount?: number;
  status: number;
};

function cellIn(page: Page, scope: Page | Locator, id: string, column: string) {
  return scope
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="id"]')
        .getByText(id, { exact: true }),
    })
    .locator(`[data-slot="data-cell"][data-column="${column}"]`);
}

async function uploadToPull(
  origin: string,
  discovery: { baseUrl: string; token: string },
  payload: Record<string, unknown>,
) {
  const response = await fetch(
    `${discovery.baseUrl}/api/commands/local.data.upload`,
    {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${discovery.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  if (response.status !== 200) {
    throw new Error(
      `local.data.upload failed (${response.status}): ${await response.text()}`,
    );
  }
  return dataUploadReceipt.parse(await response.json());
}

test("a11 two-member renamed PR projection: direct URL, refetch, existing tab restore, reload, and floating/Drawer switching", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({ a, b, branch, rdb, origin, author, reader, invoke }) => {
      const observed: NetworkRecord[] = [];
      const track = (page: Page, actor: "A" | "B") => {
        page.on("response", (response) => {
          const req = response.request();
          if (req.method() !== "POST") return;
          const url = response.url();
          const match = url.match(
            /\/api\/commands\/(table\.rows|table\.describe|dataDiff\.get|projects\.pull\.list)$/,
          );
          if (!match) return;
          const command = match[1];
          const body = req.postDataJSON() as Record<string, unknown> | null;
          const localChanges = Array.isArray(body?.local_changes)
            ? body.local_changes.length
            : undefined;
          observed.push({
            actor,
            command,
            url,
            schema: body?.schema,
            table: body?.table,
            branch: body?.branch,
            ...(localChanges !== undefined && {
              localChangesCount: localChanges,
            }),
            status: response.status(),
          });
        });
      };

      const oldTable = "web_input";
      const renamedTable = "reviewed_input";
      const newUrl = `${origin}/data/workspace/schemas/public/tables/${renamedTable}?branch=FLOW-001`;
      const peopleUrl = `${origin}/data/workspace/schemas/public/tables/people`;
      const issueUrl = `${origin}/#/thread/${branch}`;

      // ---- 1. Seed a11 state ----
      // Member A records unuploaded addColumn(a_extra, default 'from-a-default')
      // and an unuploaded local row (id=101, label='A local row', a_extra='a-custom-value')
      // on web_input (same OID) before B's PR renames web_input -> reviewed_input.
      const addColA = await invoke(a, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: oldTable,
        local_changes: [],
        addColumn: {
          name: "a_extra",
          type: "text",
          nullable: false,
          defaultValue: "'from-a-default'",
        },
        includeTargetId: true,
      });
      await author.recordCalculated(addColA.changes);
      await author.insert(oldTable, {
        id: "101",
        label: "A local row",
        a_extra: "a-custom-value",
      });
      const aStagedBeforePr = await author.list();
      expect(aStagedBeforePr.changes).toHaveLength(2);

      // Member B renames web_input -> reviewed_input and uploads open PR v1.
      const renameB = await invoke(b, renameTable.name, {
        rdb,
        branch,
        schema: "public",
        table: oldTable,
        newName: renamedTable,
        local_changes: [],
        includeTargetId: true,
      });
      await reader.recordCalculated(renameB.changes);
      const prV1 = await reader.uploadNewPull(
        "Rename web_input to reviewed_input (a11)",
      );
      expect(prV1.dataVersion).toBe(1);
      expect((await reader.list()).changes).toHaveLength(0);

      // Post a link to the renamed table in the Issue thread so both members can
      // open it directly in a Drawer via the link context menu ("Open in drawer").
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: branch,
        body: `Open the renamed table: [Open a11 renamed table](${newUrl})`,
      });

      const ctxA = await browser.newContext();
      const ctxB = await browser.newContext();
      try {
        const A = await openSession(
          ctxA,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          ctxB,
          origin,
          b.state.headers,
          reader.discovery,
        );
        track(A, "A");
        track(B, "B");
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });

        const expectMemberARows = async (
          scope: Page | Locator,
          withPrV2: boolean,
        ) => {
          await expect(
            scope.getByText(
              "This page doesn't exist or you don't have access.",
            ),
          ).toHaveCount(0);
          await expect(
            scope
              .locator('[data-slot="data-grid"]')
              .getByText("a_extra", { exact: true }),
          ).toBeVisible();
          await expect(cellIn(A, scope, "1", "label")).toHaveText("Existing");
          await expect(cellIn(A, scope, "1", "a_extra")).toHaveText(
            "from-a-default",
          );
          await expect(cellIn(A, scope, "101", "label")).toHaveText(
            "A local row",
          );
          await expect(cellIn(A, scope, "101", "a_extra")).toHaveText(
            "a-custom-value",
          );
          if (withPrV2) {
            await expect(cellIn(A, scope, "202", "label")).toHaveText(
              "PR v2 published row",
            );
            await expect(cellIn(A, scope, "202", "a_extra")).toHaveText(
              "from-a-default",
            );
          }
        };

        const expectMemberBRows = async (
          scope: Page | Locator,
          withPrV2: boolean,
        ) => {
          await expect(
            scope.getByText(
              "This page doesn't exist or you don't have access.",
            ),
          ).toHaveCount(0);
          await expect(cellIn(B, scope, "1", "label")).toHaveText("Existing", {
            timeout: 20_000,
          });
          if (withPrV2) {
            await expect(cellIn(B, scope, "202", "label")).toHaveText(
              "PR v2 published row",
            );
          }
          // Member B must NEVER see A's unuploaded column or values.
          await expect(
            scope
              .locator('[data-slot="data-grid"]')
              .getByText("a_extra", { exact: true }),
          ).toHaveCount(0);
          await expect(
            scope.getByText("from-a-default", { exact: true }),
          ).toHaveCount(0);
          await expect(
            scope.getByText("A local row", { exact: true }),
          ).toHaveCount(0);
          await expect(
            scope.getByText("a-custom-value", { exact: true }),
          ).toHaveCount(0);
        };

        // ---- 2. Direct URL entry for both A and B ----
        await A.goto(newUrl);
        await expect(A).toHaveURL(newUrl);
        await expectMemberARows(A, false);
        await A.screenshot({
          path: info.outputPath("a11-A-direct-1424-light.png"),
        });

        await B.goto(newUrl);
        await expect(B).toHaveURL(newUrl);
        await expectMemberBRows(B, false);
        await B.screenshot({
          path: info.outputPath("a11-B-direct-1424-light.png"),
        });

        // ---- 3. Live PR refetch (v1 -> v2) while both A and B keep the table open ----
        const bInsert = await invoke(b, "row.insert", {
          rdb,
          branch,
          schema: "public",
          table: renamedTable,
          values: { id: "202", label: "PR v2 published row" },
          local_changes: [],
        });
        await reader.recordCalculated(bInsert.changes);
        const bStagedV2 = await reader.list();
        const prV2 = await uploadToPull(origin, reader.discovery, {
          rdb,
          branch,
          expectedMemberId: b.id,
          expectedWorkspaceId: rdb,
          baseHash: bStagedV2.hash,
          targetIds: [
            ...new Set(
              bStagedV2.changes.map((c: { targetId: string }) => c.targetId),
            ),
          ],
          destination: "add_to_pull_request",
          pullRequestId: prV1.requestId,
          expectedDataVersion: prV1.dataVersion,
        });
        expect(prV2.dataVersion).toBe(2);

        // Both members receive live refetch without Not found or old-address rows mixing in.
        await expectMemberARows(A, true);
        await expectMemberBRows(B, true);
        await A.screenshot({
          path: info.outputPath("a11-A-after-refetch-v2.png"),
        });
        await B.screenshot({
          path: info.outputPath("a11-B-after-refetch-v2.png"),
        });

        // ---- 4. Existing tab restore + local runtime restart ----
        // Open a second tab ("people"), restart each member's local runtime,
        // and switch back to existing Tab 1 ("reviewed_input").
        const openSecondTabAndRestore = async (
          page: Page,
          restartRuntime: () => Promise<void>,
          verify: () => Promise<void>,
          shotName: string,
        ) => {
          await page
            .getByRole("button", { name: "New tab", exact: true })
            .click();
          await page.goto(peopleUrl);
          await expect(page).toHaveURL(peopleUrl);
          await restartRuntime();
          const tab1 = page
            .locator('[data-slot="tab"]')
            .getByRole("button", { name: renamedTable, exact: true })
            .first();
          await expect(tab1).toBeVisible();
          await tab1.click();
          await expect(page).toHaveURL(newUrl);
          await expect(tab1).toHaveAttribute("aria-current", "page");
          await verify();
          await page.screenshot({ path: info.outputPath(shotName) });
        };

        await openSecondTabAndRestore(
          A,
          () => author.restart(),
          () => expectMemberARows(A, true),
          "a11-A-existing-tab-restored.png",
        );
        await openSecondTabAndRestore(
          B,
          () => reader.restart(),
          () => expectMemberBRows(B, true),
          "a11-B-existing-tab-restored.png",
        );

        // ---- 5. Full browser reload on new URL ----
        await A.reload();
        await expect(A).toHaveURL(newUrl);
        await expectMemberARows(A, true);
        await B.reload();
        await expect(B).toHaveURL(newUrl);
        await expectMemberBRows(B, true);

        // ---- 6. Responsive 3 widths (1424, 710, 480) x light/dark on A ----
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await expectMemberARows(A, true);
          for (const dark of [false, true]) {
            await previewDarkTokens(A, dark);
            await A.screenshot({
              path: info.outputPath(
                `a11-A-${width}-${dark ? "dark" : "light"}.png`,
              ),
            });
          }
          await previewDarkTokens(A, false);
        }
        await A.setViewportSize({ width: 1424, height: 860 });

        // ---- 7. Floating and Drawer switching + reload restore (same a11 fixture) ----
        const verifyFloatingAndDrawer = async (
          page: Page,
          actor: "A" | "B",
          verifyIn: (scope: Page | Locator) => Promise<void>,
        ) => {
          const mainTab = page
            .locator('[data-slot="tab"]')
            .getByRole("button", { name: renamedTable, exact: true })
            .first();
          const floatingBar = page.getByRole("toolbar", {
            name: "Floating tabs",
          });
          const floatingWindow = page.locator(
            '[data-slot="floating-tab-window"]:visible',
          );
          const drawer = page.locator('[data-slot="drawer-tab"]:visible');

          // 7a. Main tab -> Move to floating tab -> verify -> reload -> verify restored
          await mainTab.click({ button: "right" });
          await page
            .getByRole("menuitem", { name: /^Move to floating tab/ })
            .click();
          await expect(floatingWindow).toBeVisible();
          await verifyIn(floatingWindow);
          await page.reload();
          await expect(floatingWindow).toBeVisible();
          await verifyIn(floatingWindow);
          await page.screenshot({
            path: info.outputPath(`a11-${actor}-floating-restored.png`),
          });

          // 7b. Floating tab -> Open in new tab (back to main) -> verify URL & rows
          await floatingBar
            .getByRole("button", { name: renamedTable, exact: true })
            .click({ button: "right" });
          await chooseOpenPlacement(page, "New tab");
          await expect(floatingWindow).toHaveCount(0);
          await expect(page).toHaveURL(newUrl);
          await verifyIn(page);

          // 7c. Open renamed table inside a Drawer from Issue link -> verify -> switch tabs & return -> verify Drawer restored
          await page.goto(issueUrl);
          const link = page.getByRole("link", {
            name: renamedTable,
            exact: true,
          });
          await expect(link).toBeVisible();
          await link.click({ button: "right" });
          await chooseOpenPlacement(page, "Drawer");
          await expect(drawer).toBeVisible();
          await verifyIn(drawer);

          // Switch away to the main renamed_input tab, verify main tab & URL, then switch back to the Issue tab and verify the Drawer restores its renamed table & rows.
          await mainTab.click();
          await expect(drawer).toHaveCount(0);
          await expect(page).toHaveURL(newUrl);
          await verifyIn(page);

          const issueTab = page
            .locator('[data-slot="tab"]')
            .getByRole("button", { name: "Preview", exact: true })
            .first();
          await issueTab.click();
          await expect(drawer).toBeVisible();
          await verifyIn(drawer);
          await page.screenshot({
            path: info.outputPath(`a11-${actor}-drawer-restored.png`),
          });

          // 7d. Drawer -> Move to floating tab -> reload -> verify -> Open in new tab -> reload -> verify URL & rows
          await drawer
            .locator('[data-slot="tab-header"]')
            .click({ button: "right", position: { x: 4, y: 4 } });
          await page
            .getByRole("menuitem", { name: /^Move to floating tab/ })
            .click();
          await expect(drawer).toHaveCount(0);
          await expect(floatingWindow).toBeVisible();
          await verifyIn(floatingWindow);
          await page.reload();
          await expect(floatingWindow).toBeVisible();
          await verifyIn(floatingWindow);
          if (actor === "A") {
            await page.screenshot({
              path: info.outputPath("a11-A-drawer-to-floating.png"),
            });
          }

          await floatingBar
            .getByRole("button", { name: renamedTable, exact: true })
            .click({ button: "right" });
          await chooseOpenPlacement(page, "New tab");
          await expect(floatingWindow).toHaveCount(0);
          await expect(page).toHaveURL(newUrl);
          await verifyIn(page);
          await page.reload();
          await expect(page).toHaveURL(newUrl);
          await verifyIn(page);
        };

        await verifyFloatingAndDrawer(A, "A", (scope) =>
          expectMemberARows(scope, true),
        );
        await verifyFloatingAndDrawer(B, "B", (scope) =>
          expectMemberBRows(scope, true),
        );

        // ---- 8. Network invariants audit ----
        const branchRowsCalls = observed.filter(
          (entry) => entry.command === "table.rows" && entry.branch === branch,
        );
        expect(branchRowsCalls.length).toBeGreaterThan(0);
        const badRowsCalls = branchRowsCalls.filter(
          (entry) => entry.table === oldTable || entry.status !== 200,
        );
        expect(badRowsCalls).toEqual([]);

        const aBranchRows = branchRowsCalls.filter((e) => e.actor === "A");
        const bBranchRows = branchRowsCalls.filter((e) => e.actor === "B");
        expect(aBranchRows.length).toBeGreaterThan(0);
        expect(bBranchRows.length).toBeGreaterThan(0);
        expect(aBranchRows.every((e) => e.localChangesCount === 2)).toBe(true);
        expect(bBranchRows.every((e) => e.localChangesCount === 0)).toBe(true);

        const describeCalls = observed.filter(
          (entry) => entry.command === "table.describe",
        );
        expect(describeCalls.filter((e) => e.status !== 200)).toEqual([]);

        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              branch,
              pullId: prV1.requestId,
              dataVersions: [prV1.dataVersion, prV2.dataVersion],
              urls: { newUrl, peopleUrl, issueUrl },
              summary: {
                totalObservedCalls: observed.length,
                branchRowsCallsCount: branchRowsCalls.length,
                aBranchRowsCount: aBranchRows.length,
                bBranchRowsCount: bBranchRows.length,
                badRowsCallsCount: badRowsCalls.length,
                describeFailuresCount: describeCalls.filter(
                  (e) => e.status !== 200,
                ).length,
              },
              observed,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([ctxA.close(), ctxB.close()]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
