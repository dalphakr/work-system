import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  expect,
  type FrameLocator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/lifetime";
import { Runtime } from "../../local/src/runtime";

export async function connectTemplateDevice(options: {
  page: Page;
  base: string;
  dir: string;
  crm: string;
  projectId: string;
  memberId: string;
  workspaceId: string;
  invoke: (name: string, input: unknown) => Promise<unknown>;
}) {
  const { page, base, dir, crm, projectId, memberId, workspaceId, invoke } =
    options;
  const root = join(dir, "Company files");
  await git(dir, "init", "-b", "main", root);
  await git(root, "remote", "add", "origin", "git@github.com:fixture/crm.git");
  await mkdir(join(root, "Customers"));
  await cp(
    join(crm, "templates/company"),
    join(root, "Customers/Hanbit.company"),
    { recursive: true },
  );
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  let http: Awaited<ReturnType<typeof listen>> | undefined;
  const close = async () => {
    if (http) {
      http.server.closeAllConnections();
      await new Promise<void>((resolve) => http?.server.close(() => resolve()));
    }
    rt.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
  };
  try {
    await rt.parent({
      type: "bind",
      accountId: memberId,
      workspaceId,
      serverOrigin: base,
      sessionCookie: "fixture=owner",
    });
    if (!rt.projects || !rt.sync) throw Error("Missing authenticated device");
    rt.sync.post = invoke;
    await rt.projects.command("local.connectFolder", {
      projectId,
      repository: "fixture/crm",
      defaultBranch: "main",
      method: "existing",
      ...(await rt.projects.grant(root)),
    });
    http = await listen(base, (name, input) => rt.command(name, input));
    await page.addInitScript((discovery) => {
      if (window !== window.top) return;
      Object.defineProperty(window, "workSystemLocal", {
        value: {
          discovery: async () => discovery,
          chooseFolder: async () => null,
        },
      });
    }, http.discovery);
    return { root, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function exerciseTemplateCreation(
  page: Page,
  guest: FrameLocator,
  root: string,
  crm: string,
  info: TestInfo,
) {
  const createCompany = guest.getByRole("button", {
    name: "New company",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "New company", exact: true });
  const name = dialog.getByLabel("Name", { exact: true });
  const create = dialog.getByRole("button", { name: "Create", exact: true });
  const customers = join(root, "Customers");
  const template = join(crm, "templates/company");
  async function verifyFile(leaf: string) {
    const file = page
      .frameLocator(`iframe[title="${leaf}.company"]`)
      .frameLocator('iframe[title="Plugin content"]');
    await expect(
      file.getByRole("textbox", { name: "Notes", exact: true }),
    ).toBeEditable();
    const path = join(customers, leaf + ".company");
    const expected = (await readdir(template)).sort();
    expect((await readdir(path)).sort()).toEqual(expected);
    for (const entry of expected)
      expect(await readFile(join(path, entry))).toEqual(
        await readFile(join(template, entry)),
      );
  }
  const before = await readdir(customers);
  await createCompany.focus();
  await createCompany.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await readdir(customers)).toEqual(before);
  await createCompany.click();
  await dialog.getByPlaceholder("Search folders").fill("Customers");
  await page.getByRole("option", { name: "Customers", exact: true }).click();
  await name.fill("다온");
  await page.screenshot({ path: info.outputPath("company-from-crm.png") });
  await create.click();
  await verifyFile("다온");

  await page
    .getByRole("button", { name: "Project Files", exact: true })
    .click();
  await page
    .getByRole("treeitem", { name: "Customers", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: /^New company…$/i }).click();
  await name.fill("다온");
  await expect(
    dialog.getByText("A file with this name already exists."),
  ).toBeVisible();
  await expect(create).toBeDisabled();
  await name.fill("해봄");
  await page.screenshot({
    path: info.outputPath("company-from-project-files.png"),
  });
  await create.click();
  await verifyFile("해봄");
}
