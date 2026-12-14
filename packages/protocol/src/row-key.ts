import { z } from "zod";

export const sqlCell = z.strictObject({
  type: z.string().min(1),
  text: z.string().nullable(),
});

export const insertRowKey = z
  .strictObject({
    kind: z.enum(["primary", "unique"]),
    columns: z
      .array(
        z.strictObject({ name: z.string().min(1), type: z.string().min(1) }),
      )
      .min(1),
    newValues: z.array(sqlCell).min(1),
  })
  .refine(
    ({ kind, columns, newValues }) =>
      columns.length === newValues.length &&
      new Set(columns.map((c) => c.name)).size === columns.length &&
      columns.every(
        (c, i) =>
          c.type === newValues[i]?.type &&
          (kind !== "primary" || newValues[i]?.text !== null),
      ),
    "Provide one typed value for each ordered key column.",
  );

const priorKey = z.strictObject({
  kind: insertRowKey.shape.kind,
  columns: insertRowKey.shape.columns,
  oldValues: z.array(sqlCell).min(1),
});
export const oldRowKey = priorKey.refine(
  (k) =>
    insertRowKey.safeParse({
      kind: k.kind,
      columns: k.columns,
      newValues: k.oldValues,
    }).success,
  "Provide the previous ordered key.",
);
export const updatedRowKey = priorKey
  .extend({
    newValues: z.array(sqlCell).min(1),
  })
  .refine(
    (k) =>
      oldRowKey.safeParse({
        kind: k.kind,
        columns: k.columns,
        oldValues: k.oldValues,
      }).success &&
      insertRowKey.safeParse({
        kind: k.kind,
        columns: k.columns,
        newValues: k.newValues,
      }).success,
    "Provide both ordered keys.",
  );
