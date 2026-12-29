import { expect } from "@playwright/test";
import { silentAudio, test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Build the Swift iPad test host first.");

test("a posted audio attachment streams and seeks through its authorized view and stops when it closes", async ({
  page,
  scenario,
}, info) => {
  const host = await tablet(page);
  const seen: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (
      url.pathname.startsWith("/api/local-media/") ||
      url.pathname.endsWith("plugin.mediaUrl")
    )
      seen.push(
        [
          response.request().method(),
          url.pathname.split("/")[2],
          response.status(),
        ].join(" "),
      );
  });
  const webProblems: string[] = [];
  page.on("pageerror", (error) => webProblems.push(error.name));
  try {
    await connect(page, scenario);
    await page
      .locator('button[data-tab-end][aria-label="New tab"]')
      .first()
      .tap();
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("Sent", { exact: true })
      .first()
      .tap();
    await expect(
      page.getByText("Assets for the June campaign").first(),
    ).toBeVisible();
    const audio = page
      .locator(
        'audio[data-slot="plugin-media-player"][aria-label="Outline.wav"]',
      )
      .first();
    await expect(audio).toBeVisible({ timeout: 15000 });
    await expect
      .poll(
        () => audio.evaluate((node) => (node as HTMLAudioElement).duration),
        { timeout: 10000 },
      )
      .toBe(2);
    const uri = await audio.getAttribute("src");
    if (!uri || !/^\/api\/local-media\/[0-9a-f]{64}$/.test(uri))
      throw Error("Expected a scoped device URL.");
    const response = await page.request.get(host.origin + uri, {
      headers: { Range: "bytes=128-190" },
    });
    expect(response.status()).toBe(206);
    expect(response.headers()["content-range"]).toBe("bytes 128-190/32044");
    expect(await response.body()).toEqual(silentAudio().subarray(128, 191));
    await audio.evaluate((node) => {
      (node as HTMLAudioElement).currentTime = 1.25;
    });
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeCloseTo(1.25, 1);
    await page.screenshot({
      path: info.outputPath("sent-attachment.png"),
      animations: "disabled",
    });
    await page.getByText("discussion", { exact: true }).first().tap();
    await expect(
      page.getByText("Can you review the timeline before Friday?").first(),
    ).toBeVisible();
    await expect
      .poll(async () =>
        (
          await page.request.get(host.origin + uri, {
            headers: { Range: "bytes=0-1" },
          })
        ).status(),
      )
      .toBeGreaterThanOrEqual(400);
    expect(webProblems).toEqual([]);
  } finally {
    console.log("Media responses", seen.slice(0, 20));
    await host.close();
  }
});
