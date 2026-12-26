import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  grantCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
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

async function openSettings(page: Page, workspaceURL: string, useMore = false) {
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL);
  const home = page.getByRole("navigation", { name: "Home", exact: true });
  const heading = home.getByText("Project flow", { exact: true });
  if (useMore) {
    await heading.hover();
    await home
      .getByRole("button", {
        name: "More actions for Project flow",
        exact: true,
      })
      .click();
  } else await heading.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
  return page.locator('[data-slot="project-settings-screen"]');
}

test("Project Settings keeps the draft visible through a failed save and retries only once", async ({
  browser,
  page,
  project,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const failure = gate();
  const success = gate();
  let requests = 0;
  try {
    const settings = await openSettings(page, workspaceURL, true);
    const input = settings.getByLabel("Project name");
    const save = settings.getByRole("button", { name: "Save", exact: true });
    const pending = settings.getByRole("button", { name: "Saving…" });
    await expect(input).toHaveValue("Project flow");
    await page.route(
      `**/api/commands/${managementCommands.update.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
          name: "Renamed project",
        });
        if (++requests === 1) {
          await failure.wait;
          await route.fulfill(failRead);
        } else {
          await success.wait;
          await route.continue();
        }
      },
    );
    await input.fill("Renamed project");
    await clickClock(save);
    const first = await expectVisibleAt(pending);
    await expect(pending).toBeDisabled();
    await expect(input).toBeDisabled();
    expect(
      (
        await invoke(owner.request, projectCommands.get, {
          projectId: project.id,
        })
      ).name,
    ).toBe("Project flow");
    failure.release();
    const failed = await expectVisibleAt(
      settings.getByRole("alert").filter({
        hasText: "QA request failed.",
      }),
    );
    await expect(input).toHaveValue("Renamed project");
    await clickClock(save);
    const retryFirst = await expectVisibleAt(pending);
    await captureWidths(page, info, "project-name-saving");
    success.release();
    const complete = await expectVisibleAt(
      page
        .getByRole("navigation", { name: "Home", exact: true })
        .getByText("Renamed project", { exact: true }),
    );
    await expect(input).toHaveValue("Renamed project");
    await expect(save).toBeDisabled();
    expect(requests).toBe(2);
    console.log(
      JSON.stringify({
        flow: "project-name-save",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    failure.release();
    success.release();
    await owner.close();
  }
});

test("Project Settings shows only the requested member's repository retry and keeps the row on failure", async ({
  browser,
  page,
  project,
  projectFlow: { github },
  workspaceURL,
}) => {
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const failure = gate();
  const success = gate();
  let requests = 0;
  try {
    const invitation = await invoke(
      owner.request,
      accountCommands.createInvite,
      {
        email: "retry-repo@example.test",
      },
    );
    if (!invitation.link) throw Error("Missing invitation");
    await invoke(peer.request, accountCommands.acceptInvite, {
      token: new URL(invitation.link).pathname.split("/").at(-1),
      name: "Repository member",
      password: randomUUID(),
    });
    await connectGithub(peer.request, github, "reviewer");
    const { member } = await invoke(
      peer.request,
      accountCommands.getSession,
      {},
    );
    github.collaboratorResponses.reviewer = 500;
    await invoke(owner.request, managementCommands.addMembers, {
      projectId: project.id,
      memberIds: [member.id],
    });
    const settings = await openSettings(page, workspaceURL);
    const row = settings
      .locator('[data-slot="project-members"] [data-slot="item"]')
      .filter({ hasText: "Repository member" });
    const retry = row.getByRole("button", { name: "Try again" });
    const pending = row
      .getByRole("button", { name: "Try again" })
      .and(row.locator('[aria-busy="true"]'));
    await expect(retry).toBeVisible();
    const denied = row.getByText("Couldn't grant repository access", {
      exact: true,
    });
    const waiting = row.getByText("Waiting for repository access", {
      exact: true,
    });
    await expect(denied).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await page.route(
      `**/api/commands/${grantCommands.retry.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          projectId: project.id,
          userId: member.id,
        });
        if (++requests === 1) {
          await failure.wait;
          await route.fulfill(failRead);
        } else {
          await success.wait;
          await route.continue();
        }
      },
    );
    await clickClock(retry);
    const first = await expectVisibleAt(pending);
    await expect(pending).toBeDisabled();
    await expect(waiting).toBeVisible();
    await expect(denied).toHaveCount(0);
    await expect(
      settings
        .getByRole("button", { name: "Try again" })
        .and(settings.locator('[aria-busy="true"]')),
    ).toHaveCount(1);
    failure.release();
    const failed = await expectVisibleAt(
      row.getByRole("alert").filter({
        hasText: "QA request failed.",
      }),
    );
    await expect(denied).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await clickClock(retry);
    const retryFirst = await expectVisibleAt(pending);
    github.collaboratorResponses.reviewer = 200;
    const settled = page.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${grantCommands.retry.name}`),
    );
    success.release();
    expect((await settled).status()).toBe(200);
    await expect(pending).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(row.getByText("Repository member")).toBeVisible();
    expect(requests).toBe(2);
    console.log(
      JSON.stringify({
        flow: "project-repository-retry",
        first,
        failed,
        retryFirst,
      }),
    );
  } finally {
    failure.release();
    success.release();
    await Promise.all([owner.close(), peer.close()]);
  }
});
