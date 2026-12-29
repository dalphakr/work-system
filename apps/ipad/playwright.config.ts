import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  timeout: 120000,
  workers: 1,
  outputDir: process.env.PAD_TEST_OUTPUT ?? "test-results",
  retries: 0,
  reporter: "line",
  use: {
    viewport: { width: 1194, height: 790 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  },
  projects: [
    { name: "webkit", use: { browserName: "webkit" } },
    { name: "chromium", use: { browserName: "chromium" } },
  ],
});
