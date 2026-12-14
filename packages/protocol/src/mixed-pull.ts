import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataOnlyPullInput, dataUploadReceipt } from "./data-pulls.ts";
import { pullCommands } from "./projects.ts";

export const createMixed = defineCommand({
  name: "projects.pull.createMixed",
  description:
    "Open a file pull request with the selected device data revision",
  input: pullCommands.create.input.strict().extend({
    id: z.uuidv7(),
    requestId: z.uuidv7(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    dataChanges: dataOnlyPullInput.shape.data_changes,
    recordingProofs: dataOnlyPullInput.shape.recordingProofs,
  }),
  output: z.strictObject({
    pullId: z.uuid(),
    headSha: z.string(),
    dataUpload: dataUploadReceipt,
  }),
});

export const attachFiles = defineCommand({
  name: "projects.pull.attachFiles",
  description:
    "Attach a pushed file head and optional device changes to the existing data pull request",
  input: z
    .strictObject({
      pullId: z.uuid(),
      issueId: z.uuid(),
      requestId: createMixed.input.shape.requestId,
      headSha: createMixed.input.shape.headSha,
      expectedDataVersion: z.number().int().positive(),
      dataChanges: createMixed.input.shape.dataChanges.optional(),
      recordingProofs: createMixed.input.shape.recordingProofs,
    })
    .refine(
      (i) => !i.recordingProofs || !!i.dataChanges,
      "Recording proofs require data changes.",
    ),
  output: z.strictObject({
    pullId: z.uuid(),
    headSha: z.string(),
    dataVersion: z.number().int().positive(),
    number: z.number().int().positive(),
    dataUpload: dataUploadReceipt.optional(),
  }),
});
