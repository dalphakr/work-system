import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { rdbCommands } from "@work-system/protocol/rdb";
import { openSession } from "./device-data-session";
import { withExternalRdb } from "./external-rdb.fixture.mjs";

test.use({ trace: "off", screenshot: "off", video: "off" });

const databaseName = "Warehouse";
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Structured Data" });
const database = (page: Page) =>
  sidebar(page).getByRole("button", {
    name: "Database: " + databaseName,
    exact: true,
  });
const details = (page: Page) =>
  page.getByRole("region", { name: "Database details" });
const memberCount = (page: Page) =>
  page.locator(
    'section[aria-label="Database details"] [data-frame-menu-header]',
  );
const grid = (page: Page) => page.locator('[data-slot="data-grid"]');
const denied = (page: Page) =>
  page.getByText("This page doesn't exist or you don't have access.", {
    exact: true,
  });

async function openRoster(page: Page, origin: string) {
  await page.goto(`${origin}/data/warehouse`);
  if (!(await sidebar(page).isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
  await expect(database(page)).toBeVisible();
  await details(page).getByRole("button", { name: "3 members" }).click();
  const roster = page.getByRole("dialog", {
    name: `${databaseName} members`,
  });
  await expect(roster).toBeVisible();
  return roster;
}

test("11.9 an Admin leaves a private external database from the open roster", async ({
  browser,
}, info) => {
  await withExternalRdb(
    async ({ a, b, c, origin, invoke, writer }) => {
      if (!c) throw new Error("The third fixture member was not registered.");
      const { rdbId } = await invoke(a, rdbCommands.connect.name, {
        name: "warehouse",
        display_name: databaseName,
        visibility: "private",
        included_schemas: ["sales"],
        connection: writer,
      });
      await invoke(a, "rdb.addMembers", { rdbId, memberIds: [b.id, c.id] });
      await invoke(a, "rdb.setMemberRole", {
        rdbId,
        memberId: b.id,
        role: "admin",
      });
      const expectedRoles = [
        ["ExternalOwner", "Owner"],
        ["ExternalMember", "Admin"],
        ["ExternalReader", "Member"],
      ];
      const contexts = await Promise.all(
        [a, b, c].map(() =>
          browser.newContext({ viewport: { width: 1424, height: 900 } }),
        ),
      );
      try {
        const [aPage, bPage, cPage] = await Promise.all(
          [a, b, c].map((account, index) =>
            openSession(contexts[index], origin, account.state.headers),
          ),
        );
        const [aTable, bTable, cTable] = await Promise.all(
          contexts.map((context) => context.newPage()),
        );
        const bEventFrames: { sequence: number; type: string }[] = [];
        const bEvents = () =>
          new Map(bEventFrames.map(({ sequence, type }) => [sequence, type]));
        bTable.on("websocket", (socket) => {
          socket.on("framereceived", ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.payload?.rdbId === rdbId)
              bEventFrames.push({
                sequence: message.sequence,
                type: message.type,
              });
          });
        });
        await Promise.all(
          [aTable, bTable, cTable].map((page) =>
            page.goto(`${origin}/data/warehouse/schemas/sales/tables/orders`),
          ),
        );
        for (const page of [aTable, bTable, cTable]) {
          await expect(
            grid(page).getByText("first", { exact: true }),
          ).toBeVisible();
          await expect(
            grid(page).getByText("NULL", { exact: true }),
          ).toBeVisible();
          await expect(
            grid(page).getByText("last", { exact: true }),
          ).toBeVisible();
        }

        const [aRoster, bRoster, cRoster] = await Promise.all(
          [aPage, bPage, cPage].map((page) => openRoster(page, origin)),
        );
        for (const roster of [aRoster, bRoster, cRoster]) {
          for (const [name, role] of expectedRoles) {
            const row = roster
              .locator('[data-slot="item"]')
              .filter({ hasText: name });
            await expect(row.getByText(role, { exact: true })).toBeVisible();
          }
        }
        await expect(
          aRoster.getByRole("button", { name: "Leave database" }),
        ).toHaveCount(0);
        await expect(
          cRoster.getByRole("button", { name: "Leave database" }),
        ).toHaveCount(1);
        const bRow = bRoster.locator('[data-slot="item"]').filter({
          hasText: "ExternalMember",
        });
        const leave = bRow.getByRole("button", { name: "Leave database" });
        await expect(
          bRoster.getByRole("button", { name: "Leave database" }),
        ).toHaveCount(1);

        const leavePath = "**/api/commands/rdb.leave";
        let requests = 0;
        let submit: () => void = () => {};
        const holdLeave = new Promise<void>((resolve) => {
          submit = resolve;
        });
        await bPage.route(leavePath, async (route) => {
          requests++;
          await holdLeave;
          return route.continue();
        });
        let releaseList: () => void = () => {};
        const holdList = new Promise<void>((resolve) => {
          releaseList = resolve;
        });
        let delayedList = 0;
        await contexts[1].route("**/api/commands/rdb.list", async (route) => {
          delayedList++;
          await holdList;
          return route.continue();
        });
        try {
          const response = bPage.waitForResponse((reply) =>
            reply.url().endsWith("/api/commands/rdb.leave"),
          );
          await leave.click();
          await expect(leave).toBeDisabled();
          await expect(leave).toHaveAttribute("aria-busy", "true");
          await leave.evaluate((button) => button.click());
          submit();
          const result = await response;
          expect(result.status()).toBe(200);
          expect(result.request().postDataJSON()).toEqual({ rdbId });
          await expect.poll(() => delayedList).toBeGreaterThan(0);
          await expect
            .poll(() => Array.from(bEvents().values()))
            .toEqual(["rdb.accessRevoked"]);
          await expect(database(bPage)).toHaveCount(0);
          await expect(bRoster).toHaveCount(0);
          await expect(denied(bTable)).toBeVisible();
          await expect(grid(bTable)).toHaveCount(0);
          await expect(
            bTable
              .locator('[data-slot="tab"]')
              .getByText("Not found", { exact: true }),
          ).toBeVisible();
        } finally {
          submit();
          releaseList();
        }
        expect(requests).toBe(1);
        await writeFile(
          info.outputPath("revoked.json"),
          JSON.stringify({
            rdbId,
            events: bEventFrames,
            requests,
            delayedList,
          }),
        );
        await bTable.screenshot({
          path: info.outputPath("admin-access-revoked.png"),
        });
        for (const [page, roster] of [
          [aPage, aRoster],
          [cPage, cRoster],
        ] as const) {
          await expect(
            roster.getByText("ExternalMember", { exact: true }),
          ).toHaveCount(0);
          await expect(
            roster.getByText("ExternalOwner", { exact: true }),
          ).toBeVisible();
          await expect(
            roster.getByText("ExternalReader", { exact: true }),
          ).toBeVisible();
          await expect(
            memberCount(page).getByText("2 members", { exact: true }),
          ).toBeVisible();
        }
        for (const page of [aTable, cTable]) {
          await expect(
            grid(page).getByText("first", { exact: true }),
          ).toBeVisible();
          await expect(
            grid(page).getByText("NULL", { exact: true }),
          ).toBeVisible();
          await expect(
            grid(page).getByText("last", { exact: true }),
          ).toBeVisible();
        }
        await aPage.screenshot({ path: info.outputPath("owner-roster.png") });
        await aRoster
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await details(aPage)
          .locator("[data-frame-menu-header]")
          .getByRole("button", { name: "More", exact: true })
          .click();
        await aPage
          .getByRole("menuitem", { name: "Disconnect…", exact: true })
          .click();
        const confirmation = aPage.getByRole("alertdialog", {
          name: "Disconnect Warehouse?",
        });
        await expect(confirmation).toBeVisible();
        await confirmation
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(database(aPage)).toBeVisible();

        expect(Array.from(bEvents().values())).toEqual(["rdb.accessRevoked"]);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              rdbId,
              leaveRequests: requests,
              revokedEvents: Array.from(bEvents(), ([sequence, type]) => ({
                sequence,
                type,
              })),
              receivedRdbFrames: bEventFrames,
              survivorMemberCount: 2,
              survivorRows: 3,
              confirmedBeforeRevokedMemberListReturned: delayedList > 0,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    undefined,
    { thirdMember: true },
  );
});
