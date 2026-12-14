import type { Transaction } from "@work-system/db";
import { githubApps } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { appJwt, GithubError, request } from "./modules/projects/github.ts";
import { CommandError } from "./registry.ts";

const id = z.number().int().positive();
const installation = z.object({
  id,
  app_id: id,
  suspended_at: z.iso.datetime({ offset: true }).nullable(),
});
const identity = z.object({ id });

function unconfirmed() {
  return new CommandError(
    "github_unreachable",
    "Couldn't confirm the configured GitHub App installation.",
    502,
  );
}

// The receiver holds the current registration lock throughout the observation.
// installationId is one of the App's installations (03 GH-04).
export async function installationAvailable(
  tx: Transaction,
  workspaceId: string,
  installationId: string,
) {
  const [app] = await tx
    .select({
      appId: githubApps.appId,
      privateKey: githubApps.privateKey,
    })
    .from(githubApps)
    .where(eq(githubApps.workspaceId, workspaceId));
  if (!app) throw unconfirmed();
  const jwt = await appJwt(app);
  let response: unknown;
  try {
    response = await request(`/app/installations/${installationId}`, jwt);
  } catch (error) {
    if (!(error instanceof GithubError && error.upstreamStatus === 404))
      throw error;
    // A 404 is authoritative for this installation only under the configured App.
    const current = identity.safeParse(await request("/app", jwt));
    if (!current.success || String(current.data.id) !== app.appId)
      throw unconfirmed();
    return false;
  }
  const current = installation.safeParse(response);
  if (
    !current.success ||
    String(current.data.id) !== installationId ||
    String(current.data.app_id) !== app.appId
  )
    throw unconfirmed();
  return current.data.suspended_at === null;
}
