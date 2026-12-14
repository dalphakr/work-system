import { useQuery } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import type { PublicAddressViewer } from "@work-system/ui/screens/settings/public-address-guide";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { canManageIntegratedServer } from "../../registered-workspaces";
import { accountKey } from "./api";

/** Opens Settings › Server, where the host Mac's owner sets the public address (02 A-60). */
export function openServerSettings() {
  window.dispatchEvent(
    new CustomEvent("work-system:open-settings", {
      detail: { section: "workspace-server" },
    }),
  );
}

/**
 * Who is looking at a missing public address, so the notice names where they can
 * set it (P-263). Only an owner sets it. For an owner away from the host Mac, the
 * server's own answer tells the kinds apart: an integrated server refuses other
 * devices (403) and a server deployed on its own has no such settings (404).
 */
export function usePublicAddressViewer(
  { session, command }: Pick<ScreenProps, "session" | "command">,
  needed: boolean,
): PublicAddressViewer {
  const host = canManageIntegratedServer(session);
  const owner = session.member.role === "owner";
  const settings = useQuery({
    queryKey: [...accountKey(session), "server-network"],
    queryFn: ({ signal }) =>
      command(accountCommands.getNetworkSettings, {}, signal),
    enabled: needed && owner && !host,
    retry: false,
  });
  if (host) return "this-device";
  if (!owner) return "member";
  // A browser on the host Mac reads the settings but can't open Settings › Server.
  if (settings.isSuccess) return "owner-integrated";
  const error = settings.error;
  if (error instanceof CommandError && error.code === "forbidden")
    return "owner-integrated";
  if (error instanceof CommandError && error.code === "not_found")
    return "owner-standalone";
  return "owner";
}
