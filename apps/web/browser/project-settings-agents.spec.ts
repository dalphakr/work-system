import { randomUUID } from "node:crypto";
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  cloudAgentCommands,
  cloudAgentRuntimeCommands,
} from "@work-system/protocol/cloud-agents";
import {
  projectAgentCommands as agents,
  grantCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { previewDarkTokens } from "./dark-preview";
import { test as base } from "./home-project-fixture";
import { captureWidths, failRead } from "./loading-feedback";
import { connectGithub } from "./project-pair";

// Each test gets a private project in a fresh loopback workspace. The second
// human has a linked fixture GitHub account but no initial project membership.
const test = base.extend<{
  people: {
    owner: APIRequestContext;
    peer: BrowserContext;
    peerId: string;
    projectId: string;
  };
}>({
  people: async (
    { browser, page, project, projectFlow: { github }, workspaceURL },
    use,
  ) => {
    const owner = await browser.newContext({
      baseURL: workspaceURL,
      storageState: await page.context().storageState(),
    });
    const peer = await browser.newContext({ baseURL: workspaceURL });
    try {
      const invite = await invoke(owner.request, accountCommands.createInvite, {
        email: "riley@example.test",
      });
      if (!invite.link) throw Error("Missing fixture invitation");
      const { member } = await invoke(
        peer.request,
        accountCommands.acceptInvite,
        {
          token: new URL(invite.link).pathname.split("/").at(-1),
          name: "Riley",
          password: randomUUID(),
        },
      );
      await connectGithub(peer.request, github, "reviewer");
      await use({
        owner: owner.request,
        peer,
        peerId: member.id,
        projectId: project.id,
      });
    } finally {
      await Promise.all([owner.close(), peer.close()]);
    }
  },
});

async function connectAgent(
  connector: APIRequestContext,
  workspaceURL: string,
  alias: string,
) {
  const { agent, connection } = await invoke(
    connector,
    cloudAgentCommands.create,
    {
      service: "chatgpt_dot",
      alias,
    },
  );
  const response = await fetch(
    `${workspaceURL}/api/commands/${cloudAgentRuntimeCommands.connect.name}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: connection.code }),
    },
  );
  expect(response.status).toBe(200);
  await response.body?.cancel();
  return agent.id;
}

async function openMembers(page: Page, workspaceURL: string) {
  await page.setViewportSize({ width: 1424, height: 900 });
  await page.goto(workspaceURL);
  await page
    .getByRole("navigation", { name: "Home", exact: true })
    .getByText("Project flow", { exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
  const members = page
    .locator('[data-slot="project-settings-screen"]')
    .getByRole("region", { name: "Members", exact: true });
  await expect(
    members.getByText("Project owner", { exact: true }),
  ).toBeVisible();
  return members;
}

function memberRow(members: Locator, name: string) {
  return members.locator('[data-slot="item"]').filter({
    has: members.page().getByText(name, { exact: true }),
  });
}

async function openPicker(members: Locator) {
  const page = members.page();
  await members.getByRole("button", { name: "Add members" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Add members to Project flow",
  });
  const input = dialog.getByPlaceholder("Add members");
  await input.click();
  const pick = async (name: string) => {
    await input.fill(name);
    await page
      .getByRole("option")
      .filter({ has: page.getByText(name, { exact: true }) })
      .click();
  };
  const submit = async () => {
    await dialog.getByRole("heading").click();
    await dialog.getByRole("button", { name: "Add members" }).click();
  };
  return { dialog, input, pick, submit };
}

async function removeAgent(row: Locator, alias: string) {
  const page = row.page();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove from project" }).click();
  const confirmation = page.getByRole("alertdialog", {
    name: `Remove @${alias} from Project flow?`,
  });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).not.toContainText(/repository|GitHub/i);
  await confirmation
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(confirmation).toBeHidden();
  await expect(row).toHaveCount(0);
}

test("an owner invites, promotes, demotes and removes only the selected agent", async ({
  page,
  people: { owner, peer, peerId, projectId },
  workspaceURL,
}, info) => {
  const cloudAgentId = await connectAgent(peer.request, workspaceURL, "Riley");
  await invoke(peer.request, cloudAgentCommands.create, {
    service: "chatgpt_dot",
    alias: "Unconnected",
  });
  const humanWrites: string[] = [];
  page.on("request", (request) => {
    for (const command of [
      managementCommands.addMembers,
      managementCommands.changeMember,
      grantCommands.retry,
    ])
      if (request.url().endsWith(`/api/commands/${command.name}`))
        humanWrites.push(command.name);
  });
  async function expectIndependent(role: "admin" | "member" | null) {
    const { agents: list } = await invoke(owner, agents.list, { projectId });
    expect(list).toEqual([
      { id: cloudAgentId, alias: "Riley", service: "chatgpt_dot", role },
    ]);
    const project = await invoke(owner, projectCommands.get, { projectId });
    expect(project.members.map((m) => m.userId)).not.toContain(peerId);
    const { grants } = await invoke(owner, grantCommands.list, { projectId });
    expect(grants.map((grant) => grant.memberId)).not.toContain(peerId);
    const denied = await peer.request.post(
      `/api/commands/${projectCommands.get.name}`,
      {
        data: { projectId },
      },
    );
    expect(denied.status()).toBe(404);
    expect(humanWrites).toEqual([]);
  }

  const members = await openMembers(page, workspaceURL);
  const row = memberRow(members, "@Riley");
  const picker = await openPicker(members);
  await expect(
    page.getByRole("option").filter({ hasText: "Unconnected" }),
  ).toHaveCount(0);
  await picker.input.fill("riley");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(
    page.getByRole("option").filter({ hasText: "@Riley" }),
  ).toContainText("Cloud agent");
  await picker.input.fill("cloud agent");
  await expect(page.getByRole("option")).toHaveCount(1);
  await picker.pick("@Riley");
  await expect(
    picker.dialog.locator('[data-slot="combobox-chip"]'),
  ).toContainText("@Riley");
  await picker.submit();
  await expect(picker.dialog).toBeHidden();
  const role = row.locator('[data-slot="select-trigger"]');
  await expect(role).toContainText("Member");
  await expect(row).toContainText("Cloud agent");
  await expect(row).not.toContainText(/GitHub|repository|Try again/i);
  await expectIndependent("member");
  for (const next of ["Admin", "Member"]) {
    await role.click();
    await expect(page.getByRole("option", { name: "Owner" })).toHaveCount(0);
    await page.getByRole("option", { name: next, exact: true }).click();
    await expect(role).toContainText(next);
    await expect(role).toBeEnabled();
    await expectIndependent(next === "Admin" ? "admin" : "member");
  }
  await row.scrollIntoViewIfNeeded();
  await captureWidths(page, info, "agent-member");
  await previewDarkTokens(page, true);
  await captureWidths(page, info, "agent-member-dark");
  await previewDarkTokens(page, false);
  await removeAgent(row, "Riley");
  await expectIndependent(null);
});

test("a mixed invitation retries only the failed agent and follows role and archive events", async ({
  page,
  people: { owner, peer, peerId, projectId },
  workspaceURL,
}) => {
  const cloudAgentId = await connectAgent(owner, workspaceURL, "Dot");
  const other = await connectAgent(owner, workspaceURL, "Scout");
  const humanWrites: unknown[] = [];
  const agentWrites: unknown[] = [];
  await page.route(
    `**/api/commands/${managementCommands.addMembers.name}`,
    async (route) => {
      humanWrites.push(route.request().postDataJSON());
      await route.continue();
    },
  );
  await page.route(`**/api/commands/${agents.invite.name}`, async (route) => {
    agentWrites.push(route.request().postDataJSON());
    if (agentWrites.length === 1) await route.fulfill(failRead);
    else await route.continue();
  });
  const members = await openMembers(page, workspaceURL);
  const picker = await openPicker(members);
  await picker.pick("Riley");
  await picker.pick("@Dot");
  await picker.submit();
  await expect(picker.dialog.getByRole("alert")).toContainText(
    "QA request failed.",
  );
  const chips = picker.dialog.locator('[data-slot="combobox-chip"]');
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText("@Dot");
  await picker.submit();
  await expect(picker.dialog).toBeHidden();
  await expect(memberRow(members, "@Dot")).toContainText("Member");
  expect(humanWrites).toEqual([{ projectId, memberIds: [peerId] }]);
  expect(agentWrites).toEqual([
    { projectId, cloudAgentId },
    { projectId, cloudAgentId },
  ]);

  const peerPage = await peer.newPage();
  const view = await openMembers(peerPage, workspaceURL);
  const dot = memberRow(view, "@Dot");
  const add = view.getByRole("button", { name: "Add members" });
  await expect(dot).toContainText("Member");
  await expect(dot.getByRole("button")).toHaveCount(0);
  await expect(add).toHaveCount(0);
  const visible = await invoke(peer.request, agents.list, { projectId });
  expect(visible.agents.map(({ id }) => id)).toEqual([cloudAgentId]);
  await invoke(owner, managementCommands.changeMember, {
    projectId,
    userId: peerId,
    role: "admin",
  });
  await expect(add).toBeVisible();
  await invoke(owner, agents.setRole, {
    projectId,
    cloudAgentId,
    role: "admin",
  });
  await expect(dot).toContainText("Admin");
  await expect(dot.locator('[data-slot="select-trigger"], button')).toHaveCount(
    0,
  );
  const adminPicker = await openPicker(view);
  await adminPicker.pick("@Scout");
  await adminPicker.submit();
  await expect(adminPicker.dialog).toBeHidden();
  const scout = memberRow(view, "@Scout");
  await expect(scout).toContainText("Member");
  await expect(scout.locator('[data-slot="select-trigger"]')).toHaveCount(0);
  await removeAgent(scout, "Scout");
  await expect(memberRow(members, "@Scout")).toHaveCount(0);
  const updated = await invoke(owner, agents.list, { projectId });
  expect(updated.agents.find(({ id }) => id === other)?.role).toBeNull();
  await invoke(owner, managementCommands.archive, {
    projectId,
    archived: true,
  });
  await expect(
    page.getByText("This project is archived", { exact: true }),
  ).toBeVisible();
  await expect(memberRow(members, "@Dot")).toContainText("Admin");
  await expect(members.locator("button")).toHaveCount(0);
});

test("private channel mentions update while the menu is open and skip uninvited agents", async ({
  page,
  project,
  people: { owner, peer, projectId },
  workspaceURL,
}, info) => {
  await connectAgent(owner, workspaceURL, "Alpha");
  const cloudAgentId = await connectAgent(peer.request, workspaceURL, "Beta");
  await page.goto(`${workspaceURL}/#/channel/${project.channelId}`);
  const composer = page.locator('[contenteditable="true"]:visible').last();
  await composer.click();
  await page.keyboard.type("@");
  const menu = page.getByRole("listbox", { name: "Mention someone" });
  const alpha = menu.getByRole("option", { name: /Alpha/ });
  const beta = menu.getByRole("option", { name: /Beta/ });
  await expect(alpha).toHaveAttribute("aria-disabled", "true");
  await expect(beta).toHaveAttribute("aria-disabled", "true");
  const reason = "This agent hasn't joined this project.";
  await expect(menu).not.toContainText(reason);
  await alpha.hover();
  const tooltip = page.getByRole("tooltip").filter({ hasText: reason });
  await expect(tooltip).toBeVisible();
  await page.mouse.move(3, 3);
  await expect(tooltip).toBeHidden();
  await invoke(owner, agents.invite, { projectId, cloudAgentId });
  await expect(beta).toBeEnabled();
  await expect(alpha).toBeDisabled();
  await page.screenshot({ path: info.outputPath("mixed-mentions.png") });
  await invoke(owner, agents.remove, { projectId, cloudAgentId });
  await expect(beta).toBeDisabled();
  await invoke(owner, agents.invite, { projectId, cloudAgentId });
  await expect(beta).toBeEnabled();
  await expect(composer).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  const chip = composer.locator("[data-agent-mention]");
  await expect(chip).toHaveText("@Beta");
  await page.keyboard.type(" check this discussion");
  await page.keyboard.press("Enter");
  await expect(
    page.locator(
      '[data-slot="thread-row"]:not([data-sending]) [data-agent-mention]',
    ),
  ).toHaveText("@Beta");
});

test("a server without projects.listAgents still supports adding people", async ({
  page,
  people: { owner, peerId, projectId },
  workspaceURL,
}) => {
  await page.route(`**/api/commands/${agents.list.name}`, (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Command not found." } },
    }),
  );
  const members = await openMembers(page, workspaceURL);
  const picker = await openPicker(members);
  await picker.pick("Riley");
  await picker.submit();
  await expect(picker.dialog).toBeHidden();
  await expect(memberRow(members, "Riley")).toContainText("Member");
  await expect(members.getByRole("alert")).toHaveCount(0);
  const project = await invoke(owner, projectCommands.get, { projectId });
  expect(project.members.map((member) => member.userId)).toContain(peerId);
});
