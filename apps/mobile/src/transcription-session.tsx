import { useQueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  type TranscriptionClient,
  transcriptionClient,
} from "@work-system/protocol/transcription-client";
import { AudioLinesIcon, LockIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { messageOf, refreshChat, unavailable } from "./api";
import { liveCapture, offset } from "./transcription";
import { TranscriptActions } from "./transcription-dialog";
import { waitingForMacConsent } from "./transcription-model";
import { useApp, useRead } from "./workspace";
import "./transcription.css";

const Capture = createContext<TranscriptionClient | null>(null);

export function TranscriptionSession({ children }: { children: ReactNode }) {
  const { api, me } = useApp();
  const cache = useQueryClient();
  const client = useMemo(
    () =>
      transcriptionClient({
        memberId: me.member.id,
        displayName: me.member.name,
        registrationId: api.origin,
        workspaceId: me.workspace.id,
        platform: api.platform,
        command: api.call.bind(api),
      }),
    [api, me.member.id, me.member.name, me.workspace.id],
  );
  useLayoutEffect(() => {
    const stop = client.subscribePosted(() => {
      void refreshChat(cache);
    });
    function dispose() {
      stop();
      client.dispose();
    }
    const { signal } = api.lifetime;
    signal.addEventListener("abort", dispose, { once: true });
    return () => {
      signal.removeEventListener("abort", dispose);
      if (!signal.aborted) dispose();
    };
  }, [api, client, cache]);
  return (
    <Capture.Provider value={client}>
      <TranscriptActions>{children}</TranscriptActions>
    </Capture.Provider>
  );
}

export function useClient() {
  const client = useContext(Capture);
  if (!client) throw new Error("No workspace is open.");
  return client;
}

export function useCapture() {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, client.snapshot);
}

// Observe only transitions here. Interim words should never repaint the editor.
export function useCapturePhase(channelId?: string) {
  const client = useClient();
  return useSyncExternalStore(client.subscribe, () => {
    const state = client.snapshot();
    return state.channelId === channelId ? state.phase : undefined;
  });
}

export function CaptureReturn() {
  const ui = useApp();
  const state = useCapture();
  const client = useClient();
  const waiting = waitingForMacConsent(state);
  const active =
    liveCapture(state) ||
    state.phase === "requesting" ||
    state.phase === "starting";
  const error = state.phase === "error" ? state.error : undefined;
  const toast = ui.toast;
  useEffect(() => {
    if (error && !document.querySelector("dialog[open] .tx-setup"))
      toast(error);
  }, [error, toast]);
  const id = state.channelId;
  const channel = useRead(
    c.getChannel,
    { channelId: id ?? "" },
    !!id && (active || waiting),
  );
  const revoked =
    (active || waiting) &&
    (unavailable(channel.error) ||
      channel.data?.archived ||
      channel.data?.canPost === false);
  const discarded = useRef(false);
  useEffect(() => {
    if (!revoked || waiting) {
      discarded.current = false;
      return;
    }
    if (discarded.current) return;
    discarded.current = true;
    void client.discard().catch((error) => ui.toast(messageOf(error)));
  }, [revoked, waiting, client, ui]);
  if (
    !id ||
    revoked ||
    (!active && !waiting && state.phase !== "pending") ||
    (ui.route.kind === "channel" && ui.route.id === id)
  )
    return null;
  return (
    <button
      type="button"
      className="tx-return"
      onClick={() => ui.go({ kind: "channel", id })}
    >
      <AudioLinesIcon size={16} />
      {state.isPrivate && <LockIcon size={14} />}
      {waiting ? (
        "Confirm the model on your Mac."
      ) : state.error ? (
        <span className="tx-error" role="alert">
          {state.error}
        </span>
      ) : state.phase === "paused" ? (
        "Paused"
      ) : state.phase === "pending" ? (
        "Waiting to post"
      ) : state.phase === "starting" ? (
        "Starting transcription"
      ) : state.phase === "requesting" ? (
        "Waiting for your Mac"
      ) : (
        offset(state.elapsedMs)
      )}
      <span className="m-ellipsis">
        {channel.data ? `# ${channel.data.name}` : "Return to transcription"}
      </span>
    </button>
  );
}
