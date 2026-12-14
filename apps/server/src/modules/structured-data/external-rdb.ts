import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  type ExternalReadOptions,
  type ExternalSession,
  readExternalCatalog,
  UnsupportedPostgresVersion,
  withExternalInsertTransaction,
  withExternalPostgresRead,
} from "@work-system/db/external-rdb";
import { members, user } from "@work-system/db/schema/account";
import type { BuiltinSchemaSnapshot } from "@work-system/db/schema/builtin-rdb";
import { channels } from "@work-system/db/schema/conversations";
import {
  externalRdbs as connections,
  externalRdbMembers as participants,
} from "@work-system/db/schema/external-rdb";
import {
  type PgConnection,
  pgConnection,
  type RdbSummary,
  rdbCommands,
} from "@work-system/protocol/rdb";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { metadataAddress, metadataDenied } from "../../metadata-address.ts";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { decrypt, encrypt } from "../../sealed-value.ts";
import { authSecret } from "../../secret-key.ts";
import {
  lockRdbNotifications,
  revokeRdbNotifications,
} from "../conversations/revoked-notifications.ts";
import { lockActiveRegistrant } from "./external-owner.ts";

type Reader = Pick<CommandContext, "db" | "actor">;
const missing = () => new CommandError("not_found", "Database not found.", 404);
const forbidden = () =>
  new CommandError("forbidden", "Permission denied.", 403);
const nameTaken = () =>
  new CommandError(
    "name_taken",
    "A database with that name already exists.",
    409,
  );
