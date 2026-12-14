// Run before starting a release that predates sealed GitHub secrets:
// pnpm --filter @work-system/server unseal-github-secrets
import { openInstalledDatabase } from "./installed-database.ts";
import { unsealStoredGithubSecrets } from "./modules/projects/github-secrets.ts";

const database = await openInstalledDatabase();
try {
  await unsealStoredGithubSecrets(database.db);
  console.log("GitHub secrets are stored as plain text.");
} finally {
  await database.close();
}
