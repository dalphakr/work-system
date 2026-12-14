import { readFile } from "node:fs/promises";
import postgres from "postgres";

export async function provisionReferenceCleanup(
  admin: postgres.Sql,
  password: string,
) {
  if (!/^[a-f0-9]{64}$/.test(password))
    throw new Error("Invalid anchor cleanup installation secret.");
  const ddl = await readFile(
    new URL("../sql/reference-cleanup-role.sql", import.meta.url),
    "utf8",
  );
  await admin.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(916538183)`;
    const [role] =
      await tx`select 1 from pg_catalog.pg_roles where rolname='ws_anchor_cleanup'`;
    if (!role) await tx.unsafe(ddl).simple();
    // Reapply the secret every start so a restored cluster accepts the current file.
    await tx.unsafe(`alter role ws_anchor_cleanup password '${password}'`);
  });
}

export function openReferenceCleanup(url: string, password: string) {
  const client = postgres(url, {
    username: "ws_anchor_cleanup",
    password,
    max: 1,
    connect_timeout: 5,
    onnotice: () => {},
    connection: {
      application_name: "work-system-anchor-cleanup",
      search_path: "pg_catalog,pg_temp",
      // Bound waits on busy relations without imposing a time limit on a progressing cascade.
      lock_timeout: 10000,
    },
  });
  return {
    async next() {
      return client.begin(async (tx) => {
        const [role] = await tx`
          select 1 from pg_catalog.pg_roles r where rolname = current_user
            and current_user = 'ws_anchor_cleanup' and session_user = current_user
            and not (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
            and not exists (select from pg_catalog.pg_auth_members where member = r.oid)
            and not has_database_privilege(r.oid,current_database(),'CREATE')
            and not has_schema_privilege(r.oid,'work_system_internal','CREATE')
            and not has_schema_privilege(r.oid,'work_system_ref','CREATE')
            and not exists (select from pg_catalog.pg_class c
              where c.relnamespace='work_system_internal'::regnamespace
                and c.relkind in ('r','p','v','m','f')
                and c.relname <> 'reference_anchor_removals'
                and (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                  or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        `;
        if (!role) throw new Error("Unexpected anchor cleanup privileges.");
        const [row] =
          await tx`select work_system_internal.cleanup_next_reference_anchor() as result`;
        const result: unknown = row?.result;
        if (result !== "empty" && result !== "done" && result !== "retry")
          throw new Error("Unknown anchor cleanup result.");
        return result;
      });
    },
    close: () => client.end({ timeout: 5 }),
  };
}
