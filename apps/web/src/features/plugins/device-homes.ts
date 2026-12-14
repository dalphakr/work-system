import { useQueries } from "@tanstack/react-query";
import type { Session } from "../../feature";
import { hasLocalRuntime } from "../local/client";
import { readDeviceStatus } from "./device-permission";
import type { PluginItem } from "./gateway";
import type { GlobalStatus } from "./home-status";

export function deviceHomeKey(
  workspace: string,
  member: string,
  plugin: string,
  release: string,
) {
  return [
    "plugins",
    workspace,
    member,
    "device-home",
    plugin,
    release,
  ] as const;
}

export function useDeviceHomes(session: Session, items: readonly PluginItem[]) {
  const devices = hasLocalRuntime()
    ? items.filter(
        (item) => item.runOn === "device" && item.status !== "disabled",
      )
    : [];
  const results = useQueries({
    queries: devices.map((item) => ({
      queryKey: deviceHomeKey(
        session.workspace.id,
        session.member.id,
        item.id,
        item.activeReleaseId,
      ),
      queryFn: async (): Promise<GlobalStatus> => {
        const status = await readDeviceStatus(item.id, session.member.id);
        return status.releaseId === item.activeReleaseId &&
          status.allowed &&
          !status.missingEnv.length
          ? (status.globalStatus ?? "unverified")
          : "unverified";
      },
      retry: false,
    })),
  });
  return new Map(
    devices.map((item, index) => [
      item.id,
      results[index]?.isSuccess ? results[index].data : undefined,
    ]),
  );
}
