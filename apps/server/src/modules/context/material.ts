import type { ContextFact } from "@work-system/db/schema/context";
import type { CommandContext } from "../../registry.ts";
import { maxDeliveredIds } from "./budget.ts";
import type { Post } from "./data.ts";
import { evidencePreview } from "./evidence-text.ts";
import { personalExtracts } from "./extracts.ts";
import { candidates, project } from "./grounded-memory.ts";
import { eligible, maySummarize, version } from "./memory-sources.ts";
import { manualDependency } from "./projection.ts";
import { rangeBudget, rangePriority } from "./range-budget.ts";
import {
  attr,
  digest,
  type Piece,
  postPiece,
  wrapped,
} from "./representation.ts";
import { importance, type Part, type Slice } from "./scope.ts";
import { segmentSummaries } from "./segments.ts";
import type { Frame } from "./share-graph.ts";
import {
  bodySummary,
  covered,
  savedSummaries,
  threadSummaries,
} from "./summaries.ts";

export type Parts = Record<Part, Piece[]>;
type Cache = Awaited<ReturnType<typeof threadSummaries>>;
type Summary = {
  ids: string[];
  text: string;
  edited?: boolean;
  manual?: string;
  facts?: ContextFact[];
};

function large(rows: Post[]) {
  return (
    rows.length > 30 || rows.reduce((n, p) => n + p.body.length, 0) > 24000
  );
}

// Load edits for direct anchors even below the threshold. A whole-branch
// refresh is only safe when no public descendant was excluded from that slice.
function wholeDiscussion(slice: Slice, posts: Post[]) {
  if (slice.role !== "following" && slice.role !== "recent") return false;
  const ids = new Set(slice.rows.map((p) => p.id));
  return (
    !ids.has(slice.anchor.id) &&
    posts.every(
      (p) => !eligible(p) || !p.path.includes(slice.anchor.id) || ids.has(p.id),
    )
  );
}

function summaryPiece(
  rows: Post[],
  text: string,
  anchor: Post,
  revision?: Date | null,
) {
  return wrapped(
    `<following summarized="true" thread="${attr(anchor.id)}" first="${attr(rows[0]?.id ?? "")}" last="${attr(rows.at(-1)?.id ?? "")}">\n`,
    text,
    "\n</following>",
    {
      kind: "summary",
      summarized: true,
      ids: rows.map((p) => p.id),
      priority: rangePriority,
      version: digest([rows.map(version), revision]),
    },
  );
}

function applySummaries(
  summaries: Summary[],
  rows: Post[],
  anchor: Post,
  replacements: Map<string, Piece>,
  coveredIds: Set<string>,
  preview?: boolean,
  revision?: Date | null,
) {
  const byId = new Map(rows.map((p) => [p.id, p]));
  for (const summary of summaries) {
    const ids = new Set(summary.ids);
    if (!summary.text || !ids.size || ids.size !== summary.ids.length) continue;
    const selected = summary.ids.flatMap((id) => byId.get(id) ?? []);
    if (
      selected.length !== ids.size ||
      selected.some((p) => !eligible(p) || coveredIds.has(p.id))
    )
      continue;
    const first = selected[0];
    if (!first) continue;
    replacements.set(first.id, {
      ...summaryPiece(selected, summary.text, anchor, revision),
      ...(preview && { previewText: evidencePreview(summary) }),
      excerptKind: summary.edited ? "edited" : "summary",
      ...(summary.edited && {
        edit: manualDependency("following", anchor.id, summary.text, revision),
      }),
      at: revision?.toISOString(),
    });
    for (const id of ids) coveredIds.add(id);
  }
}

function useWhole(
  cache: Cache,
  slice: Slice,
  replacements: Map<string, Piece>,
  coveredIds: Set<string>,
  preview?: boolean,
) {
  const saved = cache.get(slice.anchor.id);
  if (!saved?.followingSummary || !covered(saved, slice.rows)) return false;
  applySummaries(
    [
      {
        ids: saved.coveredIds,
        text: saved.followingSummary,
        edited: !!saved.followingEditedBy,
        facts: saved.followingMemory?.facts,
        manual: saved.followingManual?.text,
      },
    ],
    slice.rows,
    slice.anchor,
    replacements,
    coveredIds,
    preview,
    saved.followingUpdatedAt,
  );
  return true;
}

