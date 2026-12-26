import { expect } from "@playwright/test";
import { androidDriver, catalog } from "./catalog";
import { browserHost } from "./host";
import { readerSample, test } from "./samples";

test.skip(
  !process.env.MOBILE_CAPTURE,
  "Set MOBILE_CAPTURE=1 to collect the matching mobile screen evidence.",
);
test("mobile screen inventory", async ({
  page,
  scenario,
  playwright,
}, info) => {
  test.setTimeout(420000);
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  if (serial) {
    const phone = await androidDriver(serial, scenario.origin);
    try {
      await catalog(phone.page, info, scenario, phone);
    } finally {
      await phone.close();
    }
  } else {
    const client = await playwright.request.newContext();
    const host = await browserHost(page, client, scenario.origin);
    if (process.env.MOBILE_DARK)
      await page.emulateMedia({ colorScheme: "dark" });
    if (process.env.MOBILE_WIDTH)
      await page.setViewportSize({
        width: Number(process.env.MOBILE_WIDTH),
        height: Number(process.env.MOBILE_HEIGHT ?? 844),
      });
    try {
      await catalog(page, info, scenario);
      if (
        !process.env.MOBILE_CAPTURE_DIST &&
        ["files", "all"].includes(process.env.MOBILE_CASE ?? "all")
      ) {
        expect(host.exports).toHaveLength(1);
        expect(host.exports[0]?.equals(await readerSample("안내서.pdf"))).toBe(
          true,
        );
        expect(host.activeTransfers()).toBe(0);
        expect(host.mediaResponses).toContain(204);
      }
      if (host.errors.length)
        console.log("Client errors:", host.errors.slice(-5));
    } finally {
      host.close();
      await client.dispose();
    }
  }
});
