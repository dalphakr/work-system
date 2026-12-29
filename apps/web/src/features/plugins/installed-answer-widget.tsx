import { PluginToolResultWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { CommandError } from "../../api";
import type { Session } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { isIPad } from "../../ipad/platform.ts";
import { workspaceOrigin } from "../../registered-workspaces";
import { sweepBlockWidgetStates } from "./block-widget-sweep";
import { useInstalledCatalog } from "./catalog-data";
import { InstalledAppIcon } from "./installed-app-icon";
import { ResultFrame } from "./result-frame";
import type { OpenedWidget } from "./result-guest";
import { openSavedWidget, savedWidgetReference } from "./saved-widget";

import { watchSavedWidget } from "./saved-widget-events";
import { blockWidgetState } from "./widget-state";

type AnswerWidgetProps = {
  session: Session;
  answerId: string;
  markdown: string;
};

export function InstalledAnswerWidget(props: AnswerWidgetProps) {
  if (isIPad() || !props.session.member.active) return null;
  const key = JSON.stringify([
    workspaceOrigin(),
    props.session.workspace.id,
    props.session.member.id,
    props.answerId,
    props.markdown,
  ]);
  return <SavedWidget key={key} instance={key} {...props} />;
}

function SavedWidget({
  session,
  markdown,
  instance,
}: AnswerWidgetProps & { instance: string }) {
  const reference = useMemo(() => savedWidgetReference(markdown), [markdown]);
  const placement = useFramePlacement();
  const installed = useInstalledCatalog(session);
  const [installation, setInstallation] =
    useState<Pick<OpenedWidget, "pluginId" | "releaseId">>();
  const pluginId = installation?.pluginId;
  const [revision, renew] = useState(0);
  const widgetState = useMemo(() => blockWidgetState(instance), [instance]);
  useEffect(() => {
    void sweepBlockWidgetStates({
      workspaceId: session.workspace.id,
      memberId: session.member.id,
    });
  }, [session.workspace.id, session.member.id]);
  const open = useCallback(
    async (signal: AbortSignal) => {
      if (!reference) throw Error("Invalid widget reference.");
      const opened = await openSavedWidget(reference, signal).catch(
        (cause: unknown) => {
          // 07 PB-08: a deleted block takes its widget state with it.
          if (cause instanceof CommandError && cause.code === "not_found")
            widgetState.forget();
          throw cause;
        },
      );
      signal.throwIfAborted();
      setInstallation({
        pluginId: opened.pluginId,
        releaseId: opened.releaseId,
      });
      return opened;
    },
    [reference, widgetState],
  );
  // Retire the child and its grants before checking this saved result again.
  const invalidate = useCallback(
    () => flushSync(() => renew((value) => value + 1)),
    [],
  );
  useLayoutEffect(() => {
    if (!reference) return;
    return watchSavedWidget(() => pluginId, invalidate);
  }, [reference, pluginId, invalidate]);
  if (!reference)
    return (
      <PluginToolResultWidget
        state="unavailable"
        plugin={{ name: "Plugin", displayName: "Plugin" }}
        frame={placement === "split" ? "main" : placement}
        source={markdown}
      />
    );
  const plugin = installed.data?.find((row) => row.id === pluginId);
  return (
    <ResultFrame
      session={session}
      key={revision}
      instance={JSON.stringify([instance, revision])}
      source={markdown}
      pluginName={reference.plugin}
      displayName={plugin?.displayName ?? reference.plugin}
      icon={
        plugin && plugin.activeReleaseId === installation?.releaseId ? (
          <InstalledAppIcon pluginId={plugin.id} session={session} />
        ) : undefined
      }
      open={open}
      onExpired={invalidate}
      widgetState={widgetState}
    />
  );
}
