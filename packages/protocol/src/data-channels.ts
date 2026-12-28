import { z } from "zod";
import { defineCommand } from "./command.ts";
import { metricViewName } from "./metrics.ts";

const identifier = z
  .string()
  .min(1)
  .max(63)
  .refine(
    (value) =>
      !value.includes("\0") && new TextEncoder().encode(value).length <= 63,
  );
export const tableChannelAddress = z.strictObject({
  rdb: z.string().min(1),
  schema: identifier,
  table: identifier,
});
export type TableChannelAddress = z.infer<typeof tableChannelAddress>;
export const dataChannelAddress = tableChannelAddress
  .partial({ schema: true, table: true })
  .extend({ metric_view: metricViewName.optional() })
  .refine(
    (a) =>
      a.metric_view === undefined ||
      (a.schema === undefined && a.table === undefined),
    "Choose either a Metric View or a schema/table.",
  )
  .refine(
    (a) => a.table === undefined || a.schema !== undefined,
    "Choose a schema for the table.",
  );
export type DataChannelAddress = z.infer<typeof dataChannelAddress>;
export const dataChannelIdPrefixes = {
  rdb: "dr-",
  schema: "ds-",
  table: "dt-",
  metric_view: "dmv-",
} as const;
export function isDataChannel(type: string) {
  return (
    type === "rdb" ||
    type === "schema" ||
    type === "table" ||
    type === "metric_view"
  );
}
export const rowAnchor = z
  .strictObject({
    columns: z
      .array(z.strictObject({ name: identifier, type: identifier }))
      .min(1)
      .max(32),
    values: z.array(z.string()).min(1).max(32),
  })
  .refine(
    (a) =>
      a.columns.length === a.values.length &&
      new Set(a.columns.map((c) => c.name)).size === a.columns.length,
  );
export type RowAnchor = z.infer<typeof rowAnchor>;
export const dataChannelCommands = {
  get: defineCommand({
    name: "dataChannel.get",
    description: "Read the current viewer's data channel comment count",
    input: dataChannelAddress.safeExtend({
      excludePrivateThreads: z.boolean().optional(),
    }),
    output: z.object({
      channelId: z.string().nullable(),
      canPost: z.boolean(),
      threadCount: z.int().nonnegative(),
      parents: z.array(
        z.object({
          kind: z.enum(["schema", "rdb"]),
          name: z.string(),
          channelId: z.string().nullable(),
        }),
      ),
    }),
    agentReadable: true,
  }),
  ensure: defineCommand({
    name: "dataChannel.ensure",
    description: "Resolve the channel for a first data channel comment",
    input: dataChannelAddress,
    output: z.object({ channelId: z.string() }),
    agentReadable: true,
  }),
};
