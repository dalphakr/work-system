import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { _android, expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { test } from "../../web/browser/home-project-fixture";
import { login } from "./login";

const app = "app.worksystem.mobile.debug";
const serial = process.env.MOBILE_ANDROID_SERIAL;
test.skip(
  !serial,
  "Run with an isolated, booted Android emulator and a freshly installed debug app.",
);
test("installed Android app signs in, reads and writes using native transport", async ({
  page,
  project,
  workspaceURL,
}, info) => {
  if (!serial?.startsWith("emulator-"))
    throw Error("A dedicated test emulator is required.");
  const devices = await _android.devices({
    port: Number(process.env.ANDROID_ADB_SERVER_PORT ?? 5037),
    omitDriverInstall: true,
  });
  const phone = devices.find((v) => v.serial() === serial);
  if (!phone) throw Error("No such test emulator");
  const socket = `tcp:${new URL(workspaceURL).port}`;
  function adb(...args: string[]) {
    return execFileSync("adb", ["-s", phone?.serial() ?? "", ...args]);
  }
  async function screenshot(name: string) {
    await writeFile(
      info.outputPath(`${name}.png`),
      adb("exec-out", "screencap", "-p"),
    );
  }
  try {
    adb("reverse", socket, socket);
    const view = await phone.webView({ pkg: app }, { timeout: 15000 });
    const appPage = await view.page();
    appPage.setDefaultTimeout(10000);
    appPage.on("pageerror", (e) =>
      console.error("Android page error", e.message),
    );
    const id = project.channelId;
    async function create(body: string, parent?: string) {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/thread.create`,
        {
          data: {
            id: randomUUID(),
            channelId: id,
            parentThreadId: parent,
            body,
          },
        },
      );
      expect(response.ok()).toBe(true);
      return c.createThread.output.parse(await response.json());
    }
    const root = await create(
      "Campaign review\n\nPlease check the **June** budget before Friday.",
    );
    await create("I’ll check the numbers.", root.id);
    await login(appPage, workspaceURL, project.ownerPassword);
    await expect(
      appPage.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    await screenshot("home");
    await appPage.getByText("general", { exact: true }).last().click();
    await expect(appPage.getByText("Campaign review")).toBeVisible();
    await screenshot("channel");
    await create("A message sent from another session.");
    await expect(
      appPage.getByText("A message sent from another session."),
    ).toBeVisible();
    await appPage.getByText("Campaign review").click();
    await expect(appPage.getByText("I’ll check the numbers.")).toBeVisible();
    await screenshot("detail");
    await appPage.locator("[role=textbox][contenteditable=true]").click();
    await appPage
      .locator("[role=textbox][contenteditable=true]")
      .fill("모바일 답글 · June 2026 👍");
    await screenshot("composer");
    await appPage.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      appPage.getByText("모바일 답글 · June 2026 👍", { exact: true }),
    ).toBeVisible();
    await screenshot("reply");
    const remote = await page.request.post(
      `${workspaceURL}/api/commands/thread.listReplies`,
      { data: { threadId: root.id } },
    );
    expect(
      c.listReplies.output.parse(await remote.json()).threads.at(-1)?.body,
    ).toEqual("모바일 답글 · June 2026 👍");
    await appPage.getByRole("button", { name: "Thread menu" }).click();
    await expect(
      appPage.getByRole("dialog").getByRole("button", {
        name: /^Share(?: to a channel or DM)?$/,
      }),
    ).toBeVisible();
    await screenshot("actions");
    await appPage.keyboard.press("Escape");
    await expect(appPage.getByRole("dialog")).toBeHidden();
    await appPage.getByRole("button", { name: "Back", exact: true }).click();
    await appPage.getByRole("button", { name: "Back", exact: true }).click();
    await appPage.getByRole("tab", { name: "Files", exact: true }).click();
    await appPage.getByText("Project flow", { exact: true }).click();
    await appPage.getByText("release notes.md").click();
    await expect(appPage.getByText("Release notes.")).toBeVisible();
    await screenshot("file");
    await appPage.reload();
    await expect(
      appPage.getByText("Project flow", { exact: true }),
    ).toBeVisible();
    await screenshot("restored");
    await appPage.locator(".ab-ws").click();
    await appPage
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await appPage
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await expect(appPage.getByText("Connect to your workspace")).toBeVisible();
  } finally {
    await screenshot("last");
    adb("reverse", "--remove", socket);
    await Promise.all(devices.map((d) => d.close()));
  }
});
