import type {
  StartTranscription,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";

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
