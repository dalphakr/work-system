import type { Database, Transaction } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { and, eq } from "drizzle-orm";
import {
  type Actor,
  type CommandContext,
  CommandError,
} from "../../registry.ts";
import {
  installation,
  listProjectPluginSources,
  releaseInfo,
  savePreparationResult,
  stageProjectRelease,
} from "../plugins/releases.js";
import {
  projectPluginVersion,
  readProjectPluginSource,
} from "./plugin-source.ts";

export async function checkProjectPluginUpdates(
  db: Database,
  actor: Actor,
  projectId: string,
  context: (tx: Transaction, actor: Actor) => CommandContext,
  stopped: () => boolean,
) {
  const poll = await db.transaction(async (tx) => {
    const [member] = await tx
      .select({ role: members.role })
      .from(members)
      .where(
        and(
          eq(members.workspaceId, actor.workspaceId),
          eq(members.id, actor.memberId),
          eq(members.active, true),
        ),
      );
    if (!member) return;
    const currentActor = { ...actor, role: member.role };
    return {
      actor: currentActor,
      sources: await listProjectPluginSources(
        context(tx, currentActor),
        projectId,
      ),
    };
  });
  if (!poll?.sources.length || stopped()) return;
  const head = await db.transaction((tx) =>
    projectPluginVersion(context(tx, poll.actor), { projectId, path: "" }),
  );
  for (const source of poll.sources) {
    if (stopped()) return;
    if (!source.hasPrepareError && source.commitSha === head.commitSha)
      continue;
    try {
      await db.transaction(async (tx) => {
        const ctx = context(tx, poll.actor);
        const p = await installation(ctx, source.pluginId, { lock: true });
        if (p.projectId !== projectId || p.path !== source.path) return;
        // Observe the default ref after taking the installation lock. Overlapping
        // checks must not replace a newer outcome with a late read of an older ref.
        const version = await projectPluginVersion(ctx, {
          projectId,
          path: p.path,
        });
        const latest = await releaseInfo(ctx, p, p.latestReleaseId);
        let failure: typeof p.prepareError = null;
        let announced = false;
        if (p.prepareError || version.treeSha !== latest.treeSha) {
          const input = {
            projectId,
            path: p.path,
            commitSha: version.commitSha,
          };
          const bundle = await readProjectPluginSource(ctx, input);
          try {
            const staged = await tx.transaction((inner) =>
              stageProjectRelease(context(inner, poll.actor), p.id, bundle),
            );
            announced = staged.changed;
          } catch (error) {
            if (
              !(error instanceof CommandError) ||
              error.code !== "invalid_plugin"
            )
              throw error;
            // Validation may wrap a runtime's output. Persist only a public reason.
            const reason =
              error.message ===
              "An existing file type cannot gain new required paths."
                ? error.message
                : "The project package failed plugin validation.";
            failure = { ...version, code: "invalid_plugin", message: reason };
          }
        }
        await savePreparationResult(ctx, p, failure, announced);
      });
    } catch {
      /* Retry unreadable sources next cycle without losing their last confirmed result. */
    }
  }
}
