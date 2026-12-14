import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { rdbCommands } from "@work-system/protocol/rdb";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const details = (page: Page) =>
  page.getByRole("region", { name: "Database details" });
const header = (page: Page) =>
  page.locator(
    'section[aria-label="Database details"] [data-frame-menu-header]',
  );
const row = (roster: Locator, name: string) =>
  roster.locator('[data-slot="item"]').filter({ hasText: name });
const leaveButton = (scope: Locator) =>
  scope.getByRole("button", { name: /^(Loading )?Leave database$/ });
const databaseRoster = (page: Page) =>
  page.getByRole("dialog", { name: "Workspace members", exact: true });

test("11.8 a public Workspace Member leaves, keeps reading and joins again", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      origin,
      rdb,
      invoke,
      addProjectMember,
      seedReaderAdmin,
    }) => {
      const c = await addProjectMember("PublicMember");
      const d = await addProjectMember("PublicReader");
      await seedReaderAdmin();
      await invoke(c, rdbCommands.join.name, { rdbId: rdb });
      const actors = [a, b, c, d];
      const members = [
        { name: "Author", role: "Owner" },
        { name: "Reader", role: "Admin" },
        { name: "PublicMember", role: "Member" },
      ];
      const contexts = await Promise.all(
        actors.map(() => browser.newContext()),
      );
      try {
        const pages = await Promise.all(
          actors.map((actor, index) =>
            openSession(contexts[index], origin, actor.state.headers),
          ),
        );
        const cPage = pages[2];
        const cTable = await contexts[2].newPage();
        const updates = new Map<number, string | null>();
        const revoked = new Set<number>();
        cTable.on("websocket", (socket) => {
          socket.on("framereceived", ({ payload }) => {
            const event = JSON.parse(String(payload));
            if (event.payload?.rdbId !== rdb) return;
            if (
              event.type === "rdb.memberChanged" &&
              event.payload.memberId === c.id
            )
              updates.set(event.sequence, event.payload.role);
            if (event.type === "rdb.accessRevoked") revoked.add(event.sequence);
          });
        });
        const tableUrl = `${origin}/data/workspace/schemas/public/tables/web_input`;
        await cTable.goto(tableUrl);
        const cell = cTable
          .locator('[data-slot="data-grid"]')
          .getByText("Existing", { exact: true });
        await expect(cell).toBeVisible();

        const rosters = await Promise.all(
          pages.map(async (page, index) => {
            await page.goto(`${origin}/data/workspace`);
            await details(page)
              .getByRole("button", { name: "3 members", exact: true })
              .click();
            const roster = databaseRoster(page);
            for (const [memberIndex, member] of members.entries()) {
              const entry = row(roster, member.name);
              await expect(
                entry.getByText(member.role, { exact: true }),
              ).toBeVisible();
              await expect(leaveButton(entry)).toHaveCount(
                index === memberIndex && index !== 0 ? 1 : 0,
              );
            }
            await expect(row(roster, "PublicReader")).toHaveCount(0);
            await expect(leaveButton(roster)).toHaveCount(
              index === 1 || index === 2 ? 1 : 0,
            );
            return roster;
          }),
        );
        const cRoster = rosters[2];
        const leave = leaveButton(row(cRoster, "PublicMember"));
        const gate = Promise.withResolvers<void>();
        let requests = 0;
        await cPage.route("**/api/commands/rdb.leave", async (route) => {
          requests++;
          await gate.promise;
          await route.continue();
        });
        const left = cPage.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/commands/rdb.leave",
        );
        try {
          await leave.click();
          await expect(leave).toBeDisabled();
          await expect(leave).toHaveAttribute("aria-busy", "true");
          const bounds = await leave.boundingBox();
          if (!bounds) throw new Error("The pending Leave button is hidden.");
          await cPage.mouse.click(
            bounds.x + bounds.width / 2,
            bounds.y + bounds.height / 2,
          );
          await cPage.screenshot({
            path: info.outputPath("leave-pending.png"),
          });
        } finally {
          gate.resolve();
        }
        const leftResponse = await left;
        expect(leftResponse.ok()).toBe(true);
        expect(leftResponse.request().postDataJSON()).toEqual({ rdbId: rdb });
        expect(
          rdbCommands.leave.output.parse(await leftResponse.json()),
        ).toEqual({
          rdbId: rdb,
          my_role: null,
          changed: true,
        });
        for (const [index, roster] of rosters.entries()) {
          await expect(row(roster, "PublicMember")).toHaveCount(0);
          await expect(
            header(pages[index]).getByText("2 members", { exact: true }),
          ).toBeVisible();
        }
        await expect(leaveButton(cRoster)).toHaveCount(0);
        await expect(cell).toBeVisible();
        await expect.poll(() => Array.from(updates.values())).toEqual([null]);

        // Prove the table is still readable through a fresh command after Leave.
        const reading = cTable.waitForResponse((response) => {
          const request = response.request();
          return (
            response.ok() &&
            new URL(response.url()).pathname === "/api/commands/table.rows" &&
            request.postDataJSON().table === "web_input"
          );
        });
        await cTable.reload();
        await reading;
        await expect(cell).toBeVisible();
        await cTable.screenshot({
          path: info.outputPath("public-table-after-leave.png"),
        });

        await cRoster
          .getByRole("button", { name: "Close", exact: true })
          .click();
        const joined = cPage.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/commands/rdb.join",
        );
        await details(cPage)
          .getByRole("button", { name: "Join database", exact: true })
          .click();
        const joinedResponse = await joined;
        expect(joinedResponse.ok()).toBe(true);
        expect(
          rdbCommands.join.output.parse(await joinedResponse.json()),
        ).toEqual({
          rdbId: rdb,
          my_role: "member",
          changed: true,
        });
        for (const [index, roster] of rosters.entries()) {
          await expect(
            header(pages[index]).getByText("3 members", { exact: true }),
          ).toBeVisible();
          if (index !== 2)
            await expect(row(roster, "PublicMember")).toBeVisible();
        }
        await details(cPage)
          .getByRole("button", { name: "3 members", exact: true })
          .click();
        await expect(leaveButton(row(cRoster, "PublicMember"))).toBeVisible();
        await cPage.screenshot({
          path: info.outputPath("member-rejoined.png"),
        });
        expect(requests).toBe(1);
        expect(revoked.size).toBe(0);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            rdb,
            roles: ["Owner", "Admin", "Member", "non-member"],
            leaveRequests: requests,
            counts: [3, 2, 3],
            publicReadAfterLeave: true,
            memberChanged: Array.from(updates),
            revokedEvents: revoked.size,
          }),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
