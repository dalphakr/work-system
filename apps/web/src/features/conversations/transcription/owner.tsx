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
  }, [request?.id]);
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
  if (
    !id ||
    visible(id) ||
    !["recording", "paused", "requesting", "pending", "error"].includes(
      state.phase,
    )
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
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex justify-end *:pointer-events-auto">
      <CapturePill
        state={state}
        paused={state.phase !== "recording"}
        destination={channel?.name ?? "Recording"}
        onShow={onOpen}
      />
    </div>
  );
}
