import { z } from "zod";
import { defineCommand } from "./command.ts";
import { dataHistoryEntry } from "./data-history.ts";
import { dataChange } from "./data-pulls.ts";
import {
  initialRecordingProof,
  movedRecordingProof,
  recordingProof,
} from "./recording-proof.ts";
import { tableCalculationProof } from "./table-create.ts";

export { recordingProof } from "./recording-proof.ts";

import { sqlCell } from "./row-key.ts";

const requestId = z.uuidv7();
const branch = z.union([z.literal("original"), z.uuid()]);
const movementSide = z.strictObject({
  branch,
  baseHash: z.hash("sha256"),
  finalOrder: z.array(
    z.strictObject({
      id: z.uuid(),
      version: z.int().positive(),
      seq: z.int().nonnegative(),
      targetId: z.uuidv7(),
    }),
  ),
});
export const attestMovedRecordings = defineCommand({
  name: "data.attestMovedRecordings",
  description:
    "Bind verified Agent recordings to a member-confirmed branch move",
  input: z.strictObject({
    requestId,
    rdb: z.uuid(),
    expectedWorkspaceId: z.uuid(),
    expectedMemberId: z.string().min(1),
    source: movementSide,
    destination: movementSide,
    destinationWitnesses: z
      .array(
        z.strictObject({
          change: dataChange,
          proof: recordingProof.optional(),
        }),
      )
      .optional(),
    recordings: z
      .array(
        z.strictObject({
          from: z.enum(["source", "destination"]),
          change: dataChange,
          proof: recordingProof,
        }),
      )
      .min(1),
  }),
  output: z.strictObject({
    requestId,
    planHash: z.hash("sha256"),
    recordingProofs: z.record(z.uuid(), movedRecordingProof),
  }),
});
// Used by the device before committing a response for its confirmed plan.
// The MAC is checked on the server every time the proof is consumed.
export function matchesRecordingMove(
  proof: string,
  requestId: string,
  planHash: string,
  branch: string,
) {
  if (!movedRecordingProof.safeParse(proof).success) return false;
  const parts = proof.split(".");
  return parts[2] === requestId && parts[3] === branch && parts[4] === planHash;
}
export const attestRecordedChange = defineCommand({
  name: "data.attestRecordedChange",
  description:
    "Attest a final branch row change recorded by the device's delegated Agent",
  input: z.strictObject({
    change: dataChange,
    branch: branch.optional(),
    calculationProof: tableCalculationProof.optional(),
  }),
  output: z.strictObject({ proof: initialRecordingProof }),
});
export const acceptedApplyChanges = z.array(
  z.object({
    id: z.uuid(),
    version: z.number().int().positive(),
    originalRowId: z.uuid().optional(),
  }),
);

export const applyDeletion = z.strictObject({
  kind: z.enum(["table", "schema"]),
  name: z.string().min(1),
  target: z.string().min(1).optional(),
});

export const applyDeletionNames = z.array(z.string()).max(10000);

export function applyDeletionsConfirmed(
  deletions: readonly z.output<typeof applyDeletion>[],
  names: readonly string[] | undefined,
) {
  return (
    deletions.length === (names?.length ?? 0) &&
    deletions.every(({ name }, index) => name === names?.[index])
  );
}

const applyDeletions = z.array(applyDeletion).min(1);
export function dataApplyDeletions(
  command: string,
  effect: Record<string, unknown>,
) {
  if (command !== "data.apply") return;
  return applyDeletions.safeParse(effect.deletions).data;
}

export const applyStructurePreview = z.strictObject({
  targetKind: z.enum(["schema", "table"]),
  schemaName: z.string().min(1),
  tableName: z.string().min(1).optional(),
  kind: z.enum([
    "create",
    "rename",
    "drop",
    "addColumn",
    "alterColumn",
    "narrowColumn",
    "dropColumn",
    "comment",
    "indexCreate",
    "indexDrop",
    "replace",
  ]),
  before: z.json(),
  after: z.json(),
});

export const applyBackfillPreview = z
  .strictObject({
    id: z.uuid(),
    schema: z.string().min(1),
    table: z.string().min(1),
    column: z.string().min(1),
    count: z.int().positive(),
    sample: z
      .array(
        z.strictObject({
          key: z.record(z.string(), sqlCell),
          value: sqlCell,
        }),
      )
      .max(5),
  })
  .refine(({ count, sample }) => sample.length === Math.min(count, 5));

export const dataApply = defineCommand({
  name: "data.apply",
  description:
    "Apply the selected original-branch changes to a database with review disabled",
  input: z.strictObject({
    requestId,
    recordingProofs: z.record(z.uuid(), recordingProof).optional(),
    rdb: z.string().min(1),
    dataChanges: z.array(dataChange).min(1).max(10000),
  }),
  output: z.discriminatedUnion("state", [
    z.object({
      state: z.literal("applied"),
      requestId,
      history: dataHistoryEntry,
      accepted: acceptedApplyChanges,
    }),
    z.object({
      state: z.literal("conflicts"),
      requestId,
      conflicts: z.array(z.object({ id: z.uuid(), reason: z.string() })).min(1),
    }),
  ]),
});

export const rowConflictDetail = z.strictObject({
  kind: z.enum([
    "update_update",
    "delete_update",
    "identity_unverified",
    "key_occupied",
    "unclassified",
  ]),
  choices: z.array(z.enum(["keep_original", "keep_mine"])),
  columns: z.array(
    z.strictObject({
      name: z.string(),
      current: sqlCell,
      recorded: sqlCell,
      mine: sqlCell.nullable(),
    }),
  ),
});

export const getApplyConflict = defineCommand({
  name: "data.getApplyConflict",
  description:
    "Inspect a current row conflict for this member's original apply request",
  input: dataApply.input.omit({ recordingProofs: true }).extend({
    changeId: z.uuid(),
    includeKeyConflict: z.literal(true).optional(),
  }),
  output: rowConflictDetail.extend({
    id: z.uuid(),
    version: z.int().positive(),
    stamp: z.string().regex(/^[a-f0-9]{64}$/),
  }),
});

export const getApplyReceipt = defineCommand({
  name: "data.getApplyReceipt",
  description:
    "Read the committed result for this member’s exact original apply request",
  input: dataApply.input,
  output: z.object({ receipt: dataApply.output.nullable() }),
});
