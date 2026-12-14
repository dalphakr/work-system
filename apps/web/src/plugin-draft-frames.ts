import type {
  PluginDraft,
  PluginDraftReceiver,
} from "./features/conversations/plugin-composer.ts";
import { decodePlugin } from "./features/plugins/location.ts";
import { historyAccessOf } from "./history-access.ts";
import { activeTab, current, type Layout } from "./layout.ts";
import { createUuid } from "./uuid.ts";

type ThreadForDraft = {
  id: string;
  deletedAt: string | null;
  isPrivate: boolean;
  authorId: string | null;
  agentPostKind: "thread" | "prompt" | "answer" | null;
};
export function linkedDraftFrame(
  thread: ThreadForDraft,
  linkedId: string,
  memberId: string,
): DraftFrameKind | undefined {
  if (thread.id !== linkedId || thread.deletedAt !== null) return;
  if (!thread.isPrivate) return "thread";
  if (thread.agentPostKind === "thread" && thread.authorId === memberId)
    return "local-agent-thread";
}

export type DraftFrameKind = "thread" | "local-agent-thread";
/** A composer that only accepts drafts: a channel, DM, or another thread. */
type ReceiverKind = DraftFrameKind | "conversation";
/** 07 AG-06: frames whose composer an unconnected app message targets. A
 * frame of these kinds without a registered composer shows a notice bar
 * (01 I-14) instead, so the message isn't placed anywhere. */
const conversationKinds = new Set([
  "channel",
  "thread",
  "local-agent-thread",
  "issue",
  "fileComments",
  "database-comments",
  "database-schema-comments",
  "database-table-comments",
  "database-metric-view-comments",
]);
const selfChatWait = 10_000;
export function draftReceiverKind(placeKind: string): ReceiverKind | undefined {
  if (placeKind === "thread" || placeKind === "local-agent-thread")
    return placeKind;
  if (conversationKinds.has(placeKind)) return "conversation";
}
/** RPC IDs belong to a single guest connection. Its retransmissions reuse the
 * host UUID, while a new call (including identical text) gets a new one. */
export function pluginMessageRequests(viewId: string) {
  const requests = new Map<string | number, string>();
  return (
    kind: DraftFrameKind,
    send: boolean,
    rpcId: string | number,
  ): PluginDraft["pluginMessage"] => {
    if (kind !== "local-agent-thread" || !send) return;
    let requestId = requests.get(rpcId);
    if (!requestId) {
      requestId = createUuid();
      requests.set(rpcId, requestId);
    }
    return { viewId, requestId };
  };
}

export type FrameDraftReceiver = (
  draft: PluginDraft,
  lifetime: AbortSignal,
) => ReturnType<PluginDraftReceiver>;
type FrameDelivery = {
  kind?: DraftFrameKind;
  target?: "active" | "new";
  signal: AbortSignal;
};
type DraftResult = Awaited<ReturnType<PluginDraftReceiver>>;
type Receiver = {
  placeId: string;
  kind: ReceiverKind;
  receive: FrameDraftReceiver;
  lifetime: AbortController;
};

/** An unconnected app only places a draft; the member sends it (AG-06). */
function handOff(receiver: Receiver, draft: PluginDraft, signal?: AbortSignal) {
  return receiver.receive(
    { ...draft, send: false, pluginMessage: undefined },
    signal
      ? AbortSignal.any([receiver.lifetime.signal, signal])
      : receiver.lifetime.signal,
  );
}

