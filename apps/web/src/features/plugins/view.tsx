import { useQuery, useQueryClient } from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { fileCommands } from "@work-system/protocol/projects";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { FileBannerArea } from "@work-system/ui/patterns/files/file-banner";
import {
  fileFormatOf,
  formatFileSize,
} from "@work-system/ui/patterns/files/file-format";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  FileTabHeader,
  type FileTabHeaderProps,
  fileTabWindowHeader,
} from "@work-system/ui/patterns/files/file-tab-header";
import {
  CloseWithoutSavingDialog,
  FileTabBody,
} from "@work-system/ui/patterns/files/index";
import { PluginFileMenuItems } from "@work-system/ui/patterns/plugin/open-with-menu";
import { showAttachmentReadOnlyNotice } from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import {
  PluginUnavailableSaveBanner,
  showPluginFileReadOnlyNotice,
} from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import {
  PluginView as DesignedView,
  PluginReleaseBanner,
  type PluginViewContent,
} from "@work-system/ui/patterns/plugin/plugin-view";
import {
  PluginWidget,
  type PluginWidgetContent,
} from "@work-system/ui/patterns/plugin/plugin-widget";
import { PluginScreen as DesignedScreen } from "@work-system/ui/screens/plugin/plugin-screen";
import { OpenPlacementMenu } from "@work-system/ui/shell/open-placement-menu";
import { ExternalLinkIcon, File } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { failureText } from "../../action-failure";
import { CommandError, callCommand } from "../../api";
import { copyText } from "../../clipboard";
import type {
  Navigate,
  OpenTarget,
  ScreenLocation,
  ScreenProps,
  Session,
} from "../../feature";
import { FrameAccessState } from "../../frame-access-state";
import { pluginWidgetLocation, readFrameWidget } from "../../frame-file-page";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { FrameDocumentRevision } from "../../frame-host";
import { useFrameToastManager } from "../../frame-toast";
import { iPadBuiltin, iPadScreen } from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";
import { ReaderCommands } from "../../ipad/reader";
import { FrameNavigation, locationUrl } from "../../location-link";
import {
  fromPinnedParent,
  registerPinnedParent,
  withFileOrigin,
  withLinkedFolder,
} from "../../pinned-file";
import type { PluginScreenContexts } from "../../plugin-screen-contexts";
import { createUuid } from "../../uuid";
import { saveAttachment } from "../conversations/attachment-row";
import { readOriginal, uploadFile } from "../conversations/attachment-transfer";
import {
  AttachmentOriginalStatus,
  AttachmentTabActions,
} from "../local/attachment-tab-header";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { useCurrentFileIssue } from "../local/current-file-issue";
import { showNewCustomFile } from "../local/custom-file-dialog";
import { useFileActions } from "../local/file-actions";
import { useLocalFileChange } from "../local/file-change-status";
import {
  addressKey,
  rememberQuote,
  useFileComments,
} from "../local/file-comment-state";
import {
  fileProjectQuery,
  fileTreeChanges,
  fileTreeQuery,
} from "../local/file-data";
import {
  fileLoc,
  fileTargets,
  handleFileAction,
} from "../local/file-navigation";
import { FileOpenWith, useFileTypes } from "../local/file-view-choice";
import { useLinkFolder } from "../local/link-folder-required";
import { registerPluginCommentStatus } from "../local/plugin-comment-status";
import { registerBranchSave } from "../projects/branch-save";
import { openSqlEditor } from "../structured-data/sql-editor-location";
import { type HostEvents, mountBridge } from "./bridge";
import { pluginKey, useCatalog } from "./catalog-data";
import {
  bindPluginQuote,
  cancelQuoteExpansion,
  checkoutStamp,
  commentJump,
  commentsDrawer,
  finishQuoteExpansion,
  type PluginCommentOrigin,
  registerCommentFrame,
  takeCommentJump,
} from "./comment-origin";
import { DeviceAllowDialog, DeviceCard } from "./device-card";
import {
  deviceFolderTreeState,
  needsDeviceFolderCheck,
  pluginSurfaceDeviceFolder,
} from "./device-folder-gate";
import { deviceHomeKey } from "./device-homes";
import {
  type DevicePrompt,
  projectFolderOf,
  reviewDevicePermission,
} from "./device-permission";
import type { diskConflict } from "./disk-conflict";
import { pluginEdits } from "./editing";
import { openView } from "./editor-open.ts";
import { fileSurfaces, hasEntry, isProjectFileScreen } from "./entries";
import { type DocumentMenu, useFileCommands } from "./file-menu";
import {
  declaredFileType,
  openedFileType,
  readFileTabIcon,
} from "./file-tab-icon";
import { type PluginView, viewGateway } from "./gateway";
import { installedHome } from "./home-status";
import { PluginInputRequests } from "./input-requests";
import { InstalledAppIcon } from "./installed-app-icon";
import { decodePlugin, type PluginTarget, pluginLocation } from "./location";
import { ownView } from "./media";
import { usePluginPins } from "./pins";
import { PluginImage } from "./plugin-image";
import { saveBeforeReleaseReload } from "./release-reload";
import { prepareSourceReload } from "./source-reload";
import { useDevicePermission } from "./use-device-permission";
import { viewAccess } from "./view-access";
import type { WidgetStateStore } from "./widget-state";

const pendingAccess = { state: "checking" } as const;
const pendingSnapshot = () => pendingAccess;
const idleSubscription = () => () => {};
export function viewInstanceKey(location: ScreenLocation) {
  const target = decodePlugin(location);
  if (!target) return location.id ?? "";
  const { path: _path, ...identity } = target;
  return JSON.stringify(identity);
}
export function PluginScreen(p: ScreenProps) {
  const target = decodePlugin(p.location);
  if (!target)
    return (
      <p role="alert" className="p-4">
        This plugin isn't available.
      </p>
    );
  return (
    <PluginSurface
      target={target}
      quoteTicket={commentJump(p.location)}
      session={p.session}
      navigate={p.navigate}
      title={p.location.title}
      setTitle={p.setTitle}
      screenContext
      widget={false}
    />
  );
}
// The history check replaces this location once it finds the named app (07 PE-02).
export function PendingAppScreen() {
  return (
    <p role="status" className="p-4">
      Opening this plugin…
    </p>
  );
}
function WorkingFileChange({
  session,
  target,
}: {
  session: Session;
  target: PluginTarget;
}) {
  const status = useLocalFileChange(session, target);
  if (!status) return null;
  const variant = {
    added: "green",
    renamed: "green",
    modified: "amber",
    deleted: "destructive",
  } as const;
  return (
    <Badge variant={variant[status]}>
      {status[0]?.toUpperCase()}
      {status.slice(1)}
    </Badge>
  );
}

function MissingWorkingFile({
  branch,
  file,
  narrow,
  session,
  navigate,
}: {
  branch: string;
  file: { projectId: string; path: string };
  narrow: boolean;
  session: Session;
  navigate: Navigate;
}) {
  const comments = useFileComments(session, file, true);
  return (
    <FileTabBody
      path={file.path}
      source="local"
      narrow={narrow}
      content={{
        kind: "not-found",
        branch,
        hasComments: !comments.error && (comments.data?.threadCount ?? 0) > 0,
      }}
      onAction={(action) => {
        if (action === "open-comments")
          void handleFileAction(navigate, "", file, action, true);
      }}
    />
  );
}

type ProjectFile = Extract<
  NonNullable<PluginView["hostContext"]["file"]>,
  { projectId: string }
>;

