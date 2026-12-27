import { expect } from "@playwright/test";
import {
  fileCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { rdbCommands as rdb } from "@work-system/protocol/rdb";
import { androidDriver, press } from "./catalog";
import { login } from "./login";
import { publicReader } from "./public-database";
import { test } from "./samples";

const serial = process.env.MOBILE_ANDROID_SERIAL;
test.skip(!serial, "Use a clean debug installation on a test emulator.");
test("a member loses repository access while reading and database access with a record open", async ({
  scenario: s,
}) => {
  if (!serial?.startsWith("emulator-")) throw Error("Use a test emulator");
  const device = await androidDriver(serial, s.origin);
  const page = device.page;
  const button = (name: RegExp) => page.getByRole("button", { name }).first();
  try {
    const { membership } = await publicReader(s);
    const projectId = s.projectId;
    const file = { projectId, path: "README.md" };
    await s.owner(projects.update.name, { projectId, visibility: "private" });
    const remote = async () => s.guest(fileCommands.read.name, file);
    expect(fileCommands.read.output.parse(await remote()).content).toContain(
      "Northwind launch notes",
    );
    await login(page, s.origin, s.peerPassword, s.peerEmail);
    await page.getByRole("tab", { name: "Files" }).click();
    await button(/Dashboard/).click();
    await button(/README\.md/).click();
    const notes = page
      .getByText("Northwind launch notes", { exact: false })
      .first();
    await expect(notes).toBeVisible();
    await expect(page.locator("main [contenteditable=true]")).toHaveCount(0);
    device.shell("input", "keyevent", "KEYCODE_HOME");
    const resumed = () =>
      device
        .shell("dumpsys", "activity", "activities")
        .match(/(?:mResumedActivity|topResumedActivity)[^\n]*/)?.[0];
    await expect.poll(resumed).toMatch(/launcher/i);
    await s.owner(projects.changeMember.name, {
      projectId,
      userId: s.peerId,
      role: null,
    });
    await expect(remote()).rejects.toThrow(/403|404/);
    device.shell(
      "am",
      "start",
      "-W",
      "-a",
      "android.intent.action.MAIN",
      "-c",
      "android.intent.category.LAUNCHER",
      "-f",
      "0x10200000",
      "-n",
      "app.worksystem.mobile.debug/app.worksystem.mobile.MainActivity",
    );
    await expect.poll(resumed).toContain("app.worksystem.mobile.debug");
    await expect(notes).toHaveCount(0, { timeout: 15000 });
    for (
      let count = 0;
      count < 3 && !(await page.getByRole("tab", { name: "Data" }).isVisible());
      count++
    ) {
      await button(/^Back$/).click();
    }
    await page.getByRole("tab", { name: "Data" }).click();
    for (const row of ["Warehouse", "sales", "orders", "1001"]) {
      const item = page.getByText(row, { exact: true }).first();
      await expect(item).toBeVisible();
      await press(device, item);
    }
    const record = page.locator(".dr-row");
    await expect(
      record.getByText("Anna Park", { exact: true }).first(),
    ).toBeVisible();
    expect((await membership())?.my_role).toBeNull();
    await s.owner(rdb.update.name, {
      rdbId: s.database,
      visibility: "private",
    });
    await expect.poll(membership).toBeUndefined();
    await expect(record).toHaveCount(0);
    await expect(page.getByText("Anna Park", { exact: true })).toHaveCount(0);
    await expect(page.getByText("1001", { exact: true })).toHaveCount(0);
  } finally {
    await device.close();
  }
});
