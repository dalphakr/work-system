import { z } from "zod";
import { removeStorage, type StorageTarget } from "../../storage.ts";
import {
  conversationDraftKey,
  conversationDraftStorage,
} from "../account/shell-storage.ts";

export type TableDraftSubmission = {
  id: string;
  payload: string;
};

const revokedPayload = z.object({ rdbId: z.string().min(1) });
const invalidatedDataChannelEvents = new Set([
  "dataChannel.created",
  "dataChannel.pathChanged",
  "channel.updated",
  "thread.created",
  "thread.published",
  "thread.deleted",
  "thread.updated",
]);

export function shouldKeepTableDraftComposer(state: {
  channelId: string | null;
  body: string;
  isPrivate: boolean;
  uploadsBusy: boolean;
  sending: boolean;
}) {
  return (
    !state.channelId ||
    !!state.body ||
    state.isPrivate ||
    state.uploadsBusy ||
    state.sending
  );
}

export function shouldClearTableDraft(state: {
  denied: boolean;
  canPost?: boolean;
  knownRdbId: string | null;
  currentRdbId?: string;
}) {
  return (
    state.denied ||
    state.canPost === false ||
    (!!state.knownRdbId &&
      !!state.currentRdbId &&
      state.knownRdbId !== state.currentRdbId)
  );
}

export function nextTableSubmissionId(
  previous: TableDraftSubmission | null,
  input: Record<string, unknown>,
  createId: () => string,
): TableDraftSubmission {
  const payload = JSON.stringify(input);
  if (previous?.payload === payload) return previous;
  return { id: createId(), payload };
}

export function clearTableChannelStoredDraft(
  session: { workspace: { id: string }; member: { id: string } },
  channelId: string,
  storage: StorageTarget = "local",
) {
  const draftKey = conversationDraftKey(session, channelId);
  const drafts = conversationDraftStorage(session, storage);
  drafts.saveMessage(draftKey, "", null);
  for (const key of [
    `${draftKey}:file-mentions`,
    `${draftKey}:plugin`,
    `${draftKey}:review-reply`,
    `${draftKey}:selection`,
    `${draftKey}:uploads`,
  ])
    removeStorage(key, drafts);
}

export type DataChannelEventAction =
  | { kind: "reset"; rdbId?: string }
  | { kind: "invalidate" }
  | { kind: "none" };

export function tableDataChannelEventAction(event: {
  type: string;
  payload?: unknown;
}): DataChannelEventAction {
  if (event.type === "rdb.accessRevoked") {
    const parsed = revokedPayload.safeParse(event.payload);
    return {
      kind: "reset",
      rdbId: parsed.success ? parsed.data.rdbId : undefined,
    };
  }
  if (invalidatedDataChannelEvents.has(event.type))
    return { kind: "invalidate" };
  return { kind: "none" };
}