type Row = typeof connections.$inferSelect;
const readerFields = {
  rdb: connections,
  workspaceRole: members.role,
  admin: participants.admin,
};
function activeReader(ctx: Reader) {
  return and(
    eq(members.workspaceId, connections.workspaceId),
    eq(members.id, ctx.actor.memberId),
    eq(members.active, true),
  );
}
const participation = and(
  eq(participants.rdbId, connections.id),
  eq(participants.memberId, members.id),
);
function readable(ctx: Reader) {
  return ctx.db
    .select(readerFields)
    .from(connections)
    .innerJoin(members, activeReader(ctx))
    .leftJoin(participants, participation);
}
function scope(ctx: Reader) {
  return and(
    eq(connections.workspaceId, ctx.actor.workspaceId),
    or(
      eq(connections.private, false),
      eq(connections.ownerId, ctx.actor.memberId),
      inArray(
        connections.id,
        ctx.db
          .select({ id: participants.rdbId })
          .from(participants)
          .where(eq(participants.memberId, ctx.actor.memberId)),
      ),
    ),
  );
}
export function externalHistoryReader(ctx: Reader, id: string) {
  return readable(ctx).where(
    and(scope(ctx), eq(connections.id, id), isNull(connections.archivedAt)),
  );
}
export function externalVisibleReaders(ctx: Reader) {
  return ctx.db
    .select({ id: connections.id })
    .from(connections)
    .innerJoin(members, activeReader(ctx))
    .where(and(scope(ctx), isNull(connections.archivedAt)));
}
async function find(ctx: Reader, key: string, lock = false) {
  const target = and(
    scope(ctx),
    or(eq(connections.name, key), sql`${connections.id}::text=${key}`),
  );
  if (lock) {
    const [locked] = await ctx.db
      .select({ id: connections.id })
      .from(connections)
      .where(target)
      .for("no key update");
    if (!locked) return;
  }
  const [row] = await readable(ctx).where(target);
  return row;
}
function canArchive(
  ctx: Reader,
  row: NonNullable<Awaited<ReturnType<typeof find>>>,
) {
  return (
    row.rdb.ownerId === ctx.actor.memberId ||
    row.workspaceRole === "owner" ||
    row.workspaceRole === "admin"
  );
}
function myRole(
  ctx: Reader,
  row: Row,
  admin: boolean | null,
): RdbSummary["my_role"] {
  if (row.ownerId === ctx.actor.memberId) return "owner";
  if (admin === null) return null;
  return admin ? "admin" : "member";
}
function summary(ctx: Reader, row: Row, admin: boolean | null): RdbSummary {
  return {
    id: row.id,
    name: row.name,
    display_name: row.displayName,
    kind: "postgres",
    visibility: row.private ? "private" : "public",
    status: row.archivedAt
      ? "archived"
      : row.unavailable
        ? "unavailable"
        : "available",
    can_write: row.canWrite,
    require_review: row.requireReview,
    my_role: myRole(ctx, row, admin),
  };
}
export async function externalList(ctx: Reader, archived: boolean) {
  const rows = await readable(ctx)
    .where(
      and(scope(ctx), archived ? undefined : isNull(connections.archivedAt)),
    )
    .orderBy(asc(connections.name));
  return rows
    .filter((row) => !row.rdb.archivedAt || canArchive(ctx, row))
    .map((row) => summary(ctx, row.rdb, row.admin));
}
// Resolve the viewer and the active roster in the same statement, including when the roster is empty.
function activeRoster(ctx: Reader, id: string) {
  return ctx.db
    .select({
      id: members.id,
      name: user.name,
      avatar: user.image,
      role: sql<
        "owner" | "admin" | "member"
      >`case when ${members.id}=${connections.ownerId} then 'owner' when ${participants.admin} then 'admin' else 'member' end`.as(
        "member_role",
      ),
    })
    .from(connections)
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, connections.workspaceId),
        eq(members.active, true),
      ),
    )
    .innerJoin(user, eq(user.id, members.id))
    .leftJoin(
      participants,
      and(
        eq(participants.rdbId, connections.id),
        eq(participants.memberId, members.id),
      ),
    )
    .where(
      and(
        eq(connections.id, id),
        eq(connections.workspaceId, ctx.actor.workspaceId),
        or(
          eq(members.id, connections.ownerId),
          sql`${participants.memberId} is not null`,
        ),
      ),
    )
    .as("roster");
}
export async function externalMembers(ctx: Reader, id: string) {
  const visible = readable(ctx)
    .where(and(scope(ctx), eq(connections.id, id)))
    .as("visible");
  const roster = activeRoster(ctx, id);
  const rows = await ctx.db
    .select({
      member: {
        id: roster.id,
        name: roster.name,
        avatar: roster.avatar,
        role: roster.role,
      },
    })
    .from(visible)
    .leftJoin(roster, sql`true`)
    .where(isNull(visible.rdb.archivedAt))
    .orderBy(asc(roster.name), asc(roster.id));
  if (!rows.length) throw missing();
  return rows.flatMap(({ member }) => (member ? [member] : []));
}
export async function externalDetail(ctx: Reader, id: string) {
  const roster = activeRoster(ctx, id);
  const [row] = await ctx.db
    .select({
      ...readerFields,
      member_count: ctx.db.$count(roster),
    })
    .from(connections)
    .innerJoin(members, activeReader(ctx))
    .leftJoin(participants, participation)
    .where(and(scope(ctx), eq(connections.id, id)));
  if (!row || (row.rdb.archivedAt && !canArchive(ctx, row))) throw missing();
  return {
    ...summary(ctx, row.rdb, row.admin),
    member_count: row.member_count,
    sql_setup_required: false,
    server_version: row.rdb.serverVersion,
    included_schemas: row.rdb.includedSchemas,
  };
}
export async function externalMembershipTarget(
  ctx: CommandContext,
  key: string,
  lock: boolean,
) {
  const row = await find(ctx, key, lock);
  if (!row || row.rdb.archivedAt) throw missing();
  return {
    id: row.rdb.id,
    ownerId: row.rdb.ownerId,
    createdAt: row.rdb.createdAt,
    private: row.rdb.private,
    role: myRole(ctx, row.rdb, row.admin),
  };
}
export async function externalVisible(ctx: Reader, key: string) {
  return !!(await find(ctx, key));
}

