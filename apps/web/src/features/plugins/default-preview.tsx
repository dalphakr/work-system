import { useQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { PluginWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import { RotateCwIcon } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { callCommand } from "../../api";
import type { Navigate, Session } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { FrameNavigation, LocationLink } from "../../location-link";
import { withAttachmentPost } from "../../location-url";
import { fromPinnedParent } from "../../pinned-file";
import { hasProjectRuntime } from "../local/client";
import { fileTreeQuery } from "../local/file-data";
import { useInstalledCatalog } from "./catalog-data";
import {
  type DefaultFileViews,
  resolveDefaultFileViews,
} from "./default-views";
import {
  defaultPreviewQueries,
  defaultPreviewStep,
  deviceFolderTreeState,
} from "./device-folder-gate";
import { documentReferencesIn } from "./embed-reference";
import type { FileResource } from "./entries";
import { fileViewerStatus } from "./file-embed-installation";
import { pluginLocation } from "./location";
import { watchSavedWidget } from "./saved-widget-events";
import { PluginSurface } from "./view";

interface Props {
  resource: FileResource;
  session: Session;
  navigate: Navigate;
  fallback: ReactNode;
  parentViewId?: string;
  fromPostId?: string;
  referenceMarkdown?: string;
  size?: { width?: number; height?: number };
}

// Only the measured height survives a Preview teardown, never its contents or grant.
const previewHeights = new WeakMap<Session, Map<string, number>>();
function PreviewInstance({
  measureKey,
  resource,
  session,
  navigate,
  fallback,
  parentViewId,
  fromPostId,
  referenceMarkdown,
  size,
}: Props & { measureKey?: string }) {
  const attachmentId =
    "attachmentId" in resource ? resource.attachmentId : undefined;
  const projectId = "projectId" in resource ? resource.projectId : undefined;
  const posted = useCallback(
    (location: ReturnType<typeof pluginLocation>) =>
      attachmentId
        ? withAttachmentPost(location, attachmentId, fromPostId)
        : location,
    [attachmentId, fromPostId],
  );
  const open = useCallback<Navigate>(
    (location, options) => navigate(posted(location), options),
    [navigate, posted],
  );
  const reported = useRef(
    measureKey ? previewHeights.get(session)?.get(measureKey) : undefined,
  );
  const [opening] = useState(resource);
  const [attempt, retry] = useState(0);
  const [folderRequired, setFolderRequired] = useState(false);
  const [resolution, setResolution] = useState<
    { views: DefaultFileViews | null } | { error: true }
  >();
  useEffect(() => {
    const request = new AbortController();
    setResolution(undefined);
    setFolderRequired(false);
    resolveDefaultFileViews(opening, request.signal, parentViewId).then(
      (views) => {
        if (!request.signal.aborted) setResolution({ views });
      },
      () => {
        if (!request.signal.aborted) setResolution({ error: true });
      },
    );
    return () => request.abort();
  }, [opening, attempt, parentViewId]);
  const localRuntime = hasProjectRuntime();
  const resolvedViews =
    resolution && "views" in resolution ? resolution.views : undefined;
  const previewPluginId =
    resolvedViews?.preview?.source === "installed"
      ? resolvedViews.preview.pluginId
      : undefined;
  const { needsCatalog } = defaultPreviewQueries({
    views: resolvedViews,
    projectFile: !!projectId,
    localRuntime,
    folderRequired,
  });
  const installed = useInstalledCatalog(session, needsCatalog);
  const installedPlugin = previewPluginId
    ? installed.data?.find((row) => row.id === previewPluginId)
    : undefined;
  const catalogState = {
    isPending: installed.isPending,
    isSuccess: installed.isSuccess,
    runOn: installedPlugin?.runOn,
  };
  const { checkFolder } = defaultPreviewQueries({
    views: resolvedViews,
    projectFile: !!projectId,
    localRuntime,
    catalog: catalogState,
    folderRequired,
  });
  // 06 FM-10, 07 CF-26: check whether this device linked the project's local
  // folder before mounting a device-plugin Preview that would prompt Allow first.
  const tree = useQuery({
    ...fileTreeQuery(session, projectId ?? ""),
    enabled: checkFolder,
  });
  const previewStep = defaultPreviewStep({
    resolution,
    projectFile: !!projectId,
    localRuntime,
    catalog: catalogState,
    tree: deviceFolderTreeState(tree),
    folderRequired,
  });
  const postedPlugin =
    !attachmentId &&
    !parentViewId &&
    fromPostId &&
    referenceMarkdown &&
    resolution &&
    "views" in resolution
      ? resolution.views?.preview?.pluginId
      : undefined;
  const placement = useFramePlacement();
  const [postGate, setPostGate] = useState<{
    pluginId: string;
    unavailable?: string;
  }>();
  useLayoutEffect(() => {
    if (!postedPlugin || !fromPostId || !referenceMarkdown) return;
    let request: AbortController | undefined;
    let unavailable = false;
    let knownName: string | undefined;
    function verify(
      pluginId: string,
      threadId: string,
      markdown: string,
      checkAccess: boolean,
    ) {
      request?.abort();
      const current = new AbortController();
      request = current;
      if (checkAccess) setPostGate(undefined);
      void Promise.all([
        callCommand(
          conversationCommands.getThread,
          { threadId },
          current.signal,
        ),
        fileViewerStatus(pluginId, current.signal, knownName),
      ])
        .then(async ([{ thread }, row]) => {
          if (current.signal.aborted) return;
          if (
            thread.id !== threadId ||
            thread.deletedAt ||
            !documentReferencesIn(thread.body).embeds.has(markdown)
          ) {
            setPostGate(undefined);
            return;
          }
          const disabled = row.status === "disabled";
          knownName = row.displayName;
          if (!disabled && unavailable) {
            const views = await resolveDefaultFileViews(
              opening,
              current.signal,
            );
            if (current.signal.aborted) return;
            setResolution({ views });
          }
          unavailable = disabled;
          setPostGate({
            pluginId,
            unavailable: disabled ? row.displayName : undefined,
          });
        })
        .catch(() => {
          if (!current.signal.aborted) setPostGate(undefined);
        });
    }
    const check = () =>
      verify(postedPlugin, fromPostId, referenceMarkdown, true);
    const stop = watchSavedWidget(
      () => postedPlugin,
      check,
      () => verify(postedPlugin, fromPostId, referenceMarkdown, false),
    );
    check();
    return () => {
      stop();
      request?.abort();
    };
  }, [postedPlugin, fromPostId, referenceMarkdown, opening]);
  const loading = (
    <Skeleton
      role="status"
      aria-label="Loading preview"
      className="block w-full"
      style={{ height: reported.current ?? size?.height ?? 120 }}
    />
  );
  if (postedPlugin && postGate?.pluginId !== postedPlugin) return loading;
  if (postedPlugin && postGate?.unavailable && referenceMarkdown)
    return (
      <PluginWidget
        plugin={{
          name: postGate.unavailable,
          displayName: postGate.unavailable,
        }}
        frame={placement === "split" ? "main" : placement}
        content={{ state: "unavailable", source: referenceMarkdown }}
      />
    );
  if (previewStep.mode === "loading") return loading;
  if (previewStep.mode === "error")
    return (
      <div role="alert">
        Couldn't load the file preview.{" "}
        <Button size="sm" variant="outline" onClick={() => retry((n) => n + 1)}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    );
  const views = resolvedViews;
  if (previewStep.mode === "fallback" || !views) return fallback;
  const { lines, heading, block, page } = resource;
  const position = { lines, heading, block, page };
  if (previewStep.mode === "chip" || !views.preview) {
    const name =
      "name" in resource
        ? resource.name
        : (resource.filePath.split("/").at(-1) ?? resource.filePath);
    const styledChip =
      !!attachmentId ||
      previewStep.folderGate === "link-folder" ||
      folderRequired;
    return (
      <LocationLink
        element="file"
        location={posted(pluginLocation({ ...views.file, ...position }, name))}
        className={
          styledChip
            ? "inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            : undefined
        }
      >
        {styledChip ? (
          <>
            <FileIcon path={name} className="size-3.5 shrink-0" />
            <span className="truncate">{name}</span>
          </>
        ) : (
          name
        )}
      </LocationLink>
    );
  }
  return (
    <PluginSurface
      key={JSON.stringify([lines?.start, lines?.end, heading, block, page])}
      widget
      target={{ ...views.preview, ...position }}
      session={session}
      navigate={open}
      parentViewId={parentViewId}
      postedImageOrigin={attachmentId && !parentViewId ? fromPostId : undefined}
      previewSize={size}
      previousHeight={reported.current}
      onPreviewHeight={(value) => {
        if (!Number.isFinite(value) || value <= 0) return;
        reported.current = value;
        if (!measureKey) return;
        const heights =
          previewHeights.get(session) ?? new Map<string, number>();
        heights.delete(measureKey);
        heights.set(measureKey, value);
        if (heights.size > 128)
          heights.delete(heights.keys().next().value ?? "");
        previewHeights.set(session, heights);
      }}
      onFolderRequired={
        projectId && !attachmentId ? () => setFolderRequired(true) : undefined
      }
    />
  );
}

/** A newly mounted embed chooses a default once. Its existing instance keeps its chosen installation. */
export function DefaultPluginPreview(props: Props) {
  const { session: s, parentViewId } = props;
  const frameId = useContext(FrameNavigation)?.pluginContext?.frameId;
  const r = fromPinnedParent(props.resource, parentViewId);
  const key = JSON.stringify([
    s.workspace.id,
    s.member.id,
    parentViewId,
    props.referenceMarkdown && [props.fromPostId, props.referenceMarkdown],
    "attachmentId" in r
      ? ["attachment", r.attachmentId]
      : [r.projectId, r.filePath, r.kind, r.fileSource, r.ref, r.refOrigin],
  ]);
  const measureKey = frameId
    ? JSON.stringify([frameId, props.fromPostId, r, props.size])
    : undefined;
  return (
    <PreviewInstance
      key={key}
      measureKey={measureKey}
      {...props}
      resource={r}
    />
  );
}
