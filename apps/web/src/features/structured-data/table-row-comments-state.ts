import type { RowAnchor } from "@work-system/protocol/data-channels";
import { createUuid } from "../../uuid.ts";

export type TableRowCommentMode = "compose" | "filter";

export type TableRowCommentRequest = {
  id: string;
  mode: TableRowCommentMode;
  anchor: RowAnchor;
  summary?: string;
};

const rowCommentEvent = "work-system:table-row-comment";
const rowJumpEvent = "work-system:table-row-jump";
const maxEntries = 64;

const pendingRequests = new Map<string, TableRowCommentRequest>();
const pendingHighlights = new Map<string, RowAnchor>();

function trimMap<K, V>(map: Map<K, V>) {
  while (map.size > maxEntries) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

export function tableRowCommentScope(
  session: { workspace: { id: string }; member: { id: string } },
  databaseSlug: string,
  schema: string,
  table: string,
) {
  return JSON.stringify([
    session.workspace.id,
    session.member.id,
    databaseSlug,
    schema,
    table,
  ]);
}

export function requestTableRowComment(
  scope: string,
  input: {
    mode: TableRowCommentMode;
    anchor: RowAnchor;
    summary?: string;
  },
  target: EventTarget | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): TableRowCommentRequest {
  const request: TableRowCommentRequest = {
    id: createUuid(),
    mode: input.mode,
    anchor: input.anchor,
    summary: input.summary,
  };
  pendingRequests.delete(scope);
  pendingRequests.set(scope, request);
  trimMap(pendingRequests);
  if (target) {
    setTimeout(() => {
      if (pendingRequests.get(scope)?.id !== request.id) return;
      target.dispatchEvent(
        new CustomEvent(rowCommentEvent, { detail: { scope } }),
      );
    }, 0);
  }
  return request;
}

export function peekTableRowComment(
  scope: string,
): TableRowCommentRequest | null {
  return pendingRequests.get(scope) ?? null;
}

export function consumeTableRowComment(
  scope: string,
  expectedId?: string,
): TableRowCommentRequest | null {
  const request = pendingRequests.get(scope) ?? null;
  if (!request || (expectedId && request.id !== expectedId)) return null;
  pendingRequests.delete(scope);
  return request;
}

export function clearTableRowComment(scope: string) {
  pendingRequests.delete(scope);
}

export function subscribeTableRowComment(
  scope: string,
  onRequest: (request: TableRowCommentRequest) => void,
  target: EventTarget | undefined = typeof window !== "undefined"
    ? window
    : undefined,
) {
  if (!target) return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ scope?: string }>).detail;
    if (detail?.scope !== scope) return;
    const request = consumeTableRowComment(scope);
    if (request) onRequest(request);
  };
  target.addEventListener(rowCommentEvent, handler);
  return () => target.removeEventListener(rowCommentEvent, handler);
}

/**
 * Notify a mounted Table tab for this scope to scroll to and highlight the original row.
 * Returns true when an open Table tab handled the jump in place.
 */
export function jumpToTableRow(
  scope: string,
  anchor: RowAnchor,
  target: EventTarget | undefined = typeof window !== "undefined"
    ? window
    : undefined,
) {
  if (!target) return false;
  return !target.dispatchEvent(
    new CustomEvent(rowJumpEvent, {
      cancelable: true,
      detail: { scope, anchor },
    }),
  );
}

export function subscribeTableRowJump(
  scope: string,
  onJump: (anchor: RowAnchor) => void,
  target: EventTarget | undefined = typeof window !== "undefined"
    ? window
    : undefined,
) {
  if (!target) return () => {};
  const handler = (event: Event) => {
    const detail = (
      event as CustomEvent<{ scope?: string; anchor?: RowAnchor }>
    ).detail;
    if (detail?.scope !== scope || !detail.anchor) return;
    event.preventDefault();
    onJump(detail.anchor);
  };
  target.addEventListener(rowJumpEvent, handler);
  return () => target.removeEventListener(rowJumpEvent, handler);
}

export function rememberTableRowHighlight(scope: string, anchor: RowAnchor) {
  pendingHighlights.delete(scope);
  pendingHighlights.set(scope, anchor);
  trimMap(pendingHighlights);
}

export function consumeTableRowHighlight(scope: string): RowAnchor | null {
  const anchor = pendingHighlights.get(scope) ?? null;
  if (anchor) pendingHighlights.delete(scope);
  return anchor;
}
