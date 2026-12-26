import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  timeout: 140000,
  expect: { timeout: 9000 },
  workers: 1,
  outputDir: process.env.MOBILE_TEST_OUTPUT ?? "test-results",
  retries: 0,
  reporter: "line",
  use: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        channel: process.env.MOBILE_CHROME_CHANNEL,
      },
    },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
