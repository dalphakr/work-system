import { z } from "zod";

const column = z.string().min(1).max(63);
export const reviewDataComments = z
  .array(
    z.strictObject({
      body: z.string().trim().min(1).max(64000),
      data_anchor: z.strictObject({
        changeId: z.uuid(),
        column: column.optional(),
      }),
    }),
  )
  .max(100);

export const savedDataComment = z.strictObject({
  threadId: z.uuid(),
  body: z.string(),
  data_anchor: z.strictObject({
    changeId: z.uuid(),
    rdb: z.string(),
    schema: z.string(),
    table: z.string(),
    primaryKey: z.record(z.string(), z.json()),
    column: column.optional(),
    newValue: z.json(),
  }),
});
