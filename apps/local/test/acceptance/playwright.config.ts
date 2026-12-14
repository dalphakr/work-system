import { defineConfig } from "@playwright/test";
import base from "../../../../tests/e2e/playwright.config";
export default defineConfig({ ...base, testDir: ".", workers: 1 });
