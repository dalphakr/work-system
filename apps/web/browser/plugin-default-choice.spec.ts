import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { pluginCommands as plugins } from "@work-system/protocol/plugins";
import {
  githubCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { git } from "../../local/src/projects";

function guest(label: string) {
  return `<!doctype html><main></main><script>
const send = value => parent.postMessage({jsonrpc:"2.0", ...value}, "*");
addEventListener("message", ({source, data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) send({method:"ui/notifications/initialized"});
  if (data.method === "ui/notifications/tool-input") document.querySelector("main").textContent = ${JSON.stringify(label)};
  if (data.method === "ui/resource-teardown") send({id:data.id,result:{}});
});
send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"Notes fixture",version:"1.0.0"},appCapabilities:{}}});
</script>`;
}

async function visibleTextFrame(page: Page, label: string) {
  await expect
    .poll(async () => {
      for (const frame of page.frames()) {
        if (
          frame !== page.mainFrame() &&
          (await frame
            .getByText(label, { exact: true })
            .first()
            .isVisible()
            .catch(() => false))
        )
          return true;
      }
      return false;
    })
    .toBe(true);
}

const typeRow = (page: Page) =>
  page
    .locator('[data-slot="plugin-details-group"]')
    .filter({
      has: page.getByRole("heading", { name: "File types", exact: true }),
    })
    .locator('[data-slot="item"]')
    .filter({
      has: page.getByText(".md", { exact: true }),
    });

async function details(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Custom Apps", exact: true }).click();
  await page
    .locator('[data-slot="custom-apps-item"]')
    .getByRole("button", { name, exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Plugin details", exact: true })
    .click();
  await expect(typeRow(page)).toBeVisible();
}

test("workspace defaults apply to new Files and embedded Previews while an open File keeps its iframe", async ({
  browser,
  workspaceURL,
  projectFlow: { github, repository },
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const admin = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const invite = await invoke(owner.request, account.createInvite, {
      email: "admin@example.test",
      role: "admin",
    });
    if (!invite.link) throw Error("Missing administrator invitation");
    await invoke(admin.request, account.acceptInvite, {
      token: new URL(invite.link).pathname.split("/").at(-1),
      name: "Administrator",
      password: randomUUID(),
    });
    await invoke(owner.request, githubCommands.setup, {
      ...github.config,
      callback: new URL("/github/callback", workspaceURL).href,
    });
    const auth = new URL(
      (await invoke(owner.request, githubCommands.authorize, {})).url,
    );
    const challenge = auth.searchParams.get("code_challenge");
    if (!challenge) throw Error("Missing PKCE challenge");
    await invoke(owner.request, githubCommands.connect, {
      state: auth.searchParams.get("state"),
      code: github.code("author", challenge),
    });
    const path = "plugins/notes";
    const folder = join(repository.worktree, path);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "plugin.json"),
      JSON.stringify({
        name: "candidate-notes",
        version: "1.0.0",
        interface: { displayName: "Candidate Notes" },
        extensions: {
          "work-system": {
            fileTypes: [{ kind: "file", extension: "md", name: "Notes" }],
            screens: ["file", "preview"].map((type) => ({
              type,
              extensions: ["md"],
              resource: `${type}.html`,
            })),
          },
        },
      }),
    );
    for (const entry of ["file", "preview"])
      await writeFile(
        join(folder, `${entry}.html`),
        guest(`Candidate Notes ${entry}`),
      );
    const guide = "guide.markdown";
    await writeFile(
      join(repository.worktree, guide),
      "# Reference\n\n![[draft.md]]\n",
    );
    await git(repository.worktree, "add", "--", path, guide);
    await git(
      repository.worktree,
      "commit",
      "-m",
      "Add the alternate viewer and embedded note",
    );
    await git(repository.worktree, "push", repository.bare, "main");
    const project = await invoke(owner.request, projects.create, {
      identifier: "VIEW",
      name: "Viewer project",
      repository: repositoryName,
      visibility: "public",
    });
    const added = await invoke(owner.request, plugins.add, {
      projectId: project.id,
      path,
      commitSha: await repository.ref("main"),
      env: {},
    });
    const official = (
      await invoke(owner.request, plugins.list, {})
    ).plugins.find((p) => p.builtIn && p.name === "markdown");
    if (!official) throw Error("The shipped Markdown package is required");

    const old = await owner.newPage();
    const oldOpen = old.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/plugin.open") &&
        r.request().postDataJSON().entrypoint === "file",
    );
    await old.goto("/projects/VIEW/files/draft.md");
    const initial = plugins.open.output.parse(await (await oldOpen).json());
    expect(initial.pluginId).toBe(official.id);
    await visibleTextFrame(old, "Draft.");
    const frame = await old.locator(".ws-pane iframe").first().elementHandle();
    if (!frame) throw Error("Missing original File iframe");
    const marker = randomUUID();
    await frame.evaluate((node, value) => {
      node.dataset.viewerTest = value;
    }, marker);

    await old.getByRole("button", { name: "New tab", exact: true }).click();
    await expect(old.locator(".ws-pane iframe").first()).toBeHidden();
    const reader = await member.newPage();
    await details(reader, "Candidate Notes");
    await expect(
      typeRow(reader).getByRole("button", { name: "Set as default" }),
    ).toHaveCount(0);
    const forbidden = await member.request.post(
      "/api/commands/plugin.setDefaultForExtension",
      { data: { pluginId: added.id, extension: "md", kind: "file" } },
    );
    expect(forbidden.status()).toBe(403);

    const settings = await owner.newPage();
    await details(settings, "Candidate Notes");
    await typeRow(settings)
      .getByRole("button", { name: "Set as default" })
      .click();
    await expect(
      typeRow(settings).getByText("Default", { exact: true }),
    ).toBeVisible();
    await expect(
      typeRow(reader).getByText("Default", { exact: true }),
    ).toBeVisible();
    await settings.screenshot({
      path: info.outputPath("workspace-default-notes.png"),
    });

    const next = await owner.newPage();
    await next.goto("/projects/VIEW/files/release%20notes.md");
    await visibleTextFrame(next, "Candidate Notes file");
    const preview = await owner.newPage();
    const childOpen = preview.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/plugin.open") &&
        r.request().postDataJSON().entrypoint === "preview",
    );
    await preview.goto(`/projects/VIEW/files/${guide}`);
    const response = await childOpen;
    expect(response.request().postDataJSON().parentViewId).toBeTruthy();
    expect(plugins.open.output.parse(await response.json()).pluginId).toBe(
      added.id,
    );
    await visibleTextFrame(preview, "Candidate Notes preview");
    await preview.screenshot({
      path: info.outputPath("new-default-embed.png"),
    });

    const administrator = await admin.newPage();
    await details(administrator, "Markdown");
    await typeRow(administrator)
      .getByRole("button", { name: "Set as default" })
      .click();
    await expect(
      typeRow(administrator).getByText("Default", { exact: true }),
    ).toBeVisible();
    await expect(
      typeRow(reader).getByText("Default", { exact: true }),
    ).toHaveCount(0);
    await visibleTextFrame(next, "Candidate Notes file");
    await old.locator(".ws-tab").getByText("draft.md", { exact: true }).click();
    await visibleTextFrame(old, "Draft.");
    expect(
      await frame.evaluate(
        (node, value) => node.isConnected && node.dataset.viewerTest === value,
        marker,
      ),
    ).toBe(true);
    expect(
      (
        await invoke(owner.request, plugins.viewStatus, {
          viewId: initial.viewId,
        })
      ).state,
    ).toBe("active");
  } finally {
    await admin.close();
    await member.close();
    await owner.close();
  }
});
