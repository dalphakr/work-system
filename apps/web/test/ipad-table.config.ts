import { defineConfig } from "@playwright/test";
import tablet from "../../ipad/playwright.config";

export default defineConfig({
  ...tablet,
  testDir: ".",
  testMatch: "ipad-table*.spec.ts",
});
