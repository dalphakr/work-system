import { sql } from "drizzle-orm";
import type { Transaction } from "../index.ts";

// Private sync, ordinary edits and agent completion use different writers.
export async function trackSidePostVersions(tx: Transaction) {
  await tx.execute(sql`create or replace function work_system_internal.ws_remember_side_post_version() returns trigger language plpgsql set search_path=pg_catalog,work_system_internal as $$
    declare content text := old.body;
    begin
      if old.deleted_at is not null or old.body = '' then return new; end if;
      if old.agent_post_kind is null and not exists (
        select 1 from threads a where a.id=any(old.path) and a.agent_post_kind='thread'
      ) then return new; end if;
      if old.agent_post_kind='answer' then
        if not exists(select 1 from ws_agent_run r where r.answer_id=old.id and r.state='completed') then return new; end if;
        content := regexp_replace(content, '^<details><summary>Work summary</summary>\n\n.*?\n\n</details>(\n\n)?','','s');
      end if;
      insert into ws_side_post_version(post_id,hash,revision,edited_at)
        values(old.id,encode(sha256(convert_to(content,'UTF8')),'hex'),old.sync_revision,old.edited_at)
        on conflict do nothing;
      return new;
    end $$`);
  await tx.execute(sql`create or replace trigger ws_side_post_edited before update of body on work_system_internal.threads
    for each row when (old.body is distinct from new.body) execute function work_system_internal.ws_remember_side_post_version()`);
}
