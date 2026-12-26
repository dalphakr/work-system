import {
  disableWebhook,
  setWebhookSecret,
} from "@work-system/protocol/github-webhooks";
import type { githubCommands } from "@work-system/protocol/projects";
import { GitHubWebhookControls } from "@work-system/ui/patterns/github/github-webhook-controls";
import { useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { useAddressCopy } from "./copy-address";

type Action = "save" | "disable" | "check";
type Management = NonNullable<
  ReturnType<typeof githubCommands.status.output.parse>["management"]
>;

export function WorkspaceWebhookSettings({
  webhook,
  showAddress = true,
  command,
  refresh,
}: {
  webhook: NonNullable<Management["webhook"]>;
  showAddress?: boolean;
  command: ScreenProps["command"];
  refresh: () => Promise<unknown>;
}) {
  const inFlight = useRef(false);
  const [active, setActive] = useState<Action>();
  const [error, setError] = useState("");
  const copy = useAddressCopy();

  async function update(
    kind: Action,
    action?: () => Promise<unknown>,
    failure?: string,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setActive(kind);
    setError("");
    try {
      if (action) {
        try {
          await action();
        } catch {
          setError(failure ?? "Couldn't update webhook settings.");
        }
      }
      await refresh();
    } catch {
      setError((previous) => previous || "Couldn't check webhook status.");
    } finally {
      inFlight.current = false;
      setActive(undefined);
    }
  }

  return (
    <GitHubWebhookControls
      webhook={webhook}
      showAddress={showAddress}
      {...copy}
      active={active}
      error={error}
      onCheck={() => void update("check")}
      onSave={(secret) =>
        void update(
          "save",
          () => command(setWebhookSecret, { secret }),
          "Couldn't save the signing secret. Enter it again to retry.",
        )
      }
      onDisable={() =>
        void update(
          "disable",
          () => command(disableWebhook, {}),
          "Couldn't disable webhook reception.",
        )
      }
    />
  );
}
