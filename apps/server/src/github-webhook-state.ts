import type { Database, Transaction } from "@work-system/db";
import {
  githubWebhookKeys,
  githubWebhookState,
} from "@work-system/db/schema/github-webhooks";
import {
  githubApps,
  githubRegistrations,
} from "@work-system/db/schema/projects";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { publicAddressGeneration } from "./integrated-network.ts";
import { configuredHttpsOrigin } from "./public-origin.ts";

export function githubAddressSnapshot() {
  const origin = configuredHttpsOrigin();
  const generation = publicAddressGeneration();
  const callbackUrl = origin ? new URL("/github/callback", origin).href : null;
  return {
    generation,
    callbackUrl,
    callbackKey: callbackUrl ? callbackUrl + "#" + (generation ?? "") : null,
    webhookUrl: origin ? new URL("/github/webhook", origin).href : null,
  };
}

export const githubWebhookUrl = () => githubAddressSnapshot().webhookUrl;
export const callbackAddressKey = () => githubAddressSnapshot().callbackKey;

export async function resetMovedWebhookUrls(db: Database) {
  const { callbackKey: current, webhookUrl: url } = githubAddressSnapshot();
  // Standalone origins may change between launches. Old confirmations must not
  // become current if the operator later restores an earlier URL.
  for (const table of [githubApps, githubRegistrations]) {
    await db
      .update(table)
      .set({ verifiedCallbackKey: null })
      .where(
        current
          ? ne(table.verifiedCallbackKey, current)
          : sql`${table.verifiedCallbackKey} is not null`,
      );
  }
  await db
    .delete(githubWebhookState)
    .where(url ? ne(githubWebhookState.hookUrl, url) : undefined);
}

export async function recordWebhookState(
  tx: Transaction,
  workspaceId: string,
  installationId: string,
  hookUrl: string,
  verified: boolean,
  addressGeneration: string | null,
) {
  if (
    publicAddressGeneration() !== addressGeneration ||
    githubWebhookUrl() !== hookUrl
  )
    return;
  const value = { installationId, hookUrl, verified, addressGeneration };
  await tx
    .insert(githubWebhookState)
    .values({ workspaceId, ...value })
    .onConflictDoUpdate({ target: githubWebhookState.workspaceId, set: value });
}

export async function listVerifiedWebhookWorkspaces(
  db: Pick<Database, "select">,
  { webhookUrl: url, generation } = githubAddressSnapshot(),
): Promise<Set<string>> {
  if (!url) return new Set();
  const rows = await db
    .select({ id: githubApps.workspaceId })
    .from(githubApps)
    .innerJoin(
      githubWebhookKeys,
      and(
        eq(githubWebhookKeys.workspaceId, githubApps.workspaceId),
        eq(githubWebhookKeys.appId, githubApps.appId),
      ),
    )
    .innerJoin(
      githubWebhookState,
      and(
        eq(githubWebhookState.workspaceId, githubApps.workspaceId),
        eq(githubWebhookState.installationId, githubApps.installationId),
      ),
    )
    .where(
      and(
        eq(githubWebhookState.hookUrl, url),
        generation === null
          ? isNull(githubWebhookState.addressGeneration)
          : eq(githubWebhookState.addressGeneration, generation),
        eq(githubWebhookState.verified, true),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
