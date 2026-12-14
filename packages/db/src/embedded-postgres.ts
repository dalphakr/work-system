import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// The source distribution runs under tsx. Resolve the installed ESM entry
// physically so its dependencies are loaded from its own pnpm package.
export async function loadEmbeddedPostgres(): Promise<
  typeof import("embedded-postgres")
> {
  if (process.platform === "linux" && process.execArgv.includes("tsx")) {
    const entry = createRequire(import.meta.url).resolve("embedded-postgres");
    return import(pathToFileURL(realpathSync(entry)).href);
  }
  return import("embedded-postgres");
}
