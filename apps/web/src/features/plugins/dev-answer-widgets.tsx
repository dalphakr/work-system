import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import type { Session } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { workspaceOrigin } from "../../registered-workspaces";
import { hasLocalRuntime } from "../local/client";
import { sweepBlockWidgetStates } from "./block-widget-sweep";
import { useCatalog } from "./catalog-data";
import {
  type AnswerScope,
  type DevWidget,
  listDevWidgets,
  openDevWidget,
} from "./dev-widget-source";
import { ResultFrame } from "./result-frame";
import { blockWidgetState } from "./widget-state";

export function DevAnswerWidgets(props: {
  session: Session;
  threadId: string;
  answerId: string;
}) {
  return !isIPad() && hasLocalRuntime() ? <AnswerWidgets {...props} /> : null;
}

function AnswerWidgets({
  session,
  threadId,
  answerId,
}: {
  session: Session;
  threadId: string;
  answerId: string;
}) {
  const { development } = useCatalog(session);
  useEffect(() => {
    void sweepBlockWidgetStates({
      workspaceId: session.workspace.id,
      memberId: session.member.id,
    });
  }, [session.workspace.id, session.member.id]);
  const loaded = development.isSuccess
    ? development.data.filter((p) => p.status === "enabled")
    : [];
  const enabled = session.member.active && loaded.length > 0;
  const scope = { threadId, answerId, expectedMemberId: session.member.id };
  const key = [
    workspaceOrigin(),
    session.workspace.id,
    session.member.id,
    threadId,
    answerId,
  ];
  const descriptors = useQuery({
    queryKey: ["dev-answer-widgets", ...key],
    enabled,
    queryFn: ({ signal }) => listDevWidgets(scope, signal),
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: enabled ? 3000 : false,
  });
  if (!enabled || !descriptors.isSuccess) return null;
  return (
    <>
      {descriptors.data.map((widget) => {
        const plugin = loaded.find(
          (p) =>
            p.id === widget.pluginId && p.activeReleaseId === widget.releaseId,
        );
        if (!plugin) return null;
        const instance = JSON.stringify([
          ...key,
          widget.id,
          widget.pluginId,
          widget.releaseId,
          widget.resource,
        ]);
        return (
          <DeviceResultFrame
            session={session}
            key={instance}
            instance={instance}
            scope={scope}
            widget={widget}
            displayName={plugin.displayName}
          />
        );
      })}
    </>
  );
}

function DeviceResultFrame({
  session,
  instance,
  scope,
  widget,
  displayName,
}: {
  instance: string;
  session: Session;
  scope: AnswerScope;
  widget: DevWidget;
  displayName: string;
}) {
  const { threadId, answerId, expectedMemberId } = scope;
  const open = useCallback(
    (signal: AbortSignal) =>
      openDevWidget({ threadId, answerId, expectedMemberId }, widget, signal),
    [threadId, answerId, expectedMemberId, widget],
  );
  const widgetState = useMemo(() => blockWidgetState(instance), [instance]);
  return (
    <ResultFrame
      session={session}
      instance={instance}
      pluginName={widget.pluginName}
      displayName={displayName}
      open={open}
      widgetState={widgetState}
    />
  );
}
