import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { Session } from "../../feature";
import { useGitHubConnected } from "../projects/github-gate";
import {
  connectProjectFolder,
  hasProjectRuntime,
  localRuntimeUnavailable,
  msg,
} from "./client";
import { fileProjectQuery, listKey } from "./file-data";

/**
 * 07 CF-26: links the project's local folder from FileTabBody's link-folder content
 * through the LF-04 Dialog. Hosts show the returned error in their own alert.
 */
export function useLinkFolder(
  session: Session,
  projectId: string,
  /** Called after the folder was linked and the project tree was refreshed. */
  onLinked?: () => void,
) {
  const cache = useQueryClient();
  const connected = useGitHubConnected();
  const linking = useRef(false);
  const [error, setError] = useState("");
  async function link() {
    if (linking.current) return;
    if (!hasProjectRuntime()) {
      setError(localRuntimeUnavailable);
      return;
    }
    linking.current = true;
    setError("");
    try {
      const project = await cache.fetchQuery(
        fileProjectQuery(session, projectId),
      );
      if (await connectProjectFolder(project, "existing", false, connected)) {
        await cache.invalidateQueries({
          queryKey: listKey(session, projectId),
        });
        onLinked?.();
      }
    } catch (e) {
      setError(msg(e));
    } finally {
      linking.current = false;
    }
  }
  return { link: () => void link(), error };
}
