import { boolean, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { internalSchema } from "./namespace.ts";
import { githubApps } from "./projects.ts";

export const githubWebhookKeys = internalSchema.table(
  "project_github_webhook_keys",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .references(() => githubApps.workspaceId, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    ciphertext: text("ciphertext").notNull(),
  },
);

export const githubWebhookDeliveries = internalSchema.table(
  "project_github_webhook_deliveries",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => githubApps.workspaceId, { onDelete: "cascade" }),
    installationId: text("installation_id").notNull(),
    deliveryId: uuid("delivery_id").notNull(),
  },
  (row) => [
    primaryKey({
      columns: [row.workspaceId, row.installationId, row.deliveryId],
    }),
  ],
);

export const githubWebhookState = internalSchema.table(
  "project_github_webhook_state",
  {
    workspaceId: text("workspace_id")
      .primaryKey()
      .references(() => githubWebhookKeys.workspaceId, { onDelete: "cascade" }),
    installationId: text("installation_id").notNull(),
    addressGeneration: text("address_generation"),
    hookUrl: text("hook_url").notNull(),
    verified: boolean("verified").notNull(),
  },
);