async function pgRead<T>(
  connection: PgConnection,
  read: (session: ExternalSession) => Promise<T>,
  connect: typeof withExternalPostgresRead = withExternalPostgresRead,
  options?: ExternalReadOptions,
) {
  try {
    const host = connection.host;
    const ips = isIP(host)
      ? [{ address: host }]
      : await lookup(host, { all: true });
    if (!ips.length || ips.some(({ address }) => metadataAddress(address)))
      throw metadataDenied();
    return await connect(
      connection,
      ips.map((ip) => ip.address),
      read,
      options,
    );
  } catch (err) {
    if (err instanceof UnsupportedPostgresVersion)
      throw new CommandError(
        "invalid_input",
        "PostgreSQL 13 or later is required.",
      );
    if (err instanceof CommandError) throw err;
    // The peer controls PostgreSQL error text, including DETAIL and HINT. Emit only known SQLSTATE meanings.
    const code = err instanceof Error && "code" in err ? err.code : undefined;
    if (
      connect === withExternalInsertTransaction &&
      typeof code === "string" &&
      code.startsWith("23")
    )
      throw new CommandError(
        "not_mergeable",
        "Conflicts with original data",
        409,
      );
    const message =
      code === "28P01" || code === "28000"
        ? "PostgreSQL authentication failed."
        : code === "3D000"
          ? "PostgreSQL database does not exist."
          : "Could not connect to PostgreSQL.";
    throw new CommandError("rdb_unavailable", message, 503);
  }
}
async function probe(connection: PgConnection) {
  return pgRead(connection, async ({ tx, version, writable: canWrite }) => {
    const catalog = new Map<string, BuiltinSchemaSnapshot>();
    const writable = new Set<string>();
    for (const row of await readExternalCatalog(tx)) {
      let entry = catalog.get(row.schema_name);
      if (!entry) {
        entry = { name: row.schema_name, tables: [] };
        catalog.set(entry.name, entry);
      }
      if (row.writable && canWrite) writable.add(row.schema_name);
      if (row.name !== null && row.oid !== null)
        entry.tables.push({
          name: row.name,
          oid: row.oid,
          kind: row.kind,
          description: row.description,
          estimated_rows: row.estimated_rows,
        });
    }
    return { catalog, writable, version };
  });
}
async function credentials(row: Row) {
  return pgConnection.parse(
    JSON.parse(
      decrypt(row.connection, await authSecret(), "external-rdb-credentials"),
    ),
  );
}
// Fixed catalog observation for the server heartbeat. No member data or credentials leave this module.
export async function inspectExternalHealth(row: Row) {
  const seen = await probe(await credentials(row));
  return {
    serverVersion: seen.version,
    canWrite: row.includedSchemas.some((schema) => seen.writable.has(schema)),
  };
}
async function seal(connection: PgConnection) {
  return encrypt(
    JSON.stringify(connection),
    await authSecret(),
    "external-rdb-credentials",
  );
}
function settings(
  observed: Awaited<ReturnType<typeof probe>>,
  selection?: string[],
) {
  const includedSchemas = [...new Set(selection ?? observed.catalog.keys())];
  if (includedSchemas.some((s) => !observed.catalog.has(s)))
    throw new CommandError("invalid_input", "Select an accessible schema.");
  return {
    includedSchemas,
    canWrite: includedSchemas.some((s) => observed.writable.has(s)),
    serverVersion: observed.version,
  };
}
// The caller owns its fixed relation/column checks. Only the selected schema
// and the authenticated dataset connection are made available for that read.
export async function withExternalSchemaRead<T>(
  ctx: CommandContext,
  target: { rdb: string; schema: string; document?: true },
  read: (session: ExternalSession) => Promise<T>,
): Promise<T> {
  const source = () =>
    externalSource(ctx, target.rdb, target.schema, target.document);
  const before = await source();
  const value = await pgRead(
    await credentials(before),
    async (session) => {
      const [schema] =
        await session.tx`select oid from pg_catalog.pg_namespace where nspname=${target.schema} and pg_catalog.has_schema_privilege(oid,'USAGE')`;
      if (!schema) throw missing();
      return read(session);
    },
    withExternalPostgresRead,
    { repeatableRead: target.document },
  );
  const after = await source();
  if (after.id !== before.id || after.connection !== before.connection)
    throw missing();
  return value;
}
// Catalog reads that may span schemas (an Entity key and its linked tables).
// The reader receives only this registration's selected schemas.
export async function withExternalCatalogRead<T>(
  ctx: CommandContext,
  key: string,
  read: (session: ExternalSession, schemas: string[]) => Promise<T>,
  options?: ExternalReadOptions & { document?: true },
): Promise<T> {
  const { document, ...readOptions } = options ?? {};
  const source = () => externalSource(ctx, key, undefined, document);
  const before = await source();
  const schemas = ctx.pluginSqlView
    ? before.includedSchemas.filter((schema) => !productSchema(schema))
    : before.includedSchemas;
  const value = await pgRead(
    await credentials(before),
    (session) => read(session, schemas),
    withExternalPostgresRead,
    readOptions,
  );
  const after = await source();
  if (
    after.id !== before.id ||
    after.connection !== before.connection ||
    !before.includedSchemas.every((s) => after.includedSchemas.includes(s))
  )
    throw missing();
  return value;
}
function productSchema(schema: string | undefined) {
  return (
    schema === "work_system" ||
    schema === "work_system_internal" ||
    schema === "work_system_ref"
  );
}
async function externalSource(
  ctx: CommandContext,
  key: string,
  schema?: string,
  document = false,
) {
  const row = await find(ctx, key);
  // Bound File queries use the fixed physical-table plan. Keep regular
  // plugin reads and product schemas outside that external route.
  const fileDocument =
    document && ctx.readQueryDocument && !productSchema(schema);
  if (
    !row ||
    (ctx.pluginSqlView && !fileDocument) ||
    (schema !== undefined && !row.rdb.includedSchemas.includes(schema))
  )
    throw missing();
  if (row.rdb.archivedAt) {
    if (document)
      throw new CommandError(
        "rdb_disconnected",
        "This database is disconnected.",
        409,
      );
    throw missing();
  }
  if (row.rdb.unavailable)
    throw new CommandError(
      "rdb_unavailable",
      `Can't reach ${row.rdb.displayName}.`,
      503,
    );
  return row.rdb;
}
// A document rechecks its original target, including its configured scope, before delivering rows.
export async function externalDocumentTarget(ctx: CommandContext, key: string) {
  const target = await externalSource(ctx, key, undefined, true);
  return {
    id: target.id,
    displayName: target.displayName,
    revision: createHash("sha256")
      .update(JSON.stringify([target.connection, target.includedSchemas]))
      .digest("hex"),
  };
}
export async function externalCatalog(ctx: CommandContext, key: string) {
  const row = await externalSource(ctx, key);
  const observed = await probe(await credentials(row));
  const current = await externalSource(ctx, key);
  if (current.id !== row.id || current.connection !== row.connection)
    throw missing();
  return [...observed.catalog.values()].filter((s) =>
    current.includedSchemas.includes(s.name),
  );
}
// Enum types in the shown schemas that the connection can use, with their
// labels in declared order, for the Column type list and Select (08 DE-02, P-309).
export async function externalEnumTypes(ctx: CommandContext, key: string) {
  const row = await externalSource(ctx, key);
  const types = await pgRead(
    await credentials(row),
    ({ tx }) =>
      tx<{ schema: string; name: string; labels: string[] }[]>`
      select n.nspname::text as schema,t.typname::text as name,
        array(select e.enumlabel::text from pg_catalog.pg_enum e where e.enumtypid=t.oid order by e.enumsortorder) as labels
      from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid=t.typnamespace
      where t.typtype='e' and pg_catalog.has_schema_privilege(n.oid,'USAGE')
        and pg_catalog.has_type_privilege(t.oid,'USAGE')
      order by 1,2`,
  );
  return types
    .filter((type) => row.includedSchemas.includes(type.schema))
    .map(({ schema, name, labels }) => ({ schema, name, labels }));
}
async function manager(ctx: CommandContext, key: string, lock: boolean) {
  if (key === ctx.actor.workspaceId) throw forbidden();
  const row = await find(ctx, key, lock);
  if (!row) throw missing();
  if (!canArchive(ctx, row)) throw forbidden();
  return row;
}
type UpdateInput = z.output<typeof rdbCommands.update.input>;
function requireSettingsEditor(
  ctx: CommandContext,
  row: NonNullable<Awaited<ReturnType<typeof find>>>,
) {
  if (row.rdb.ownerId !== ctx.actor.memberId && !row.admin) throw forbidden();
}
function updatedConnection(
  stored: PgConnection,
  change: UpdateInput["connection"],
): PgConnection {
  if (!change) return stored;
  if (change.password !== undefined)
    return { ...change, password: change.password };
  if (
    change.host !== stored.host ||
    change.port !== stored.port ||
    change.database !== stored.database ||
    change.user !== stored.user ||
    change.sslMode !== stored.sslMode
  ) {
    throw new CommandError(
      "invalid_input",
      "Enter a password for the new connection.",
    );
  }
  return stored;
}
export async function externalEditor(
  ctx: CommandContext,
  input: UpdateInput,
  lock: boolean,
) {
  if (input.connection && isAgentActor(ctx.actor)) throw forbidden();
  const row = await find(ctx, input.rdbId, lock);
  if (!row || row.rdb.archivedAt) throw missing();
  requireSettingsEditor(ctx, row);
  return row.rdb;
}

