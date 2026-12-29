import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  dataChange,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import {
  attachedDevicePullReceipt,
  deviceChangeScope,
} from "@work-system/protocol/device-data";
import { z } from "zod";
import { LocalCommandError } from "../../features/local/client.ts";
import { tabletRequest } from "../git/disk.ts";

export const identity = deviceChangeScope
  .pick({ expectedMemberId: true, expectedWorkspaceId: true })
  .strip();
export type Identity = z.output<typeof identity>;
export type Change = z.output<typeof dataChange>;
const revisionMessage =
  "Local changes have changed. Review the selection again.";
export const conflict = (message = revisionMessage) =>
  new LocalCommandError("conflict", message);
export class JournalRevisionChanged extends LocalCommandError {
  constructor() {
    super("conflict", revisionMessage);
  }
}
export const wrongAccount = () =>
  new LocalCommandError("wrong_account", "The workspace account changed.");
const invalidStore = () =>
  new LocalCommandError(
    "invalid_store",
    "Couldn't read the saved data changes on this iPad.",
  );
const branchId = z.union([z.literal("original"), z.uuid()]);
const fingerprint = z.hash("sha256");
const requestId = z.uuidv7();
const apply = z.strictObject({
  requestId,
  fingerprint,
  rdb: z.uuid(),
  targets: z.array(z.uuidv7()).min(1),
  changes: z.array(dataChange).min(1),
  redelivered: z.boolean(),
  state: z.enum([
    "pending",
    "applied",
    "conflicts",
    "review_required",
    "rejected",
  ]),
  conflicts: z.array(z.uuid()),
});
const upload = z.strictObject({
  requestId,
  fingerprint,
  branch: z.uuid(),
  attemptId: z.uuidv7().optional(),
  pullRequestId: z.uuid().optional(),
  destination: z.enum([
    "create_pull_request",
    "add_to_pull_request",
    "create_mixed_pull_request",
    "attach_files_to_pull_request",
    "publish_private_pull_request",
  ]),
  changes: z.array(dataChange),
  receipt: dataUploadReceipt.optional(),
  attachment: attachedDevicePullReceipt.optional(),
  redelivered: z.boolean(),
});
const schema = z.strictObject({
  version: z.literal(1),
  ...identity.shape,
  rows: z.array(z.strictObject({ branch: branchId, change: dataChange })),
  edits: z.array(
    z.strictObject({
      requestId,
      fingerprint,
      changeCount: z.int().nonnegative(),
    }),
  ),
  applies: z.array(apply),
  uploads: z.array(upload),
  origins: z.array(
    z.strictObject({
      threadId: z.uuid(),
      issueId: z.uuid(),
      fingerprint,
      selection: fingerprint.optional(),
      confirmed: z.boolean(),
    }),
  ),
});
export type Journal = z.output<typeof schema>;
export type Upload = z.output<typeof upload>;
export type Apply = z.output<typeof apply>;

