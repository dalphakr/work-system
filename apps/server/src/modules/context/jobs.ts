import type { Database } from "@work-system/db";
import { events, members } from "@work-system/db/schema/account";
import {
  channelContexts,
  contextSegments,
} from "@work-system/db/schema/context";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { context } from "../../context.js";
import { visibleChannel } from "../conversations/access.js";
import {
  markChannelRefreshing,
  planChannel,
  saveChannel,
  summarizeChannel,
} from "./summaries.js";

export async function refreshPending(
  db: Database,
  now: Date,
  stopping = () => false,
) {
  const cutoff = new Date(now);
  cutoff.setHours(4, 0, 0, 0);
  if (cutoff > now) cutoff.setDate(cutoff.getDate() - 1);
  // Expiry must also reclaim abandoned branches. Keep each scan bounded
  // and leave any range being replaced by another transaction alone.
  await db.execute(sql`delete from ${contextSegments} where key in (
    select key from ${contextSegments} where created_at < now() - interval '30 days'
    order by created_at limit 256 for update skip locked)`);
  const active = await db
    .select({
      id: channels.id,
      creatorId: channels.creatorId,
      workspaceId: channels.workspaceId,
    })
    .from(channels)
    .where(
      and(
        eq(channels.archived, false),
        sql`${channels.type} in ('workspace','project','file') and ${channels.rdbId} is null`,
        sql`exists (
          select 1 from ${events} e
          join ${channels} child on child.id = case when e.audience->>'type'='thread' then e.payload->>'channelId' else e.audience->>'id' end
          where e.workspace_id::text = ${channels.workspaceId} and e.audience->>'type' in ('channel','thread')
            and e.type in ('thread.created','thread.published','thread.updated','thread.deleted','context.channelUpdated')
            and e.sequence > coalesce((select covered_sequence from ${channelContexts} where channel_id=${channels.id}),0)
            and (
              (child.id=${channels.id} and e.type<>'context.channelUpdated') or
              (${channels.type}='project' and child.project_id=${channels.projectId} and child.type in ('file','project') and (
                (child.type='file' and child.folder_path=${channels.folderPath}) or
                (child.folder_path<>${channels.folderPath} and (${channels.folderPath}='' or starts_with(child.folder_path,${channels.folderPath} || '/')))
              ))
            )
        )`,
      ),
    )
    .orderBy(desc(sql`length(${channels.folderPath})`), asc(channels.id));
  for (const { id, workspaceId, creatorId } of active) {
    if (stopping()) return;
    try {
      const deadline = Date.now() + 20000;
      // Plan and save in short transactions so the model call does not hold the channel's transaction open.
      const planned = await db.transaction(async (tx) => {
        const participants = await tx
          .select({
            memberId: members.id,
            workspaceId: members.workspaceId,
            role: members.role,
          })
          .from(members)
          .leftJoin(
            channelMembers,
            and(
              eq(members.id, channelMembers.userId),
              eq(channelMembers.channelId, id),
            ),
          )
          .where(
            and(eq(members.workspaceId, workspaceId), eq(members.active, true)),
          )
          .orderBy(
            desc(sql`${members.id}=${creatorId}`),
            desc(sql`${channelMembers.userId} is not null`),
            asc(members.id),
          );
        for (const actor of participants) {
          const channel = await visibleChannel(tx, actor, id);
          if (!channel) continue;
          const actorContext = context(tx, actor);
          const next = await planChannel(actorContext, channel, {
            dailyCutoff: cutoff,
          });
          if (!("plan" in next)) return null;
          await markChannelRefreshing(actorContext, id);
          return { actor, plan: next.plan };
        }
        return null;
      });
      if (!planned) continue;
      const summary = await summarizeChannel(
        db,
        planned.actor,
        id,
        planned.plan,
        deadline,
      );
      await db.transaction(async (tx) => {
        const channel = await visibleChannel(tx, planned.actor, id);
        if (channel)
          await saveChannel(
            context(tx, planned.actor),
            channel,
            planned.plan,
            summary,
          );
      });
    } catch (error) {
      console.error(
        "Channel context refresh failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
  }
}
export function startContextJobs(db: Database) {
  let stopped = false,
    running: Promise<void> | undefined;
  function tick() {
    if (stopped || running) return;
    running = refreshPending(db, new Date(), () => stopped)
      .catch(() => console.error("Context refresh scan failed"))
      .finally(() => {
        running = undefined;
      });
  }
  const timer = setInterval(tick, 60000);
  timer.unref();
  tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
