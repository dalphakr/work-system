import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { deviceHomeKey } from "./device-homes";
import {
  type DevicePrompt,
  type DeviceStatus,
  reviewDevicePermission,
} from "./device-permission";

type Review = {
  scope: string;
  catalogRelease: string;
} & (
  | { prompt: DevicePrompt | undefined }
  | { approved: DeviceStatus }
  | { error: string }
);

export function useDevicePermission(
  pluginId: string,
  scope: string,
  active: string | undefined,
  memberId: string,
  workspaceId: string,
) {
  const client = useQueryClient();
  const [state, setState] = useState<Review>();
  // An open instance keeps its grant when another release becomes active.
  const catalogRelease =
    active &&
    state?.scope === scope &&
    "approved" in state &&
    !state.approved.missingEnv.length
      ? state.catalogRelease
      : active;
  useLayoutEffect(() => {
    if (!catalogRelease) {
      setState(undefined);
      return;
    }
    const lifetime = new AbortController();
    const key = { scope, catalogRelease };
    void reviewDevicePermission(
      pluginId,
      lifetime.signal,
      (prompt) => setState({ ...key, prompt }),
      memberId,
    ).then(
      (approved) => {
        if (lifetime.signal.aborted) return;
        const homeKey = deviceHomeKey(
          workspaceId,
          memberId,
          pluginId,
          approved.releaseId,
        );
        // Ignore a pre-Allow status request finishing after this confirmation.
        void client
          .cancelQueries({ queryKey: homeKey, exact: true })
          .then(() => {
            if (!lifetime.signal.aborted)
              client.setQueryData(
                homeKey,
                approved.missingEnv.length
                  ? "unverified"
                  : (approved.globalStatus ?? "unverified"),
              );
          });
        setState({ ...key, approved });
      },
      (error: unknown) => {
        if (!lifetime.signal.aborted)
          setState({
            ...key,
            error:
              error instanceof Error
                ? error.message
                : "Failed to check device permission.",
          });
      },
    );
    return () => lifetime.abort();
  }, [pluginId, scope, catalogRelease, memberId, workspaceId, client]);
  return catalogRelease &&
    state?.scope === scope &&
    state.catalogRelease === catalogRelease
    ? state
    : undefined;
}
