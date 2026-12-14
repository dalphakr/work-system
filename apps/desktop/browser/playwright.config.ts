import { defineConfig } from "@playwright/test";
import defaults from "../../../tests/e2e/playwright.config";

export default defineConfig({ ...defaults, testDir: "." });
