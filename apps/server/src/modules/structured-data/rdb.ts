import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { rdbCommands } from "@work-system/protocol/rdb";
import { and, asc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import {
  lockRdbNotifications,
  revokeRdbNotifications,
} from "../conversations/revoked-notifications.ts";
import {
  activeParticipant,
  builtinReader,
  readableBuiltin,
} from "./builtin-access.ts";
import { readSqlSetup } from "./catalog-cache.ts";
import {
  externalDetail,
  externalEditor,
  externalList,
  externalMembers,
  externalVisible,
  registerExternalRdb,
  updateExternal,
} from "./external-rdb.ts";

export { readableBuiltin } from "./builtin-access.ts";

async function editableSettings(ctx: CommandContext, rdbId: string) {
  const db = await readableBuiltin(ctx, rdbId, false);
  if (!db) throw new CommandError("not_found", "Database not found.", 404);
  const { my_role } = db.summary;
  if (my_role !== "owner" && my_role !== "admin")
    throw new CommandError(
      "forbidden",
      "Only database owners and admins can change database settings.",
      403,
    );
  return db.summary;
}

function validateBuiltinSettings(
  input: z.output<typeof rdbCommands.update.input>,
) {
  if (input.connection || input.included_schemas)
    throw new CommandError(
      "invalid_input",
      "Invalid built-in database setting.",
    );
}

export function registerRdb(
  registry: Registry,
  sqlAvailable: () => Promise<boolean>,
) {
  registerExternalRdb(registry);
  registry.onVisibility("rdb", async (db, actor, id) =>
    id === actor.workspaceId
      ? !!(await readableBuiltin({ db, actor }, id, false))
      : externalVisible({ db, actor }, id),
  );
  registry.onAgentAction(rdbCommands.update.name, async (raw, ctx) => {
    const input = rdbCommands.update.input.parse(raw);
    if (input.connection)
      throw new CommandError("forbidden", "Permission denied.", 403);
    if (input.rdbId === ctx.actor.workspaceId) {
      await editableSettings(ctx, input.rdbId);
      validateBuiltinSettings(input);
    } else await externalEditor(ctx, input, false);
    return {
      requiresApproval: true,
      effect: { command: rdbCommands.update.name, input },
    };
  });
  registry.register(rdbCommands.update, async (input, ctx) => {
    const { rdbId } = input;
    if (rdbId !== ctx.actor.workspaceId) return updateExternal(ctx, input);
    if (input.visibility === "private") {
      await editableSettings(ctx, rdbId);
      validateBuiltinSettings(input);
      await lockRdbNotifications(ctx, rdbId, {
        kind: "non_builtin_participants",
      });
    }
    // Membership changes and data.apply take this lock before rechecking the policy.
    await ctx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, rdbId))
      .for("no key update");
    const current = await editableSettings(ctx, rdbId);
    validateBuiltinSettings(input);
    const require_review = input.require_review ?? current.require_review;
    const visibility = input.visibility ?? current.visibility;
    const displayName = input.display_name ?? current.display_name;
    if (
      current.require_review === require_review &&
      current.visibility === visibility &&
      current.display_name === displayName
    )
      return { rdbId, require_review, changed: false };
    const settings = {
      requireReview: require_review,
      private: visibility === "private",
      displayName,
    };
    await ctx.db
      .insert(builtinRdbSettings)
      .values({ workspaceId: rdbId, ...settings })
      .onConflictDoUpdate({
        target: builtinRdbSettings.workspaceId,
        set: settings,
      });
    if (current.visibility === "public" && visibility === "private") {
      await revokeRdbNotifications(ctx, rdbId, {
        kind: "non_builtin_participants",
      });
      const revoked = await ctx.db
        .select({ id: members.id })
        .from(members)
        .where(
          and(
            eq(members.workspaceId, rdbId),
            eq(members.active, true),
            sql`not (${activeParticipant(ctx)})`,
          ),
        );
      for (const { id } of revoked)
        await ctx.emit("rdb.accessRevoked", { rdbId }, { type: "member", id });
    }
    await ctx.emit(
      "rdb.updated",
      {
        rdbId,
        require_review,
        ...(visibility !== current.visibility && { visibility }),
        ...(displayName !== current.display_name && {
          display_name: displayName,
        }),
      },
      { type: "rdb", id: rdbId },
    );
    return { rdbId, require_review, changed: true };
  });
  registry.register(rdbCommands.listMembers, async ({ rdbId }, ctx) => {
    if (rdbId !== ctx.actor.workspaceId)
      return { members: await externalMembers(ctx, rdbId) };
    const reader = builtinReader(ctx, rdbId, false).as("reader");
    const roster = ctx.db
      .select({
        workspaceId: members.workspaceId,
        id: members.id,
        name: user.name,
        avatar: user.image,
        role: sql<
          "owner" | "admin" | "member"
        >`case when ${members.role} = 'owner' then 'owner' when ${builtinRdbMembers.admin} then 'admin' else 'member' end`.as(
          "rdb_role",
        ),
      })
      .from(members)
      .innerJoin(user, eq(user.id, members.id))
      .leftJoin(builtinRdbMembers, eq(builtinRdbMembers.memberId, members.id))
      .where(activeParticipant(ctx))
      .as("roster");
    const rows = await ctx.db
      .select({
        member: {
          id: roster.id,
          name: roster.name,
          avatar: roster.avatar,
          role: roster.role,
        },
      })
      .from(reader)
      .leftJoin(roster, eq(roster.workspaceId, reader.workspaceId))
      .orderBy(asc(roster.name), asc(roster.id));
    if (!rows.length)
      throw new CommandError("not_found", "Database not found.", 404);
    return { members: rows.flatMap((row) => (row.member ? [row.member] : [])) };
  });
  registry.register(
    rdbCommands.list,
    async ({ archived, includeExternal }, ctx) => {
      const builtin = await readableBuiltin(ctx, ctx.actor.workspaceId, false);
      return {
        rdbs: [
          ...(builtin ? [builtin.summary] : []),
          ...(includeExternal ? await externalList(ctx, !!archived) : []),
        ],
      };
    },
  );
  registry.register(rdbCommands.get, async ({ rdbId }, ctx) => {
    if (rdbId !== ctx.actor.workspaceId) return externalDetail(ctx, rdbId);
    const builtin = await readableBuiltin(ctx, rdbId, true);
    if (!builtin)
      throw new CommandError("not_found", "Database not found.", 404);
    return {
      ...builtin.summary,
      member_count: builtin.memberCount,
      sql_setup_required: await readSqlSetup(ctx, rdbId, sqlAvailable),
    };
  });
}
