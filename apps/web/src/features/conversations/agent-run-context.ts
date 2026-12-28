import { localRunJournal } from "@work-system/protocol/agent-runs";
import type {
  WorkLogContextSent,
  WorkLogContextSource,
} from "@work-system/ui/patterns/agent/work-log-context";
import type { z } from "zod";

type JournalPage = z.output<typeof localRunJournal>;
type JournalRow = JournalPage["items"][number];
type Receipt = NonNullable<JournalRow["contextReceipt"]>;
const counts = localRunJournal.shape.items.element.shape.contextReceipt
  .unwrap()
  .pick({
    state: true,
    mode: true,
    parts: true,
    sharedOriginals: true,
    leftOutCount: true,
    threadCount: true,
    summarizedCount: true,
    omittedCount: true,
  });

/** The shared query cache may receive older responses with private fields. */
export function passiveJournal({
  run,
  items,
  nextCursor,
  hasMore,
}: JournalPage) {
  return {
    run,
    nextCursor,
    hasMore,
    items: run?.logsVisible
      ? items.map<RunRecord>(
          ({ entry, cursor, resolution, contextReceipt }) => {
            const record = { cursor, resolution };
            if (entry.kind !== "context") return { ...record, entry };
            const receipt = contextReceipt && counts.parse(contextReceipt);
            if (receipt?.state === "included") receipt.state = "unavailable";
            return {
              ...record,
              entry: {
                ...entry,
                detail: { ...entry.detail, threadIds: [], omitted: [] },
              },
              contextReceipt: receipt,
              legacySourceCount: entry.detail.threadIds.length || undefined,
            };
          },
        )
      : [],
  };
}

export type RunJournal = ReturnType<typeof passiveJournal>;
export type RunRecord = Omit<JournalRow, "contextReceipt" | "contextText"> & {
  contextReceipt?: z.output<typeof counts>;
  legacySourceCount?: number;
};
export type RunSnapshot = NonNullable<RunJournal["run"]>;

export const assembledContext = "workSystem/context/assembled";
export const denied = { state: "unavailable", checked: true } as const;

export function sourceCount(row: RunRecord) {
  const receipt = row.contextReceipt;
  if (!receipt) return row.legacySourceCount;
  // A failed or still pending run may have only placeholder zeroes.
  return receipt.threadCount || (receipt.state === "available" ? 0 : undefined);
}

function currentSources(
  ids: Set<string>,
  receipt: Receipt,
  open: (id: string) => void,
) {
  const labels = new Map(
    receipt.sources?.map((source) => [source.threadId, source]),
  );
  const summarized = new Set(receipt.summarizedThreadIds);
  const shortened = new Set(receipt.abridgedThreadIds);
  const sources: WorkLogContextSource[] = [];
  for (const id of ids) {
    const source = labels.get(id);
    if (!source || !(source.preview.trim() || source.author.trim())) continue;
    sources.push({
      id,
      author: source.author || undefined,
      firstLine: source.preview,
      private: source.private,
      shortened: shortened.has(id),
      summarized: !shortened.has(id) && summarized.has(id),
      onOpen: () => open(id),
    });
  }
  return sources;
}

/** Only the matching, individually checked device row may supply text or source labels. */
export function checkedContext(
  raw: unknown,
  run: RunSnapshot,
  row: RunRecord,
  open: (id: string) => void,
): { sent: WorkLogContextSent; ids?: Set<string> } {
  const page = localRunJournal.safeParse(raw).data;
  const record = page?.items[0];
  const receipt = record?.contextReceipt;
  const entry = record?.entry;
  if (
    !run.logsVisible ||
    run.state !== "completed" ||
    row.contextReceipt?.state !== "available" ||
    row.entry.kind !== "context" ||
    row.entry.method !== assembledContext ||
    row.entry.detail.offline ||
    !page?.run?.logsVisible ||
    page.run.state !== "completed" ||
    page.run.threadId !== run.threadId ||
    page.run.runId !== run.runId ||
    page.run.answerId !== run.answerId ||
    page.items.length !== 1 ||
    !record ||
    record.cursor !== row.cursor ||
    entry?.kind !== "context" ||
    entry.method !== row.entry.method ||
    entry.seq !== row.entry.seq ||
    entry.revision !== row.entry.revision ||
    entry.itemId !== row.entry.itemId ||
    entry.at !== row.entry.at ||
    entry.detail.offline ||
    entry.detail.characters !== row.entry.detail.characters ||
    !receipt
  )
    return { sent: denied };
  if (receipt.state === "unavailable" && receipt.retryable)
    return { sent: { state: "error" } };
  const ids = new Set(entry.detail.threadIds);
  if (
    receipt.state !== "included" ||
    typeof record.contextText !== "string" ||
    receipt.threadCount !== row.contextReceipt.threadCount ||
    receipt.threadCount !== entry.detail.threadIds.length ||
    receipt.mode !== row.contextReceipt.mode ||
    (record.contextText === "" && receipt.mode !== "delta") ||
    receipt.sources?.some((source) => !ids.has(source.threadId)) ||
    new Set(receipt.sources?.map((source) => source.threadId)).size !==
      (receipt.sources?.length ?? 0)
  )
    return { sent: denied };
  const sources = currentSources(ids, receipt, open);
  return {
    ids,
    sent: {
      state: "included",
      text: record.contextText,
      sources,
      unreadable: ids.size - sources.length,
    },
  };
}
