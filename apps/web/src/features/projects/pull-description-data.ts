import { isRowChange } from "@work-system/protocol/fold-row-change";
import {
  type DescriptionDataSelection,
  descriptionRowSampleLimit,
} from "@work-system/protocol/pull-description-data";
import { recordedTableDrop } from "@work-system/protocol/table-drop";
import type { Change } from "../structured-data/device-edits.ts";
import { dataPullDiffs } from "./data-pull-diff.ts";

export function pullDescriptionData({
  rdbId,
  visibility,
  changes,
  selectedTargetIds,
}: {
  rdbId: string;
  visibility: "public" | "private";
  changes: readonly Change[];
  selectedTargetIds: readonly string[];
}): DescriptionDataSelection | undefined {
  const selected = new Set(selectedTargetIds);
  const chosen = changes
    .filter((change) => change.rdbId === rdbId && selected.has(change.targetId))
    .sort((a, b) => a.seq - b.seq);
  if (!chosen.length) return undefined;
  const groups = dataPullDiffs(chosen, "");
  const counts = { tableCount: 0, rowCount: 0 };
  for (const { target } of groups) {
    if (target.kind === "table") counts.tableCount++;
    const { added, modified, deleted } = target.counts;
    counts.rowCount += added + modified + deleted;
  }
  if (visibility === "private") return { rdbId, counts };

  type Sample = NonNullable<
    DescriptionDataSelection["targets"]
  >[number]["rows"];
  const byTarget = new Map<string, Sample>();
  for (const change of chosen) {
    let sample = byTarget.get(change.targetId);
    if (!sample) {
      sample = [];
      byTarget.set(change.targetId, sample);
    }
    if (sample.length >= descriptionRowSampleLimit) continue;
    if (isRowChange(change)) {
      sample.push({
        before: change.op === "insert" ? null : change.before,
        after: change.op === "delete" ? null : change.after,
      });
    } else {
      const drop = recordedTableDrop.safeParse(change).data;
      if (drop?.keptValues.kind === "rows")
        for (const { values } of drop.keptValues.rows.slice(
          0,
          descriptionRowSampleLimit - sample.length,
        ))
          sample.push({ before: values, after: null });
    }
  }
  return {
    rdbId,
    counts,
    targets: groups.map(({ target, structure }) => ({
      kind: target.kind,
      name: target.name,
      schema:
        target.schemaName ??
        (target.kind === "schema" ? target.name : undefined),
      structure: structure?.sql,
      rowCounts: target.counts,
      rows: byTarget.get(target.id) ?? [],
    })),
  };
}
