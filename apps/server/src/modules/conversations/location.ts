import { fileChannels } from "@work-system/db/schema/file-comments";
import type { ThreadLocationTarget } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { eq } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { dataChannelLocation } from "../context/location.ts";
import { tableChannelTarget } from "../structured-data/table-comments.ts";
import type { Channel } from "./access.ts";

// 05 용어 표, UR-11, UR-12, SR-07: consistent location labels across feed,
// notifications, Sent filters, and Search.
export async function channelLocationLabel(
  ctx: CommandContext,
  room: Pick<Channel, "id" | "type" | "name"> & {
    workspaceId?: string;
    rdbId?: string | null;
  },
  displayName: string,
  projectName: string | null | undefined,
) {
  if (room.type === "file")
    return projectName ? `${projectName} > ${room.name}` : room.name;
  if (isDataChannel(room.type)) {
    const location = await dataChannelLocation(ctx, {
      ...room,
      workspaceId: room.workspaceId ?? ctx.actor.workspaceId,
    } as Channel);
    if (location) {
      switch (location.type) {
        case "rdb":
          return location.rdbName;
        case "schema":
          return `${location.rdbName} > ${location.schema}`;
        case "table":
          return `${location.rdbName} > ${location.schema} > ${location.table}`;
        case "metric_view":
          return `${location.rdbName} > Metrics > ${location.metricView}`;
      }
    }
    return displayName;
  }
  if (room.type === "project")
    return projectName
      ? `${projectName} > # ${displayName}`
      : `# ${displayName}`;
  if (room.type === "workspace") return `# ${displayName}`;
  return displayName;
}

// 05 SR-07, 8.14, 8.17: structured navigation target for file and data comment panes.
export async function channelLocationTarget(
  ctx: CommandContext,
  room: Pick<Channel, "id" | "type" | "name" | "projectId"> & {
    workspaceId?: string;
    rdbId?: string | null;
  },
): Promise<ThreadLocationTarget | null> {
  if (room.type === "file") {
    const [mapped] = await ctx.db
      .select({ projectId: fileChannels.projectId, path: fileChannels.path })
      .from(fileChannels)
      .where(eq(fileChannels.channelId, room.id));
    if (mapped)
      return { kind: "file", projectId: mapped.projectId, path: mapped.path };
    if (room.projectId)
      return { kind: "file", projectId: room.projectId, path: room.name };
    return null;
  }
  if (!isDataChannel(room.type)) return null;
  const fullRoom = {
    ...room,
    workspaceId: room.workspaceId ?? ctx.actor.workspaceId,
  } as Channel;
  const loc = await dataChannelLocation(ctx, fullRoom);
  if (!loc) return null;
  const databaseSlug =
    loc.rdbId === ctx.actor.workspaceId ? "workspace" : loc.rdbId;
  switch (loc.type) {
    case "rdb":
      return { kind: "rdb", rdb: loc.rdbId, databaseSlug };
    case "schema":
      return {
        kind: "schema",
        rdb: loc.rdbId,
        databaseSlug,
        schema: loc.schema,
      };
    case "metric_view":
      return {
        kind: "metric_view",
        rdb: loc.rdbId,
        databaseSlug,
        metricView: loc.metricView,
      };
    case "table": {
      const target = await tableChannelTarget(ctx, room.id);
      return {
        kind: "table",
        rdb: loc.rdbId,
        databaseSlug,
        schema: target?.schema ?? loc.schema,
        table: target?.table ?? loc.table,
        ...(target !== undefined && { exists: target.exists }),
      };
    }
  }
}
