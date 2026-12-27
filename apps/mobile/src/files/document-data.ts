import {
  type ReaderRequest,
  type ReaderSource,
  readDocumentData,
} from "@work-system/protocol/reader-document";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import type { CommandOutput, Thread, Workspace } from "../api";
import { readSlots } from "../read-slots";

export type { ReaderRequest, ReaderSource };

type Response = CommandOutput<typeof readDocumentData>;
type QueryData = Extract<Response, { kind: "query" }>["data"];
type FileSource = Extract<ReaderSource, { kind: "file" }>;

export function postedSource(
  thread: Pick<
    Thread,
    "id" | "createdAt" | "editedAt" | "deletedAt" | "isPrivate"
  >,
): ReaderSource | undefined {
  if (thread.deletedAt || thread.isPrivate) return;
  return {
    kind: "thread",
    threadId: thread.id,
    revision: thread.editedAt ?? thread.createdAt,
  };
}

export function documentScope(
  workspace: string,
  member: string,
  source: ReaderSource,
  connection: string,
) {
  return JSON.stringify([workspace, member, source, connection]);
}

export function remoteSource(
  { projectId, path, ref, refOrigin }: Omit<FileSource, "kind" | "revision">,
  revision?: string,
): FileSource | undefined {
  const parsed = readDocumentData.input.shape.source.safeParse({
    kind: "file",
    projectId,
    path,
    ref,
    refOrigin,
    revision,
  });
  return parsed.success && parsed.data.kind === "file"
    ? parsed.data
    : undefined;
}

// Match the web reader's column names, including collisions with real suffixed
// names. Leave numbers as PostgreSQL text until the chart or value projects them.
function ready(data: QueryData): Extract<QueryBlockResult, { state: "ready" }> {
  const names = new Set(data.columns.map(({ name }) => name));
  const seen = new Set<string>();
  const columns = data.columns.map(({ name, type, displayType }) => {
    if (seen.has(name)) {
      let suffix = 2;
      while (names.has(`${name} (${suffix})`)) suffix++;
      name = `${name} (${suffix})`;
      names.add(name);
    }
    seen.add(name);
    return { name, type, kind: displayType };
  });
  const rows = data.rows.map((cells, index) => ({
    key: String(index),
    threadCount: 0,
    values: Object.fromEntries(
      columns.map(({ name }, column) => [name, cells[column] ?? null]),
    ),
  }));
  return {
    state: "ready",
    columns,
    rows,
    rowCount: rows.length,
    truncated: data.truncated,
  };
}

// The server permits two concurrent SQL reads per session.
const run = readSlots(2);

export async function readDocument(
  api: Workspace,
  source: ReaderSource,
  request: ReaderRequest,
  signal: AbortSignal,
) {
  const result = await run(api, signal, () =>
    api.call(readDocumentData, { source, request }, signal),
  );
  if (result.kind !== request.kind)
    throw new Error("Unexpected document result.");
  if (result.kind !== "query") return result;
  const { branch, resultAt } = result.data;
  return {
    kind: result.kind,
    branch,
    resultAt,
    data: ready(result.data),
  } as const;
}
