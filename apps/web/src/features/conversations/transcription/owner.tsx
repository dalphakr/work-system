import { useQueryClient } from "@tanstack/react-query";
import type { TranscriptionClient } from "@work-system/protocol/transcription-client";
import { CapturePill } from "@work-system/ui/patterns/transcription/live";
import { useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../../../feature";
import { key, useChannels } from "../data";
import {
  captureError,
  capturePlatform,
  useCaptureClient,
  useCaptureState,
} from "./client";
import {
  needsPrivateConsent,
  PrivateConfirmation,
  waitingForMacConsent,
} from "./models";
import { Setup } from "./setup";

type Access = Pick<ScreenProps, "command" | "session">;
export function CaptureOwner({
  visible,
  onOpen,
  onError,
  ...p
}: Access & {
  visible: (id: string) => boolean;
  onOpen: (id: string) => void;
  onError: (message: string) => void;
}) {
  const client = useCaptureClient(p);
  const state = useCaptureState(client);
  const cache = useQueryClient();
  const session = p.session;
  const request = state.request;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = useRef<TranscriptionClient | null>(null);
  const stopped = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A brief stopping phase can be batched with the transition back to paused.
    // Only finish an existing Stop, never end a live session on consent alone.
    const observe = () => {
      const current = client.snapshot();
      if (current.phase === "stopping") stopped.current = current.rootId;
      else if (current.phase !== "paused" || current.rootId !== stopped.current)
        stopped.current = undefined;
    };
    observe();
    return client.subscribe(observe);
  }, [client]);
  useEffect(() => {
    if (state.phase === "error" && !state.channelId && state.error) {
      onError(state.error);
      client.resetError();
    }
  }, [client, onError, state.channelId, state.error, state.phase]);
  useEffect(() => {
    owner.current = client;
    const unsubscribe = client.subscribePosted(() => {
      void cache.invalidateQueries({ queryKey: key({ session }) });
    });
    const unhost =
      capturePlatform() === "mac"
        ? client.host("Work System on Mac")
        : undefined;
    return () => {
      unsubscribe();
      unhost?.();
      owner.current = null;
      // A strict mode remount reclaims this exact instance in the same turn.
      queueMicrotask(() => {
        if (owner.current !== client) client.dispose();
      });
    };
  }, [client, cache, session]);
  useEffect(() => {
    setError("");
    setBusy(false);
  }, [request?.id, state.rootId]);
  async function act(command: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await command();
    } catch (e) {
      setError(captureError(e));
    } finally {
      setBusy(false);
    }
  }
  if (request)
    return (
      <Setup
        key={request.id}
        client={client}
        workspaceName={session.workspace.name}
        channel={{ id: request.channelId, name: request.channelName }}
        request={request}
        size="standard"
        initialPrivate={request.isPrivate}
        busy={busy}
        error={error || state.error}
        onDismiss={() => void act(() => client.decline(request.id))}
        onStart={({ microphoneId, appId, isPrivate, model }) => {
          if (!appId || !model) return;
          void act(async () => {
            await client.accept({
              id: request.id,
              microphoneId,
              appId,
              isPrivate,
              model,
            });
            if (!visible(request.channelId)) onOpen(request.channelId);
          });
        }}
      />
    );
  const id = state.channelId;
  const rootId = state.rootId;
  if (
    id &&
    rootId &&
    (state.phase === "paused" || state.phase === "recording") &&
    state.isPrivate &&
    needsPrivateConsent(state)
  ) {
    const stillWaiting = () => {
      const current = client.snapshot();
      return (
        current.rootId === rootId &&
        (current.phase === "paused" || current.phase === "recording") &&
        current.isPrivate &&
        needsPrivateConsent(current)
      );
    };
    return (
      <PrivateConfirmation
        key={rootId}
        workspaceName={session.workspace.name}
        open
        otherDevice={state.source === "mac" && !state.incomplete}
        disabled={busy}
        error={error}
        onDiscard={() => {
          if (stillWaiting()) void act(() => client.discard());
        }}
        onAllow={() => {
          if (!stillWaiting()) return;
          void act(async () => {
            await client.setPrivate(true, true);
            const current = client.snapshot();
            if (
              current.rootId !== rootId ||
              !current.isPrivate ||
              current.model?.scope !== "workspace" ||
              !current.model.allowPrivate
            )
              return;
            if (
              (state.awaitingMacConsent || stopped.current === rootId) &&
              current.phase === "paused" &&
              current.cannotResume
            ) {
              await client.stop();
            } else if (!visible(id)) onOpen(id);
          });
        }}
      />
    );
  }
  if (
    !id ||
    visible(id) ||
    (!waitingForMacConsent(state) &&
      !["recording", "paused", "requesting", "pending", "error"].includes(
        state.phase,
      ))
  )
    return null;
  return (
    <CaptureReturn {...p} id={id} onOpen={() => onOpen(id)} client={client} />
  );
}
function CaptureReturn({
  id,
  onOpen,
  client,
  ...p
}: Access & { id: string; onOpen: () => void; client: TranscriptionClient }) {
  const state = useCaptureState(client);
  const channels = useChannels(p);
  const channel = channels.data?.find((c) => c.id === id);
  const waiting = waitingForMacConsent(state);
  if (waiting && (channels.isError || !channel?.canPost)) return null;
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex justify-end *:pointer-events-auto">
      <CapturePill
        state={state}
        paused={state.phase !== "recording"}
        instruction={waiting ? "Confirm the model on your Mac." : undefined}
        destination={channel?.name ?? "Recording"}
        onShow={onOpen}
      />
    </div>
  );
}
