import type {
  StartTranscription,
  TranscriptionClient,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionPost } from "@work-system/protocol/transcriptions";
import { liveCapture } from "./transcription";

type AvailableModels = Awaited<ReturnType<TranscriptionClient["models"]>>;
export type PhoneModel = NonNullable<AvailableModels["workspace"]>;

// A phone may request capture on the paired Mac, but never chooses its model.
export function phoneStart(
  options: Pick<
    StartTranscription,
    "channelId" | "source" | "isPrivate" | "file"
  >,
  workspace: PhoneModel | undefined,
  consent?: PhoneModel,
): StartTranscription | undefined {
  const { channelId, source, isPrivate, file } = options;
  if (source === "mac") return { channelId, source, isPrivate };
  if (source === "call" || (source === "file" && !file)) return;
  if (!workspace || (isPrivate && consent !== workspace)) return;
  return {
    channelId,
    source,
    isPrivate,
    ...(source === "file" && { file }),
    model: isPrivate
      ? { scope: "workspace", allowPrivate: true }
      : { scope: "workspace" },
  };
}

export function modelDescription(workspace: PhoneModel) {
  const purpose =
    "Gets the text to correct errors, group topics and write first-person replies.";
  return workspace.hasFallback === true
    ? `${purpose} If it isn’t available, another workspace model is used.`
    : purpose;
}

export type RecordingAction = "private" | "public" | "stop";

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

export function recordingFailure(post: TranscriptionPost, recorder: boolean) {
  if (post.status !== "failed") return;
  const generic =
    post.error?.trim() ||
    "The recording device couldn’t finish the transcription.";
  if (!recorder || !post.canManage) return { reason: generic, retry: false };
  if (
    post.source === "mac" ||
    post.source === "call" ||
    post.modelFailure?.scope === "personal"
  )
    return {
      reason: "Try again on the device that recorded this conversation.",
      retry: false,
    };
  // Only the receipt can identify the model that failed. Setup may now
  // point at a different default or an available fallback.
  const name = post.modelFailure?.name.trim();
  return { reason: name ? `${name} didn’t respond.` : generic, retry: true };
}