async function revokePublicReaders(ctx: CommandContext, row: Row) {
  // The owner need not have a roster row. Workspace roles confer no access.
  const revoked = await ctx.db
    .select({ id: members.id, active: members.active })
    .from(members)
    .leftJoin(
      participants,
      and(
        eq(participants.rdbId, row.id),
        eq(participants.memberId, members.id),
      ),
    )
    .where(
      and(
        eq(members.workspaceId, row.workspaceId),
        ne(members.id, row.ownerId),
        isNull(participants.memberId),
      ),
    );
  if (!revoked.length) return;
  await revokeRdbNotifications(ctx, row.id, {
    kind: "members",
    userIds: revoked.map(({ id }) => id),
  });
  for (const { id, active } of revoked) {
    if (!active) continue;
    await ctx.emit(
      "rdb.accessRevoked",
      { rdbId: row.id },
      { type: "member", id },
    );
  }
}

export async function updateExternal(ctx: CommandContext, input: UpdateInput) {
  if (input.visibility === "private" || input.included_schemas) {
    // Match removeMember's notification -> registration -> workspace lock order.
    await externalEditor(ctx, input, false);
    await lockRdbNotifications(ctx, input.rdbId, { kind: "all_members" });
  }
  const row = await externalEditor(ctx, input, true);
  const requireReview = input.require_review ?? row.requireReview;
  const displayName = input.display_name ?? row.displayName;
  const visibility = input.visibility ?? (row.private ? "private" : "public");
  const isPrivate = visibility === "private";
  const patch: Partial<typeof connections.$inferInsert> = {
    requireReview,
    displayName,
    private: isPrivate,
  };
  if (input.connection || input.included_schemas) {
    const stored = await credentials(row);
    const next = updatedConnection(stored, input.connection);
    const observed = await probe(next);
    Object.assign(
      patch,
      settings(observed, input.included_schemas ?? row.includedSchemas),
    );
    Object.assign(patch, {
      unavailable: false,
      checkedAt: new Date(),
      checkId: null,
    });
    if (input.connection) patch.connection = await seal(next);
  }
  const changed = !!(
    input.connection ||
    input.included_schemas ||
    row.displayName !== displayName ||
    row.private !== isPrivate ||
    row.requireReview !== requireReview
  );
  if (changed) {
    await ctx.db
      .update(connections)
      .set(patch)
      .where(eq(connections.id, row.id));
    const removedSchemas = patch.includedSchemas
      ? row.includedSchemas.filter(
          (schema) => !patch.includedSchemas?.includes(schema),
        )
      : [];
    const affectedRecipients = removedSchemas.length
      ? await revokeRdbNotifications(
          ctx,
          row.id,
          { kind: "all_members" },
          removedSchemas,
        )
      : [];
    if (!row.private && isPrivate) await revokePublicReaders(ctx, row);
    await ctx.emit(
      "rdb.updated",
      {
        rdbId: row.id,
        ...(row.requireReview !== requireReview && {
          require_review: requireReview,
        }),
        ...(row.displayName !== displayName && { display_name: displayName }),
        ...(row.private !== isPrivate && { visibility }),
        ...(patch.unavailable === false && {
          status: "available",
          can_write: patch.canWrite,
        }),
      },
      { type: "rdb", id: row.id },
    );
    for (const userId of affectedRecipients)
      await ctx.emit(
        "notification.updated",
        {},
        { type: "member", id: userId },
      );
  }
  return { rdbId: row.id, require_review: requireReview, changed };
}
export function registerExternalRdb(registry: Registry) {
  registry.register(rdbCommands.testConnection, async ({ connection }, ctx) => {
    if (isAgentActor(ctx.actor)) throw forbidden();
    const observed = await probe(connection);
    const { serverVersion, canWrite, includedSchemas } = settings(observed);
    return {
      server_version: serverVersion,
      can_write: canWrite,
      schemas: includedSchemas,
    };
  });
  registry.register(rdbCommands.connect, async (input, ctx) => {
    if (isAgentActor(ctx.actor)) throw forbidden();
    if (input.name === "workspace") throw nameTaken();
    const observed = await probe(input.connection);
    const id = randomUUID();
    await lockActiveRegistrant(ctx);
    const inserted = await ctx.db
      .insert(connections)
      .values({
        id,
        workspaceId: ctx.actor.workspaceId,
        ownerId: ctx.actor.memberId,
        name: input.name,
        displayName: input.display_name,
        private: input.visibility === "private",
        connection: await seal(input.connection),
        ...settings(observed, input.included_schemas),
      })
      .onConflictDoNothing({
        target: [connections.workspaceId, connections.name],
      })
      .returning({ id: connections.id });
    if (!inserted.length) throw nameTaken();
    await ctx.emit("rdb.created", { rdbId: id }, { type: "rdb", id });
    return { rdbId: id };
  });
  for (const command of [rdbCommands.disconnect, rdbCommands.reconnect]) {
    registry.onAgentAction(command.name, async (raw, ctx) => {
      if ("connection" in raw) throw forbidden();
      const input = rdbCommands.disconnect.input.parse(raw);
      await manager(ctx, input.rdbId, false);
      return {
        requiresApproval: true,
        effect: { command: command.name, input },
      };
    });
  }
  registry.register(rdbCommands.disconnect, async ({ rdbId }, ctx) => {
    const { rdb: row } = await manager(ctx, rdbId, true);
    if (!row.archivedAt) {
      await ctx.db
        .update(connections)
        .set({ archivedAt: new Date(), checkId: null })
        .where(eq(connections.id, rdbId));
      await ctx.emit(
        "rdb.updated",
        { rdbId, status: "archived" },
        { type: "rdb", id: rdbId },
      );
    }
    return { rdbId };
  });
  registry.register(
    rdbCommands.reconnect,
    async ({ rdbId, connection }, ctx) => {
      if (connection && isAgentActor(ctx.actor)) throw forbidden();
      const managed = await manager(ctx, rdbId, true);
      if (connection) requireSettingsEditor(ctx, managed);
      const row = managed.rdb;
      if (!row.archivedAt)
        throw new CommandError(
          "conflict",
          "This database is already connected.",
          409,
        );
      const observed = await probe(connection ?? (await credentials(row)));
      const checked = settings(observed, row.includedSchemas);
      await ctx.db
        .update(connections)
        .set({
          ...checked,
          archivedAt: null,
          unavailable: false,
          checkedAt: new Date(),
          checkId: null,
          ...(connection && { connection: await seal(connection) }),
        })
        .where(eq(connections.id, rdbId));
      await ctx.emit(
        "rdb.updated",
        { rdbId, status: "available", can_write: checked.canWrite },
        { type: "rdb", id: rdbId },
      );
      return { rdbId };
    },
  );
}

