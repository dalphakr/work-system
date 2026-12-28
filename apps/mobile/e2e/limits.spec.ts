import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { androidDriver } from "./catalog";
import { browserHost } from "./host";
import { login } from "./login";
import { test } from "./samples";

test.skip(
  process.env.MOBILE_MEDIA_LIMITS !== "1",
  "Set MOBILE_MEDIA_LIMITS=1 for the 150 MiB boundary fixtures.",
);
test("a cancelled GitHub read releases the handle and a full-size recording stays playable", async ({
  page,
  playwright,
  scenario,
}, info) => {
  test.setTimeout(260000);
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  const client = await playwright.request.newContext();
  const phone = serial ? await androidDriver(serial, scenario.origin) : null;
  const view = phone?.page ?? page;
  const host = phone ? null : await browserHost(view, client, scenario.origin);
  try {
    view.setDefaultTimeout(12000);
    const tap = async (name: string) =>
      view.getByText(name, { exact: true }).first().click();
    const button = async (name: string) =>
      view.getByRole("button", { name, exact: true }).first().click();
    await login(view, scenario.origin, scenario.password, scenario.email);
    await view.getByRole("tab", { name: "Files", exact: true }).click();
    await tap("Dashboard");
    await tap("assets");
    if (phone) {
      // Occupy all five Android transport workers. Each rapid Back then
      // cancels an operation before it has an HTTP call to close.
      const held = await scenario.pauseDirectory();
      try {
        await view.evaluate((origin) => {
          const { WorkSystemMobile } = window as Window & {
            WorkSystemMobile?: { postMessage(data: string): void };
          };
          if (!WorkSystemMobile) throw Error("Missing Android transport");
          for (let i = 0; i < 5; i++) {
            WorkSystemMobile.postMessage(
              JSON.stringify({
                id: `test-directory-${i}`,
                op: "command",
                origin,
                name: "member.list",
                body: {},
              }),
            );
          }
        }, scenario.origin);
        await expect(
          Promise.race([
            held.busy,
            new Promise((resolve) =>
              setTimeout(() => resolve("timeout"), 15000).unref(),
            ),
          ]),
        ).resolves.toBe("workers-busy");
        for (let i = 0; i < 4; i++) {
          await tap("Campaign.pdf");
          await view
            .getByRole("status")
            .filter({ hasText: "Opening Campaign.pdf" })
            .first()
            .waitFor();
          await button("Back");
        }
      } finally {
        held.release();
      }
    }
    await tap("Too large.pdf");
    await expect(view.getByRole("alert")).toContainText(
      "Too large.pdf is 50.0 MB. Open it on desktop.",
    );
    await expect(view.getByRole("button", { name: /^Comments/ })).toBeEnabled();
    await button("Back");
    if (phone) {
      // The closed documents did not occupy any of the four handles.
      await tap("Campaign.pdf");
      await expect(view.locator(".m-pdf-paper canvas").first()).toBeVisible();
      await expect.poll(() => scenario.mediaResponses).toEqual([413, 200]);
      await button("Back");
    }
    const opening = host?.delayNext("mediaOpen");
    await tap("Long recording.wav");
    await view
      .getByRole("status")
      .filter({ hasText: "Opening Long recording.wav" })
      .first()
      .waitFor();
    if (opening) {
      await expect.poll(() => opening.received, { timeout: 90000 }).toBe(true);
      expect(host?.activeTransfers()).toBe(1);
    }
    await button("Back");
    if (opening) {
      await expect.poll(() => host?.activeTransfers()).toBe(0);
      opening.release();
    }
    const started = Date.now();
    await tap("Long recording.wav");
    const clip = view.locator("audio");
    await expect(
      view.getByRole("button", {
        name: "Play Long recording.wav",
        exact: true,
      }),
    ).toBeVisible({ timeout: 145000 });
    await expect
      .poll(() => clip.evaluate((el: HTMLAudioElement) => el.duration), {
        timeout: 14000,
      })
      .toBeCloseTo((100 * 1024 ** 2 - 44) / 16000, 2);
    const ready = Date.now() - started;
    await clip.evaluate((el: HTMLAudioElement) => {
      el.currentTime = 12;
    });
    const previous = scenario.mediaResponses.length;
    await button("File menu");
    await tap("Refresh");
    await view.getByRole("dialog").waitFor({ state: "hidden" });
    await expect
      .poll(() => scenario.mediaResponses.slice(previous))
      .toContain(204);
    await expect(
      view.getByText("Already up to date", { exact: true }),
    ).toBeVisible();
    if (host) await expect.poll(() => host.mediaResponses).toContain(204);
    await expect
      .poll(() => clip.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeCloseTo(12);
    await writeFile(
      info.outputPath("throughput.json"),
      JSON.stringify({
        size: 100 * 1024 ** 2,
        readyMs: ready,
        status: scenario.mediaResponses,
      }),
    );
    console.log("Opened 100 MiB in", ready, "ms");
    if (phone) await writeFile(info.outputPath("recording.png"), phone.grab());
    if (host) await expect.poll(() => host.activeTransfers()).toBe(0);
  } finally {
    await phone?.close();
    host?.close();
    await client.dispose();
  }
});
