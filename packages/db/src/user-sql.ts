import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PostgresJsSession } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { externalReadGeneration } from "./external-read.ts";
import type { Transaction } from "./index.ts";
import { lockOrdinaryDdl, OrdinaryDdlGuardError } from "./ordinary-ddl-read.ts";
import { readGenerations, readSignals } from "./read-signal.ts";

export async function provisionEmbeddedUserSql(
  admin: postgres.Sql,
  password: string,
) {
  await admin.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(916538183)`;
    const [existing] = await tx`
      select (select count(*) from pg_catalog.pg_roles where rolname in
        ('ws_sql_reader','ws_sql_writer','ws_sql_sandbox'))::int as present,
        exists (select from pg_event_trigger where evtname='ws_require_release')
          and coalesce(current_setting('work_system.release', true),'')='' as guarded
    `;
    // Never modify a guarded DB from a checkout. A partial role set is not
    // ours to complete; the sandbox check reports it as unavailable.
    if (existing?.guarded || existing?.present === 1 || existing?.present === 2)
      return;
    if (!/^[a-f0-9]{64}$/.test(password))
      throw new Error("Invalid sandbox installation secret.");
    if (!existing?.present) {
      const ddl = await readFile(
        new URL("../sql/user-sql-roles.sql", import.meta.url),
        "utf8",
      );
      await tx.unsafe(ddl).simple();
    }
    // Reapply the login secret every start. A cluster restored from a snapshot
    // keeps its roles while the installation secret file may be new.
    await tx.unsafe(`alter role ws_sql_sandbox password '${password}'`);
  });
}

// Inspect on the sandbox connection. An external DBA may have provisioned the
// named roles differently. Reject unexpected memberships, including NOINHERIT
// memberships, since the login could otherwise assume the parent role.
async function usable(conn: postgres.ISql, signal?: AbortSignal) {
  const [state] = await conn`
    select session_user='ws_sql_sandbox' and current_user=session_user
      and (select count(*)=3 and bool_and(
        rolcanlogin=(rolname='ws_sql_sandbox') and not rolsuper and not rolcreaterole
        and not rolcreatedb and not rolreplication and not rolbypassrls
        and oid <> (select datdba from pg_catalog.pg_database where datname=current_database())
        and not has_schema_privilege(oid,'work_system_internal','USAGE,CREATE')
        and (has_database_privilege(oid,current_database(),'CREATE') = (rolname = 'ws_sql_writer'))
      ) from pg_catalog.pg_roles where rolname in ('ws_sql_sandbox','ws_sql_writer','ws_sql_reader'))
      and not exists (
        select from pg_catalog.pg_auth_members m join pg_catalog.pg_roles r on r.oid=m.member
        join pg_catalog.pg_roles parent on parent.oid=m.roleid
        where r.rolname in ('ws_sql_sandbox','ws_sql_writer','ws_sql_reader')
          and (r.rolname <> 'ws_sql_sandbox' or parent.rolname not in ('ws_sql_reader','ws_sql_writer')
            or m.inherit_option or not m.set_option or m.admin_option))
      and pg_has_role(session_user,'ws_sql_reader','SET')
      and pg_has_role(session_user,'ws_sql_writer','SET')
      and has_schema_privilege('ws_sql_reader','public','USAGE')
      and has_schema_privilege('ws_sql_writer','public','USAGE')
      and has_schema_privilege('ws_sql_writer','public','CREATE')
      and not has_schema_privilege('ws_sql_reader','public','CREATE')
      and (
        select count(*)=7 from pg_catalog.pg_class v join pg_catalog.pg_namespace n on n.oid=v.relnamespace
        where n.nspname='work_system' and v.relname in ('members','projects','project_members','channels','threads','issues','pull_requests') and v.relkind='v'
          and v.reloptions @> array['security_barrier=true']
          and not exists (select from pg_catalog.pg_roles r where
            r.rolname in ('ws_sql_reader','ws_sql_writer') and (
              not has_schema_privilege(r.oid,n.oid,'USAGE') or has_schema_privilege(r.oid,n.oid,'CREATE')
              or not has_table_privilege(r.oid,v.oid,'SELECT')
              or has_table_privilege(r.oid,v.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
              or has_any_column_privilege(r.oid,v.oid,'INSERT,UPDATE,REFERENCES')
            ))
      )
      and not exists (select from pg_catalog.pg_namespace n where n.nspname='work_system_ref'
        and (has_schema_privilege('ws_sql_reader',n.oid,'USAGE,CREATE')
          or has_schema_privilege('ws_sql_sandbox',n.oid,'USAGE,CREATE')
          or has_schema_privilege('ws_sql_writer',n.oid,'CREATE')))
      and (
        select count(*)=5 from pg_catalog.pg_class a join pg_catalog.pg_namespace n on n.oid=a.relnamespace
        where n.nspname='work_system_ref'
          and a.relname in ('members','projects','channels','threads','issues') and a.relkind='r'
          and has_schema_privilege('ws_sql_writer',n.oid,'USAGE')
          and has_column_privilege('ws_sql_writer',a.oid,'id','REFERENCES')
          and not has_table_privilege('ws_sql_writer',a.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
          and not has_any_column_privilege('ws_sql_writer',a.oid,'SELECT,INSERT,UPDATE')
          and not exists (select from pg_catalog.pg_roles r where
            r.rolname in ('ws_sql_reader','ws_sql_sandbox') and (
              has_table_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
              or has_any_column_privilege(r.oid,a.oid,'SELECT,INSERT,UPDATE,REFERENCES')
            ))
      ) as ready
  `.signal(signal);
  return state?.ready === true;
}

async function resetConnection(conn: postgres.ReservedSql, pool: postgres.Sql) {
  try {
    await conn`rollback`;
    await conn`discard all`;
  } catch (error) {
    // close() marks leased connections for retirement before they are released.
    // It lets other active requests finish, and the pool can connect again.
    const retired = pool.close();
    conn.release();
    await retired;
    throw error;
  }
  conn.release();
}

const unavailable = () =>
  Object.assign(new Error("Default RDB SQL roles are unavailable."), {
    code: "sql_setup_required",
  });

function authSetupFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code =
    "code" in error && typeof error.code === "string"
      ? error.code
      : error.cause instanceof Error &&
          "code" in error.cause &&
          typeof error.cause.code === "string"
        ? error.cause.code
        : undefined;
  return code === "28P01" || code === "28000";
}

// A cancelled waiter must never run work when its queued reservation arrives.
async function reserveRead(pool: postgres.Sql, signal?: AbortSignal) {
  if (!signal) {
    try {
      return await pool.reserve();
    } catch (error) {
      if (authSetupFailure(error)) throw unavailable();
      throw error;
    }
  }
  signal.throwIfAborted();
  return new Promise<postgres.ReservedSql>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pool.reserve().then(
      (conn) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) conn.release();
        else resolve(conn);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(authSetupFailure(error) ? unavailable() : error);
      },
    );
  });
}

type ReadExecution = { signal: AbortSignal };
const viewerSettings = {
  "members-v1": "work_system.viewer",
  "projects-v1": "work_system.project_viewer",
  "channels-v1": "work_system.channel_viewer",
  "threads-v1": "work_system.thread_viewer",
  "issue-pulls-v1": "work_system.issue_pull_viewer",
};
type ViewerPurpose = keyof typeof viewerSettings;

// Supplied by the host after verifying an installed, session-bound view.
interface PluginSqlFrame {
  instanceId: string;
  pluginId: string;
  releaseId: string;
  entrypoint: string;
  channelId?: string;
  threadId?: string;
  projectId?: string;
  filePath?: string;
  attachmentId?: string;
  ref?: string;
}
export interface PluginSqlView {
  frames: readonly PluginSqlFrame[];
}
type AuthenticatedMember = {
  actor: { workspaceId: string; memberId: string };
  sessionId: string;
  db: Transaction;
};

// Internal to the DB package. Use only in a leased read-only sandbox transaction.
export async function bindMemberViewer(
  conn: postgres.ISql,
  viewer: AuthenticatedMember,
  signal?: AbortSignal,
) {
  await bindViewer(conn, viewer, ["members-v1"], signal);
}

// Internal to the fixed, catalog-verified table.rows path. All settings are
// transaction local and are signed for the authenticated request's session.
export function bindFixedRowViewer(
  viewer: AuthenticatedMember,
  source: "member" | PluginSqlView = "member",
) {
  const session = viewer.db._.session;
  if (!(session instanceof PostgresJsSession)) throw unavailable();
  return bindViewer(session.client, viewer, source);
}

async function bindViewer(
  conn: postgres.ISql,
  viewer: AuthenticatedMember,
  purposes: readonly ViewerPurpose[] | "member" | PluginSqlView,
  signal?: AbortSignal,
) {
  // Use the authenticated command's existing product transaction. No
  // product credential or signing key travels on the sandbox connection.
  const session = viewer.db._.session;
  if (!(session instanceof PostgresJsSession)) throw unavailable();
  const product: postgres.ISql = session.client;
  const [key] = await product<{ hex: string }[]>`select key_hex as hex
    from work_system_internal.sql_viewer_key where singleton`.signal(signal);
  if (!key) throw unavailable();
  const [transaction] =
    await conn`select pg_catalog.pg_current_xact_id()::text as xid,
      extract(epoch from pg_catalog.pg_postmaster_start_time())::text as boot`.signal(
      signal,
    );
  if (!transaction) throw unavailable();
  const suffix = [
    transaction.boot,
    transaction.xid,
    viewer.actor.workspaceId,
    Buffer.from(viewer.actor.memberId).toString("hex"),
    Buffer.from(viewer.sessionId).toString("hex"),
  ].join("/");
  if (typeof purposes === "object" && "frames" in purposes) {
    const claim = JSON.stringify(purposes.frames);
    const signature = createHmac("sha256", Buffer.from(key.hex, "hex"))
      .update(`plugin-sql-v1/${suffix}/${claim}`)
      .digest("hex");
    await conn`select pg_catalog.set_config('work_system.viewer_session',${viewer.sessionId},true),
      pg_catalog.set_config('work_system.plugin_claim',${claim},true),
      pg_catalog.set_config('work_system.plugin_proof',${signature},true)`.signal(
      signal,
    );
    return;
  }
  for (const [purpose, setting] of Object.entries(viewerSettings)) {
    if (purposes !== "member" && !purposes.some((p) => p === purpose)) continue;
    const signature = createHmac("sha256", Buffer.from(key.hex, "hex"))
      .update(`${purpose}/${suffix}`)
      .digest("hex");
    await conn`select pg_catalog.set_config('work_system.viewer_session',${viewer.sessionId},true),
      pg_catalog.set_config(${setting},${signature},true)`.signal(signal);
  }
}

export function userSqlPool(
  url: string,
  password: string | undefined,
  externalReads = false,
) {
  // Never fall back to the server's identity (including its URL password).
  const pool = password
    ? postgres(url, {
        username: "ws_sql_sandbox",
        password,
        max: 2,
        prepare: false,
        connect_timeout: 5,
        backoff: 0,
        onnotice: () => {},
        connection: {
          search_path: "pg_catalog,pg_temp",
          application_name: "work-system-user-sql",
        },
      })
    : null;

  async function available() {
    if (!pool) return false;
    try {
      return await usable(pool);
    } catch {
      return false;
    }
  }
  async function read<T>(
    work: (conn: postgres.ISql) => Promise<T>,
    viewer?: AuthenticatedMember,
    execution?: ReadExecution,
    purposes: readonly ViewerPurpose[] | "member" | PluginSqlView = [
      "members-v1",
    ],
  ) {
    if (!pool) throw unavailable();
    const signal = execution?.signal;
    const conn = await reserveRead(pool, signal);
    try {
      if (!externalReads && !(await usable(conn, signal))) throw unavailable();
      await conn`begin read only`.signal(signal);
      if (externalReads) {
        const sandbox = await externalReadGeneration(conn, signal);
        if (viewer) {
          const session = viewer.db._.session;
          if (!(session instanceof PostgresJsSession)) throw unavailable();
          const product = await externalReadGeneration(session.client, signal);
          if (product !== sandbox)
            throw new OrdinaryDdlGuardError("unavailable");
        }
        readGenerations.set(conn, sandbox);
        if (signal) readSignals.set(conn, signal);
        if (!(await usable(conn, signal))) throw unavailable();
        await lockOrdinaryDdl(conn);
      }
      await conn`set local role ws_sql_reader`.signal(signal);
      await conn`set local statement_timeout = '30s'`.signal(signal);
      if (viewer) await bindViewer(conn, viewer, purposes, signal);
      await conn`set local search_path = public, work_system`.signal(signal);
      signal?.throwIfAborted();
      if (signal) readSignals.set(conn, signal);
      const value = await work(conn);
      signal?.throwIfAborted();
      return value;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      readSignals.delete(conn);
      readGenerations.delete(conn);
      await resetConnection(conn, pool);
    }
  }
  return {
    available,
    externalReads,
    async run<T>(mode: "read", work: (conn: postgres.ISql) => Promise<T>) {
      if (mode !== "read")
        throw new Error("Write previews require an isolated database.");
      return read(work);
    },
    // This context authorizes only the members view. Further product views
    // must verify their own member and host-view scopes.
    async readMembers(viewer: AuthenticatedMember) {
      return read(
        (conn) => conn<
          {
            id: string;
            name: string;
            email: string;
            avatar_url: string | null;
            role: string;
            status: "active" | "deactivated";
            created_at: Date;
          }[]
        >`select id, name, email, avatar_url, role, status, created_at
        from work_system.members order by id`,
        viewer,
      );
    },
    // The dispatcher supplies the authorized source; plugin targets require
    // a separate proof. A member-only directory call keeps its narrower scope.
    withProductViewer<T>(
      viewer: AuthenticatedMember,
      source: "member" | "plugin" | PluginSqlView,
      work: (conn: postgres.ISql) => Promise<T>,
      execution?: ReadExecution,
    ) {
      if (source === "plugin") return read(work, undefined, execution);
      return read(work, viewer, execution, source);
    },
    // Only an authenticated member request can issue a project receipt.
    // A plugin requires a separately verified host target before it can read rows.
    async readProjectDirectory(
      viewer: AuthenticatedMember,
      source: "member" | "plugin",
    ) {
      return read(async (conn) => {
        if (source === "member")
          await bindViewer(conn, viewer, ["projects-v1"]);
        // One statement keeps both lists in the same authorization snapshot.
        type Project = {
          id: string;
          identifier: string;
          name: string;
          visibility: string;
          repository: string;
          created_at: Date | null;
          archived_at: Date | null;
        };
        type Membership = { member_id: string; role: string; joined_at: Date };
        const rows = await conn<
          (Project &
            (
              | Membership
              | {
                  member_id: null;
                  role: null;
                  joined_at: null;
                }
            ))[]
        >`select p.id,p.identifier,p.name,p.visibility,p.repository,p.created_at,p.archived_at,
          m.member_id,m.role,m.joined_at
          from work_system.projects p left join work_system.project_members m on m.project_id=p.id
          order by p.id,m.member_id`;
        const projects: Project[] = [];
        const members: (Membership & { project_id: string })[] = [];
        for (const { member_id, role, joined_at, ...project } of rows) {
          if (projects.at(-1)?.id !== project.id) projects.push(project);
          if (member_id !== null)
            members.push({
              project_id: project.id,
              member_id,
              role,
              joined_at,
            });
        }
        return { projects, members };
      });
    },
    async close() {
      await pool?.end({ timeout: 5 });
    },
  };
}