// Match the desktop digest exactly, including JSON's treatment of numeric keys.
function orderedJson(value: unknown) {
  return JSON.stringify(value, (_, field: unknown) =>
    field && typeof field === "object" && !Array.isArray(field)
      ? Object.fromEntries(
          Object.entries(field).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : field,
  );
}
export function deviceChangeDigest(value: unknown) {
  return bytesToHex(sha256(new TextEncoder().encode(orderedJson(value))));
}
export function sameValue(a: unknown, b: unknown) {
  return orderedJson(a) === orderedJson(b);
}

const envelope = z.object({
  workspaceId: z.string(),
  memberId: z.string(),
  revision: z.string().min(1).nullable(),
  value: z.unknown(),
});
function checkReply(raw: unknown, id: Identity) {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw invalidStore();
  const { data } = parsed;
  if (
    data.memberId !== id.expectedMemberId ||
    data.workspaceId !== id.expectedWorkspaceId
  )
    throw wrongAccount();
  return data;
}

function validate(db: Journal, id: Identity) {
  if (
    db.expectedMemberId !== id.expectedMemberId ||
    db.expectedWorkspaceId !== id.expectedWorkspaceId
  )
    throw wrongAccount();
  const member = (c: Change) =>
    c.recordedBy === id.expectedMemberId && c.recordedAgent === null;
  const unique = (values: string[]) => new Set(values).size === values.length;
  const live = new Map(db.rows.map((row) => [row.change.id, row]));
  // A pending body must still be backed by the exact live versions. A corrupt
  // or displaced body must never be sent under the current account.
  function backed(branch: string, change: Change) {
    const row = live.get(change.id);
    return (
      row?.branch === branch &&
      row.change.rdbId === change.rdbId &&
      row.change.targetId === change.targetId &&
      row.change.version === change.version &&
      sameValue({ ...row.change, seq: change.seq }, change)
    );
  }
  if (
    live.size !== db.rows.length ||
    !unique(db.edits.map((r) => r.requestId)) ||
    !unique(db.origins.map((r) => r.threadId)) ||
    !unique(db.applies.map((r) => r.requestId)) ||
    !unique(db.uploads.map((r) => r.requestId)) ||
    !unique(db.uploads.map((r) => r.fingerprint)) ||
    db.rows.some((r) => !member(r.change)) ||
    db.applies.some((a) => {
      const targets = new Set(a.targets);
      return (
        !unique(a.changes.map((c) => c.id)) ||
        a.changes.some(
          (c) =>
            !member(c) ||
            c.rdbId !== a.rdb ||
            !targets.has(c.targetId) ||
            (a.state === "pending" && !backed("original", c)),
        )
      );
    }) ||
    db.uploads.some(
      (u) =>
        !unique(u.changes.map((c) => c.id)) ||
        u.changes.some((c) => !member(c) || !backed(u.branch, c)) ||
        !!u.receipt === !!u.changes.length ||
        (u.receipt && u.receipt.requestId !== u.requestId) ||
        (u.attachment && !sameValue(u.attachment.dataUpload, u.receipt)),
    )
  )
    throw invalidStore();
}

// Every operation works on its own snapshot. Never replay a failed write on
// another revision. Server acknowledgements reopen the journal separately so
// edits made during a delayed response survive.
export async function openJournal(id: Identity, signal?: AbortSignal) {
  async function read() {
    signal?.throwIfAborted();
    const raw = await tabletRequest<unknown>("journal", id, signal);
    signal?.throwIfAborted();
    return checkReply(raw, id);
  }
  const { revision, value } = await read();
  if ((revision === null) !== (value === null)) throw invalidStore();
  const result = schema.safeParse(
    value === null
      ? {
          version: 1,
          ...id,
          rows: [],
          edits: [],
          applies: [],
          uploads: [],
          origins: [],
        }
      : value,
  );
  if (!result.success) throw invalidStore();
  const db = result.data;
  validate(db, id);
  return {
    db,
    id,
    signal,
    reopen: () => openJournal(id, signal),
    async unchanged() {
      if ((await read()).revision !== revision)
        throw new JournalRevisionChanged();
    },
    async save() {
      signal?.throwIfAborted();
      if (!schema.safeParse(db).success) throw invalidStore();
      validate(db, id);
      const raw = await tabletRequest<unknown>(
        "journal",
        { ...id, expectedRevision: revision, value: db },
        signal,
      );
      signal?.throwIfAborted();
      const saved = checkReply(raw, id);
      if (!saved.revision || saved.revision === revision) throw conflict();
    },
  };
}
export type Transaction = Awaited<ReturnType<typeof openJournal>>;

export function storedReceipt(
  db: Journal,
  requestId: string,
  fingerprint: string,
) {
  const saved = db.edits.find((r) => r.requestId === requestId);
  if (!saved) return;
  if (saved.fingerprint !== fingerprint)
    throw conflict("This request ID already identifies a different edit.");
  return { changeCount: saved.changeCount };
}
export async function saveCount(
  tx: Transaction,
  requestId: string,
  fingerprint: string,
  changeCount: number,
) {
  tx.db.edits.push({ requestId, fingerprint, changeCount });
  await tx.save();
  return { changeCount };
}
export function pendingChangeIds(db: Journal) {
  const ids = new Set<string>();
  for (const row of [
    ...db.applies.filter((a) => a.state === "pending"),
    ...db.uploads,
  ]) {
    for (const c of row.changes) ids.add(c.id);
  }
  return ids;
}
export function clearAcceptedChanges(
  db: Journal,
  branch: string,
  accepted: Change[],
) {
  const exact = new Map(accepted.map((c) => [c.id, c]));
  db.rows = db.rows.filter(({ branch: side, change }) => {
    const ack = exact.get(change.id);
    return (
      side !== branch ||
      !ack ||
      ack.rdbId !== change.rdbId ||
      ack.version !== change.version
    );
  });
}