// 08 DX-03: a merged or applied schema edit carries the registration's shown
// schemas with it, and a renamed schema keeps its discussion. It runs in the
// request's transaction, which holds the registration; a retry after the
// external COMMIT runs it again with the same result. Returns the moved channels.
export async function moveIncludedSchemas(
  db: CommandContext["db"],
  rdbId: string,
  move: (schemas: readonly string[]) => readonly string[],
  renames: readonly { from: string; to: string }[],
) {
  const [row] = await db
    .select({ includedSchemas: connections.includedSchemas })
    .from(connections)
    .where(eq(connections.id, rdbId))
    .for("no key update");
  if (!row) throw missing();
  await db
    .update(connections)
    .set({ includedSchemas: [...move(row.includedSchemas)] })
    .where(eq(connections.id, rdbId));
  const moved: string[] = [];
  for (const { from, to } of renames) {
    const occupied = db
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.rdbId, rdbId),
          eq(channels.type, "schema"),
          eq(channels.name, to),
        ),
      );
    const rows = await db
      .update(channels)
      .set({ name: to })
      .where(
        and(
          eq(channels.rdbId, rdbId),
          eq(channels.type, "schema"),
          eq(channels.name, from),
          sql`not exists(${occupied})`,
        ),
      )
      .returning({ id: channels.id });
    moved.push(...rows.map((row) => row.id));
  }
  return moved;
}

