import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { managementCommands } from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "./home-project-fixture";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { connectGithub } from "./project-pair";

async function browseProjects(page: Page) {
  const add = page.getByRole("button", { name: "Add project", exact: true });
  const browse = page.getByRole("button", {
    name: "Browse projects",
    exact: true,
  });
  await expect(add.or(browse).first()).toBeVisible();
  if (await add.isVisible()) {
    await add.click();
    await page.getByRole("menuitem", { name: "Browse projects" }).click();
  } else {
    await browse.click();
  }
  return page.getByRole("dialog", { name: "Browse projects" });
}

test("Browse projects marks the requested Join until it succeeds and recovers from rejection", async ({
  browser,
  page,
  project,
  projectFlow: { github },
  workspaceURL,
}, info) => {
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const fail = gate();
  const release = gate();
  try {
    await invoke(owner.request, managementCommands.update, {
      projectId: project.id,
      visibility: "public",
    });
    const invitation = await invoke(
      owner.request,
      accountCommands.createInvite,
      {
        email: "browse-join@example.test",
      },
    );
    if (!invitation.link) throw Error("Missing invitation");
    await invoke(member.request, accountCommands.acceptInvite, {
      token: new URL(invitation.link).pathname.split("/").at(-1),
      name: "Project visitor",
      password: randomUUID(),
    });
    await connectGithub(member.request, github, "reviewer");
    const visitor = await member.newPage();
    let requests = 0;
    await visitor.route(
      `**/api/commands/${managementCommands.join.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
        });
        if (++requests === 1) {
          await fail.wait;
          await route.fulfill(failRead);
        } else {
          await release.wait;
          await route.continue();
        }
      },
    );
    await visitor.goto(workspaceURL);
    let dialog = await browseProjects(visitor);
    const join = () =>
      dialog.getByRole("button", { name: "Join", exact: true });
    const progress = () =>
      dialog.getByRole("button", { name: "Joining project…", exact: true });
    await clickClock(join());
    const first = await expectVisibleAt(progress());
    await expect(progress()).toBeDisabled();
    await expect(progress()).toHaveText("Joining project…");
    await expect(progress()).toHaveAttribute("aria-busy", "true");
    await expect(dialog.getByText("Joined", { exact: true })).toHaveCount(0);
    fail.release();
    const failed = await expectVisibleAt(
      dialog.getByText("QA request failed."),
    );
    await expect(join()).toBeEnabled();
    await clickClock(join());
    const retryFirst = await expectVisibleAt(progress());
    await captureWidths(visitor, info, "browse-project-joining");
    await visitor.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    dialog = await browseProjects(visitor);
    await expect(progress()).toBeDisabled();
    expect(requests).toBe(2);
    const response = visitor.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${managementCommands.join.name}`),
    );
    release.release();
    expect((await response).status(), managementCommands.join.name).toBe(200);
    const complete = await expectVisibleAt(
      dialog.getByText("Joined", { exact: true }),
    );
    console.log(
      JSON.stringify({
        flow: "browse-project-join",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    release.release();
    await member.close();
    await owner.close();
  }
});

test("Browse projects keeps the archived row in place until restore succeeds", async ({
  page,
  project,
  workspaceURL,
}) => {
  const archived = await page.request.post(
    `${workspaceURL}/api/commands/${managementCommands.archive.name}`,
    { data: { projectId: project.id, archived: true } },
  );
  expect(archived.status()).toBe(200);
  const release = gate();
  try {
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.route(
      `**/api/commands/${managementCommands.archive.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
          archived: false,
        });
        await release.wait;
        await route.continue();
      },
    );
    await page.goto(workspaceURL);
    const dialog = await browseProjects(page);
    await dialog.getByRole("tab", { name: "Archived" }).click();
    await clickClock(
      dialog.getByRole("button", { name: "Unarchive", exact: true }),
    );
    const progress = dialog.getByRole("button", { name: "Unarchiving…" });
    const first = await expectVisibleAt(progress);
    await expect(progress).toBeDisabled();
    await expect(
      dialog.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    release.release();
    const complete = await expectVisibleAt(
      dialog.getByText("No archived projects"),
    );
    await dialog.getByRole("tab", { name: "Active" }).click();
    await expect(
      dialog.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    console.log(
      JSON.stringify({ flow: "browse-project-restore", first, complete }),
    );
  } finally {
    release.release();
  }
});
