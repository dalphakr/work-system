import type { BrowserContext, Page } from "@playwright/test";
import type { DirectoryPlugin } from "@work-system/protocol/plugins";

// Opening Add plugin now fetches the public directory even for manual installs.
export function mockPluginDirectory(
  target: Page | BrowserContext,
  plugins: DirectoryPlugin[] = [],
) {
  return target.route("**/api/commands/plugin.browse", (route) =>
    route.fulfill({
      json: { schemaVersion: 1, release: "1.0.0", plugins },
    }),
  );
}
