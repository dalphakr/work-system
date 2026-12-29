import { useQuery } from "@tanstack/react-query";
import type { Session } from "../../feature";
import { hasProjectRuntime } from "./client";
import { fileTreeChanges, fileTreeQuery } from "./file-data";
import { useFileTypes } from "./file-view-choice";

type Resource = {
  projectId?: string;
  filePath?: string;
  fileSource?: "remote" | "local";
  ref?: string;
};

export function useLocalFileChange(session: Session, file?: Resource) {
  const projectId =
    hasProjectRuntime() &&
    file?.fileSource === "local" &&
    !file.ref &&
    file.filePath
      ? (file.projectId ?? "")
      : "";
  const tree = useQuery({
    ...fileTreeQuery(session, projectId),
    refetchInterval: (query) => (query.state.data?.local ? 2000 : false),
  });
  const types = useFileTypes(session, projectId);
  if (!projectId || !tree.data?.local || tree.isError || types.isError)
    return undefined;
  return fileTreeChanges(tree.data, types.data?.types ?? []).find(
    (change) => change.path === file?.filePath,
  )?.status;
}
