import type { Database } from "@work-system/db";
import {
  githubAccounts,
  githubApps,
  githubRegistrations,
  githubSetups,
} from "@work-system/db/schema/projects";
import { and, type Column, eq, like, notLike, or, type SQL } from "drizzle-orm";
import { decrypt, encrypt } from "../../sealed-value.ts";
import { authSecret } from "../../secret-key.ts";

// Rows written before secrets were sealed hold plain text, so sealed values
// carry a prefix that a PEM key, client secret or OAuth token never starts with.
const prefix = "sealed:v1:";

export async function sealSecret(value: string) {
  if (value.startsWith(prefix)) return value;
  return prefix + encrypt(value, await authSecret(), "github-secrets");
}
export async function sealOptionalSecret(value: string | null) {
  return value === null ? null : sealSecret(value);
}
export async function openSecret(value: string) {
  if (!value.startsWith(prefix)) return value;
  return decrypt(
    value.slice(prefix.length),
    await authSecret(),
    "github-secrets",
  );
}

/** Seals the GitHub secrets that earlier releases stored as plain text. */
export function sealStoredGithubSecrets(db: Database) {
  return rewriteStoredGithubSecrets(
    db,
    (column) => notLike(column, `${prefix}%`),
    sealSecret,
  );
}

/** Turns sealed GitHub secrets back into plain text for an earlier release. */
export function unsealStoredGithubSecrets(db: Database) {
  return rewriteStoredGithubSecrets(
    db,
    (column) => like(column, `${prefix}%`),
    openSecret,
  );
}

async function rewriteStoredGithubSecrets(
  db: Database,
  pending: (column: Column) => SQL,
  rewrite: (value: string) => Promise<string>,
) {
  const optional = async (value: string | null) =>
    value === null ? null : rewrite(value);
  await db.transaction(async (tx) => {
    const apps = await tx
      .select()
      .from(githubApps)
      .where(
        or(pending(githubApps.clientSecret), pending(githubApps.privateKey)),
      )
      .for("update");
    for (const row of apps)
      await tx
        .update(githubApps)
        .set({
          clientSecret: await rewrite(row.clientSecret),
          privateKey: await rewrite(row.privateKey),
        })
        .where(eq(githubApps.workspaceId, row.workspaceId));
    const registrations = await tx
      .select()
      .from(githubRegistrations)
      .where(
        or(
          pending(githubRegistrations.clientSecret),
          pending(githubRegistrations.privateKey),
        ),
      )
      .for("update");
    for (const row of registrations)
      await tx
        .update(githubRegistrations)
        .set({
          clientSecret: await rewrite(row.clientSecret),
          privateKey: await rewrite(row.privateKey),
        })
        .where(eq(githubRegistrations.workspaceId, row.workspaceId));
    const setups = await tx
      .select()
      .from(githubSetups)
      .where(
        or(
          pending(githubSetups.clientSecret),
          pending(githubSetups.privateKey),
        ),
      )
      .for("update");
    for (const row of setups)
      await tx
        .update(githubSetups)
        .set({
          clientSecret: await optional(row.clientSecret),
          privateKey: await optional(row.privateKey),
        })
        .where(eq(githubSetups.state, row.state));
    const accounts = await tx
      .select()
      .from(githubAccounts)
      .where(
        or(pending(githubAccounts.token), pending(githubAccounts.refreshToken)),
      )
      .for("update");
    for (const row of accounts)
      await tx
        .update(githubAccounts)
        .set({
          token: await rewrite(row.token),
          refreshToken: await optional(row.refreshToken),
        })
        .where(
          and(
            eq(githubAccounts.workspaceId, row.workspaceId),
            eq(githubAccounts.memberId, row.memberId),
          ),
        );
  });
}
