import { useQuery } from "@tanstack/react-query";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import { ArrowLeftIcon, CircleAlertIcon, RotateCwIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import { modelDescription } from "./transcription-model";
import { useClient } from "./transcription-session";
import { useApp } from "./workspace";

export function usePhoneModel(channelId: string, enabled: boolean) {
  const client = useClient();
  const { api, me } = useApp();
  const query = useQuery({
    queryKey: [
      "transcription.models",
      api.origin,
      me.workspace.id,
      me.member.id,
      channelId,
    ],
    queryFn: () => client.models(channelId),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    retryOnMount: false,
  });
  const model = query.isSuccess ? query.data.workspace : undefined;
  return {
    model,
    error: query.error,
    missing: enabled && !query.isPending && !model,
    loading: query.isFetching,
    retry: query.refetch,
  };
}

export function ModelDetails({
  channelId,
  source,
  isPrivate,
  height,
}: {
  channelId: string;
  source: TranscriptionSource;
  isPrivate: boolean;
  height: number;
}) {
  const ui = useApp();
  const remote = source === "mac";
  const { model, loading, retry } = usePhoneModel(channelId, !remote);
  const place = remote
    ? "your Mac"
    : ui.api.platform === "ios"
      ? "this iPhone"
      : "this phone";
  return (
    <div className="tx-sheet tx-setup tx-details" style={{ height }}>
      <div className="tx-title">
        <button
          type="button"
          className="tx-round"
          aria-label="Back"
          onClick={ui.back}
        >
          <ArrowLeftIcon size={20} />
        </button>
        <h2>Model and privacy</h2>
      </div>
      <div className="tx-settings">
        <div className="tx-field" aria-busy={loading}>
          <strong>Thread model</strong>
          {remote ? (
            <>
              <span className="tx-model">Chosen on your Mac</span>
              <span className="tx-fact">
                You confirm the model there before recording starts. It gets the
                text to correct errors, group topics and write first-person
                replies.
              </span>
            </>
          ) : model ? (
            <>
              <span className="tx-model">
                {model.name}
                <span>{ui.me.workspace.name} workspace</span>
              </span>
              <span className="tx-fact">{modelDescription(model)}</span>
              {isPrivate && (
                <span className="tx-fact">
                  For a private recording, you confirm before the text is sent.
                </span>
              )}
            </>
          ) : (
            <>
              <span className="tx-model" data-problem="" role="status">
                <CircleAlertIcon size={20} />
                No model available
              </span>
              <span className="tx-fact">
                Ask an admin to connect a workspace model. A model is required
                to create the threads.
              </span>
              <button
                className="tx-outline"
                type="button"
                disabled={loading}
                onClick={() => void retry()}
              >
                <RotateCwIcon size={16} />
                Try again
              </button>
            </>
          )}
        </div>
        <div className="tx-field">
          <strong>Audio</strong>
          <span className="tx-fact">
            Stays on {place}. Only the text is sent.
          </span>
        </div>
        <div className="tx-field">
          <strong>Threads</strong>
          <span className="tx-fact">
            Each topic gets its own thread{" "}
            {source === "file"
              ? "when you choose Transcribe and post"
              : "when you stop"}
            . {isPrivate ? "Only you" : "Everyone with channel access"} can read
            them, including the original transcript.
          </span>
        </div>
        <div className="tx-field">
          <strong>Before you start</strong>
          <span className="tx-fact">
            Let everyone know you’re transcribing this conversation.
          </span>
        </div>
      </div>
    </div>
  );
}

export function PrivateConsent({
  cancel,
  allow,
}: {
  cancel: () => void;
  allow: () => void;
}) {
  const { me, api } = useApp();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    panel.showModal();
    if (document.documentElement.dataset.input === "touch")
      panel.focus({ preventScroll: true });
    return () => panel.close();
  }, []);
  return (
    <dialog
      className="tx-model-consent"
      ref={dialog}
      role="alertdialog"
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      onClose={cancel}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id={id}>Send private text to a workspace model?</h2>
      <p id={`${id}-description`}>
        A model in {me.workspace.name} workspace gets this recording’s text to
        write your private threads. Audio stays on this{" "}
        {api.platform === "ios" ? "iPhone" : "phone"}.
      </p>
      <div className="tx-consent-actions">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button type="button" onClick={allow}>
          Allow for this recording
        </button>
      </div>
    </dialog>
  );
}
