import { skipToken, useQuery } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { useState } from "react";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { catalogKey, useInstalledCatalog } from "./catalog-data";

export function InstalledAppIcon({
  pluginId,
  session,
}: {
  pluginId: string;
  session: Session;
}) {
  const catalog = useInstalledCatalog(session);
  const plugin = catalog.isSuccess
    ? catalog.data.find((item) => item.id === pluginId)
    : undefined;
  const releaseId =
    plugin?.status === "disabled" ? undefined : plugin?.activeReleaseId;
  const image = useQuery({
    queryKey: [...catalogKey(session), "app-icon", pluginId, releaseId],
    queryFn: releaseId
      ? ({ signal }) =>
          callCommand(
            pluginCommands.installationIcon,
            { pluginId, releaseId, expectedMemberId: session.member.id },
            signal,
          )
      : skipToken,
    staleTime: Infinity,
  });
  const [failedRelease, setFailedRelease] = useState<string>();
  return (
    <PluginIcon
      icon={
        releaseId &&
        failedRelease !== releaseId &&
        image.isSuccess &&
        image.data ? (
          <img
            alt=""
            className="object-contain"
            src={`data:${image.data.mimeType};base64,${image.data.data}`}
            onError={() => setFailedRelease(releaseId)}
          />
        ) : undefined
      }
    />
  );
}
