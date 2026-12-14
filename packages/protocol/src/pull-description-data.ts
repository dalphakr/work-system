import { z } from "zod";

const count = z.number().int().nonnegative();
const values = z.record(z.string(), z.json());
export const descriptionRowSampleLimit = 20;
export const privateDescriptionCounts = z.strictObject({
  tableCount: count,
  rowCount: count,
});
const target = z.strictObject({
  kind: z.enum(["table", "schema", "entity", "metric-view"]),
  name: z.string().min(1),
  schema: z.string().min(1).optional(),
  structure: z.string().optional(),
  rowCounts: z.strictObject({ added: count, modified: count, deleted: count }),
  rows: z
    .array(
      z.strictObject({
        before: values.nullable(),
        after: values.nullable(),
      }),
    )
    .max(descriptionRowSampleLimit),
});
export const descriptionDataSelections = z
  .array(
    z.strictObject({
      rdbId: z.uuid(),
      counts: privateDescriptionCounts,
      targets: z.array(target).min(1).optional(),
    }),
  )
  .min(1)
  .refine(
    (sources) =>
      new Set(sources.map(({ rdbId }) => rdbId)).size === sources.length,
    "Choose each database once.",
  );

export type DescriptionDataSelection = z.infer<
  typeof descriptionDataSelections
>[number];
