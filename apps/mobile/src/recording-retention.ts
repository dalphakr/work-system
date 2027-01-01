import { useRecordingRetention } from "@work-system/ui/hooks/use-recording-retention";
import { useEffect } from "react";
import { observe } from "./native";
import { useClient } from "./transcription-session";
import { useApp } from "./workspace";

export function useWorkspaceRecordings() {
  const { api } = useApp();
  const client = useClient();
  const settings = useRecordingRetention(client, api.lifetime.signal);
  const { refresh } = settings;
  useEffect(
    () =>
      observe((event) => {
        if (event.event === "resume") void refresh();
      }),
    [refresh],
  );
  return settings;
}
