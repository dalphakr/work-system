import type {
  StartTranscription,
  TranscriptionClient,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import type {
  TranscriptionModel,
  TranscriptionPost,
} from "@work-system/protocol/transcriptions";
import { liveCapture } from "./transcription";

export type AvailableModels = Awaited<
  ReturnType<TranscriptionClient["models"]>
>;
export type PhoneModel =
  | ({ scope: "workspace" } & NonNullable<AvailableModels["workspace"]>)
  | ({ scope: "personal" } & AvailableModels["personal"][number]);

// Model discovery is independent of capture, including a private file import.
export function phoneStart({
  channelId,
  source,
  isPrivate,
  file,
}: Pick<StartTranscription, "channelId" | "source" | "isPrivate" | "file">):
  | StartTranscription
  | undefined {
  if (source === "call" || (source === "file" && !file)) return;
  return { channelId, source, isPrivate, ...(source === "file" && { file }) };
}

export function phoneModels(models?: AvailableModels): PhoneModel[] {
  if (!models) return [];
  const workspace =
    models.workspaceChoices ?? (models.workspace ? [models.workspace] : []);
  return [
    ...workspace.map((entry) => ({ ...entry, scope: "workspace" as const })),
    ...models.personal.map((entry) => ({
      ...entry,
      scope: "personal" as const,
    })),
  ];
}

export function modelKey(model: PhoneModel) {
  return model.scope === "workspace"
    ? JSON.stringify([model.scope, model.selectionKey])
    : JSON.stringify([model.scope, model.aiModelId, model.modelId]);
}

// A recommendation is display only. Never substitute a different model
// once the user has selected a specific route, even if its name is identical.
export function displayedModel(
  models: PhoneModel[],
  chosen?: string,
  preferred?: string,
) {
  if (chosen !== undefined)
    return models.find((model) => modelKey(model) === chosen);
  const economical = models.filter((model) => !model.costNotice);
  return (
    economical.find(
      (model) =>
        model.scope === "workspace" && model.selectionKey === preferred,
    ) ??
    economical[0] ??
    (models.length === 1 ? models[0] : undefined)
  );
}

export function remainingTime(expires: number, now: number) {
  const ms = expires - now;
  if (ms <= 0) return;
  if (ms < 60_000) return `${Math.ceil(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.ceil(ms / 60_000)} min`;
  return `${Math.ceil(ms / 3_600_000)} h`;
}

export function modelDisclosure(
  scope: PhoneModel["scope"],
  workspace: string,
  partial: boolean,
) {
  const target =
    scope === "workspace" ? `${workspace}’s model` : "your personal model";
  return `Sends the ${partial ? "partial text" : "text"} to ${target}.`;
}

// Called only by the explicit Organize action, with the exact visible choice.
export function confirmedModel(
  model: PhoneModel,
  isPrivate: boolean,
): TranscriptionModel {
  const cost = model.costNotice ? { confirmedCost: true as const } : {};
  return model.scope === "workspace"
    ? {
        scope: model.scope,
        selectionKey: model.selectionKey,
        ...(isPrivate && { allowPrivate: true }),
        ...cost,
      }
    : {
        scope: model.scope,
        aiModelId: model.aiModelId,
        modelId: model.modelId,
        ...cost,
      };
}

export type RecordingAction = "private" | "public" | "stop";

// Only an interrupted legacy recording can already have a model.
export function needsPhoneConsent(
  state: TranscriptionState,
  action: RecordingAction,
) {
  return (
    (state.source === "room" || state.source === "file") &&
    state.model?.scope === "workspace" &&
    !state.model.allowPrivate &&
    (action === "private" || (action === "stop" && state.isPrivate))
  );
}

export function privacyLocked(state: TranscriptionState) {
  return state.isPrivate && (state.source === "mac" || !!state.cannotResume);
}

// A dialog may stay open across an interruption or a change of recording.
// A confirmation is valid only for the recording that prompted it.
export async function applyRecordingAction(
  client: Pick<TranscriptionClient, "snapshot" | "setPrivate" | "stop">,
  rootId: string,
  action: RecordingAction,
  confirmed = false,
) {
  const state = client.snapshot();
  if (!liveCapture(state) || state.rootId !== rootId) return;
  if (action === "public") {
    if (state.isPrivate && !privacyLocked(state))
      await client.setPrivate(false);
    return;
  }
  if (needsPhoneConsent(state, action)) {
    if (!confirmed) return;
    await client.setPrivate(true, true);
    const current = client.snapshot();
    if (
      !liveCapture(current) ||
      current.rootId !== rootId ||
      !current.isPrivate ||
      current.model?.scope !== "workspace" ||
      !current.model.allowPrivate
    )
      return;
  } else if (confirmed) {
    return;
  } else if (action === "private" && !state.isPrivate) {
    await client.setPrivate(true);
  }
  if (action === "stop") await client.stop();
}

export function waitingForMacConsent(state: TranscriptionState) {
  return (
    state.source === "mac" &&
    state.phase === "stopping" &&
    state.isPrivate &&
    state.awaitingMacConsent === true
  );
}

// The server expires an unbound root as a terminal failure, not a model failure.
export function expiredRecording(post: TranscriptionPost) {
  return (
    post.status === "failed" &&
    post.error === "The recording expired before a model was selected."
  );
}

export function recordingFailure(post: TranscriptionPost, recorder: boolean) {
  if (post.status !== "failed") return;
  const generic =
    post.error?.trim() ||
    "The recording device couldn’t finish the transcription.";
  if (!recorder || !post.canManage || expiredRecording(post))
    return { reason: generic, retry: false };
  if (
    post.source === "mac" ||
    post.source === "call" ||
    post.modelFailure?.scope === "personal"
  )
    return {
      reason: "Try again on the device that recorded this conversation.",
      retry: false,
    };
  // A later recommendation cannot identify the model that failed.
  const name = post.modelFailure?.name.trim();
  return { reason: name ? `${name} didn’t respond.` : generic, retry: true };
}

// The restored Send button occupies the old Stop target. A second tap there
// is still part of the Stop gesture. A tap elsewhere can act immediately.
type Activation = Pick<MouseEvent, "clientX" | "clientY" | "detail">;

export function repeatedStop(first: Activation, next: Activation) {
  return (
    next.detail > 1 ||
    (first.detail === 0 && next.detail === 0) ||
    Math.hypot(first.clientX - next.clientX, first.clientY - next.clientY) <= 32
  );
}

export function protectStopGesture(first: MouseEvent) {
  const guard = new AbortController();
  const options = { capture: true, signal: guard.signal };
  const targets = ".m-compose .m-send, .tx-organize, .tx-finish";
  function prevent(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(targets) &&
        repeatedStop(first, event)
      )
        prevent(event);
    },
    options,
  );
  setTimeout(() => guard.abort(), 600);
  if (first.detail !== 0) return;
  const held = new AbortController();
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (!event.repeat) held.abort();
      else prevent(event);
    },
    { capture: true, signal: held.signal },
  );
  document.addEventListener("keyup", () => held.abort(), {
    once: true,
    signal: held.signal,
  });
  window.addEventListener("blur", () => held.abort(), {
    once: true,
    signal: held.signal,
  });
}