// Only the reviewed INSERT writer uses this transaction. The caller locks the registration first.
export async function withApprovedExternalInserts<T>(
  ctx: CommandContext,
  id: string,
  schemas: string[],
  work: (
    session: ExternalSession,
    revision: string,
    includedSchemas: string[],
  ) => Promise<T>,
) {
  const target = await externalMembershipTarget(ctx, id, true);
  if (!target.role) throw forbidden();
  const row = await externalSource(ctx, id);
  if (!schemas.every((s) => row.includedSchemas.includes(s))) throw missing();
  return pgRead(
    await credentials(row),
    (session) =>
      work(
        session,
        createHash("sha256").update(row.connection).digest("hex"),
        row.includedSchemas,
      ),
    withExternalInsertTransaction,
  );
}

// Thrown to roll back the external transaction after a calculation (08 DV-08).
class RolledBack extends CommandError {
  constructor() {
    super("rolled_back", "The calculation was rolled back.", 500);
  }
}

// One read-write transaction for a member's structure change on this registration.
// "calculate" always rolls back; "apply" commits when `work` returns.
export async function withExternalStructureTransaction<T>(
  ctx: CommandContext,
  id: string,
  schemas: string[],
  mode: "calculate" | "apply",
  work: (session: ExternalSession, includedSchemas: string[]) => Promise<T>,
): Promise<T> {
  const target = await externalMembershipTarget(ctx, id, false);
  if (!target.role) throw forbidden();
  const row = await externalSource(ctx, id);
  if (!schemas.every((s) => row.includedSchemas.includes(s))) throw missing();
  let result: { value: T } | undefined;
  try {
    await pgRead(
      await credentials(row),
      async (session) => {
        result = { value: await work(session, row.includedSchemas) };
        if (mode === "calculate") throw new RolledBack();
      },
      withExternalInsertTransaction,
    );
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  if (!result) throw new Error("Missing external structure result");
  return result.value;
}
