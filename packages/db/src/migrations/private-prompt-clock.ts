import { sql } from "drizzle-orm";
import type { Transaction } from "../index.ts";

// Immediate .510 runs stored no prompt ID. Two devices can allocate the
// same UUIDv7 millisecond and counter, so even a unique prefix is no proof.
// For queued root replies, bind wrote the original device clock on the
// answer; claim later changes run.started_at but not answer.created_at.
export async function repairPrivatePromptClock(tx: Transaction) {
  return tx.execute(sql`
    with locked as (
      select p.id, a.created_at as original_at
      from work_system_internal.ws_queued_prompt q
      join work_system_internal.ws_agent_run r on r.id=q.run_id and r.thread_id=q.thread_id and r.parent_thread_id is null
      join work_system_internal.threads root on root.id=r.thread_id and root.agent_post_kind='thread' and root.author_id=r.owner_id
      join work_system_internal.channels c on c.id=root.channel_id and c.workspace_id=r.workspace_id::text
      join work_system_internal.threads a on a.id=r.answer_id and a.agent_post_kind='answer' and a.author_id=r.owner_id
        and a.channel_id=root.channel_id and a.root_id=root.root_id and a.parent_thread_id=root.id
        and a.path=array_append(root.path,root.id)
      join work_system_internal.threads p on p.id=q.prompt_id and p.agent_post_kind='prompt' and p.author_agent is null
        and p.parent_thread_id=root.id and p.author_id=r.owner_id
        and p.channel_id=a.channel_id and p.root_id=a.root_id and p.path=a.path
      where p.sync_revision>0 and p.created_at>a.created_at
        and p.is_private and p.published_at is null and p.deleted_at is null
        and not exists (select 1 from work_system_internal.ws_event ev where ev.workspace_id=r.workspace_id
          and ev.type='thread.published' and ev.payload->>'threadId'=p.id)
      order by p.id for update of p
    )
    update work_system_internal.threads p set created_at=l.original_at from locked l where p.id=l.id
  `);
}
