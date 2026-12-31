import {
  type TranscriptionClient,
  type TranscriptionOptions,
  transcriptionClient,
} from "@work-system/protocol/transcription-client";
import { transcriptionCommands } from "@work-system/protocol/transcriptions";
import { useMemo, useSyncExternalStore } from "react";
import type { ScreenProps } from "../../../feature";
import { isIPad } from "../../../ipad/platform";
import { workspaceOrigin } from "../../../registered-workspaces";
import { hasLocalRuntime, localCommand } from "../../local/client";

export function capturePlatform() {
  if (isIPad()) return "ipad";
  return hasLocalRuntime() ||
    (typeof window !== "undefined" && "workSystemTranscription" in window)
    ? "mac"
    : "web";
}

const personalModel: NonNullable<
  TranscriptionOptions["personalModel"]
> = async (input, signal) =>
  transcriptionCommands.organize.output.parse(
    await localCommand("local.models.transcription", input, signal),
  );

export function useCaptureClient({
  command,
  session,
}: Pick<ScreenProps, "command" | "session">) {
  const workspaceId = session.workspace.id;
  const memberId = session.member.id;
  const displayName = session.member.name;
  const registrationId =
    typeof window !== "undefined" ? workspaceOrigin() : undefined;
  const platform = capturePlatform();
  return useMemo(
    () =>
      transcriptionClient({
        workspaceId,
        memberId,
        displayName,
        registrationId,
        command,
        platform,
        ...(platform === "mac" && hasLocalRuntime() && { personalModel }),
      }),
    [workspaceId, memberId, displayName, registrationId, command, platform],
  );
}

export function useCaptureState(client: TranscriptionClient) {
  return useSyncExternalStore(
    client.subscribe,
    client.snapshot,
    client.snapshot,
  );
}

export function captureError(reason: unknown) {
  return reason instanceof Error && reason.message
    ? reason.message
    : "Couldn't complete the recording. Try again.";
}