export async function materialize(
  ctx: CommandContext,
  frame: Frame,
  deadline: number,
  options: {
    budget: number;
    frames?: number;
    viewing?: boolean;
    preview?: boolean;
    allowWork: boolean;
    prefix?: Piece[];
  },
) {
  const { channel, posts, current: target, slices, direct } = frame;
  const result: Parts = { preceding: [], body: [], following: [] };
  const skipped = { preceding: 0, body: 0, following: 0 };
  const leftOut = new Set<string>();
  const capacity = Math.floor(maxDeliveredIds / (options.frames ?? 1));
  const oversized =
    !options.viewing &&
    slices.reduce((n, s) => n + s.rows.length, 0) +
      (options.prefix?.reduce((n, p) => n + p.ids.length, 0) ?? 0) >
      capacity;
  const replacements = new Map<string, Piece>();
  const coveredIds = new Set<string>();
  const targets = new Set<Post>();
  const bodyIds = new Set<string>();
  const followingIds = new Set<string>();
  const whole = new Set<Slice>();
  const canGenerate =
    options.allowWork && deadline > Date.now() && maySummarize(channel);
  let reserve: ReturnType<typeof rangeBudget> | undefined;
  const fits = (rows: Post[]) => {
    if (options.viewing) return true;
    reserve ??= rangeBudget(frame, options.budget, options.prefix);
    return reserve(rows);
  };
  let allowance = canGenerate ? Math.floor(options.budget / 4000) : 0;
  if (target) targets.add(target);
  for (const slice of slices) {
    if (slice.role === "following" || slice.role === "recent") {
      targets.add(slice.anchor);
      if (wholeDiscussion(slice, posts)) whole.add(slice);
    }
    for (const row of slice.rows)
      if (eligible(row) && row.body.length > 12000) targets.add(row);
  }
  // Body work for the direct post comes first. A long reply that is going
  // into a discussion summary must never also get an individual model call.
  for (const slice of [...slices].sort(
    (a, b) => Number(b.role === "current") - Number(a.role === "current"),
  )) {
    if (!allowance) break;
    const bodyTarget =
      slice.role === "root" ||
      slice.role === "current" ||
      slice.role === "parent";
    if (
      bodyTarget &&
      slice.anchor.body.length > 12000 &&
      eligible(slice.anchor) &&
      (options.viewing || !slice.anchor.editedAt)
    ) {
      bodyIds.add(slice.anchor.id);
      allowance--;
    }
    if (
      !oversized &&
      whole.has(slice) &&
      large(slice.rows.filter(eligible)) &&
      (options.viewing || slice.role === "following") &&
      allowance &&
      eligible(slice.anchor) &&
      fits(slice.rows.filter(eligible))
    ) {
      followingIds.add(slice.anchor.id);
      allowance--;
    }
  }
  const cache = await threadSummaries(ctx, posts, [...targets], deadline, {
    bodyIds,
    followingIds,
  });
  const path: Post[] = [];
  const groups: Array<Pick<Slice, "anchor" | "rows" | "role">> = [];
  for (const slice of slices) {
    if (whole.has(slice)) {
      const saved = cache.get(slice.anchor.id);
      const reusable = !oversized || !!saved?.followingEditedBy;
      if (
        reusable &&
        useWhole(cache, slice, replacements, coveredIds, options.preview)
      ) {
        if (!oversized) continue;
      } else if (followingIds.has(slice.anchor.id)) continue;
    }
    if (slice.role === "path") path.push(...slice.rows);
    if (
      slice.role === "prior" ||
      slice.role === "following" ||
      slice.role === "recent"
    )
      groups.push(slice);
  }
  // Long single-child paths form one disjoint slice, never N nested
  // "following" jobs. Root and immediate parent are separate raw pieces.
  const root = posts.find((p) => p.id === target?.rootId);
  if (root && path.length)
    groups.unshift({ anchor: root, rows: path, role: "path" });
  for (const group of groups) {
    if (!maySummarize(channel)) break;
    if (!eligible(group.anchor) || !large(group.rows)) continue;
    const crowded = group.rows.filter((p) => importance(p.body)).length > 12;
    const selected = group.rows
      .slice(0, -2)
      .filter(
        (p) =>
          eligible(p) &&
          !coveredIds.has(p.id) &&
          !p.sourceThreadId &&
          !direct.has(p.id) &&
          (!importance(p.body) || crowded) &&
          !bodySummary(cache.get(p.id), p),
      );
    if (!large(selected)) continue;
    if (oversized) {
      // A rollup covering more sources than the receipt can represent would
      // be dropped in its entirety. Select literal, attributed evidence from
      // this disjoint public range, without storing or ranking the full set.
      const projection = project(
        candidates(selected),
        Math.max(480, Math.min(2600, Math.floor(options.budget / 3))),
      );
      const cited = new Set(projection.facts.map((fact) => fact.id));
      const represented = selected.filter((p) => cited.has(p.id));
      const first = represented[0];
      if (!first) continue;
      replacements.set(
        first.id,
        wrapped(
          `<following summarized="true" coverage="selected" thread="${attr(group.anchor.id)}">\n`,
          projection.text,
          "\n</following>",
          {
            kind: "summary",
            summarized: true,
            excerptKind: "summary",
            priority: rangePriority,
            ids: represented.map((p) => p.id),
            selectedFacts: projection.facts,
            ...(options.preview && {
              previewText: evidencePreview({ ...projection, ids: [...cited] }),
            }),
            version: digest(represented.map(version)),
          },
        ),
      );
      for (const row of selected) {
        coveredIds.add(row.id);
        if (!cited.has(row.id)) leftOut.add(row.id);
      }
      continue;
    }
    const generate =
      allowance &&
      (options.viewing || group.role !== "recent") &&
      fits(selected);
    const summaries = await segmentSummaries(
      ctx,
      group.anchor,
      selected,
      generate ? deadline : 0,
    );
    applySummaries(
      summaries,
      selected,
      group.anchor,
      replacements,
      coveredIds,
      options.preview,
    );
    if (generate) allowance--;
  }
  const privateRows =
    options.viewing || !options.allowWork
      ? []
      : slices.flatMap((s) =>
          ["path", "prior", "following", "recent"].includes(s.role)
            ? s.rows.filter(
                (p) =>
                  !p.deletedAt &&
                  !p.sourceThreadId &&
                  (!p.public || !maySummarize(channel)),
              )
            : [],
        );
  if (privateRows.length >= 12 && large(privateRows)) {
    const selected = personalExtracts(privateRows, options.budget);
    if (selected.size) {
      for (const row of privateRows) {
        coveredIds.add(row.id);
        const excerpt = selected.get(row.id);
        if (excerpt) replacements.set(row.id, excerpt);
        else leftOut.add(row.id);
      }
    }
  }
  for (const { part, role, rows } of slices) {
    for (const p of rows) {
      if (leftOut.has(p.id)) skipped[part]++;
      const summary = replacements.get(p.id);
      if (summary) result[part].push(summary);
      if (coveredIds.has(p.id)) continue;
      const cached = cache.get(p.id);
      const body =
        role === "later" ||
        (!options.viewing && p.editedAt && !cached?.bodyEditedBy)
          ? null
          : bodySummary(cached, p);
      const piece = postPiece(p, role, {
        summary: body,
        revision: body ? cached?.bodyUpdatedAt : null,
        edited: !!cached?.bodyEditedBy,
        direct: direct.has(p.id),
        visibleIds: frame.visibleIds,
      });
      if (options.preview && body && !cached?.bodyEditedBy)
        piece.previewText = evidencePreview({
          text: body,
          ids: piece.ids,
          facts: cached?.bodyMemory?.facts,
        });
      if (body && cached?.bodyEditedBy)
        piece.edit = manualDependency("body", p.id, body, cached.bodyUpdatedAt);
      result[part].push(piece);
    }
  }
  return {
    result,
    skipped,
    summaries: savedSummaries(
      target ? cache.get(target.id) : undefined,
      target,
      posts,
    ),
  };
}
