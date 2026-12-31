import { useQuery } from "@tanstack/react-query";
import type { RecordingConfirmation } from "@work-system/protocol/transcription-client";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { messageOf, unavailable } from "./api";
import {
  displayedModel,
  modelDisclosure,
  modelKey,
  phoneModels,
} from "./transcription-model";
import type { PhoneSelection } from "./transcription-selection";
import {
  useClient,
  usePhoneRecordings,
  useRecording,
} from "./transcription-session";
import { useApp } from "./workspace";

export function AudioDetails({
  source,
  isPrivate,
  height,
}: {
  source: TranscriptionSource;
  isPrivate: boolean;
  height: number;
}) {
  const ui = useApp();
  const place =
    source === "mac"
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
        <h2>Audio and privacy</h2>
      </div>
      <div className="tx-settings">
        <div className="tx-field">
          <strong>Audio</strong>
          <span className="tx-fact">
            Stays on {place}. Only the text is sent.
          </span>
        </div>
        <div className="tx-field">
          <strong>Model</strong>
          <span className="tx-fact">
            {source === "mac"
              ? "After you stop, choose a model on your Mac. It gets the text only when you choose Organize there."
              : source === "file"
                ? "After Transcribe and post, choose a model. It gets the text only when you choose Organize."
                : "After you stop, choose a model. It gets the text only when you choose Organize."}
          </span>
        </div>
        <div className="tx-field">
          <strong>Threads</strong>
          <span className="tx-fact">
            Each topic gets its own thread when you choose Organize.{" "}
            {isPrivate ? "Only you" : "Everyone with channel access"} can read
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

export function modelQueryKey(
  origin: string,
  workspaceId: string,
  memberId: string,
  channelId?: string,
) {
  return ["transcription.models", origin, workspaceId, memberId, channelId];
}

export function usePhoneModels(channelId?: string) {
  const client = useClient();
  const { api, me } = useApp();
  return useQuery({
    queryKey: modelQueryKey(
      api.origin,
      me.workspace.id,
      me.member.id,
      channelId,
    ),
    queryFn: () => client.models(channelId ?? ""),
    enabled: !!channelId,
    staleTime: 30_000,
    retry: false,
    retryOnMount: false,
  });
}

export function preferenceKey(
  origin: string,
  workspaceId: string,
  memberId: string,
  isPrivate: boolean,
) {
  return JSON.stringify([
    "transcription.preference",
    origin,
    workspaceId,
    memberId,
    isPrivate,
  ]);
}

function useOptions(entry?: PhoneSelection) {
  const { api, me } = useApp();
  const query = usePhoneModels(entry?.channelId);
  const models = unavailable(query.error) ? [] : phoneModels(query.data);
  const key =
    entry &&
    preferenceKey(api.origin, me.workspace.id, me.member.id, entry.isPrivate);
  const preferred = useMemo(() => {
    if (!key) return;
    try {
      return localStorage.getItem(key) ?? undefined;
    } catch {
      return undefined;
    }
  }, [key]);
  return {
    query,
    models,
    model: displayedModel(models, entry?.chosen, preferred),
  };
}

function Cost({ notice }: { notice?: RecordingConfirmation["costNotice"] }) {
  return (
    notice && (
      <span className="tx-cost">
        {notice === "premium" ? "Higher cost" : "Cost unknown"}
      </span>
    )
  );
}

function ModelSheet({ rootId }: { rootId: string }) {
  const ui = useApp();
  const recordings = usePhoneRecordings();
  const entry = useRecording(rootId);
  const { models, model } = useOptions(entry);
  useLayoutEffect(() => {
    if (entry?.phase !== "selecting" || !models.length) ui.close();
  }, [entry, models.length, ui]);
  if (!entry) return null;
  return (
    <div className="tx-sheet tx-setup tx-models">
      <div className="tx-title">
        <h2>Thread model</h2>
        <button
          className="tx-round"
          type="button"
          aria-label="Close"
          onClick={ui.close}
        >
          <XIcon size={22} />
        </button>
      </div>
      <div className="tx-settings">
        {(["workspace", "personal"] as const).map((scope) => {
          const items = models.filter((item) => item.scope === scope);
          if (!items.length) return null;
          return (
            <fieldset key={scope} className="tx-field">
              <legend>
                {scope === "workspace"
                  ? `${ui.me.workspace.name} workspace`
                  : "Personal"}
              </legend>
              {items.map((item) => (
                <label key={modelKey(item)} className="tx-source">
                  <input
                    type="radio"
                    checked={model === item}
                    name="thread-model"
                    onChange={() => {
                      recordings.choose(rootId, item);
                      ui.close();
                    }}
                    onClick={() => {
                      if (model === item) {
                        recordings.choose(rootId, item);
                        ui.close();
                      }
                    }}
                  />
                  <span className="tx-option-label">{item.name}</span>
                  <Cost notice={item.costNotice} />
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}

function DecisionTitle({ partial }: { partial: boolean }) {
  return partial ? (
    <>
      <TriangleAlertIcon size={16} className="tx-partial" aria-hidden />
      <b>Partial recording</b>
    </>
  ) : (
    <b>Ready to organize</b>
  );
}

function Choice({
  partial,
  model,
  open,
  organize,
  cancel,
  error,
}: {
  partial: boolean;
  model?: Pick<RecordingConfirmation, "name" | "scope" | "costNotice">;
  open?: () => void;
  organize: () => void;
  cancel?: () => void;
  error?: unknown;
}) {
  const ui = useApp();
  const description = useId();
  return (
    <div className="tx-ready">
      <div className="tx-ready-title">
        <DecisionTitle partial={partial} />
        <button
          type="button"
          className="tx-primary tx-organize"
          aria-describedby={
            model ? `${description}-name ${description}` : undefined
          }
          disabled={!model}
          onClick={organize}
        >
          Organize
        </button>
      </div>
      <div>
        <div className="tx-model-row" id={`${description}-name`}>
          {open ? (
            <button
              type="button"
              className="tx-outline tx-pick"
              aria-label="Thread model"
              aria-description={model?.name}
              aria-haspopup="dialog"
              onClick={open}
            >
              <span>{model?.name ?? "Thread model"}</span>
              <ChevronDownIcon size={16} />
            </button>
          ) : (
            <b>{model?.name}</b>
          )}
          <Cost notice={model?.costNotice} />
        </div>
        {model && (
          <p id={description}>
            {modelDisclosure(model.scope, ui.me.workspace.name, partial)}
          </p>
        )}
      </div>
      {cancel && (
        <button type="button" className="tx-outline" onClick={cancel}>
          Cancel
        </button>
      )}
      {!!error && (
        <span role="alert" className="tx-error">
          {messageOf(error)}
        </span>
      )}
    </div>
  );
}

export function ModelPanel({
  entry,
  partial,
}: {
  entry: PhoneSelection;
  partial: boolean;
}) {
  const ui = useApp();
  const recordings = usePhoneRecordings();
  const { query, models, model } = useOptions(entry);
  if (unavailable(query.error)) return null;
  if (!models.length) {
    if (query.isPending)
      return (
        <div className="tx-ready" role="status">
          <div className="tx-ready-title">
            <DecisionTitle partial={partial} />
          </div>
        </div>
      );
    return (
      <div className="tx-ready">
        <div className="tx-ready-title">
          <CircleAlertIcon className="tx-error" size={16} />
          <b>No model available</b>
          <button
            type="button"
            className="tx-outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RotateCwIcon size={16} />
            Try again
          </button>
        </div>
        <p>
          {query.error
            ? messageOf(query.error)
            : "Ask an admin to connect a workspace model."}
        </p>
      </div>
    );
  }
  return (
    <Choice
      key={JSON.stringify([
        entry.rootId,
        entry.isPrivate,
        partial,
        model && modelKey(model),
        model?.costNotice,
      ])}
      partial={partial}
      model={model}
      error={entry.error}
      open={() => ui.show("Thread model", <ModelSheet rootId={entry.rootId} />)}
      organize={() => {
        if (model && !ui.api.lifetime.signal.aborted)
          void recordings.organize(entry, model);
      }}
    />
  );
}

// Only a retry of a previously bound recording can request this confirmation.
// Dismissal or navigation resolves the client's outstanding request as denied.
export function useLegacyConfirmation(rootId: string, partial: boolean) {
  const [notice, setNotice] = useState<RecordingConfirmation>();
  const resolve = useRef<(value: boolean) => void>(undefined);
  const active = useRef<string>(undefined);
  useLayoutEffect(() => {
    active.current = rootId;
    return () => {
      active.current = undefined;
      resolve.current?.(false);
      resolve.current = undefined;
    };
  }, [rootId]);
  function answer(value: boolean) {
    resolve.current?.(value);
    resolve.current = undefined;
    setNotice(undefined);
  }
  return {
    confirm(request: RecordingConfirmation) {
      return new Promise<boolean>((done) => {
        if (active.current !== rootId || resolve.current) return done(false);
        resolve.current = done;
        setNotice(request);
      });
    },
    panel: notice && (
      <Choice
        partial={partial}
        model={notice}
        organize={() => answer(true)}
        cancel={() => answer(false)}
      />
    ),
  };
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