export function pluginDraftFrames() {
  const receivers = new Map<string, Receiver>();
  const waiters = new Set<{
    placeId: string;
    found: (receiver: Receiver | undefined) => void;
  }>();
  return {
    register(
      frameId: string,
      placeId: string,
      receive: FrameDraftReceiver,
      kind: ReceiverKind = "thread",
    ) {
      receivers.get(frameId)?.lifetime.abort();
      const receiver: Receiver = {
        placeId,
        kind,
        receive,
        lifetime: new AbortController(),
      };
      receivers.set(frameId, receiver);
      for (const waiter of waiters)
        if (waiter.placeId === placeId) waiter.found(receiver);
      return () => {
        receiver.lifetime.abort();
        if (receivers.get(frameId) === receiver) receivers.delete(frameId);
      };
    },
    /** Delivers to the composer of a conversation the host has just opened,
     * once that frame mounts (AG-06 `new`). */
    deliverWhenOpen(
      placeId: string,
      draft: PluginDraft,
      signal: AbortSignal,
    ): Promise<DraftResult> {
      return new Promise<Receiver | undefined>((resolve) => {
        const open = [...receivers.values()].find(
          (receiver) => receiver.placeId === placeId,
        );
        if (open) return resolve(open);
        const waiter = {
          placeId,
          found: (receiver: Receiver | undefined) => {
            waiters.delete(waiter);
            clearTimeout(timer);
            resolve(receiver);
          },
        };
        const timer = setTimeout(() => waiter.found(undefined), selfChatWait);
        signal.addEventListener("abort", () => waiter.found(undefined), {
          once: true,
        });
        waiters.add(waiter);
      }).then((receiver) =>
        receiver && !signal.aborted
          ? handOff(receiver, draft, signal)
          : { status: "unavailable" },
      );
    },
    /** Resolves to `undefined` when AG-06 falls back to the self chat. */
    async deliver(
      state: Layout,
      sourceId: string,
      pluginId: string,
      draft: PluginDraft,
      delivery?: FrameDelivery,
    ): Promise<DraftResult | undefined> {
      const source = state.frames[sourceId];
      const place = source && current(source);
      const target = place && decodePlugin(place);
      const linkedId = draft.linkedThreadId;
      if (
        delivery?.signal.aborted ||
        !place ||
        historyAccessOf(state.historyAccess, place) ||
        target?.source !== "installed" ||
        target.pluginId !== pluginId ||
        (linkedId !== undefined &&
          (target.entrypoint !== "thread" || target.threadId !== linkedId))
      )
        return { status: "unavailable" };
      const panes = activeTab(state).panes;
      const owner = panes.find((id) => state.drawers[id] === sourceId);
      if (!owner && !panes.includes(sourceId)) return { status: "unavailable" };
      // A Drawer belongs to its originating pane. Never search another tab's receivers.
      const nearby = owner
        ? [owner, ...panes.filter((id) => id !== owner)]
        : [state.drawers[sourceId], ...panes.filter((id) => id !== sourceId)];
      if (linkedId === undefined) {
        if (delivery?.target === "new") return;
        for (const id of nearby) {
          const frame = id && state.frames[id];
          const location = frame && current(frame);
          const receiver = id ? receivers.get(id) : undefined;
          if (!location || (!receiver && !conversationKinds.has(location.kind)))
            continue;
          if (
            !receiver ||
            receiver.placeId !== location.id ||
            historyAccessOf(state.historyAccess, location)
          )
            return { status: "unavailable" };
          return handOff(receiver, draft, delivery?.signal);
        }
        return;
      }
      for (const id of nearby) {
        if (!id) continue;
        const frame = state.frames[id];
        const location = frame && current(frame);
        const receiver = receivers.get(id);
        if (
          location &&
          location.kind === (delivery?.kind ?? "thread") &&
          receiver?.kind === location.kind &&
          location.id === linkedId &&
          !historyAccessOf(state.historyAccess, location) &&
          receiver.placeId === location.id
        )
          return receiver.receive(
            receiver.kind === "local-agent-thread" &&
              draft.send &&
              !draft.pluginMessage
              ? { ...draft, send: false }
              : draft,
            delivery
              ? AbortSignal.any([receiver.lifetime.signal, delivery.signal])
              : receiver.lifetime.signal,
          );
      }
      return { status: "unavailable" };
    },
  };
}
