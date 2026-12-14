import { defineConfig } from "@playwright/test";
import defaults from "../../../tests/e2e/playwright.config";
export default defineConfig({
  ...defaults,
  testDir: ".",
  use: { ...defaults.use, viewport: { width: 1728, height: 1084 } },
});
