import type { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import {
  attestMovedRecordings,
  matchesRecordingMove,
} from "@work-system/protocol/data-apply";
import { dataChange } from "@work-system/protocol/data-pulls";
import type { moveDeviceChanges } from "@work-system/protocol/device-data";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import type { z } from "zod";
import { deviceTableKey } from "./device-data-changes.ts";
import { LocalError } from "./http.ts";
import { hash } from "./projects.ts";

type Move = z.infer<typeof attestMovedRecordings.input>;
type Change = z.infer<typeof dataChange>;
const conflict = (message: string) => new LocalError("conflict", message, 409);
// Row changes and column additions name the physical table they change.
function physicalTable(c: Change) {
  if (isRowChange(c))
    return c.relationOid === undefined
      ? undefined
      : deviceTableKey({ ...c, relationOid: c.relationOid });
  const addition = recordedColumnAdd.safeParse(c);
  if (addition.success)
    return deviceTableKey({
      ...addition.data,
      relationOid: addition.data.after.relationOid,
    });
}
const order = (rows: Change[]) =>
  rows.map(({ id, version, seq, targetId }) => ({
    id,
    version,
    seq,
    targetId,
  }));

export function recordingMoveRequest(
  db: DatabaseSync,
  args: z.infer<typeof moveDeviceChanges>,
  source: Change[],
  destination: Change[],
  remaining: Change[],
  final: Change[],
) {
  const originals = new Map([
    ...source.map((c) => [c.id, "source"] as const),
    ...destination.map((c) => [c.id, "destination"] as const),
  ]);
  const lookup = db.prepare(
    "SELECT c.data,c.branch,p.proof FROM working_data_changes c LEFT JOIN data_recording_proofs p ON p.change_id=c.id AND p.version=json_extract(c.data,'$.version') WHERE c.id=? AND c.rdb_id=?",
  );
  const branches = { source: args.branch, destination: args.destinationBranch };
  function saved(id: string, side: keyof typeof branches) {
    const raw = lookup.get(id, args.rdb);
    if (raw?.branch !== branches[side] || typeof raw.data !== "string")
      throw conflict("The recording changed. Review the move again.");
    const change = dataChange.parse(JSON.parse(raw.data));
    if (change.recordedAgent !== null && typeof raw.proof !== "string")
      throw conflict("The Agent recording proof is missing for this version.");
    return {
      change,
      ...(typeof raw.proof === "string" && { proof: raw.proof }),
    };
  }
  const recordings: Move["recordings"] = [];
  const witnesses = new Map<
    string,
    NonNullable<Move["destinationWitnesses"]>[number]
  >();
  const targets = new Map<string, Change>();
  const ambiguous = new Set<string>();
  for (const c of destination) {
    if (!isRowChange(c) || c.relationOid === undefined) continue;
    const key = deviceTableKey({ ...c, relationOid: c.relationOid });
    const existing = targets.get(key);
    if (existing && existing.targetId !== c.targetId) ambiguous.add(key);
    else if (!existing) targets.set(key, c);
  }
  for (const [side, rows] of [
    ["source", remaining],
    ["destination", final],
  ] as const) {
    for (const c of rows) {
      if (c.recordedAgent === null) continue;
      const from = originals.get(c.id);
      if (!from) throw conflict("The original Agent recording is missing.");
      const { change, proof } = saved(c.id, from);
      if (
        !proof ||
        canonicalJson({ ...change, seq: c.seq, targetId: c.targetId }) !==
          canonicalJson(c)
      )
        throw conflict("This move would change the Agent recording.");
      if (
        side === from &&
        change.seq === c.seq &&
        change.targetId === c.targetId
      )
        continue;
      if (change.targetId !== c.targetId) {
        const key = physicalTable(c);
        const evidence = key && !ambiguous.has(key) && targets.get(key);
        if (
          !evidence ||
          evidence.targetId !== c.targetId ||
          from !== "source" ||
          side !== "destination"
        )
          throw conflict(
            "The signed target needs an existing destination table.",
          );
        witnesses.set(evidence.id, saved(evidence.id, "destination"));
      }
      recordings.push({ from, change, proof });
    }
  }
  if (!recordings.length) return;
  const plan = attestMovedRecordings.input.parse({
    rdb: args.rdb,
    requestId: args.requestId,
    expectedMemberId: args.expectedMemberId,
    expectedWorkspaceId: args.expectedWorkspaceId,
    source: {
      branch: args.branch,
      baseHash: args.baseHash,
      finalOrder: order(remaining),
    },
    destination: {
      branch: args.destinationBranch,
      baseHash: args.destinationHash,
      finalOrder: order(final),
    },
    recordings,
    ...(witnesses.size && { destinationWitnesses: [...witnesses.values()] }),
  });
  return plan;
}

export async function attestMove(
  plan: Move,
  send: (name: string, body: unknown) => Promise<unknown>,
) {
  const result = attestMovedRecordings.output.parse(
    await send(attestMovedRecordings.name, plan),
  );
  const planHash = hash(canonicalJson(plan));
  const finalBranches = new Map(
    [plan.source, plan.destination].flatMap((side) =>
      side.finalOrder.map((c) => [c.id, side.branch] as const),
    ),
  );
  if (
    result.requestId !== plan.requestId ||
    result.planHash !== planHash ||
    Object.keys(result.recordingProofs).length !== plan.recordings.length ||
    plan.recordings.some(({ change }) => {
      const proof = result.recordingProofs[change.id],
        branch = finalBranches.get(change.id);
      return (
        !proof ||
        !branch ||
        !matchesRecordingMove(proof, plan.requestId, planHash, branch)
      );
    })
  )
    throw conflict("The server did not attest this exact move.");
  return result.recordingProofs;
}