function LargeRemoteFile({
  file,
  byteSize,
  view,
  session,
  navigate,
}: {
  file: ProjectFile;
  byteSize?: number;
  view: PluginView & { access: ReturnType<typeof viewAccess> };
  session: Session;
  navigate: Navigate;
}) {
  const project = useQuery(fileProjectQuery(session, file.projectId)).data;
  const actions = useFileActions(
    project,
    false,
    file.ref ?? project?.defaultBranch ?? "",
    session,
    navigate,
  );
  const request = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => request.current?.abort(), [view]);
  async function open() {
    if (!project || view.access.get().state !== "active") return;
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    try {
      const status = await callCommand(
        pluginCommands.viewStatus,
        { viewId: view.hostViewId ?? view.viewId },
        current.signal,
      );
      if (
        !current.signal.aborted &&
        status.state === "active" &&
        view.access.get().state === "active"
      )
        await actions.act(
          "open-on-github",
          { kind: "file", path: file.path },
          { ref: file.ref, refOrigin: file.refOrigin },
        );
    } catch {
      if (!current.signal.aborted) await view.access.refresh();
    }
  }
  return (
    <Empty className="min-h-0 flex-1" role="alert">
      <EmptyHeader>
        <EmptyTitle>This file is too large to preview</EmptyTitle>
        <EmptyDescription className="break-all">
          {file.name}
          {byteSize !== undefined && ` · ${formatFileSize(byteSize)}`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          size="sm"
          variant="outline"
          disabled={!project}
          onClick={() => void open()}
        >
          <ExternalLinkIcon data-icon="inline-start" />
          Open on GitHub
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function AttachmentFileHeader({
  file,
  session,
  access,
  pluginId,
  navigate,
  fromPostId,
}: {
  file: Extract<
    NonNullable<PluginView["hostContext"]["file"]>,
    { attachmentId: string }
  >;
  session: Session;
  access: ReturnType<typeof viewAccess>;
  pluginId: string;
  navigate: Navigate;
  fromPostId?: string;
}) {
  return (
    <AttachmentTabActions
      id={file.attachmentId}
      name={file.name}
      fromPostId={fromPostId}
      session={session}
      navigate={navigate}
      pluginId={pluginId}
      assertAllowed={() => access.assertAllowed()}
      onDenied={() => void access.refresh()}
    />
  );
}

function InstalledFileHeader({
  menuCommands,
  onSave,
  file,
  view,
  target,
  session,
  navigate,
  icon,
  dirty,
  editedBranch,
  releaseBanner,
  dismissIssueBanner,
  commentOrigin,
  confirmSwitch,
  onReload,
  children,
}: {
  menuCommands?: DocumentMenu;
  onSave?: () => void;
  file: ProjectFile;
  view: PluginView & { fileType?: ReturnType<typeof openedFileType> };
  target: PluginTarget;
  session: Session;
  navigate: Navigate;
  icon?: string;
  dirty: boolean;
  editedBranch?: string;
  releaseBanner?: ReactNode;
  dismissIssueBanner: () => void;
  commentOrigin?: PluginCommentOrigin;
  confirmSwitch: (open: () => void) => void;
  onReload: () => void;
  children: ReactNode;
}) {
  const { projectId, path } = file;
  const tabletEditor =
    isIPad() &&
    (view.resource.uri === "ui://markdown/viewer.html" ||
      view.resource.uri === "ui://text-editor/file.html");
  const contributed = useFileCommands(
    tabletEditor ? undefined : menuCommands,
    !!file.writable,
  );
  const local = target.fileSource === "local" && !file.ref;
  const layout = frameLayouts(useFramePlacement()).header;
  const project = useQuery(fileProjectQuery(session, projectId)).data;
  const tree = useQuery({
    ...fileTreeQuery(session, projectId),
    enabled: local,
    refetchInterval: (q) => (local && q.state.data?.local ? 2000 : false),
  });
  const remoteTree = useQuery({
    queryKey: ["plugin-file-menu-tree", view.hostViewId ?? view.viewId],
    enabled: !local,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      fileCommands.listTree.output.parse(
        await viewGateway(target, view, signal).command({
          name: fileCommands.listTree.name,
          input: { projectId, ref: file.ref },
        }),
      ),
  });
  const types = useFileTypes(session, projectId);
  const workingTree = !tree.isError && tree.data?.local ? tree.data : undefined;
  const branch = local ? workingTree?.branch : project?.defaultBranch;
  const issue = useCurrentFileIssue(
    session,
    projectId,
    branch ?? "",
    local && !!workingTree?.branch,
  );
  const comments = useFileComments(session, { projectId, path }, local);
  const actions = useFileActions(
    project,
    local && !!workingTree && file.writable,
    file.ref ?? branch ?? "",
    session,
    navigate,
  );
  const remote = remoteTree.isSuccess ? remoteTree.data : undefined;
  const paths = local
    ? workingTree?.paths
    : !file.ref || remote?.revision === file.ref
      ? remote?.paths
      : undefined;
  const treeKind = paths?.includes(path)
    ? "file"
    : paths?.some((entry) => entry.startsWith(`${path}/`))
      ? "folder"
      : undefined;
  const kind = view.fileType?.kind ?? treeKind;
  if (!project || !branch || !kind || (treeKind && treeKind !== kind))
    return (
      <>
        <FrameHeader>{children}</FrameHeader>
        {releaseBanner}
      </>
    );
  const source = local ? "local" : "remote";
  const position = {
    ref: file.ref,
    refOrigin: file.refOrigin,
    line: target.lines?.start,
    endLine: target.lines?.end,
    page: target.page,
  };
  const change =
    local && !types.isError
      ? fileTreeChanges(workingTree, types.data?.types ?? []).find(
          (item) => item.path === path,
        )
      : undefined;
  const size = layout === "narrow" ? "size-3" : "size-4";
  const header: FileTabHeaderProps = {
    ...contributed,
    tablet: isIPad(),
    layout,
    source,
    projectName: project.name,
    path,
    branch,
    commitSha: file.ref,
    client: hasProjectRuntime() ? "desktop" : "runtime-disconnected",
    hasCurrentIssue: !!issue.data,
    change,
    commentCount: comments.error ? null : (comments.data?.threadCount ?? null),
    icon:
      icon || dirty ? (
        <>
          {icon ? (
            <PluginImage
              src={icon}
              fallback={<FileIcon path={path} className={size} />}
            />
          ) : (
            <FileIcon path={path} className={size} />
          )}
          {dirty && (
            <span role="img" aria-label="Unsaved changes">
              •
            </span>
          )}
        </>
      ) : undefined,
    menuItems: (
      <>
        {tabletEditor && (
          <ReaderCommands
            session={session}
            view={view}
            menu={menuCommands}
            onSave={onSave}
          />
        )}
        {treeKind && paths && types.isSuccess && types.data && (
          <FileOpenWith
            session={session}
            resource={{
              projectId,
              filePath: path,
              fileSource: source,
              kind,
              ref: file.ref,
              refOrigin: file.refOrigin,
              page: target.page,
              lines: target.lines,
              heading: target.heading,
              block: target.block,
            }}
            types={types.data.types}
            paths={paths}
            menu="dropdown"
            currentViewId={target.pluginId}
            confirmSwitch={confirmSwitch}
            navigate={navigate}
          />
        )}
        <PluginFileMenuItems onReload={onReload} />
      </>
    ),
    onOpenFolder: (folder) =>
      navigate(
        {
          kind: "project-files",
          id: JSON.stringify({ projectId, folder }),
          title: project.name,
        },
        { element: "file" },
      ),
    onAction: (action) => {
      if (action === "open-comments") {
        if (commentOrigin) {
          navigate(commentsDrawer(commentOrigin), { target: "drawer" });
        } else {
          void handleFileAction(
            navigate,
            project.identifier,
            { projectId, path },
            action,
            local,
          );
        }
      } else if (fileTargets.has(action)) {
        navigate(pluginLocation(target, file.name), {
          element: "file",
          target: fileTargets.get(action),
        });
      } else {
        void actions.act(action, { kind, path }, position);
      }
    },
  };
  const slots =
    layout === "wide" ? undefined : fileTabWindowHeader({ ...header, layout });
  return (
    <>
      <FrameHeader>
        {slots ? slots.header : <FileTabHeader {...header} />}
      </FrameHeader>
      {slots && <FrameHeaderAction>{slots.moreAction}</FrameHeaderAction>}
      {editedBranch === branch &&
      file.writable &&
      local &&
      issue.isSuccess &&
      issue.data === null ? (
        <FileBannerArea
          fullWidth={fileFormatOf(file.name) !== "markdown"}
          banners={[
            {
              kind: "editing-without-issue",
              branch,
              defaultBranch: branch === project.defaultBranch,
            },
          ]}
          onAction={(action) => {
            if (action === "choose-issue")
              navigate({
                kind: "project-issues",
                id: project.id,
                title: "Issues",
              });
            if (action === "dismiss") dismissIssueBanner();
          }}
        />
      ) : (
        releaseBanner
      )}
      {actions.dialogs}
    </>
  );
}

/** The state of a Preview whose host draws the states itself (07 CF-16, CF-22). */
export type PreviewReport =
  | PluginWidgetContent
  | { state: "too-large" }
  | { state: "link-folder" };

type PluginSurfaceProps = Parameters<typeof PluginSurfaceBody>[0];
export function PluginSurface(props: PluginSurfaceProps) {
  const target = fromPinnedParent(props.target, props.parentViewId);
  const pinnedRemote =
    !!target.ref &&
    target.fileSource === "remote" &&
    !!target.projectId &&
    hasProjectRuntime();
  const tree = useQuery({
    ...fileTreeQuery(props.session, target.projectId ?? ""),
    enabled: pinnedRemote,
  });
  if (pinnedRemote && tree.isPending)
    return props.widget ? null : (
      <FileTabBody
        path={target.filePath ?? props.title ?? ""}
        source="remote"
        content={{ kind: "loading" }}
      />
    );
  const linked = pinnedRemote && !!tree.data?.local;
  return (
    <PluginSurfaceBody
      key={linked ? "local" : "remote"}
      {...props}
      target={withLinkedFolder(target, linked)}
    />
  );
}
function PluginSurfaceBody({
  target,
  session,
  navigate,
  title,
  setTitle,
  widget,
  parentViewId,
  postedImageOrigin,
  previewSize,
  previousHeight,
  onPreviewHeight,
  frameHasHeader = false,
  screenContext = false,
  quoteTicket,
  reportPreview,
  onFolderRequired,
}: {
  target: PluginTarget;
  session: Session;
  navigate: Navigate;
  title?: string;
  setTitle?: ScreenProps["setTitle"];
  widget: boolean;
  parentViewId?: string;
  postedImageOrigin?: string;
  previousHeight?: number;
  onPreviewHeight?: (height: number) => void;
  previewSize?: { width?: number; height?: number };
  frameHasHeader?: boolean;
  screenContext?: boolean;
  quoteTicket?: string;
  /**
   * Renders only the Preview iframe and reports its state, for a host that
   * draws the states itself, such as the Before and After of a diff (07 CF-16).
   */
  reportPreview?: (report: PreviewReport) => void;
  /**
   * Called when this device must link the project's folder to read the file
   * (07 CF-26), for a host that shows one notice for several File screens.
   */
  onFolderRequired?: () => void;
}) {
  const reportRef = useRef(reportPreview);
  reportRef.current = reportPreview;
  const folderRequiredRef = useRef(onFolderRequired);
  folderRequiredRef.current = onFolderRequired;
  // Set below once the frame's folder link is known (06 FE-02).
  const linkFolderRef = useRef<() => void>(() => {});
  const placement = useFramePlacement();
  const layout = frameLayouts(placement);
  const manager = useFrameToastManager(),
    pins = usePluginPins(session);
  const queryClient = useQueryClient();
  const editedGrant = useRef<string | undefined>(undefined);
  const [editedBranch, setEditedBranch] = useState<{
    viewId: string;
    branch: string;
  }>();
  const [dismissedIssueFile, dismissIssueFile] = useState<string>();
  const [oversizedView, setOversizedView] = useState<{
    viewId: string;
    byteSize?: number;
  }>();
  const [folderRequiredView, setFolderRequiredView] = useState<string>();
  // 07 widget states: Review on a Preview drawn by its host opens Allow here.
  const [previewAllowOpen, setPreviewAllowOpen] = useState(false);
  const [initializedView, setInitializedView] = useState<string>();
  const { rows, installed, development } = useCatalog(session);
  const plugin = rows.find(
    (row) => row.source === target.source && row.item.id === target.pluginId,
  )?.item;
  const [view, setView] = useState<
      PluginView & {
        instance: string;
        fileType?: ReturnType<typeof openedFileType>;
        folderOnly: boolean;
        commentCheckout: Promise<string | null | undefined>;
        edits: ReturnType<typeof pluginEdits>;
        access: ReturnType<typeof viewAccess>;
      }
    >(),
    [error, setError] = useState(""),
    [errorCode, setErrorCode] = useState<string>(),
    [revision, reload] = useState(0);
  const clearError = () => {
    setError("");
    setErrorCode(undefined);
  };
  const captureError = (cause: unknown, fallback: string) => {
    const code =
      cause instanceof CommandError || cause instanceof LocalCommandError
        ? cause.code
        : cause instanceof Error &&
            "code" in cause &&
            typeof (cause as { code?: unknown }).code === "string"
          ? ((cause as { code?: string }).code ?? undefined)
          : undefined;
    Reflect.get(window,"recordPadStep")?.("pluginView", code ?? (cause instanceof Error ? cause.name : "unknown"));
    setErrorCode(code);
    setError(cause instanceof Error ? cause.message : fallback);
  };
  const navigation = useContext(FrameNavigation);
  const bindFile = navigation?.bindFile;
  const setFilePage = widget ? undefined : navigation?.setFilePage;
  const file = view?.hostContext.file;
  const contextProjectId =
    screenContext && file && "projectId" in file ? file.projectId : "";
  const contextProject = useQuery(
    fileProjectQuery(session, contextProjectId),
  ).data;
  const contextFrame = navigation?.pluginContext;
  const contextLocation = screenContext ? contextFrame?.locationId : undefined;
  const contextRegistry = contextFrame?.registry;
  const contextFrameId = contextFrame?.frameId;
  const frameLayout = contextFrame?.layout;
  const frameEntryIndex =
    contextFrameId !== undefined
      ? frameLayout?.frames[contextFrameId]?.index
      : undefined;
  const frameEntry =
    contextFrameId !== undefined && frameEntryIndex !== undefined
      ? frameLayout?.frames[contextFrameId]?.entries[frameEntryIndex]
      : undefined;
  const viewerOwner =
    frameEntry?.kind === "file" &&
    target.entrypoint === "file" &&
    target.source === "installed" &&
    plugin?.builtIn &&
    view &&
    view.pluginId === target.pluginId &&
    view.releaseId
      ? JSON.stringify([
          session.workspace.id,
          session.member.id,
          target.pluginId,
          view.releaseId,
          target.fileSource,
          target.ref,
        ])
      : undefined;
  const frameLocationId =
    contextFrame?.locationId || viewerOwner
      ? pluginWidgetLocation(frameEntry)
      : undefined;
  const saveFrameWidgetState = contextFrame?.saveWidgetState;
  const latestFrameLayout = useRef(frameLayout);
  latestFrameLayout.current = frameLayout;
  // 07 PB-08: a tab or Drawer keeps window.openai.widgetState in its history
  // entry, which the shell saves on this device and drops with the frame.
  const frameWidgetStateStore = useMemo<WidgetStateStore | undefined>(() => {
    if (
      widget ||
      parentViewId ||
      !contextFrameId ||
      !frameLocationId ||
      frameEntryIndex === undefined ||
      !saveFrameWidgetState
    )
      return undefined;
    const save = saveFrameWidgetState.bind(
      null,
      frameEntryIndex,
      frameLocationId,
    );
    return {
      read() {
        const entry =
          latestFrameLayout.current?.frames[contextFrameId]?.entries[
            frameEntryIndex
          ];
        return readFrameWidget(entry, frameLocationId, viewerOwner);
      },
      save: (position) => save(position, viewerOwner),
      forget: () => save(null, viewerOwner),
    };
  }, [
    widget,
    parentViewId,
    contextFrameId,
    frameEntryIndex,
    frameLocationId,
    viewerOwner,
    saveFrameWidgetState,
  ]);
  const contextPlugin = plugin?.name;
  const contextTitle = plugin?.displayName;
  const contextFile =
    contextProject && file && "path" in file
      ? `${contextProject.identifier}:${file.path}`
      : undefined;
  const confirmed =
    file &&
    "projectId" in file &&
    file.projectId === target.projectId &&
    file.path === target.filePath &&
    file.ref &&
    file.ref === target.ref
      ? file
      : undefined;
  const boundTarget = confirmed?.refOrigin
    ? { ...target, refOrigin: confirmed.refOrigin }
    : target;
  const builtinName = isIPad() && plugin ? iPadBuiltin(plugin) : plugin?.name;
  const builtinReader =
    !parentViewId &&
    !widget &&
    target.source === "installed" &&
    target.fileSource === "local" &&
    target.entrypoint === "file" &&
    !target.ref &&
    !!plugin?.builtIn &&
    (builtinName === "media" || builtinName === "pdf") &&
    plugin.activeReleaseId === view?.releaseId;
  const builtinQueryFile =
    !parentViewId &&
    target.source === "installed" &&
    target.fileSource === "local" &&
    target.entrypoint === "file" &&
    !!plugin?.builtIn &&
    builtinName === "markdown" &&
    plugin.runOn === null &&
    plugin.activeReleaseId === view?.releaseId;
  const nativeMedia =
    target.source === "installed" &&
    !!plugin?.builtIn &&
    builtinName === "media" &&
    (target.entrypoint === "file" || target.entrypoint === "preview");
  // 06 FM-02: only the Markdown plugin the server bundles may frame https
  // pages for `{% iframe %}`. A package's own manifest can't ask for it.
  const framePages =
    target.source === "installed" &&
    !!plugin?.builtIn &&
    builtinName === "markdown" &&
    plugin.activeReleaseId === view?.releaseId;
  const grantId = view?.hostViewId ?? view?.viewId;
  useLayoutEffect(() => {
    if (!grantId || !confirmed?.ref || !confirmed.refOrigin) return;
    const origin = {
      projectId: confirmed.projectId,
      path: confirmed.path,
      ref: confirmed.ref,
      refOrigin: confirmed.refOrigin,
    };
    if (!widget) bindFile?.(origin);
    return registerPinnedParent(grantId, origin);
  }, [confirmed, widget, bindFile, grantId]);
  const access = useSyncExternalStore(
    view?.access.subscribe ?? idleSubscription,
    view?.access.get ?? pendingSnapshot,
  );
  const parentThread = useQuery({
    queryKey: [
      "plugin-parent-thread",
      session.workspace.id,
      session.member.id,
      target.threadId,
    ],
    enabled:
      target.entrypoint === "thread" &&
      !!target.threadId &&
      access.state === "active",
    queryFn: ({ signal }) =>
      callCommand(
        conversationCommands.getThread,
        { threadId: target.threadId ?? "" },
        signal,
      ),
  });
  const releaseRevoked = useRef<() => void>(undefined);
  const reopenSource =
    useRef<(confirm: () => Promise<boolean>) => Promise<boolean>>(undefined);
  const denied = access.state === "revoked";
  const checking = access.state === "checking" || access.state === "offline";
  const [height, resize] = useState(
      target.entrypoint === "preview"
        ? (previousHeight ?? previewSize?.height ?? 120)
        : 240,
    ),
    [dirty, editing] = useState(false);
  const reportFileUnsaved =
    !widget && !parentViewId && !reportPreview && target.entrypoint === "file"
      ? navigation?.reportFileUnsaved
      : undefined;
  useLayoutEffect(() => {
    if (!reportFileUnsaved || !dirty || denied) return;
    reportFileUnsaved(true);
    return () => reportFileUnsaved(false);
  }, [reportFileUnsaved, dirty, denied]);
  const [conflict, setConflict] = useState<ReturnType<typeof diskConflict>>();
  const [sourceConflict, setSourceConflict] =
    useState<Parameters<HostEvents["sourceChanged"]>[0]>();
  const [sourceUnavailable, setSourceUnavailable] = useState<{
    viewId: string;
    branch: string;
    restore: () => Promise<boolean>;
  }>();
  const [deleted, setDeleted] =
    useState<Parameters<HostEvents["deleted"]>[0]>();
  const resolving = useRef(false);
  const [referenceMenu, setReferenceMenu] =
    useState<Parameters<HostEvents["referenceMenu"]>[0]>();
  const [commentMenu, setCommentMenu] =
    useState<Parameters<HostEvents["commentMenu"]>[0]>();
  const [menuError, setMenuError] = useState("");
  const [external, setExternal] = useState<string>();
  const [embedAllow, setEmbedAllow] = useState<{
    plugin: { name: string; displayName: string };
    projectFolder?: string;
    prompt: DevicePrompt;
    cancel: () => void;
  }>();
  const embedAllowRequest = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => embedAllowRequest.current?.abort(), []);
  const [discard, confirmDiscard] = useState<{
    finish: () => void;
    cancel?: () => void;
  }>();
  const pendingDiscard = useRef(discard);
  pendingDiscard.current = discard;
  const closing = useRef(false);
  const releaseAttempt = useRef<AbortController | undefined>(undefined);
  const [outdatedToolView, setOutdatedToolView] = useState<string>();
  const [failedSave, setFailedSave] = useState<string>();
  const [failedReleaseView, setFailedReleaseView] = useState<string>();
  const reportedPage = useRef<{ viewId: string; page: number } | undefined>(
    undefined,
  );
  const releaseOpening = useRef<
    { instance: string; target: PluginTarget } | undefined
  >(undefined);
  const frame = useRef<HTMLIFrameElement>(null);
  const frameDocumentRevision = useContext(FrameDocumentRevision);
  const previewSizeRef = useRef(previewSize);
  previewSizeRef.current = previewSize;
  const targetRef = useRef(target);
  targetRef.current = target;
  const identity = viewInstanceKey(pluginLocation(target));
  const path = target.path ?? "/",
    active = plugin?.activeReleaseId;
  const devVersion = target.source === "dev" ? active : undefined;
  const missing =
    (isIPad() && target.source !== "installed") ||
    ((target.source === "dev" ? development.isSuccess : installed.isSuccess) &&
      (!plugin || plugin.status === "disabled"));
  const unavailable =
    (target.source === "dev" && !hasProjectRuntime()) ||
    (plugin?.runOn === "device" && !hasProjectRuntime());
  const previousRelease =
    target.source === "installed" &&
    !!view &&
    !!plugin &&
    view.releaseId !== plugin.activeReleaseId;
  const instanceAt = (version: number) =>
    JSON.stringify([
      session.workspace.id,
      session.member.id,
      identity,
      parentViewId,
      version,
    ]);
  const instance = instanceAt(revision);
  const existing = view?.instance === instance ? view : undefined;
  const missingSource =
    !denied && existing && sourceUnavailable?.viewId === existing.viewId
      ? sourceUnavailable
      : undefined;
  const workingSource = useQuery({
    ...fileTreeQuery(session, target.projectId ?? ""),
    enabled: !!missingSource,
  });
  const workingPath = target.filePath;
  const returnedToFile =
    workingSource.data?.local &&
    !!workingPath &&
    workingSource.data.paths.includes(workingPath);
  useEffect(() => {
    if (!missingSource || !returnedToFile || resolving.current) return;
    resolving.current = true;
    void missingSource
      .restore()
      .then((restored) => {
        if (restored)
          setSourceUnavailable((current) =>
            current === missingSource ? undefined : current,
          );
      })
      .catch(() => {})
      .finally(() => {
        resolving.current = false;
      });
  }, [missingSource, returnedToFile, workingSource.dataUpdatedAt]);
  const [fileIcon, setFileIcon] = useState<string>();
  const publishIcon =
    !widget && !parentViewId ? navigation?.publishFileIcon : undefined;
  useLayoutEffect(() => {
    setFileIcon(undefined);
    if (
      !publishIcon ||
      !existing?.fileType ||
      access.state !== "active" ||
      existing.hostContext.member.id !== session.member.id ||
      existing.hostContext.workspace.id !== session.workspace.id
    )
      return;
    const request = new AbortController();
    let clear: (() => void) | undefined;
    readFileTabIcon(
      target.source,
      {
        ...existing.fileType,
        pluginId: existing.pluginId,
        releaseId: existing.releaseId,
        viewId: existing.hostViewId ?? existing.viewId,
        expectedMemberId: session.member.id,
      },
      request.signal,
    )
      .then((image) => {
        if (
          !request.signal.aborted &&
          existing.access.get().state === "active"
        ) {
          clear = publishIcon(image);
          setFileIcon(image);
        }
      })
      .catch(() => {});
    return () => {
      request.abort();
      clear?.();
    };
  }, [
    existing,
    publishIcon,
    access.state,
    target.source,
    session.member.id,
    session.workspace.id,
  ]);
  // A device installation has no grant until this member allows it here, so its tab shows the
  // declared type icon that the file tree already shows until the view opens.
  const pendingType =
    !existing &&
    target.source === "installed" &&
    target.entrypoint === "file" &&
    plugin?.runOn === "device"
      ? declaredFileType(plugin, target.filePath)
      : undefined;
  const pendingKind = pendingType?.kind;
  const pendingExtension = pendingType?.extension;
  const pendingRelease = pendingType && plugin?.activeReleaseId;
  useLayoutEffect(() => {
    if (!publishIcon || !pendingKind || !pendingExtension || !pendingRelease)
      return;
    const request = new AbortController();
    let clear: (() => void) | undefined;
    readFileTabIcon(
      "installed",
      {
        kind: pendingKind,
        extension: pendingExtension,
        pluginId: target.pluginId,
        releaseId: pendingRelease,
        expectedMemberId: session.member.id,
      },
      request.signal,
    )
      .then((image) => {
        if (!request.signal.aborted) clear = publishIcon(image);
      })
      .catch(() => {});
    return () => {
      request.abort();
      clear?.();
    };
  }, [
    publishIcon,
    pendingKind,
    pendingExtension,
    pendingRelease,
    target.pluginId,
    session.member.id,
  ]);
  const device =
    target.source === "installed" &&
    (existing ? !!existing.hostViewId : plugin?.runOn === "device");
  const hasProjectFile = !!target.projectId && !!target.filePath;
  const localRuntime = hasProjectRuntime();
  const checkDeviceFolder = needsDeviceFolderCheck({
    device,
    projectFile: hasProjectFile,
    localRuntime,
    bypass: !!existing || !!missing || unavailable,
  });
  // 07 CF-26: check whether this device linked the project's local folder before
  // asking to allow a device plugin that still cannot read the file without it.
  const deviceTree = useQuery({
    ...fileTreeQuery(session, target.projectId ?? ""),
    enabled: checkDeviceFolder,
    // Keep a failed lookup from refetching in a loop when mounted inside DefaultPluginPreview.
    refetchOnMount: (query) => query.state.status !== "error",
  });
  const { checkPermission, folderRequired } = pluginSurfaceDeviceFolder({
    device,
    projectFile: hasProjectFile,
    localRuntime,
    existing: !!existing,
    missing: !!missing,
    unavailable,
    tree: deviceFolderTreeState(deviceTree),
    viewFolderRequired: !!existing && folderRequiredView === existing.viewId,
  });
  const permission = useDevicePermission(
    target.pluginId,
    instance,
    checkPermission ? (existing?.releaseId ?? active) : undefined,
    session.member.id,
    session.workspace.id,
  );
  const approval =
    permission && "approved" in permission ? permission.approved : undefined;
  const setup = approval?.missingEnv.length ? approval : undefined;
  const deviceRelease =
    device && existing
      ? existing.releaseId
      : approval && !setup
        ? approval.releaseId
        : undefined;
  const prompt =
    permission && "prompt" in permission ? permission.prompt : undefined;
  const permissionError =
    permission && "error" in permission ? permission.error : undefined;
  // 07 PE-09 after the first start (P-125): Allow found no Global on this device.
  const homeAbsent =
    device &&
    !existing &&
    target.entrypoint === "global" &&
    approval?.globalStatus === "absent";
  // The sidecar first discovers device entrypoints after this member allows the package.
  const unsupported =
    homeAbsent ||
    (isIPad() && !!plugin && !iPadScreen(plugin, target)) ||
    (!!plugin && !device && !previousRelease && !hasEntry(plugin, target));
  const blocked = !!missing || unavailable || unsupported;
  useEffect(() => {
    if (!homeAbsent) return;
    navigate(
      {
        kind: "plugin-details",
        id: pluginKey(target.source, target.pluginId),
        title: `${plugin?.displayName ?? "Plugin"} details`,
      },
      { target: "current" },
    );
  }, [
    homeAbsent,
    navigate,
    target.source,
    target.pluginId,
    plugin?.displayName,
  ]);
  const canReloadRelease =
    !!existing && previousRelease && !blocked && access.state === "active";
  useLayoutEffect(() => {
    if (!canReloadRelease || !existing) return;
    return () => {
      if (releaseAttempt.current) {
        releaseAttempt.current.abort();
        releaseAttempt.current = undefined;
        closing.current = false;
      }
    };
  }, [existing, canReloadRelease]);
  const preserve = !!view && dirty && !denied;
  // An interrupted editor retains its undo stack while hidden. Read-only players stop by unmounting.
  const mountFrame =
    !(builtinReader && missingSource) &&
    !!view &&
    view.hostContext.workspace.id === session.workspace.id &&
    view.hostContext.member.id === session.member.id &&
    !denied &&
    (!checking ||
      (preserve && target.entrypoint === "file" && builtinName !== "media"));
  const mountedSource =
    (!!plugin && !blocked && (!device || !!deviceRelease)) || preserve;
  const openedDevVersion =
    target.source === "dev" && preserve ? view.releaseId : devVersion;
  useEffect(() => {
    if (!mountedSource) {
      setView(undefined);
      return;
    }
    let mounted = true;
    const opening =
      releaseOpening.current?.instance === instance
        ? releaseOpening.current.target
        : targetRef.current;
    const issue = () =>
      ownView(
        openView(opening, parentViewId, previewSizeRef.current, deviceRelease, {
          fileTypes: plugin?.fileTypes,
        }).then((grant) => ({
          ...grant,
          fileType: openedFileType(grant, plugin),
          folderOnly:
            grant.hostContext.file &&
            "kind" in grant.hostContext.file &&
            grant.hostContext.file.kind
              ? grant.hostContext.file.kind === "folder"
              : !!plugin &&
                !!opening.filePath &&
                fileSurfaces(plugin, opening.filePath, "folder", opening.source)
                  .file &&
                !fileSurfaces(plugin, opening.filePath, "file", opening.source)
                  .file,
          instance,
          commentCheckout:
            opening.entrypoint === "file" && !opening.attachmentId
              ? checkoutStamp(
                  opening,
                  session.member.id,
                  session.workspace.id,
                ).catch(() => undefined)
              : Promise.resolve(undefined),
          access: viewAccess(
            grant.hostViewId ?? grant.viewId,
            grant.hostContext.file?.resourceUri,
            grant.entrypoint === "file" &&
              !!grant.hostContext.file &&
              "projectId" in grant.hostContext.file &&
              opening.source === "installed",
          ),
          edits: pluginEdits((value) =>
            callCommand(pluginCommands.setEditing, {
              viewId: grant.hostViewId ?? grant.viewId,
              dirty: value,
            }),
          ),
        })),
        deviceRelease ||
          (opening.entrypoint === "global" && hasProjectRuntime()) ||
          opening.source === "dev" ||
          opening.fileSource === "local"
          ? (input) => localCommand("local.plugin.closeView", input)
          : undefined,
      );
    let activeLease = issue();
    const lifetime = new AbortController();
    const close = (lease = activeLease) =>
      lease.ready
        .then(
          (next) => next.edits.settled(),
          () => {},
        )
        .catch(() => {})
        .then(() => lease.close())
        .catch(() => {
          console.warn("Could not release a plugin view.");
        });
    releaseRevoked.current = () => {
      lifetime.abort();
      void close();
    };
    reopenSource.current = async (confirm) => {
      const old = activeLease;
      const previous = await old.ready;
      previous.access.assertAllowed();
      const candidate = issue();
      try {
        const next = await candidate.ready;
        await next.access.refresh();
        next.access.assertAllowed();
        await prepareSourceReload(
          previous,
          next,
          viewGateway(opening, next, lifetime.signal).resource,
          lifetime.signal,
          channel.current?.sourceUri(),
        );
        previous.access.assertAllowed();
        if (!(await confirm())) return false;
        lifetime.signal.throwIfAborted();
        previous.access.assertAllowed();
        activeLease = candidate;
        setView(next);
        editing(false);
        setConflict(undefined);
        setSourceConflict(undefined);
        setDeleted(undefined);
        clearError();
        void close(old);
        return true;
      } finally {
        if (activeLease !== candidate) await close(candidate);
      }
    };
    closing.current = false;
    confirmDiscard(undefined);
    setView(undefined);
    clearError();
    setConflict(undefined);
    setSourceConflict(undefined);
    setDeleted(undefined);
    editing(false);
    activeLease.ready.then(
      (next) => {
        if (!mounted) return;
        if (
          next.hostContext.workspace.id !== session.workspace.id ||
          next.hostContext.member.id !== session.member.id
        ) {
          void close();
          setError("This plugin view belongs to another session.");
          return;
        }
        setView(next);
      },
      (caught: unknown) => {
        if (mounted) captureError(caught, "Couldn't open the plugin.");
      },
    );
    return () => {
      mounted = false;
      lifetime.abort();
      reopenSource.current = undefined;
      releaseRevoked.current = undefined;
      void close();
    };
  }, [
    identity,
    instance,
    revision,
    openedDevVersion,
    deviceRelease,
    mountedSource,
    parentViewId,
    session.workspace.id,
    session.member.id,
  ]);
  useLayoutEffect(() => view?.access.watch(window), [view]);
  useLayoutEffect(() => {
    if (!denied) return;
    releaseRevoked.current?.();
    pendingDiscard.current?.cancel?.();
    editing(false);
    closing.current = false;
    confirmDiscard(undefined);
    setError("");
    setConflict(undefined);
    setSourceConflict(undefined);
    setDeleted(undefined);
    setExternal(undefined);
    embedAllowRequest.current?.abort();
    setEmbedAllow(undefined);
    setCommentMenu(undefined);
    setReferenceMenu(undefined);
  }, [denied]);
  const name = (widget ? file?.name : title) ?? plugin?.displayName ?? "Plugin";
  const channel = useRef<ReturnType<typeof mountBridge> | undefined>(undefined);
  const actions = useRef<HostEvents>(null);
  const [fileMenu, setFileMenu] = useState<DocumentMenu>();
  const saveNotice = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A preview tab can be reused for another file before a toast expires.
    if (!isIPad() || !grantId) return;
    return () => {
      if (saveNotice.current) manager?.close(saveNotice.current);
      saveNotice.current = undefined;
    };
  }, [grantId, manager]);
  function reportSaved(title: string) {
    if (saveNotice.current) manager?.close(saveNotice.current);
    saveNotice.current = manager?.add({ title });
  }
  useEffect(() => {
    if (
      saveNotice.current &&
      (conflict || sourceConflict || deleted || failedSave || denied || dirty)
    ) {
      manager?.close(saveNotice.current);
      saveNotice.current = undefined;
    }
  }, [conflict, sourceConflict, deleted, failedSave, denied, dirty, manager]);
  function saveEdits(retry = false) {
    // The tablet menu can take focus and start a blur save before the tap.
    // Verify completion through the same fileSync path before announcing it.
    const bridge = channel.current;
    const status = existing?.access.get();
    if (
      !existing ||
      !bridge ||
      (!isIPad() && !existing.edits.dirty) ||
      (isIPad() &&
        (conflict ||
          sourceConflict ||
          deleted ||
          (!retry && failedSave === existing.viewId))) ||
      !bridge.supportsFileSync() ||
      status?.state !== "active" ||
      !status.writable
    )
      return;
    return existing.edits
      .save(() => bridge.save(), isIPad())
      .then((saved) => {
        if (bridge !== channel.current) return;
        editing(existing.edits.dirty);
        if (
          isIPad() &&
          saved &&
          !existing.edits.dirty &&
          existing.access.get().state === "active"
        )
          reportSaved("Saved on this iPad");
      })
      .catch((cause) => {
        if (bridge === channel.current)
          setError(
            cause instanceof Error ? cause.message : "Couldn't save this file.",
          );
      });
  }
  actions.current = {
    actionFailed: (title) => manager?.add({ type: "error", title }),
    hasLocalFolder: async (projectId) =>
      (await queryClient.fetchQuery(fileTreeQuery(session, projectId))).local,
    async reviewEmbedDevicePermission(input, signal) {
      embedAllowRequest.current?.abort();
      const review = new AbortController();
      embedAllowRequest.current = review;
      const lifetime = AbortSignal.any([signal, review.signal]);
      const item = installed.data?.find((row) => row.id === input.pluginId);
      const identity = {
        name: item?.name ?? input.pluginId,
        displayName: item?.displayName ?? input.displayName,
      };
      try {
        const approved = await reviewDevicePermission(
          input.pluginId,
          lifetime,
          (prompt) => {
            if (embedAllowRequest.current !== review) return;
            setEmbedAllow(
              prompt && {
                plugin: identity,
                projectFolder: projectFolderOf(item, prompt.status),
                prompt,
                cancel: () => review.abort(),
              },
            );
          },
          input.memberId,
        );
        if (lifetime.aborted) return false;
        const homeKey = deviceHomeKey(
          session.workspace.id,
          input.memberId,
          input.pluginId,
          approved.releaseId,
        );
        void queryClient
          .cancelQueries({ queryKey: homeKey, exact: true })
          .then(() => {
            queryClient.setQueryData(
              homeKey,
              approved.missingEnv.length
                ? "unverified"
                : (approved.globalStatus ?? "unverified"),
            );
          });
        return true;
      } catch (cause) {
        if (!lifetime.aborted)
          manager?.add({
            type: "error",
            title: failureText("Couldn't allow the plugin.", cause),
          });
        return false;
      } finally {
        if (embedAllowRequest.current === review) {
          embedAllowRequest.current = undefined;
          setEmbedAllow(undefined);
        }
      }
    },
    savedWidgetName: (name) =>
      installed.data?.find((row) => row.name === name)?.displayName ?? name,
    widgetFrame: placement === "split" ? "main" : placement,
    openWidgetFile(place, action) {
      if (action === "copy") void copyText(locationUrl(place).href);
      else
        navigate(place, {
          element: "file",
          target: action === "default" ? undefined : action,
        });
    },
    createCustomFile: widget
      ? undefined
      : (input, signal) =>
          showNewCustomFile({
            ...input,
            session,
            navigate,
            signal,
            source: target.source,
            pluginId: target.pluginId,
          }),
    openComments(id) {
      if (
        id === grantId &&
        commentOrigin &&
        !widget &&
        view?.access.get().state === "active" &&
        pluginLocation(commentOrigin.target).id === fileIdentity
      )
        navigate(commentsDrawer(commentOrigin), { target: "drawer" });
    },
    saveShortcut: () => saveEdits(),
    async composeComment(viewId, anchor, signal) {
      if (
        !commentOrigin ||
        widget ||
        !grantId ||
        viewId !== grantId ||
        pluginLocation(commentOrigin.target).id !== fileIdentity ||
        !file ||
        !("projectId" in file) ||
        !view ||
        !file.canComment ||
        view.access.get().state !== "active"
      )
        throw new CommandError(
          "forbidden",
          "Open the current file before commenting.",
          403,
        );
      const checkout = await checkoutStamp(
        commentOrigin.target,
        session.member.id,
      );
      signal.throwIfAborted();
      if (
        checkout !== commentOrigin.checkout ||
        view.access.get().state !== "active"
      )
        throw new CommandError("not_found", "File unavailable.", 404);
      const token = rememberQuote(
        addressKey(session, { projectId: file.projectId, path: file.path }),
        anchor,
      );
      bindPluginQuote(
        token,
        commentOrigin,
        viewId,
        anchor,
        placement === "drawer" ? view.releaseId : undefined,
      );
      navigate(commentsDrawer(commentOrigin, token), { target: "drawer" });
    },
    commentMenu(menu) {
      setMenuError("");
      setReferenceMenu(undefined);
      setCommentMenu(menu);
    },
    missingWikiName(name) {
      manager?.add({ title: `No file named "${name}"` });
    },
    referenceMenu(menu) {
      setCommentMenu(undefined);
      setMenuError("");
      setReferenceMenu(menu);
    },
    openQueryEditor: (draft) => openSqlEditor(navigate, session, draft),
    openLocation(place, gesture, element) {
      if (gesture === "longPress" && placement === "drawer") return;
      navigate(place, {
        element,
        gesture: gesture === "longPress" ? "longPress" : undefined,
        target:
          gesture === "middleClick" || gesture === "modifierClick"
            ? "background"
            : undefined,
      });
    },
    initialized: () => {
      if (view) setInitializedView(view.hostViewId ?? view.viewId);
    },
    readOnlyNotice: () => {
      if (!manager || target.entrypoint !== "file") return;
      if (view?.hostContext.file?.attachment)
        showAttachmentReadOnlyNotice(manager);
      // 06 FE-02: a project member on a desktop without the folder can link it
      // from the notice. Readers and pinned commits stay read only.
      else if (
        !isIPad() &&
        hasProjectRuntime() &&
        target.fileSource === "remote" &&
        !target.ref &&
        view?.hostContext.file?.canComment
      )
        showPluginFileReadOnlyNotice(
          { kind: "desktop", onConnect: () => linkFolderRef.current() },
          manager,
        );
      else
        showPluginFileReadOnlyNotice(
          {
            kind:
              hasProjectRuntime() || target.ref
                ? "read-only"
                : "runtime-disconnected",
          },
          manager,
        );
    },
    dirty: () => !!view?.edits.dirty,
    deleted: setDeleted,
    navigate(next) {
      if (!isIPad() && next !== path)
        navigate(pluginLocation({ ...boundTarget, path: next }, name), {
          target: "current",
        });
    },
    requestModal(modal) {
      if (isIPad()) return;
      navigate(
        pluginLocation({ ...boundTarget, modal }, plugin?.displayName ?? name),
        { target: "drawer" },
      );
    },
    async uploadFile(file, signal) {
      const id = createUuid();
      await uploadFile(callCommand, session, id, file, () => {}, signal);
      return id;
    },
    link(url) {
      if (url.origin === location.origin && url.hash.startsWith("#/")) {
        const [kind, id] = url.hash.slice(2).split("/").map(decodeURIComponent);
        if (kind) navigate({ kind, id }, { element: "link" });
      } else setExternal(url.href);
    },
    async message(viewId, threadId, markdown, send, delivery) {
      if (
        widget ||
        !session.member.active ||
        delivery.signal.aborted ||
        !view ||
        viewId !== (view.hostViewId ?? view.viewId) ||
        view.pluginId !== target.pluginId ||
        target.source !== "installed" ||
        !plugin ||
        (threadId !== undefined && view.hostContext.threadId !== threadId) ||
        view.hostContext.workspace.id !== session.workspace.id ||
        view.hostContext.member.id !== session.member.id ||
        !navigation?.deliverPluginDraft
      )
        return { status: "unavailable" };
      return navigation.deliverPluginDraft(
        view.pluginId,
        {
          plugin: {
            name: plugin.name,
            displayName: plugin.displayName,
            pluginId: view.pluginId,
          },
          ...(threadId !== undefined && { linkedThreadId: threadId }),
          ...(delivery.pluginMessage && {
            pluginMessage: delivery.pluginMessage,
          }),
          markdown,
          send,
        },
        delivery,
      );
    },
    async editing(value) {
      if (
        target.entrypoint !== "file" ||
        !view?.hostContext.file?.writable ||
        target.ref
      ) {
        throw new CommandError("forbidden", "This view is read-only.", 403);
      }
      if (value) {
        editing(true);
        const file = view.hostContext.file;
        if (
          !widget &&
          target.source === "installed" &&
          target.fileSource === "local" &&
          "projectId" in file &&
          !file.ref &&
          editedGrant.current !== view.viewId
        ) {
          const id = view.viewId;
          editedGrant.current = id;
          void queryClient
            .ensureQueryData(fileTreeQuery(session, file.projectId))
            .then(
              (tree) => {
                if (editedGrant.current !== id) return;
                if (tree.local && tree.branch)
                  setEditedBranch({ viewId: id, branch: tree.branch });
                else editedGrant.current = undefined;
              },
              () => {
                if (editedGrant.current === id) editedGrant.current = undefined;
              },
            );
        }
      }
      await view.edits.mark(value);
      editing(view.edits.dirty);
    },
    resize(value) {
      resize(value);
      onPreviewHeight?.(value);
    },
    expand() {
      navigate(
        pluginLocation(
          {
            ...boundTarget,
            entrypoint:
              target.entrypoint === "preview" ? "file" : target.entrypoint,
          },
          name,
        ),
        { target: "split" },
      );
    },
    diskChanged: setConflict,
    refreshReader(viewId) {
      if (
        !builtinReader ||
        !target.projectId ||
        !workingPath ||
        !existing ||
        existing.viewId !== viewId ||
        existing.edits.dirty
      )
        return false;
      const restore = async () => {
        if (existing.access.get().state !== "active") return false;
        // Reopen through openView, with a new grant for the current checkout.
        // Do not read an entire video through the editor's text-conflict path.
        reload((version) => (version === revision ? version + 1 : version));
        return true;
      };
      const current = channel.current;
      void queryClient
        .fetchQuery({
          ...fileTreeQuery(session, target.projectId),
          staleTime: 0,
        })
        .then(
          (tree) => {
            if (!current || current !== channel.current) return;
            if (
              tree.local &&
              tree.branch &&
              !tree.paths.includes(workingPath)
            ) {
              setSourceUnavailable({ viewId, branch: tree.branch, restore });
            } else void restore();
          },
          () => {
            if (current && current === channel.current) void restore();
          },
        );
      return true;
    },
    sourceChanged: (banner) => {
      setConflict(undefined);
      const bridge = channel.current;
      const reopen = reopenSource.current;
      const projectId = target.projectId;
      if (
        !banner ||
        !builtinQueryFile ||
        widget ||
        target.ref ||
        !projectId ||
        !workingPath ||
        !existing ||
        !bridge ||
        !reopen ||
        existing.edits.dirty
      ) {
        setSourceConflict(banner);
        return;
      }
      const active = () =>
        bridge === channel.current && existing.access.get().state === "active";
      const restore = () => reopen(() => banner.resolve("reload"));
      const showConflict = () => {
        if (active()) setSourceConflict(banner);
      };
      void bridge
        .save({ requireFileSync: true })
        .then(async (clean) => {
          if (!active()) return;
          if (!clean || existing.edits.dirty) return showConflict();
          const tree = await queryClient.fetchQuery(
            fileTreeQuery(session, projectId),
          );
          if (!active()) return;
          if (!tree.local || !tree.branch) return showConflict();
          if (!tree.paths.includes(workingPath)) {
            setSourceConflict(undefined);
            // Keep the frozen frame until this path is available on a checkout again.
            setSourceUnavailable({
              viewId: existing.viewId,
              branch: tree.branch,
              restore,
            });
          } else if (!(await restore())) showConflict();
        })
        .catch(showConflict);
    },
    error(cause) {
      captureError(cause, "Couldn't load the plugin.");
    },
  };
  const contextViewId =
    contextFrameId && contextLocation && view
      ? JSON.stringify([
          contextFrameId,
          contextLocation,
          view.releaseId,
          view.resource.uri,
        ])
      : undefined;
  const modelContext = useRef<
    ReturnType<PluginScreenContexts["bind"]> | undefined
  >(undefined);
  const supportsModelContext =
    screenContext &&
    !widget &&
    !parentViewId &&
    !!existing &&
    existing.entrypoint !== "preview" &&
    (existing.toolName === null || isProjectFileScreen(target, existing));
  useLayoutEffect(() => {
    if (
      !supportsModelContext ||
      !view ||
      !contextRegistry ||
      !contextFrameId ||
      !contextLocation ||
      !contextViewId ||
      !contextPlugin ||
      !contextTitle ||
      !session.member.active ||
      view.hostContext.member.id !== session.member.id ||
      view.hostContext.workspace.id !== session.workspace.id ||
      view.entrypoint === "preview"
    )
      return;
    const binding = contextRegistry.bind(
      {
        frameId: contextFrameId,
        locationId: contextLocation,
        id: contextViewId,
        plugin: {
          name: contextPlugin,
          displayName: contextTitle,
          icon:
            targetRef.current.source === "installed" ? (
              <InstalledAppIcon pluginId={view.pluginId} session={session} />
            ) : undefined,
        },
        entrypoint: view.entrypoint,
        resource: view.resource.uri,
        threadId: view.hostContext.threadId,
        file: contextFile,
      },
      () => {
        binding.invalidate();
        channel.current?.clearModelContext();
      },
      () => view.access.get().state === "active",
    );
    modelContext.current = binding;
    const stop = view.access.subscribe(() => {
      const status = view.access.get().state;
      if (status === "revoked" || status === "save_only") binding.invalidate();
      else contextRegistry.refresh();
    });
    return () => {
      stop();
      modelContext.current = undefined;
    };
  }, [
    supportsModelContext,
    view,
    contextLocation,
    contextViewId,
    contextRegistry,
    contextFrameId,
    contextPlugin,
    contextTitle,
    contextFile,
    session,
  ]);
  useLayoutEffect(() => {
    if (!mountFrame || !frame.current || !view) return;
    const callbacks: HostEvents = {
      saveFailure:
        builtinQueryFile ||
        (isIPad() && view.resource.uri === "ui://text-editor/file.html")
          ? (failed) => setFailedSave(failed ? view.viewId : undefined)
          : undefined,
      builtinQueryFile,
      openQueryEditor: (draft) => actions.current?.openQueryEditor?.(draft),
      widgetState: frameWidgetStateStore,
      releaseChanged: setOutdatedToolView,
      oversizedFile:
        (!widget && targetRef.current.entrypoint === "file") ||
        reportRef.current
          ? (failure) =>
              setOversizedView(
                failure && { viewId: view.viewId, byteSize: failure.byteSize },
              )
          : undefined,
      localFolderRequired:
        ((!widget && targetRef.current.entrypoint === "file") ||
          reportRef.current ||
          folderRequiredRef.current) &&
        targetRef.current.projectId &&
        targetRef.current.fileSource === "remote"
          ? () => setFolderRequiredView(view.viewId)
          : undefined,
      hasLocalFolder: (projectId, signal) =>
        actions.current?.hasLocalFolder?.(projectId, signal) ??
        Promise.resolve(true),
      reviewEmbedDevicePermission: (input, signal) =>
        actions.current?.reviewEmbedDevicePermission?.(input, signal) ??
        Promise.resolve(false),
      downloadAttachment: async (id, signal) =>
        (await readOriginal(callCommand, session, id, signal, "remote")).blob,
      saveDownload: saveAttachment,
      fileMenu:
        !widget && !parentViewId && !frameHasHeader ? setFileMenu : undefined,
      actionFailed: (title) => actions.current?.actionFailed?.(title),
      nativeMedia,
      framePages,
      savedWidgetName: (name) => actions.current?.savedWidgetName(name) ?? name,
      postedImageOrigin:
        widget && !parentViewId ? postedImageOrigin : undefined,
      get widgetFrame() {
        return actions.current?.widgetFrame ?? "main";
      },
      openWidgetFile: (place, action) =>
        actions.current?.openWidgetFile(place, action),
      pageChanged:
        setFilePage &&
        ((page, signal) => {
          if (signal.aborted) return;
          reportedPage.current = { viewId: view.viewId, page };
          setFilePage(page, signal);
        }),
      openComments: (id) => actions.current?.openComments?.(id),
      workingCopyComments:
        !widget && !parentViewId
          ? {
              workspaceId: session.workspace.id,
              memberId: session.member.id,
              checkout: view.commentCheckout,
            }
          : undefined,
      saveShortcut: () => actions.current?.saveShortcut?.(),
      createCustomFile: actions.current?.createCustomFile
        ? (input, signal) =>
            actions.current?.createCustomFile?.(input, signal) ??
            Promise.resolve(null)
        : undefined,
      composeComment: (id, anchor, signal) =>
        actions.current?.composeComment?.(id, anchor, signal) ??
        Promise.reject(new Error("File unavailable.")),
      commentMenu: (menu) => actions.current?.commentMenu(menu),
      missingWikiName: (name) => actions.current?.missingWikiName(name),
      referenceMenu: (menu) => actions.current?.referenceMenu(menu),
      openLocation: (place, gesture, element) =>
        actions.current?.openLocation(place, gesture, element),
      initialized: () => actions.current?.initialized(),
      readOnlyNotice: () => actions.current?.readOnlyNotice(),
      dirty: () => actions.current?.dirty() ?? false,
      deleted: (banner) => actions.current?.deleted(banner),
      navigate: (p) => actions.current?.navigate(p),
      requestModal: (modal) => actions.current?.requestModal?.(modal),
      uploadFile: (file, signal) =>
        actions.current?.uploadFile?.(file, signal) ??
        Promise.reject(new Error("The view closed.")),
      link: (u) => actions.current?.link(u),
      initialModelContext: modelContext.current?.latest(),
      context: supportsModelContext
        ? (value) => modelContext.current?.update(value)
        : undefined,
      message: (id, threadId, text, send, delivery) =>
        actions.current?.message(id, threadId, text, send, delivery) ??
        Promise.resolve({ status: "unavailable" }),
      editing: (d) => actions.current?.editing(d) ?? Promise.resolve(),
      resize: (h) => actions.current?.resize(h),
      expand: () => actions.current?.expand(),
      error: (e) => actions.current?.error(e),
      diskChanged: (banner) => actions.current?.diskChanged(banner),
      refreshReader: (id) => actions.current?.refreshReader?.(id) ?? false,
      sourceChanged: (banner) => actions.current?.sourceChanged(banner),
    };
    setInitializedView(undefined);
    const target = targetRef.current;
    const position = reportedPage.current;
    // Preserve the issued resource and context identities. Only the File
    // guest needs the tablet layout hint. No file or access fields change.
    if (isIPad() && view.entrypoint === "file")
      Object.assign(view.hostContext, { readerLayout: "ipad" });
    const bridge = mountBridge(
      frame.current,
      // The visit keeps its original target so scrolling never reopens the file.
      position?.viewId === view.viewId
        ? { ...target, page: position.page }
        : target,
      view,
      callbacks,
      [window.location.origin],
      view.access,
    );
    channel.current = bridge;
    return () => {
      bridge.dispose();
      setFailedSave(undefined);
      channel.current = undefined;
    };
  }, [
    view,
    mountFrame,
    frameDocumentRevision,
    setFilePage,
    builtinQueryFile,
    nativeMedia,
    frameHasHeader,
    framePages,
    widget,
    parentViewId,
    postedImageOrigin,
    supportsModelContext,
    frameWidgetStateStore,
  ]);
  useEffect(() => {
    channel.current?.setPath(path);
  }, [path]);
  useLayoutEffect(() => {
    const file = existing?.hostContext.file;
    if (
      !existing ||
      widget ||
      target.source !== "installed" ||
      target.entrypoint !== "file" ||
      target.fileSource !== "local" ||
      target.ref ||
      !file?.writable ||
      !("projectId" in file) ||
      file.ref ||
      file.projectId !== target.projectId ||
      file.path !== target.filePath
    )
      return;
    let current = true;
    const unregister = registerBranchSave(
      {
        workspaceId: session.workspace.id,
        memberId: session.member.id,
        projectId: file.projectId,
      },
      async (reason) => {
        // Workspace changes must leave an explicit failed-save recovery
        // in place until the user retries it in the editor.
        if (reason === "workspace" && failedSave === existing.viewId)
          return false;
        const bridge = channel.current;
        if (conflict || sourceConflict || deleted || closing.current)
          return false;
        const allowed = () => {
          const status = existing.access.get();
          return (
            current &&
            status.state === "active" &&
            status.writable &&
            bridge === channel.current
          );
        };
        if (!allowed()) return false;
        if (!bridge) return !existing.edits.dirty;
        try {
          // A clean host flag can precede the guest's editing notification.
          const saved = await existing.edits.save(
            () => bridge.save({ cleanWithoutFileSync: !existing.edits.dirty }),
            true,
          );
          return saved && allowed();
        } catch {
          return false;
        }
      },
      () => {
        const status = existing.access.get();
        return (
          current &&
          !closing.current &&
          !existing.edits.dirty &&
          status.state === "active" &&
          status.writable
        );
      },
    );
    return () => {
      current = false;
      unregister();
    };
  }, [
    existing,
    widget,
    target.source,
    target.entrypoint,
    target.fileSource,
    target.ref,
    target.projectId,
    target.filePath,
    session.workspace.id,
    session.member.id,
    conflict,
    sourceConflict,
    deleted,
    failedSave,
  ]);

  const finishEdit = useCallback(
    async (finish: () => void, cancel?: () => void) => {
      if (closing.current) {
        cancel?.();
        return;
      }
      if (!view?.edits.dirty) {
        finish();
        return;
      }
      closing.current = true;
      const saved = await view.edits
        .save(() => channel.current?.save() ?? Promise.resolve(false))
        .catch(() => false);
      if (view.access.get().state === "revoked") {
        closing.current = false;
        cancel?.();
        return;
      }
      if (saved) {
        closing.current = false;
        editing(false);
        finish();
      } else {
        confirmDiscard({ finish, cancel });
      }
    },
    [view],
  );
  useEffect(() => {
    const guard = (event: Event) => {
      if (
        !(event instanceof CustomEvent) ||
        event.defaultPrevented ||
        denied ||
        !view?.edits.dirty ||
        frame.current?.closest("[data-frame]")?.getAttribute("data-frame") !==
          event.detail?.frameId ||
        typeof event.detail.close !== "function"
      )
        return;
      event.preventDefault();
      void finishEdit(event.detail.close, event.detail.cancel);
    };
    document.addEventListener("work-system:before-close-frame", guard);
    return () =>
      document.removeEventListener("work-system:before-close-frame", guard);
  }, [view, denied, finishEdit]);
  const retiringFile =
    !!existing &&
    !widget &&
    target.entrypoint === "file" &&
    !!target.projectId &&
    !!target.filePath &&
    !checking &&
    !denied &&
    (blocked || access.state === "save_only");
  const attemptedRetirementSave = useRef<PluginView | undefined>(undefined);
  const savingRetired = useRef(false);
  const [retryingSave, setRetryingSave] = useState(false);
  const saveRetired = useCallback(
    async (discard = false) => {
      const bridge = channel.current;
      if (!existing || !bridge || savingRetired.current || !retiringFile)
        return;
      savingRetired.current = true;
      if (!discard) setRetryingSave(true);
      try {
        if (discard) await existing.edits.mark(false);
        else await existing.edits.save(() => bridge.save());
        if (bridge === channel.current) editing(existing.edits.dirty);
      } catch (cause) {
        if (bridge === channel.current)
          setError(
            cause instanceof Error ? cause.message : "Couldn't save this file.",
          );
      } finally {
        savingRetired.current = false;
        if (!discard) setRetryingSave(false);
      }
    },
    [existing, retiringFile],
  );
  useEffect(() => {
    if (
      !retiringFile ||
      !existing ||
      !dirty ||
      attemptedRetirementSave.current === existing ||
      !channel.current?.supportsFileSync()
    )
      return;
    attemptedRetirementSave.current = existing;
    void saveRetired();
  }, [retiringFile, existing, dirty, saveRetired]);
  const retired = useRef<PluginView | undefined>(undefined);
  useEffect(() => {
    if (
      !retiringFile ||
      !existing ||
      dirty ||
      existing.edits.dirty ||
      retired.current === existing ||
      !target.projectId ||
      !target.filePath
    )
      return;
    retired.current = existing;
    if (
      existing.folderOnly &&
      !rows.some(
        ({ item, source }) =>
          item.id !== existing.pluginId &&
          item.status === "enabled" &&
          fileSurfaces(item, target.filePath ?? "", "folder", source).file,
      )
    ) {
      // Keep the empty custom-folder frame so Enable can issue a fresh grant in place.
      if (!blocked) reload((version) => version + 1);
      return;
    }
    const next = fileLoc(target.projectId, target.filePath, {
      ref: target.ref,
    });
    const restored =
      confirmed?.ref && confirmed.refOrigin
        ? withFileOrigin(next, {
            projectId: confirmed.projectId,
            path: confirmed.path,
            ref: confirmed.ref,
            refOrigin: confirmed.refOrigin,
          })
        : next;
    navigate(restored, { target: "current" });
  }, [
    retiringFile,
    existing,
    dirty,
    blocked,
    rows,
    confirmed,
    navigate,
    target,
  ]);
  async function reloadFileRelease(retry: boolean) {
    if (
      !existing ||
      !canReloadRelease ||
      closing.current ||
      retry !== (failedReleaseView === existing.viewId) ||
      existing.access.get().state !== "active"
    )
      return;
    const attempt = new AbortController();
    releaseAttempt.current = attempt;
    closing.current = true;
    const bridge = channel.current;
    const saved = await saveBeforeReleaseReload(
      existing,
      bridge &&
        (async (clean) =>
          bridge === channel.current &&
          (await bridge.save({ cleanWithoutFileSync: clean }))),
      attempt.signal,
    );
    if (attempt.signal.aborted) return;
    releaseAttempt.current = undefined;
    if (!saved || existing.edits.dirty || bridge !== channel.current) {
      closing.current = false;
      if (existing.hostContext.file?.writable)
        setFailedReleaseView(existing.viewId);
      return;
    }
    const position = reportedPage.current;
    const opening =
      releaseOpening.current?.instance === instance
        ? releaseOpening.current.target
        : boundTarget;
    releaseOpening.current = {
      instance: instanceAt(revision + 1),
      target: {
        ...opening,
        ...(confirmed?.refOrigin && { refOrigin: confirmed.refOrigin }),
        ...(position?.viewId === existing.viewId && { page: position.page }),
      },
    };
    setFailedReleaseView(undefined);
    editing(false);
    reload(revision + 1);
  }
  const refresh = () => {
    if (previousRelease && existing && target.entrypoint === "file" && !widget)
      void reloadFileRelease(false);
    else void finishEdit(() => reload((v) => v + 1));
  };
  const [commentOrigin, setCommentOrigin] = useState<PluginCommentOrigin>();
  const drawerDraft = !widget && navigation?.drawerQuoteKey;
  useEffect(() => {
    if (!drawerDraft) return;
    return () => cancelQuoteExpansion(drawerDraft);
  }, [drawerDraft]);
  useEffect(() => {
    if (
      drawerDraft &&
      commentOrigin &&
      grantId &&
      view &&
      access.state === "active" &&
      access.canComment &&
      file?.canComment
    )
      finishQuoteExpansion(drawerDraft, commentOrigin, view.releaseId, grantId);
  }, [drawerDraft, commentOrigin, grantId, view, access, file]);
  const fileIdentity = pluginLocation(boundTarget).id;
  useEffect(() => {
    setCommentOrigin(undefined);
    const el = frame.current;
    const bridge = channel.current;
    const frameId = el?.closest("[data-frame]")?.getAttribute("data-frame");
    if (
      widget ||
      !fileIdentity ||
      !grantId ||
      grantId !== initializedView ||
      !el ||
      !bridge ||
      !frameId ||
      !plugin?.name ||
      !file ||
      !("projectId" in file) ||
      file.attachment ||
      access.state !== "active"
    )
      return;
    const original = decodePlugin({ kind: "plugin", id: fileIdentity });
    if (
      original?.entrypoint !== "file" ||
      original.projectId !== file.projectId ||
      original.filePath !== file.path
    )
      return;
    let mounted = true;
    let remove: (() => void) | undefined;
    const current = () =>
      mounted && channel.current === bridge && el.isConnected;
    void view?.commentCheckout
      .then((checkout) => {
        if (checkout === undefined || !current()) return;
        const origin = {
          workspaceId: session.workspace.id,
          memberId: session.member.id,
          frameId,
          target: original,
          checkout,
        };
        const reveal = (threadId: string) =>
          bridge.revealComment(
            threadId,
            plugin.name,
            current,
            async () =>
              checkout === (await checkoutStamp(original, session.member.id)),
          );
        const unregisterFrame = registerCommentFrame(origin, reveal);
        const unregisterStatus = registerPluginCommentStatus(
          origin,
          bridge.observeOutdated,
        );
        remove = () => {
          unregisterStatus();
          unregisterFrame();
        };
        setCommentOrigin(origin);
        const jump = quoteTicket && takeCommentJump(quoteTicket, origin);
        if (jump) return reveal(jump);
      })
      .catch(() => {});
    return () => {
      mounted = false;
      remove?.();
    };
  }, [
    widget,
    fileIdentity,
    grantId,
    view?.commentCheckout,
    initializedView,
    plugin?.name,
    file,
    access.state,
    session.member.id,
    session.workspace.id,
    quoteTicket,
  ]);
  const header = (
    <header className="flex min-h-10 items-center gap-2 border-b px-3">
      <strong className="min-w-0 truncate text-sm">{name}</strong>
      {target.source === "dev" && <Badge variant="secondary">Dev</Badge>}
      {!widget &&
        !frameHasHeader &&
        existing &&
        access.state === "active" &&
        target.entrypoint === "file" &&
        target.fileSource === "local" &&
        !target.ref && <WorkingFileChange session={session} target={target} />}
      {commentOrigin && !widget && (
        <Button
          className="ml-auto"
          variant="ghost"
          size="sm"
          onClick={() =>
            navigate(commentsDrawer(commentOrigin), { target: "drawer" })
          }
        >
          Comments
        </Button>
      )}
      {dirty && (
        <span role="img" aria-label="Unsaved changes">
          •
        </span>
      )}
    </header>
  );
  const projectFile = existing?.hostContext.file;
  const readableFile =
    target.source === "installed" &&
    target.entrypoint === "file" &&
    !widget &&
    access.state === "active" &&
    projectFile &&
    "projectId" in projectFile &&
    projectFile.projectId === target.projectId &&
    projectFile.path === target.filePath &&
    projectFile.ref === target.ref
      ? projectFile
      : undefined;
  const fileName = parentViewId ? undefined : readableFile?.name;
  useLayoutEffect(() => {
    if (fileName) setTitle?.(fileName, "file");
  }, [fileName, setTitle]);
  const attachmentPost = navigation?.attachmentPost;
  const fromPostId =
    projectFile?.attachment &&
    attachmentPost?.attachmentId === projectFile.attachmentId
      ? attachmentPost.postId
      : undefined;
  const globalOrThread =
    target.entrypoint === "global" || target.entrypoint === "thread";
  // Permission, setup and error states name the plugin itself (07 PX-14). Tab headers keep the
  // screen or file title.
  const identityProps = {
    name: plugin?.name ?? target.pluginId,
    icon:
      plugin?.icon && target.source === "installed" ? (
        <InstalledAppIcon session={session} pluginId={target.pluginId} />
      ) : undefined,
    displayName: plugin?.displayName ?? name,
  };
  const details = () =>
    navigate(
      {
        kind: "plugin-details",
        id: pluginKey(target.source, target.pluginId),
        title: `${plugin?.displayName ?? "Plugin"} details`,
      },
      { element: "button" },
    );
  const showParent = () => {
    if (target.threadId)
      navigate({ kind: "thread", id: target.threadId }, { element: "thread" });
    else window.dispatchEvent(new Event("work-system:open-custom-apps"));
  };
  const tabHeader = (
    <FrameHeader>
      <PluginTabHeader
        plugin={{ ...identityProps, displayName: name }}
        layout={layout.header}
        dev={target.source === "dev"}
        threadTitle={
          target.entrypoint === "thread"
            ? firstLine(parentThread.data?.thread.body ?? "") || "Thread"
            : undefined
        }
        pinned={pins.pins.includes(target.pluginId)}
        onPinnedChange={
          plugin &&
          plugin.status !== "disabled" &&
          // 07 PE-09: the release must have a Global to pin.
          installedHome(
            plugin,
            target.source,
            approval?.releaseId === plugin.activeReleaseId
              ? approval.globalStatus
              : undefined,
          ) === "present"
            ? (value) => pins.set(target.pluginId, value)
            : undefined
        }
        onReload={refresh}
        onOpenDetails={details}
        onOpenParent={showParent}
        onCopyLink={() =>
          void copyText(
            locationUrl(pluginLocation(boundTarget, name)).href,
          ).catch((cause) => setError(String(cause)))
        }
      />
    </FrameHeader>
  );
  const saveFailed =
    !!view &&
    failedSave === view.viewId &&
    access.state === "active" &&
    access.writable;
  const releaseBanner =
    view &&
    !conflict &&
    !sourceConflict &&
    !deleted &&
    !saveFailed &&
    access.state === "active" &&
    active &&
    active !== view.releaseId &&
    (access.writable || !view.edits.dirty) &&
    target.source === "installed" ? (
      failedReleaseView === view.viewId ? (
        <FileBannerArea
          banners={[{ kind: "save-failed" }]}
          onAction={(action) => {
            if (action === "try-again") return reloadFileRelease(true);
          }}
        />
      ) : (
        <PluginReleaseBanner
          plugin={identityProps}
          outOfDate={outdatedToolView === view.viewId}
          onReload={refresh}
        />
      )
    ) : undefined;
  const fileHeader =
    readableFile && existing && !frameHasHeader ? (
      <InstalledFileHeader
        key={grantId}
        onSave={
          isIPad() &&
          access.state === "active" &&
          access.writable &&
          readableFile.writable &&
          !readableFile.ref &&
          initializedView === existing.viewId
            ? () => void actions.current?.saveShortcut?.()
            : undefined
        }
        menuCommands={
          access.state === "active" && fileMenu?.viewId === existing.viewId
            ? fileMenu
            : undefined
        }
        view={existing}
        file={readableFile}
        target={boundTarget}
        session={session}
        navigate={navigate}
        icon={fileIcon}
        dirty={dirty}
        releaseBanner={releaseBanner}
        editedBranch={
          !conflict &&
          !sourceConflict &&
          !deleted &&
          !saveFailed &&
          failedReleaseView !== existing.viewId &&
          dismissedIssueFile !== fileIdentity &&
          editedBranch?.viewId === existing.viewId
            ? editedBranch.branch
            : undefined
        }
        dismissIssueBanner={() => dismissIssueFile(fileIdentity)}
        commentOrigin={
          commentOrigin &&
          pluginLocation(commentOrigin.target).id === fileIdentity
            ? commentOrigin
            : undefined
        }
        confirmSwitch={finishEdit}
        onReload={refresh}
      >
        {header}
      </InstalledFileHeader>
    ) : (
      <FrameHeader>
        {target.source === "installed" &&
        target.entrypoint === "file" &&
        access.state === "active" &&
        existing?.hostContext.file?.attachment &&
        existing.hostContext.file.attachmentId === target.attachmentId ? (
          <AttachmentFileHeader
            key={JSON.stringify([grantId, fromPostId])}
            file={existing.hostContext.file}
            session={session}
            access={existing.access}
            pluginId={existing.pluginId}
            navigate={navigate}
            fromPostId={fromPostId}
          />
        ) : (
          header
        )}
      </FrameHeader>
    );
  const content: PluginViewContent =
    blocked && !preserve
      ? { state: unavailable ? "runtime-disconnected" : "unavailable" }
      : (permissionError || error) &&
          (!view ||
            (!checking &&
              !dirty &&
              initializedView !== (view.hostViewId ?? view.viewId)))
        ? {
            state: "error",
            code: errorCode,
            description:
              errorCode === "plugin_unavailable" &&
              error &&
              error !== "The plugin isn't running."
                ? error
                : undefined,
            canManage: plugin?.canManage,
            onRetry: refresh,
          }
        : !view ||
            checking ||
            initializedView !== (view.hostViewId ?? view.viewId)
          ? { state: "loading" }
          : { state: "ready" };
  // A pinned commit reopens from this device's Git once the refreshed project
  // tree reports the linked folder (PluginSurface).
  const folder = useLinkFolder(session, target.projectId ?? "", () => {
    if (!target.ref)
      navigate(pluginLocation({ ...boundTarget, fileSource: "local" }, name), {
        target: "current",
      });
  });
  linkFolderRef.current = folder.link;
  const previewReport: PreviewReport | undefined = !reportPreview
    ? undefined
    : denied ||
        content.state === "unavailable" ||
        content.state === "runtime-disconnected"
      ? { state: "unavailable", source: target.filePath ?? name }
      : folderRequired
        ? { state: "link-folder" }
        : !blocked && (prompt || setup)
          ? {
              state: "allow",
              onReview: prompt
                ? () => setPreviewAllowOpen(true)
                : () =>
                    navigate(
                      pluginLocation(
                        { ...boundTarget, entrypoint: "file" },
                        name,
                      ),
                      { element: "file" },
                    ),
            }
          : existing && oversizedView?.viewId === existing.viewId
            ? { state: "too-large" }
            : content.state === "ready"
              ? { state: "ready", height }
              : content.state === "error"
                ? { state: "error", onRetry: refresh }
                : { state: "loading" };
  const latestReport = useRef(previewReport);
  latestReport.current = previewReport;
  const reportedState = previewReport?.state;
  const reportedHeight =
    previewReport?.state === "ready" ? previewReport.height : undefined;
  useEffect(() => {
    if (!reportedState || !latestReport.current) return;
    reportPreview?.(
      reportedState === "ready"
        ? { state: "ready", height: reportedHeight }
        : latestReport.current,
    );
  }, [reportPreview, reportedState, reportedHeight]);
  useEffect(() => {
    if (folderRequired) onFolderRequired?.();
  }, [folderRequired, onFolderRequired]);
  if (denied && globalOrThread)
    return (
      <DesignedScreen
        plugin={identityProps}
        header={null}
        content={{ state: "no-access" }}
      />
    );
  if (denied)
    return (
      <p role="status" className="m-auto p-4">
        This plugin view is no longer available.
      </p>
    );
  // The host draws the allow state of this Preview. Allow reopens it in place.
  if (reportPreview && !blocked && prompt)
    return (
      <DeviceAllowDialog
        open={previewAllowOpen}
        plugin={identityProps}
        prompt={prompt}
        projectFolder={projectFolderOf(plugin, prompt.status)}
        onOpenChange={setPreviewAllowOpen}
        onCancel={() => setPreviewAllowOpen(false)}
      />
    );
  if (!blocked && (prompt || setup))
    return (
      <>
        {globalOrThread && tabHeader}
        <DeviceCard
          key={JSON.stringify([
            session.workspace.id,
            session.member.id,
            prompt?.status.releaseId ?? setup?.releaseId,
          ])}
          plugin={identityProps}
          prompt={prompt}
          projectFolder={prompt && projectFolderOf(plugin, prompt.status)}
          setup={setup}
          keys={plugin?.envKeys ?? []}
          frame={
            widget ? (placement === "split" ? "main" : placement) : undefined
          }
          details={details}
          refresh={refresh}
        />
      </>
    );
  if (widget && unsupported) {
    if (
      plugin &&
      (!isIPad() || iPadScreen(plugin, target)) &&
      fileSurfaces(plugin, target.filePath ?? "", undefined, target.source).file
    )
      return (
        <Button
          variant="ghost"
          onClick={() =>
            navigate(
              pluginLocation({ ...boundTarget, entrypoint: "file" }, name),
              {
                element: "file",
              },
            )
          }
        >
          <File />
          {name}
        </Button>
      );
    return (
      <span className="inline-flex items-center gap-1 text-sm">
        <File size={14} />
        {name}
      </span>
    );
  }
  const headerless =
    target.entrypoint === "preview" && widget && view?.header === false;
  const largeAttachment =
    !widget &&
    existing &&
    access.state === "active" &&
    oversizedView?.viewId === existing.viewId &&
    existing.hostContext.file?.attachment
      ? existing.hostContext.file
      : undefined;
  const largeFile =
    existing &&
    oversizedView?.viewId === existing.viewId &&
    readableFile &&
    plugin?.builtIn &&
    /\.pdf$/i.test(readableFile.name) &&
    (readableFile.ref || target.fileSource === "remote")
      ? readableFile
      : undefined;
  // 07 CF-26: the remote project file is only readable after this device links the project's folder.
  const folderProject =
    folderRequired && !widget ? target.projectId : undefined;
  const pluginFrame =
    mountFrame && view ? (
      <iframe
        // Rebinding the bridge for a different widget-state entry must start
        // with a fresh iframe. Reloading srcdoc on the old iframe adds a
        // browser history step that never reaches the shell's popstate.
        key={JSON.stringify([
          view.hostViewId ?? view.viewId,
          frameDocumentRevision,
          frameWidgetStateStore ? frameEntryIndex : undefined,
          frameWidgetStateStore ? frameLocationId : undefined,
        ])}
        hidden={
          checking ||
          !!largeAttachment ||
          !!largeFile ||
          !!folderProject ||
          !!missingSource
        }
        inert={
          checking ||
          !!largeAttachment ||
          !!largeFile ||
          !!folderProject ||
          !!missingSource
        }
        ref={frame}
        title={name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
        className={
          widget ? "w-full border-0" : "min-h-0 w-full flex-1 border-0"
        }
        style={widget ? { height } : undefined}
      />
    ) : null;
  const iframe =
    nativeMedia && pluginFrame ? (
      <div
        data-slot="plugin-media-surface"
        className="relative flex min-h-0 w-full flex-col overflow-hidden"
        style={widget ? { height } : { flex: 1 }}
      >
        {pluginFrame}
      </div>
    ) : (
      pluginFrame
    );
  async function selectReference(action?: OpenTarget | "copy") {
    const menu = referenceMenu;
    setReferenceMenu(undefined);
    if (!menu) return;
    try {
      const place = await menu.resolve();
      if (action === "copy")
        await copyText(
          place instanceof URL ? place.href : locationUrl(place).href,
        );
      else if (place instanceof URL) actions.current?.link(place);
      else navigate(place, { element: "link", target: action });
    } catch {
      setMenuError("This reference is no longer available.");
    }
  }
  const body = (
    <>
      {existing && (
        <PluginInputRequests
          viewId={existing.viewId}
          local={!!existing.hostViewId}
          plugin={{
            ...identityProps,
            icon:
              target.source === "installed" ? (
                <InstalledAppIcon
                  pluginId={existing.pluginId}
                  session={session}
                />
              ) : undefined,
          }}
        />
      )}
      {retiringFile && dirty && (
        <PluginUnavailableSaveBanner
          plugin={identityProps}
          onDiscard={() => void saveRetired(true)}
          {...(channel.current?.supportsFileSync()
            ? {
                fileSync: true,
                retrying: retryingSave,
                onRetry: () => void saveRetired(),
              }
            : { fileSync: false })}
        />
      )}
      {menuError && <p role="alert">{menuError}</p>}
      {commentMenu && mountFrame && (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) setCommentMenu(undefined);
          }}
        >
          <DropdownMenuTrigger
            aria-label="Choose a comment"
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: commentMenu.x, top: commentMenu.y }}
          />
          <DropdownMenuContent align="start" sideOffset={0}>
            {commentMenu.threads.map((entry) => (
              <DropdownMenuItem
                key={entry.id}
                onClick={() => {
                  if (entry.id)
                    void commentMenu
                      .select(entry.id)
                      .catch(() =>
                        setMenuError("This comment is no longer available."),
                      );
                  setCommentMenu(undefined);
                }}
              >
                {entry.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {referenceMenu && mountFrame && (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) setReferenceMenu(undefined);
          }}
        >
          <DropdownMenuTrigger
            aria-label="Reference actions"
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: referenceMenu.x, top: referenceMenu.y }}
          />
          <DropdownMenuContent align="start" sideOffset={0}>
            <DropdownMenuItem onClick={() => void selectReference()}>
              Open
            </DropdownMenuItem>
            {!referenceMenu.external && (
              <OpenPlacementMenu
                menu="dropdown"
                drawer={placement !== "drawer"}
                onSelect={(place) => void selectReference(place)}
              />
            )}
            <DropdownMenuItem onClick={() => void selectReference("copy")}>
              Copy link
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {!widget && !globalOrThread && !frameHasHeader && fileHeader}
      {sourceConflict && view && access.state === "active" && (
        <FileBannerArea
          banners={[
            {
              kind: "source-changed",
              branch: sourceConflict.original?.branch,
              folder: sourceConflict.original?.folderPath,
              onResolve: (choice) => {
                if (resolving.current) return;
                resolving.current = true;
                const shown = sourceConflict;
                const finish = () => shown.resolve(choice);
                const resolution =
                  choice === "reload"
                    ? reopenSource.current?.(finish)
                    : finish();
                void Promise.resolve(resolution)
                  .then((ok) => {
                    if (ok)
                      setSourceConflict((current) =>
                        current === shown ? undefined : current,
                      );
                  })
                  .catch((cause) => {
                    if (view.access.get().state === "active")
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Couldn't open the file source.",
                      );
                  })
                  .finally(() => {
                    resolving.current = false;
                  });
              },
            },
          ]}
        />
      )}
      {!sourceConflict &&
        (conflict || deleted) &&
        view &&
        !checking &&
        access.state === "active" && (
          <FileBannerArea
            banners={[
              { kind: deleted ? "deleted-on-disk" : "changed-on-disk" },
            ]}
            onAction={(action) => {
              const resolution =
                deleted &&
                (action === "keep-my-changes" || action === "discard")
                  ? () =>
                      deleted.resolve(
                        action === "discard" ? "discard" : "recreate",
                      )
                  : conflict &&
                      (action === "keep-my-changes" ||
                        action === "reload-from-disk")
                    ? () =>
                        conflict.resolve(
                          action === "keep-my-changes" ? "overwrite" : "reload",
                        )
                    : undefined;
              if (!resolution) return;
              if (resolving.current) return;
              resolving.current = true;
              const shown = conflict;
              void resolution()
                .then((saved) => {
                  if (saved) {
                    if (
                      isIPad() &&
                      view.access.get().state === "active" &&
                      action !== "discard"
                    )
                      reportSaved(
                        action === "reload-from-disk"
                          ? "Reloaded from disk"
                          : "Saved on this iPad",
                      );
                    setConflict((current) =>
                      current === shown ? undefined : current,
                    );
                    setDeleted((current) =>
                      current === deleted ? undefined : current,
                    );
                  }
                })
                .catch((cause) => {
                  if (view.access.get().state === "active")
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : "Couldn't resolve the file conflict.",
                    );
                })
                .finally(() => {
                  resolving.current = false;
                });
            }}
          />
        )}
      {!sourceConflict && !conflict && !deleted && saveFailed && (
        <FileBannerArea
          banners={[{ kind: "save-failed" }]}
          onAction={(action) => {
            if (action === "try-again") return saveEdits(true);
          }}
        />
      )}
      {!globalOrThread &&
        !(readableFile && existing && !frameHasHeader && !widget) &&
        releaseBanner}
      {external && (
        <div className="flex items-center gap-2 p-2">
          <a
            className="underline"
            href={external}
            target="_blank"
            rel="noreferrer"
            onClick={() => setExternal(undefined)}
          >
            Open external link
          </a>
          <Button variant="ghost" onClick={() => setExternal(undefined)}>
            Cancel
          </Button>
        </div>
      )}
      {embedAllow && (
        <DeviceAllowDialog
          open
          plugin={embedAllow.plugin}
          prompt={embedAllow.prompt}
          projectFolder={embedAllow.projectFolder}
          onOpenChange={(open) => {
            if (!open) embedAllow.cancel();
          }}
          onCancel={() => embedAllow.cancel()}
        />
      )}
      <CloseWithoutSavingDialog
        open={!checking && !!discard}
        fileName={target.filePath?.split("/").at(-1) ?? name}
        onOpenChange={(open) => {
          if (!open) {
            discard?.cancel?.();
            closing.current = false;
            confirmDiscard(undefined);
          }
        }}
        onClose={() => {
          if (!discard || !view) return;
          const finish = discard.finish;
          void view.edits
            .mark(false)
            .then(() => {
              editing(false);
              closing.current = false;
              confirmDiscard(undefined);
              finish();
            })
            .catch((cause) =>
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Could not discard changes.",
              ),
            );
        }}
      />
      {view && checking && (
        <FrameAccessState
          status={access.state === "offline" ? "failed" : "checking"}
          onRetry={() => void view.access.refresh()}
        />
      )}
      {view && !checking && error && <p role="alert">{error}</p>}
      {globalOrThread ? (
        <DesignedScreen
          plugin={identityProps}
          header={tabHeader}
          banner={releaseBanner}
          narrow={layout.body === "narrow"}
          content={content}
          onOpenDetails={details}
        >
          {iframe}
        </DesignedScreen>
      ) : folderProject ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {iframe}
          {folder.error && <p role="alert">{folder.error}</p>}
          <FileTabBody
            path={target.filePath ?? ""}
            source="remote"
            narrow={layout.body === "narrow"}
            content={{ kind: "link-folder" }}
            onLinkFolder={folder.link}
          />
        </div>
      ) : (
        <DesignedView
          plugin={identityProps}
          content={content}
          onOpenDetails={details}
        >
          {iframe}
          {missingSource && target.projectId && workingPath && (
            <MissingWorkingFile
              branch={workingSource.data?.branch ?? missingSource.branch}
              file={{ projectId: target.projectId, path: workingPath }}
              narrow={layout.body === "narrow"}
              session={session}
              navigate={navigate}
            />
          )}
          {largeAttachment && existing && (
            <AttachmentOriginalStatus
              key={existing.viewId}
              path={largeAttachment.name}
              kind="too-large"
              size={oversizedView?.byteSize}
              id={largeAttachment.attachmentId}
              session={session}
              assertAllowed={() => existing.access.assertAllowed()}
            />
          )}
          {largeFile && existing && (
            <LargeRemoteFile
              file={largeFile}
              byteSize={oversizedView?.byteSize}
              view={existing}
              session={session}
              navigate={navigate}
            />
          )}
        </DesignedView>
      )}
    </>
  );
  // Markdown's isolated children render their own widget in plugin-embed.html.
  // Only this directly mounted Preview owns the posted attachment or Wiki header.
  if (reportPreview) return iframe;
  if (
    widget &&
    target.entrypoint === "preview" &&
    !view &&
    content.state === "loading"
  )
    return (
      <PluginWidget
        plugin={identityProps}
        header={false}
        frame={placement === "split" ? "main" : placement}
        content={{ state: "loading" }}
        size={previewSize}
        lastReportedHeight={previousHeight}
      />
    );
  if (
    widget &&
    target.entrypoint === "preview" &&
    existing &&
    file &&
    mountFrame &&
    access.state === "active"
  ) {
    const place = pluginLocation(
      { ...boundTarget, entrypoint: "file" },
      file.name,
    );
    const open = (target?: OpenTarget) =>
      navigate(place, { element: "file", target });
    return (
      <PluginWidget
        plugin={identityProps}
        file={{ name: file.name, onOpen: () => open() }}
        frame={placement === "split" ? "main" : placement}
        header={!headerless}
        onDownload={
          content.state === "ready"
            ? () => void channel.current?.download()
            : undefined
        }
        size={previewSize}
        lastReportedHeight={height}
        content={
          content.state === "loading"
            ? { state: "loading" }
            : { state: "ready", height }
        }
        onExpand={() => actions.current?.expand()}
        onOpen={(target) => open(target === "default" ? undefined : target)}
        onCopyLink={() =>
          void copyText(locationUrl(place).href).catch((err) =>
            setError(String(err)),
          )
        }
        onReload={refresh}
      >
        {body}
      </PluginWidget>
    );
  }
  return body;
}
