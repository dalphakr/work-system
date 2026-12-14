import { test as base, expect, type Page } from "@playwright/test";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";

const publicUrl = "https://workspace.example.test";

// The fixture gets its own worker because the server reads the public address
// when its modules load. Test collection must leave the runner's environment intact.
const test = base.extend<Record<never, never>, { cloudPublicUrl: string }>({
  cloudPublicUrl: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixture dependency list.
    async ({}, use) => {
      const previous = process.env.WORK_SYSTEM_PUBLIC_URL;
      process.env.WORK_SYSTEM_PUBLIC_URL = publicUrl;
      try {
        await use(publicUrl);
      } finally {
        if (previous === undefined) delete process.env.WORK_SYSTEM_PUBLIC_URL;
        else process.env.WORK_SYSTEM_PUBLIC_URL = previous;
      }
    },
    { scope: "worker" },
  ],
});

// P-249 Cloud agents section: the Owner adds Dot and sees it connect, the
// member sees the row without actions, and the owner renames and disconnects.
test("cloud agents section adds, connects, renames, and disconnects an agent", async ({
  browser,
  cloudPublicUrl,
}, info) => {
  const { withInsertFixture } = await import("./table-insert.fixture.mjs");
  await withInsertFixture(async ({ a, b, origin, author, reader }) => {
    const ac = await browser.newContext(),
      bc = await browser.newContext();
    // The device's harness accounts and paths stay out of the captures.
    const shot = (page: Page, name: string) =>
      page.screenshot({
        path: info.outputPath(`${name}.png`),
        mask: [page.getByText(/\w@\w+\.\w|^\/(Users|Applications|private)\//)],
      });
    try {
      const A = await openSession(
        ac,
        origin,
        a.state.headers,
        author.discovery,
      );
      const B = await openSession(
        bc,
        origin,
        b.state.headers,
        reader.discovery,
      );
      await A.goto(`${origin}/#/agents`);
      await expect(A.getByText("Cloud agents", { exact: true })).toBeVisible();
      await shot(A, "1424-empty");

      await A.getByRole("button", { name: "Add cloud agent" }).first().click();
      const add = A.getByRole("dialog");
      await add.getByLabel("Name").fill("Dot");
      const created = A.waitForResponse((r) =>
        r.url().endsWith("/cloudAgent.create"),
      );
      await add.getByRole("button", { name: "Add", exact: true }).click();
      const { connection } = await (await created).json();
      expect(connection.publicUrl).toBe(cloudPublicUrl);
      const guide = A.getByRole("dialog");
      await expect(
        guide.getByText(/Connect Dot|Dot can't reach/),
      ).toBeVisible();
      await shot(A, "1424-connect-guide");

      // The agent's cloud computer exchanges the code.
      const exchanged = await fetch(
        `${origin}/api/commands/cloudAgent.connect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: connection.code }),
        },
      );
      expect(exchanged.status).toBe(200);
      if (connection.instructions) {
        await expect(
          guide.getByText("Dot is connected", { exact: false }),
        ).toBeVisible({ timeout: 10000 });
        await shot(A, "1424-connected");
        await guide.getByRole("button", { name: "Done" }).click();
      } else {
        await guide.getByRole("button", { name: "Close" }).first().click();
      }

      // The alias is unique regardless of case.
      await A.getByRole("button", { name: "Add cloud agent" }).first().click();
      await add.getByLabel("Name").fill("dot");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      await expect(
        add.getByText("This name is already used in this workspace."),
      ).toBeVisible();
      await shot(A, "1424-alias-taken");
      await add.getByRole("button", { name: "Cancel" }).click();

      // A long name is allowed up to 40 characters.
      await A.getByRole("button", { name: "Add cloud agent" }).first().click();
      await add
        .getByLabel("Name")
        .fill("Research assistant for quarterly report");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      // The footer's Close; the Dialog's X button has the same name.
      await A.getByRole("dialog")
        .getByRole("button", { name: "Close" })
        .first()
        .click();

      for (const [width, height] of [
        [710, 900],
        [480, 900],
      ]) {
        await A.setViewportSize({ width, height });
        await shot(A, `${width}-list`);
      }
      await A.setViewportSize({ width: 1424, height: 1000 });
      await previewDarkTokens(A, true);
      await shot(A, "1424-dark");
      await previewDarkTokens(A, false);

      // The member sees both agents without actions on them.
      await B.goto(`${origin}/#/agents`);
      await expect(B.getByText("Dot", { exact: true })).toBeVisible();
      await expect(
        B.getByRole("button", { name: /^More actions for / }),
      ).toHaveCount(0);
      await shot(B, "1424-member");

      // Rename and disconnect from the row menu.
      await A.getByRole("button", { name: "More actions for Dot" }).click();
      await A.getByRole("menuitem", { name: /Rename/ }).click();
      await A.getByRole("dialog").getByLabel("Name").fill("Dotty");
      await A.getByRole("dialog").getByRole("button", { name: "Save" }).click();
      await expect(A.getByText("Dotty", { exact: true })).toBeVisible();
      await A.getByRole("button", { name: "More actions for Dotty" }).click();
      await A.getByRole("menuitem", { name: /Disconnect/ }).click();
      await shot(A, "1424-disconnect");
      await A.getByRole("alertdialog")
        .getByRole("button", { name: "Disconnect" })
        .click();
      await expect(A.getByRole("alertdialog")).toHaveCount(0);
      // A disconnected agent leaves the list for everyone.
      await expect(A.getByText("Dotty", { exact: true })).toHaveCount(0);
      await B.reload();
      await expect(B.getByText("Dotty", { exact: true })).toHaveCount(0, {
        timeout: 15000,
      });
      await shot(A, "1424-disconnected");

      // The list fails to load: the section offers Try again.
      const E = await openSession(
        await browser.newContext(),
        origin,
        a.state.headers,
        author.discovery,
      );
      await E.route("**/cloudAgent.list", (route) =>
        route.fulfill({ status: 500, body: "{}" }),
      );
      await E.goto(`${origin}/#/agents`);
      await expect(E.getByRole("button", { name: "Try again" })).toBeVisible({
        timeout: 15000,
      });
      await shot(E, "1424-error");

      // Without a local runtime the Cloud agents section stays usable (B6).
      const N = await openSession(
        await browser.newContext(),
        origin,
        a.state.headers,
      );
      await N.goto(`${origin}/#/agents`);
      await expect(
        N.getByText("Restart Work System and try again."),
      ).toBeVisible({ timeout: 15000 });
      await expect(
        N.getByRole("button", { name: "Add cloud agent" }).first(),
      ).toBeEnabled();
      await shot(N, "1424-no-runtime");
    } finally {
      await ac.close();
      await bc.close();
    }
  });
});
