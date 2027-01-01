import { useRecordingRetention } from "@work-system/ui/hooks/use-recording-retention";
import { useEffect } from "react";
import type { ScreenProps } from "../../feature";
import { useCaptureClient } from "../conversations/transcription/client";

export function useWorkspaceRecordings(
  props: Pick<ScreenProps, "command" | "session">,
) {
  const client = useCaptureClient(props);
  const settings = useRecordingRetention(client);
  const { refresh } = settings;
  useEffect(() => {
    window.addEventListener("work-system:ipad-resumed", refresh);
    return () =>
      window.removeEventListener("work-system:ipad-resumed", refresh);
  }, [refresh]);
  return settings;
}
