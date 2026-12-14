import type { Database } from "@work-system/db";
import { models } from "@work-system/db/schema/account";
import { and, eq, isNull, sql } from "drizzle-orm";
import { context } from "../../../context.ts";
import { applySubscriptionLogin } from "../model.ts";
import { modelEvent, ProviderFailure } from "../model-health.ts";
import { account, serverModels } from "./index.ts";
import { dedicatedCodexHome, sharedCodexHome, withConnection } from "./rpc.ts";

// P-120 preserves the single legacy registration's actual execution directory.
// The database records the choice once. Only app-server reads credentials.
export async function bindLegacySubscriptions(db: Database) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('ws-subscription-homes-v1',0))`,
    );
    const old = await tx
      .select()
      .from(models)
      .where(
        and(
          eq(models.serverCodex, true),
          eq(models.scope, "workspace"),
          isNull(models.codexHome),
        ),
      )
      .for("update");
    if (!old.length) return;
    const [holder] = await tx
      .select({ id: models.id })
      .from(models)
      .where(eq(models.codexHome, sharedCodexHome));
    const adopt = old.length === 1 && !holder;
    for (const row of old) {
      const home = adopt ? sharedCodexHome : dedicatedCodexHome(row.id);
      const ctx = context(tx, {
        workspaceId: row.workspaceId,
        memberId: row.creatorId,
        role: "member",
      });
      await tx
        .update(models)
        .set({ codexHome: home, subscriptionBound: adopt })
        .where(eq(models.id, row.id));
      if (adopt) {
        let reason: "unreachable" | "usage_limit" | "signed_out" =
          "unreachable";
        let resumesAt: Date | null = null;
        let profile = null;
        let choices: string[] | undefined;
        try {
          profile = await withConnection(sharedCodexHome, account);
          if (profile)
            choices = (await serverModels(sharedCodexHome)).map((m) => m.id);
          else reason = "signed_out";
        } catch (e) {
          if (e instanceof ProviderFailure && e.reason === "usage_limit") {
            reason = "usage_limit";
            resumesAt = e.resumesAt;
          }
        }
        if (profile && choices) {
          await applySubscriptionLogin(
            ctx,
            row.id,
            profile.email ?? null,
            profile.planType ?? null,
            choices,
          );
          continue;
        }
        await tx
          .update(models)
          .set({
            subscriptionEmail: profile?.email ?? null,
            subscriptionPlan: profile?.planType ?? null,
            attentionReason: reason,
            resumesAt,
            healthObservedAt: sql`clock_timestamp()`,
          })
          .where(eq(models.id, row.id));
      } else {
        await tx
          .update(models)
          .set({
            subscriptionEmail: null,
            subscriptionPlan: null,
            attentionReason: "signed_out",
            resumesAt: null,
            healthObservedAt: sql`clock_timestamp()`,
          })
          .where(eq(models.id, row.id));
      }
      await modelEvent(ctx, row);
    }
  });
}
