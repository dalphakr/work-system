import { useMutation } from "@tanstack/react-query";
import { pluginCommands as c } from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import { getPluginConnectionStatus } from "@work-system/ui/patterns/plugin/plugin-types";
import type { SidebarProps } from "../../feature";
import { useRemoteLogin } from "./remote-login";

export function RemoteAccount({
  command,
  pluginId,
  connection,
  refresh,
}: {
  command: SidebarProps["command"];
  pluginId: string;
  connection: { connected: boolean; account: string | null };
  refresh: () => Promise<boolean>;
}) {
  const login = useRemoteLogin(
    command,
    { pluginId },
    connection.connected,
    refresh,
  );
  const revoke = useMutation({
    mutationFn: () => command(c.disconnect, { pluginId }),
    onSuccess: () => refresh(),
  });
  return (
    <section aria-label="Your MCP account" className="grid gap-2">
      <h2 className="font-semibold">Your account</h2>
      <p>{getPluginConnectionStatus(connection)?.label}</p>
      <div>
        <Button
          variant="outline"
          disabled={revoke.isPending}
          onClick={() => {
            if (connection.connected) revoke.mutate();
            else void login.connect();
          }}
        >
          {connection.connected ? "Disconnect" : "Connect"}
        </Button>
      </div>
      {(login.error || revoke.error) && (
        <p role="alert">{revoke.error?.message || login.error}</p>
      )}
    </section>
  );
}
