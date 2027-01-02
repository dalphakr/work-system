import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { issueCommands, projectCommands } from "@work-system/protocol/projects";
import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Toaster } from "@work-system/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { formatTime } from "@work-system/ui/lib/date-time";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { ThreadStackAvatar } from "@work-system/ui/patterns/thread/thread-parts";
import { AppearanceSettings } from "@work-system/ui/screens/settings/preference-settings";
import {
  SettingsDialogContent,
  type SettingsSection,
} from "@work-system/ui/screens/settings/settings-dialog";
import {
  formatHistoryDay,
  type HistoryDay,
  HistoryList,
  HistoryPopover,
} from "@work-system/ui/shell/history-popover";
import {
  type DrawerTabMenuAction,
  DrawerTabMenuItems,
  type FloatingTabMenuAction,
  type MainTabMenuAction,
  MainTabMenuItems,
  SHELL_SHORTCUTS,
  TabListMenuItems,
} from "@work-system/ui/shell/shell-menus";
import {
  Tab,
  type TabProps,
  VerticalNewTabButton,
} from "@work-system/ui/shell/tab";
import { WorkspaceUpdateScreen } from "@work-system/ui/shell/workspace-update-screen";
import { produce } from "immer";
import {
  ChevronLeft,
  ChevronRight,
  File,
  GalleryVerticalEnd,
  ListTodo,
  MessageCircle,
  PanelTop,
  PictureInPicture2,
  Plus,
  Shapes,
  TriangleAlertIcon,
} from "lucide-react";
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { notifyFailure } from "./action-failure";
import { callCommand } from "./api";
import { guardAppExit } from "./app-exit";
import { copyText } from "./clipboard";
import { ChannelTab, NewMessage, newMessageEvent } from "./dm-shell";
import type {
  Feature,
  ScreenLocation,
  Session,
  ThreadTabIcon,
} from "./feature";
import { AccountSettingsSection, isAccountSection } from "./features/account";
import type { ShellStorage } from "./features/account/shell-storage";
import { key as conversationKey } from "./features/conversations/data";
import { CaptureOwner } from "./features/conversations/transcription/owner";
import {
  confirmQuitWithRunningAgents,
  signOutOfWorkspace,
} from "./features/local/agent-exit-confirm";
import { hasLocalRuntime } from "./features/local/client";
import { useInstalledCatalog } from "./features/plugins/catalog-data";
import {
  InstalledAppIcon,
  RestoredFileTabIcon,
} from "./features/plugins/installed-app-icon";
import { bindJobSession } from "./features/plugins/job-session";
import { installedAppVisitId } from "./features/plugins/location";
import { PluginImage } from "./features/plugins/plugin-image";
import { useArchivedDatabases } from "./features/structured-data/queries";
import {
  type FileEntry,
  fileAddressOf,
  fileCompareAddressOf,
  isRunChangesLink,
  localChangeAddressOf,
} from "./file-route";
import type { FloatingRect } from "./floating-resize";
import { type Edit, FrameBody } from "./frame";
import { accessCheckFailure, checkingAccessNotice } from "./frame-access-state";
import { requestFrameClose, requestFrameCloses } from "./frame-close";
import { fileTabKey } from "./frame-file-page";
import {
  DrawerWindow,
  FloatingWindow,
  type WindowContent,
} from "./frame-header";
import { FrameHosts, FrameSlot, frameHosts, MountedFrames } from "./frame-host";
import { FrameNotices, FrameToast } from "./frame-toast";
import { historyAccessOf, historySteps } from "./history-access";
import { useAppRail } from "./ipad/app-rail.ts";
import {
  selectedPaneLayout,
  useTabletLayout,
  watchTabletEdges,
} from "./ipad/shell";
import {
  activeTab,
  blank,
  clearHistory,
  current,
  duplicateFrame,
  expand,
  focus,
  isScreenDialog,
  jump,
  lastOpenedFloating,
  type MainTab,
  markEntryVisit,
  moveToFloat,
  moveToList,
  moveToNewTab,
  navigate,
  newFloatingTab,
  newTab,
  openSidebar,
  otherFloatingFrames,
  otherMainFrames,
  pinPreview,
  placeFrame,
  placeInDrawer,
  placeInFloatingList,
  reopen,
  restore,
  selectApp,
  separate,
  serialize,
  showNotifications,
  toggleFloat,
} from "./layout";
import { browserLocation, locationUrl } from "./location-link";
import { browserUrl } from "./location-url";
import { useNativeRelease } from "./native-release";
import { NavigationSettings } from "./navigation-settings";
import { dynamicTabIcons, placeId, recentVisits } from "./new-tab";
import { useNotificationClick } from "./notification-click";
import {
  noticeRefresh,
  useNotificationDelivery,
} from "./notification-delivery";
import { pluginDraftFrames } from "./plugin-draft-frames";
import { pluginScreenContexts } from "./plugin-screen-contexts";
import {
  canManageIntegratedServer,
  useRegistrations,
  workspaceOrigin,
} from "./registered-workspaces";
import { useWorkspaceSession } from "./session";
import { announceAppChosen, apps, Sidebar } from "./sidebar";
import { readStorage, writeStorage } from "./storage.ts";
import {
  FloatingTabMenu,
  MainFrameMenu,
  openKeyboardMenu,
} from "./tab-context-menu";
import { type TabDrop, useTabDrag } from "./tab-drag";
import { threadTabVisit, updateThreadTabIcon } from "./thread-tab-author";
import { registrationsInOrder, sameRegistration, unreadFrames } from "./unread";
import { useHistoryPermissions } from "./use-history-permissions";
import "./workspace.css";

export interface WorkspaceProps {
  storage: ShellStorage;
  initialFile?: FileEntry;
  initialReadStamp?: string;
  session: Session;
  features: readonly Feature[];
  onSignOut: () => void;
}

const narrowSidebar = "(width < 1024px)";
// Reserve the 60px rail only where a 480px pane still fits.
const roomForRail = "(width >= 544px)";

function canPreview(event: ReactPointerEvent<HTMLButtonElement>) {
  return (
    (event.pointerType === "mouse" || event.pointerType === "pen") &&
    window.matchMedia("(any-hover: hover) and (any-pointer: fine)").matches
  );
}

const floatingInside = [
  ".ws-floating-position",
  ".ws-floats",
  "[data-new-floating]",
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  "[data-sonner-toaster]",
].join(",");

// Browser entries pushed by an earlier document (before a reload) no longer
// reach this document's popstate handler, so every document sets up its own.
let browserStepsReady = false;

export function Workspace({
  session: initial,
  initialReadStamp,
  storage,
  initialFile,
  features,
  onSignOut,
}: WorkspaceProps) {
  const {
    session,
    preferences,
    disconnected,
    sidebarMode,
    floatingClickOutside,
    modelNeedsAttention,
    mergeNotices,
  } = useWorkspaceSession(initial, initialReadStamp);
  useLayoutEffect(
    () => bindJobSession(session.workspace.id, session.member.id),
    [session.workspace.id, session.member.id],
  );
  const [draftFrames] = useState(pluginDraftFrames);
  const [pluginContexts] = useState(pluginScreenContexts);
  const nativeRelease = useNativeRelease(initial.workspace.name);
  const [unsavedFiles, setUnsavedFiles] = useState(() => new Set<string>());
  const onFileUnsaved = useCallback((visit: string, unsaved: boolean) => {
    setUnsavedFiles((current) => {
      if (current.has(visit) === unsaved) return current;
      const next = new Set(current);
      if (unsaved) next.add(visit);
      else next.delete(visit);
      return next;
    });
  }, []);
  const [fileIcons, setFileIcons] = useState(
    () => new Map<string, { image: string }>(),
  );
  const onFileIcon = useCallback((visit: string, image: string) => {
    const record = { image };
    setFileIcons((previous) => new Map(previous).set(visit, record));
    return () =>
      setFileIcons((previous) => {
        if (previous.get(visit) !== record) return previous;
        const next = new Map(previous);
        next.delete(visit);
        return next;
      });
  }, []);
  const [state, setState] = useState(() => {
    const requested = initialFile?.location ?? browserLocation();
    // Opening the window at an address visits it. A reload is not a visit.
    const [navigation] = performance.getEntriesByType("navigation");
    const reloaded =
      typeof PerformanceNavigationTiming !== "undefined" &&
      navigation instanceof PerformanceNavigationTiming &&
      navigation.type === "reload";
    const s = restore(storage.read(), requested, reloaded);
    if (!reloaded && requested) markEntryVisit(s, requested);
    return s;
  });
  const [threadTabIcons, setThreadTabIcons] = useState(
    () => new Map<string, ThreadTabIcon>(),
  );
  const onThreadTabIcon = useCallback(
    (visit: string, icon: ThreadTabIcon | null) => {
      setThreadTabIcons((previous) =>
        updateThreadTabIcon(previous, visit, icon),
      );
    },
    [],
  );
  useLayoutEffect(() => {
    setThreadTabIcons((previous) => {
      if (!previous.size) return previous;
      const live = new Set(
        Object.values(state.frames).map((frame) =>
          threadTabVisit(session, frame, state.historyAccess),
        ),
      );
      const retained = [...previous].filter(([visit]) => live.has(visit));
      return retained.length === previous.size ? previous : new Map(retained);
    });
  }, [session, state.frames, state.historyAccess]);
  const edit = useCallback<Edit>(
    (action) =>
      setState((previous) =>
        produce(previous, (draft) => {
          action(draft);
        }),
      ),
    [],
  );
  const tab = activeTab(state);
  const tablet = useTabletLayout(tab.panes.length === 2);
  const [narrowWindow, setNarrow] = useState(
    () => window.matchMedia(narrowSidebar).matches,
  );
  const [sidebarDrawer, setSidebarDrawer] = useState(false);
  const [windowFitsRail, setRailFits] = useState(
    () => window.matchMedia(roomForRail).matches,
  );
  const [peek, setPeek] = useState<{ app?: string; sticky?: boolean }>();
  const tabletMode = !!tablet;
  useAppRail(tabletMode);
  const narrow = tablet?.narrow ?? narrowWindow;
  const railFits = tablet?.railFits ?? windowFitsRail;
  const sidebarPreview = !!peek;
  const hasRail = railFits && (narrow || state.collapsed);
  const overSidebarToggle = useRef(false);
  const suppressSidebarPreview = useRef(false);
  useLayoutEffect(() => {
    if (tabletMode) return;
    const query = window.matchMedia(narrowSidebar);
    const rail = window.matchMedia(roomForRail);
    const change = () => {
      setSidebarDrawer(false);
      setPeek(undefined);
      setRailFits(rail.matches);
      suppressSidebarPreview.current = overSidebarToggle.current;
      setNarrow(query.matches);
    };
    query.addEventListener("change", change);
    rail.addEventListener("change", change);
    return () => {
      query.removeEventListener("change", change);
      rail.removeEventListener("change", change);
    };
  }, [tabletMode]);
  useLayoutEffect(() => {
    if (!tabletMode) return;
    setSidebarDrawer(false);
    setPeek(undefined);
    suppressSidebarPreview.current = overSidebarToggle.current;
  }, [tabletMode, narrow, railFits]);
  const overlayOpen = sidebarPreview || (narrow && sidebarDrawer);
  const sidebarCollapsed = !overlayOpen && (narrow || state.collapsed);
  const tabletCover =
    tabletMode && (sidebarDrawer || !!peek?.sticky) && overlayOpen;
  const blockMain = tablet ? tabletCover : narrow && sidebarDrawer;
  const revealSidebar = useCallback(() => {
    setPeek(undefined);
    if (narrow) setSidebarDrawer(true);
    else
      edit((s) => {
        s.collapsed = false;
      });
  }, [edit, narrow]);
  function toggleSidebar() {
    if (tabletCover) {
      dismissSidebarDrawer();
      return;
    }
    if (sidebarCollapsed || sidebarPreview) {
      revealSidebar();
      return;
    }
    if (narrow) dismissSidebarDrawer();
    else {
      suppressSidebarPreview.current = overSidebarToggle.current;
      edit((s) => {
        s.collapsed = true;
      });
    }
  }
  function previewSidebar(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!canPreview(event)) return;
    overSidebarToggle.current = true;
    if (sidebarCollapsed && !suppressSidebarPreview.current && !event.buttons)
      setPeek({});
  }
  function previewApp(
    app: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) {
    if (tabletCover || !canPreview(event) || event.buttons) return;
    setPeek({ app, sticky: peek?.sticky });
  }
  function leaveSidebarToggle() {
    overSidebarToggle.current = false;
    suppressSidebarPreview.current = false;
  }
  function focusSidebarToggle() {
    document
      .querySelector<HTMLButtonElement>(
        '.ws-side [data-slot="app-menu"] button[aria-expanded]',
      )
      ?.focus({ preventScroll: true });
  }
  function dismissSidebarDrawer(restoreFocus = false) {
    if (!overlayOpen) return;
    suppressSidebarPreview.current = overSidebarToggle.current;
    setPeek(undefined);
    setSidebarDrawer(false);
    if (restoreFocus) {
      const button =
        peek?.app &&
        document.querySelector<HTMLButtonElement>(
          `.ws-side button[data-app-id="${CSS.escape(peek.app)}"]`,
        );
      if (button) button.focus({ preventScroll: true });
      else focusSidebarToggle();
    }
  }
  function openNotifications() {
    edit((s) => showNotifications(s, !narrow && !sidebarPreview));
    if (sidebarPreview) setPeek({ sticky: true });
    if (narrow && !overlayOpen) setSidebarDrawer(true);
  }
  useHistoryPermissions(state, edit, session);
  const [vertical, setVertical] = useState(
    () => readStorage("work-system:tab-list") === "vertical",
  );
  const [modal, show] = useState<"settings" | "history" | "new-message" | null>(
    null,
  );
  const archivedDatabases = useArchivedDatabases(
    { session, command: callCommand },
    modal === "settings",
  );
  const [composerChannel, focusComposer] = useState<string>();
  const hasDm = features.some((f) =>
    f.sidebar?.some((sec) => sec.app === "dm"),
  );
  const hasNotifications = features.some((f) => f.notifications);
  useEffect(() => {
    if (!hasDm) return;
    const open = () => show("new-message");
    window.addEventListener(newMessageEvent, open);
    return () => window.removeEventListener(newMessageEvent, open);
  }, [hasDm]);
  useEffect(() => {
    if (!composerChannel) return;
    const f = state.frames[state.focus];
    if (
      !f ||
      current(f).kind !== "channel" ||
      current(f).id !== composerChannel
    ) {
      focusComposer(undefined);
      return;
    }
    const frame = document.querySelector(`[data-frame="${CSS.escape(f.id)}"]`);
    if (!frame) return;
    const find = () => {
      const editor = frame.querySelector<HTMLElement>(
        '[data-slot="composer"] [contenteditable=true], [data-slot="composer-editor"] [contenteditable=true]',
      );
      if (!editor) return false;
      editor.focus({ preventScroll: true });
      focusComposer(undefined);
      return true;
    };
    if (find()) return;
    const observer = new MutationObserver(() => {
      if (find()) observer.disconnect();
    });
    observer.observe(frame, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [composerChannel, state.focus, state.frames]);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("navigation");
  const showWorkspaceServer = canManageIntegratedServer(session);
  function openSettings(section: SettingsSection = "navigation") {
    if (section === "workspace-server" && !showWorkspaceServer) return;
    setSettingsSection(section);
    show("settings");
  }
  useEffect(() => {
    function open(e: Event) {
      if (e instanceof CustomEvent && isAccountSection(e.detail?.section))
        openSettings(e.detail.section);
    }
    window.addEventListener("work-system:open-settings", open);
    return () => window.removeEventListener("work-system:open-settings", open);
  }, [showWorkspaceServer]);
  const [filter, setFilter] = useState("");
  const [historyAnchored, setHistoryAnchored] = useState(true);
  const [error, setError] = useState("");
  const [retracted, retract] = useState<string | null>(null);
  const scrollTimer = useRef<number | undefined>(undefined);
  const drag = useTabDrag(state, (source, target, frame) =>
    edit((s) => {
      if (target.area === "main") moveToList(s, source, target.before);
      else if (frame && target.area === "split")
        placeFrame(s, frame, target.side);
      else if (frame && target.area === "drawer")
        placeInDrawer(s, frame, target.owner);
      else if (frame && target.area === "floating")
        placeInFloatingList(s, frame, target.before);
    }),
  );
  const client = useQueryClient();
  const screens = features.flatMap((f) => f.screens);
  const screenDialog = state.screenDialogs?.at(-1);
  const DialogScreen = screens.find(
    (screen) => screen.kind === screenDialog?.location.kind,
  )?.component;
  const [hosts] = useState(frameHosts);
  const retained = useRef(new Set<string>());
  const floatingRects = useRef(new Map<string, FloatingRect>());
  const retainedNow = new Set<string>();
  for (const f of Object.values(state.frames)) {
    const kind = current(f).kind;
    // Direct File locations own their selected viewer just like explicit plugin tabs.
    const wantsMount =
      kind === "file" ||
      screens.find((screen) => screen.kind === kind)?.keepMounted;
    if (
      wantsMount &&
      (tab.panes.includes(f.id) ||
        state.dialog === f.id ||
        retained.current.has(f.id))
    )
      retainedNow.add(f.id);
  }
  useLayoutEffect(() => {
    retained.current = retainedNow;
    for (const id of floatingRects.current.keys()) {
      if (!state.floating.includes(id)) floatingRects.current.delete(id);
    }
  });
  // Keep DOM siblings in creation order. Reinserting a hidden iframe resets its document.
  const mainPanes = new Set(state.tabs.flatMap((item) => item.panes));
  useLayoutEffect(() => pluginContexts.retain(state), [pluginContexts, state]);
  const mountedPanes = Object.keys(state.frames).filter(
    (id) =>
      tab.panes.includes(id) || (mainPanes.has(id) && retainedNow.has(id)),
  );
  const frame = state.frames[state.focus];
  const here = frame ? current(frame) : blank;
  const change = localChangeAddressOf(here);
  const changeThreadId = change?.threadId;
  const changeIssue = useQuery({
    queryKey: [
      "projects",
      session.workspace.id,
      session.member.id,
      issueCommands.get.name,
      { threadId: changeThreadId },
    ],
    queryFn: ({ signal }) =>
      callCommand(
        issueCommands.get,
        { threadId: changeThreadId ?? "" },
        signal,
      ),
    enabled: !!changeThreadId && !historyAccessOf(state.historyAccess, here),
    retry: false,
  });
  const issueProject =
    !changeIssue.isError && changeIssue.data?.threadId === changeThreadId
      ? changeIssue.data?.projectId
      : undefined;
  let fileId = fileAddressOf(here)?.projectId;
  if (change && !historyAccessOf(state.historyAccess, here)) {
    if (!changeThreadId) fileId = change.projectId;
    else if (!change.projectId || change.projectId === issueProject)
      fileId = issueProject;
  }
  const project = useQuery({
    queryKey: ["file-project", session.workspace.id, session.member.id, fileId],
    queryFn: ({ signal }) =>
      callCommand(projectCommands.get, { projectId: fileId ?? "" }, signal),
    enabled: !!fileId,
  });
  const identifier =
    project.data?.identifier ??
    (initialFile?.projectId === fileId ? initialFile?.identifier : undefined);
  // 07 PE-02: the address names an installed app once the catalog is known.
  const installedCatalog = useInstalledCatalog(session);
  const installedApps = installedCatalog.data;
  const link = browserUrl(here, identifier);
  // The desktop webview keeps its local origin when recording the server route.
  const browserPath = link.pathname + link.search + link.hash;
  const currentPath = useRef(browserPath);
  currentPath.current = browserPath;
  useEffect(() => {
    if (sidebarMode !== "preview")
      edit((s) => {
        s.preview = null;
      });
  }, [edit, sidebarMode]);
  const openDialog = state.dialog;
  useEffect(() => {
    if (floatingClickOutside !== "minimize" || !openDialog) return;
    // A press counts as outside only when it starts and ends in the shell, away from the Dialog,
    // its Drawer, the floating tab list and overlays it opened, without becoming a drag (S-42).
    const outside = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest(".ws-shell") !== null &&
      target.closest(floatingInside) === null &&
      target.closest("[data-sidebar-cover] .ws-side, .ws-sidebar-backdrop") ===
        null;
    let start: { x: number; y: number } | null = null;
    const down = (event: PointerEvent) => {
      start = outside(event.target)
        ? { x: event.clientX, y: event.clientY }
        : null;
    };
    const up = (event: PointerEvent) => {
      const from = start;
      start = null;
      if (
        !from ||
        !outside(event.target) ||
        Math.hypot(event.clientX - from.x, event.clientY - from.y) > 8
      )
        return;
      edit((s) => {
        if (s.dialog === openDialog) toggleFloat(s, openDialog);
      });
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
    };
  }, [edit, floatingClickOutside, openDialog]);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    const timeout = window.setTimeout(
      () => storage.save(serialize(state)),
      100,
    );
    return () => window.clearTimeout(timeout);
  }, [storage, state]);
  useEffect(() => {
    const flush = () => storage.save(serialize(latest.current));
    const exit = (event: Event) =>
      guardAppExit(
        document,
        Object.keys(latest.current.frames),
        event,
        flush,
        () =>
          window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
        hasLocalRuntime() ? confirmQuitWithRunningAgents : undefined,
      );
    window.addEventListener("work-system:before-app-exit", exit);
    window.addEventListener("pagehide", flush);
    window.addEventListener("work-system:save-layout", flush);
    return () => {
      flush();
      window.removeEventListener("work-system:before-app-exit", exit);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("work-system:save-layout", flush);
      window.clearTimeout(scrollTimer.current);
    };
  }, [storage]);
  useLayoutEffect(() => {
    history.replaceState(history.state, "", browserPath);
  }, [browserPath]);
  useEffect(() => {
    // Surround the focused position with two browser entries. Each browser step goes
    // through that frame's own history, even after focus changes to another frame.
    let returning = false;
    function pop(event: PopStateEvent) {
      const side = event.state?.workspaceStep;
      if (returning && side === 0) {
        returning = false;
        const f = latest.current.frames[latest.current.focus];
        if (f)
          history.replaceState({ workspaceStep: 0 }, "", currentPath.current);
        return;
      }
      if (side !== -1 && side !== 1) return;
      edit((s) => {
        const f = s.frames[s.focus];
        if (f) {
          const [next] = historySteps(f, s.historyAccess, side, 1);
          if (next !== undefined) jump(s, f.id, next);
        }
      });
      returning = true;
      history.go(-side);
    }
    function followAddress(event: HashChangeEvent) {
      if (
        event.newURL !== window.location.href ||
        history.state?.workspaceStep != null
      )
        return;
      const location = browserLocation();
      if (!location) return;
      edit((s) => navigate(s, s.focus, location, { target: "current" }));
      // A fragment navigation from the center replaces the forward entry.
      // Reuse it as the forward sentinel and return to the same center.
      history.replaceState({ workspaceStep: 1 }, "");
      returning = true;
      history.back();
    }
    window.addEventListener("hashchange", followAddress);
    window.addEventListener("popstate", pop);
    if (!browserStepsReady || history.state?.workspaceStep == null) {
      browserStepsReady = true;
      history.replaceState({ workspaceStep: -1 }, "");
      history.pushState({ workspaceStep: 0 }, "");
      history.pushState({ workspaceStep: 1 }, "");
      returning = true;
      history.back();
    }
    return () => {
      window.removeEventListener("hashchange", followAddress);
      window.removeEventListener("popstate", pop);
    };
  }, [edit]);
  const title = (place: ScreenLocation) => {
    const status = historyAccessOf(state.historyAccess, place);
    if (status === "denied") return "Not found";
    if (status === "failed") return accessCheckFailure;
    if (status === "checking") return checkingAccessNotice;
    if (place.title) return place.title;
    const appId = installedAppVisitId(place);
    return (
      installedApps?.find((app) => app.id === appId)?.displayName ??
      screens.find((x) => x.kind === place.kind)?.title ??
      place.kind
    );
  };
  function visitIcon(place: ScreenLocation) {
    if (place.tabIcon && place.tabIcon !== "file") {
      const Icon = dynamicTabIcons[place.tabIcon];
      return <Icon aria-hidden="true" />;
    }
    if (place.tabIcon === "file" && place.title)
      return <FileIcon path={place.title} />;
    const pluginId = installedAppVisitId(place);
    if (pluginId)
      return <InstalledAppIcon pluginId={pluginId} session={session} />;
  }
  function openHistory() {
    dismissSidebarDrawer();
    setFilter("");
    const anchor = document.querySelector<HTMLButtonElement>(
      '.ws-side button[aria-label="History"]',
    );
    setHistoryAnchored(!!anchor?.getClientRects().length);
    show("history");
  }
  const visits =
    modal === "history"
      ? recentVisits(state.visits, 50, state.historyAccess)
      : [];
  const days: HistoryDay[] = [];
  const now = new Date();
  for (const { location, time } of visits) {
    const name = title(location);
    if (!name.toLowerCase().includes(filter.trim().toLowerCase())) continue;
    const visitDate = new Date(time);
    const dayId = visitDate.toDateString();
    let group = days.find(({ id }) => id === dayId);
    if (!group) {
      group = {
        id: dayId,
        label: formatHistoryDay(visitDate, now),
        entries: [],
      };
      days.push(group);
    }
    const Icon =
      screens.find((screen) => screen.kind === location.kind)?.icon ??
      (location.kind === "thread"
        ? MessageCircle
        : location.kind === "file"
          ? File
          : Shapes);
    group.entries.push({
      id: placeId(location),
      title: name,
      icon: visitIcon(location) ?? <Icon size={16} />,
      time: formatTime(visitDate),
    });
  }
  const historyList = {
    query: filter,
    onQueryChange: setFilter,
    days,
    hasHistory: visits.length > 0,
    onSelectEntry: ({ id }: { id: string }) => {
      const place = visits.find(
        ({ location }) => placeId(location) === id,
      )?.location;
      if (place) edit((s) => openSidebar(s, place, false, "tab_per_item"));
      show(null);
    },
    onClearHistory: () => edit(clearHistory),
  };
  const documentTitle = `${title(here)} · ${session.workspace.name}`;
  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);
  useLayoutEffect(() => {
    if (tabletMode) return watchTabletEdges();
  }, [tabletMode, sidebarCollapsed, modal, settingsSection, vertical]);
  const topTabs = useRef<HTMLDivElement>(null);
  const floatingTabs = useRef<HTMLDivElement>(null);
  const selectedMain = activeTab(state).selected;
  const selectedFloat = state.dialog;
  useLayoutEffect(() => {
    const bar = topTabs.current;
    if (!bar) return;
    return watchActiveTab(bar, () => {
      // Compare the CSS minimums independently of the width assigned to the active tab.
      const gap = Number.parseFloat(getComputedStyle(bar).columnGap);
      const minimum = Array.from(bar.children).reduce(
        (width, item) =>
          width + Number.parseFloat(getComputedStyle(item).minWidth) + gap,
        -gap,
      );
      bar.toggleAttribute(
        "data-tab-overflow",
        minimum > bar.getBoundingClientRect().width,
      );
    });
  }, [selectedMain, state.tabs, vertical]);
  useLayoutEffect(() => {
    if (floatingTabs.current) return watchActiveTab(floatingTabs.current);
  }, [selectedFloat]);
  function closeFrame(id: string) {
    requestFrameClose(document, state, id, edit);
  }
  function setTabList(layout: "horizontal" | "vertical") {
    writeStorage("work-system:tab-list", layout);
    setVertical(layout === "vertical");
  }
  useEffect(() => {
    const horizontal = () => setTabList("horizontal");
    window.addEventListener("work-system:horizontal-tabs", horizontal);
    return () =>
      window.removeEventListener("work-system:horizontal-tabs", horizontal);
  }, []);
  const keyboardNewTab = useRef(false);
  useLayoutEffect(() => {
    if (!keyboardNewTab.current) return;
    keyboardNewTab.current = false;
    // The frame portal mounts after the workspace places its host.
    const frame = requestAnimationFrame(() => {
      document
        .querySelector<HTMLInputElement>(
          `[data-frame="${CSS.escape(state.focus)}"] [data-slot="new-tab-screen"] input`,
        )
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [state.focus]);
  const [verticalFocus, requestVerticalFocus] = useState(0);
  useLayoutEffect(() => {
    if (!verticalFocus) return;
    document
      .querySelector<HTMLButtonElement>(
        '[data-tab-list="vertical"] [data-focused] button[aria-current=page]',
      )
      ?.focus();
  }, [verticalFocus]);
  function focusVerticalTabs() {
    setTabList("vertical");
    window.dispatchEvent(new Event("work-system:focus-vertical-tabs"));
    // A folded iPad sidebar opens over the pane without changing the
    // preferred sidebar width or leaving the workspace expanded on return.
    if (tablet && !narrow && state.collapsed) {
      edit((s) => {
        s.collapsed = true;
      });
      setPeek({ app: "tabs", sticky: true });
    }
    requestVerticalFocus((request) => request + 1);
  }
  function reloadFrame(id: string) {
    void client.invalidateQueries();
    window.dispatchEvent(
      new CustomEvent("work-system:reload-frame", { detail: id }),
    );
  }
  async function copyFrameLink(location: ScreenLocation) {
    const change = localChangeAddressOf(location);
    if (
      location.kind === "project-change-diff" &&
      !change &&
      !isRunChangesLink(location)
    )
      throw Error("This change is unavailable.");
    let projectId =
      change?.projectId ??
      fileAddressOf(location)?.projectId ??
      fileCompareAddressOf(location)?.projectId;
    if (change) {
      if (historyAccessOf(latest.current.historyAccess, location))
        throw Error("This change is unavailable.");
      if (change.threadId) {
        const issue = await callCommand(issueCommands.get, {
          threadId: change.threadId,
        });
        if (
          issue.threadId !== change.threadId ||
          (projectId && issue.projectId !== projectId)
        )
          throw Error("This issue is unavailable.");
        projectId = issue.projectId;
      }
    }
    let projectIdentifier =
      projectId && projectId === fileId ? identifier : undefined;
    if (projectId && !projectIdentifier) {
      const project = await client.fetchQuery({
        queryKey: [
          "file-project",
          session.workspace.id,
          session.member.id,
          projectId,
        ],
        queryFn: ({ signal }) =>
          callCommand(projectCommands.get, { projectId }, signal),
      });
      projectIdentifier = project.identifier;
    }
    await copyText(locationUrl(location, projectIdentifier).href);
  }
  function moveHistory(delta: number) {
    edit((s) => {
      const f = s.frames[s.focus];
      if (f) {
        const [next] = historySteps(f, s.historyAccess, delta, 1);
        if (next !== undefined) jump(s, f.id, next);
      }
    });
  }
  useNotificationClick(
    session,
    edit,
    preferences,
    report,
    dismissSidebarDrawer,
  );
  const visibleLayout = tablet?.singlePane
    ? selectedPaneLayout(state, tab)
    : state;
  const unread = useNotificationDelivery(session, visibleLayout, report);
  const hiddenUnread = unreadFrames(visibleLayout, unread);
  const registrations = useRegistrations(session);
  function report(cause: unknown) {
    setError(cause instanceof Error ? cause.message : "The action failed.");
  }
  const notifyScope = conversationKey({ session });
  const readAllKey = [...notifyScope, "mark-all-read"];
  const readAll = useMutation({
    mutationKey: readAllKey,
    mutationFn: () => callCommand(conversationCommands.readAll, {}),
    onSuccess: () => {
      window.dispatchEvent(new CustomEvent(noticeRefresh));
      return client.invalidateQueries({ queryKey: notifyScope });
    },
    onError: (error) =>
      notifyFailure(
        mergeNotices,
        "Couldn't mark all notifications as read.",
        error,
        markAllNotificationsRead,
      ),
  });
  // 05 UR-08: the shortcut, the bell menu, and the notifications list share one action.
  function markAllNotificationsRead() {
    if (client.isMutating({ mutationKey: readAllKey, exact: true })) return;
    readAll.mutate();
  }
  // 6-c: the listener is added once. It reads the latest state through the Effect Event.
  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      modal ||
      (tablet && (event.isComposing || event.keyCode === 229))
    )
      return;
    const web = event.ctrlKey && event.altKey;
    const mod = event.metaKey || web;
    const key = event.key.toLowerCase(),
      code = event.code;
    if (code === "Escape" && event.shiftKey && hasNotifications) {
      markAllNotificationsRead();
    } else if (mod && code === "KeyN" && hasDm) {
      show("new-message");
    } else if (
      ((event.metaKey && event.shiftKey) || web) &&
      code === "KeyI" &&
      hasNotifications
    ) {
      // 05 NT-20: turns the list on, never off, and moves focus to it.
      openNotifications();
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(".ws-side [data-slot=notifications-menu]")
          ?.focus(),
      );
    } else if (key === "escape" && overlayOpen) {
      if (
        event.target instanceof Element &&
        event.target.closest(
          '[role="menu"],[role="listbox"],[aria-modal="true"]',
        )
      )
        return;
      dismissSidebarDrawer(true);
    } else if (key === "escape") {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          "input,textarea,[contenteditable=true],[role=menu],[role=combobox]",
        )
      )
        return;
      if (Object.values(state.drawers).includes(state.focus))
        closeFrame(state.focus);
      else if (state.dialog === state.focus)
        edit((s) => toggleFloat(s, s.focus));
      else return;
    } else if (
      (web && ["BracketLeft", "BracketRight"].includes(code)) ||
      (event.metaKey &&
        event.shiftKey &&
        ["BracketLeft", "BracketRight"].includes(code))
    ) {
      const i =
        (state.tabs.indexOf(tab) +
          (code === "BracketLeft" ? -1 : 1) +
          state.tabs.length) %
        state.tabs.length;
      const next = state.tabs[i];
      if (next) edit((s) => focus(s, next.selected));
    } else if (
      // 02 S-81 (P-252): ⌃T. It replaces WebKit's transpose in text fields (S-80).
      event.ctrlKey &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.altKey &&
      code === "KeyT"
    )
      focusVerticalTabs();
    else if (mod && code === "KeyT") {
      keyboardNewTab.current = tabletMode && !event.shiftKey;
      edit(event.shiftKey ? reopen : newTab);
    } else if (mod && code === "KeyW") closeFrame(state.focus);
    else if (mod && code === "Backslash") {
      toggleSidebar();
      if (narrow) focusSidebarToggle();
    } else if (
      mod &&
      code === "KeyK" &&
      screens.some((screen) => screen.kind === "search")
    ) {
      dismissSidebarDrawer();
      edit((s) => openSidebar(s, { kind: "search" }, false, sidebarMode));
    } else if (mod && code === "KeyY") openHistory();
    else if (mod && code === "Comma") openSettings();
    else if (mod && event.shiftKey && code === "KeyJ")
      edit((s) => moveToFloat(s, s.focus));
    else if (mod && code === "KeyJ") {
      const id = lastOpenedFloating(state);
      if (id) edit((s) => toggleFloat(s, id));
    } else if (mod && key === "[") moveHistory(-1);
    else if (mod && key === "]") moveHistory(1);
    else if (
      mod &&
      event.altKey &&
      (code === "ArrowLeft" || code === "ArrowRight")
    ) {
      const id = tab.panes[code === "ArrowLeft" ? 0 : 1];
      if (id) edit((s) => focus(s, id));
    } else if (mod && /^Digit[1-9]$/.test(code)) {
      const n = Number(code.slice(-1));
      const to = n === 9 ? state.tabs.at(-1) : state.tabs[n - 1];
      if (to) edit((s) => focus(s, to.selected));
    } else if (
      // 02 S-81: ⌃⇧1~⌃⇧9 switch to the nth row of the workspace menu.
      event.ctrlKey &&
      event.shiftKey &&
      /^Digit[1-9]$/.test(code)
    ) {
      const current = {
        origin: workspaceOrigin(),
        workspaceId: session.workspace.id,
        memberId: session.member.id,
        notifications: 0,
      };
      const target = registrationsInOrder(current, registrations).filter(
        (row) => row.signedIn !== false,
      )[Number(code.slice(-1)) - 1];
      if (target && !sameRegistration(target, current))
        void window.workSystemWorkspaces?.select(target).catch(report);
    } else if (event.ctrlKey && /^Digit[1-6]$/.test(code)) {
      const app = apps[Number(code.slice(-1)) - 1];
      if (
        app &&
        (app.id === "home" ||
          features.some((f) => f.sidebar?.some((x) => x.app === app.id)))
      ) {
        edit((s) => {
          selectApp(s, app.id);
        });
        announceAppChosen();
        if (sidebarCollapsed || sidebarPreview) setPeek({ sticky: true });
      }
    } else if (mod && code === "KeyR") {
      reloadFrame(state.focus);
    } else if (mod && code === "KeyC" && (web || event.shiftKey))
      void copyFrameLink(here).catch(report);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyboard(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  function label(id: string) {
    const f = state.frames[id];
    return f ? title(current(f)) : "";
  }
  function mainMenu(id: string, main: MainTab) {
    const frame = state.frames[id];
    if (!frame) return null;
    const location = current(frame);
    const disabledActions: MainTabMenuAction[] = [];
    if (state.tabs.length === 1) {
      disabledActions.push("close-other-tabs");
      if (main.panes.length === 1 && location.kind === "new-tab")
        disabledActions.push("close");
    }
    if (state.tabs.at(-1)?.id === main.id)
      disabledActions.push("close-tabs-to-the-right");
    function act(action: MainTabMenuAction) {
      if (disabledActions.includes(action)) return;
      switch (action) {
        case "copy-link":
          void copyFrameLink(location).catch(report);
          break;
        case "reload":
          reloadFrame(id);
          break;
        case "duplicate":
          edit((s) => duplicateFrame(s, id));
          break;
        case "move-to-floating-tab":
          edit((s) => moveToFloat(s, id));
          break;
        case "close":
          closeFrame(id);
          break;
        case "close-other-tabs":
        case "close-tabs-to-the-right":
          requestFrameCloses(
            document,
            state,
            otherMainFrames(
              state,
              main.id,
              action === "close-other-tabs" ? "others" : "right",
            ),
            edit,
          );
          break;
        case "separate-tabs":
        case "swap-sides":
          edit((s) => {
            const tab = s.tabs.find((t) => t.id === main.id);
            if (tab?.panes.length !== 2) return;
            if (action === "separate-tabs") separate(s, tab);
            else tab.panes.reverse();
          });
      }
    }
    return (
      <MainTabMenuItems
        disabledActions={disabledActions}
        split={main.panes.length === 2}
        onAction={act}
      />
    );
  }
  function floatingMenu(id: string) {
    const frame = state.frames[id];
    if (!frame) return null;
    const location = current(frame);
    const disabledActions: FloatingTabMenuAction[] =
      state.floating.length <= 1 ? ["close-other-floating-tabs"] : [];
    function act(action: FloatingTabMenuAction) {
      if (disabledActions.includes(action)) return;
      switch (action) {
        case "open-in-split-view":
          edit((s) => expand(s, id));
          break;
        case "open-in-new-tab":
          edit((s) => moveToNewTab(s, id));
          break;
        case "reload":
          reloadFrame(id);
          break;
        case "copy-link":
          void copyFrameLink(location).catch(report);
          break;
        case "close":
          closeFrame(id);
          break;
        case "close-other-floating-tabs":
          requestFrameCloses(
            document,
            state,
            otherFloatingFrames(state, id),
            edit,
          );
          break;
      }
    }
    return <FloatingTabMenu disabledActions={disabledActions} onAction={act} />;
  }
  function drawerMenu(id: string) {
    const frame = state.frames[id];
    if (!frame) return null;
    const location = current(frame);
    function act(action: DrawerTabMenuAction) {
      switch (action) {
        case "open-in-split-view":
          edit((s) => expand(s, id));
          break;
        case "open-in-new-tab":
          edit((s) => moveToNewTab(s, id));
          break;
        case "move-to-floating-tab":
          edit((s) => moveToFloat(s, id));
          break;
        case "copy-link":
          void copyFrameLink(location).catch(report);
          break;
        case "close":
          closeFrame(id);
          break;
      }
    }
    return <DrawerTabMenuItems onAction={act} />;
  }
  function paneTab(
    id: string,
    mode: "horizontal" | "vertical" | "floating",
    main?: MainTab,
  ) {
    const f = state.frames[id];
    if (!f) return null;
    const l = current(f);
    const concealed = historyAccessOf(state.historyAccess, l);
    const Icon = concealed
      ? File
      : (screens.find((s) => s.kind === l.kind)?.icon ??
        (l.kind === "new-tab"
          ? Plus
          : l.kind === "file" || l.tabIcon === "file"
            ? File
            : l.kind === "thread"
              ? MessageCircle
              : Shapes));
    const visit = !concealed && fileTabKey(session, f);
    const fileIcon = visit ? fileIcons.get(visit)?.image : undefined;
    const threadVisit = threadTabVisit(session, f, state.historyAccess);
    const threadIcon = threadVisit
      ? threadTabIcons.get(threadVisit)
      : undefined;
    const threadAuthor =
      threadIcon && "memberId" in threadIcon ? threadIcon : undefined;
    const DynamicIcon =
      !concealed &&
      l.tabIcon &&
      l.tabIcon !== "file" &&
      dynamicTabIcons[l.tabIcon];
    const selected = main ? main.id === state.active : state.dialog === id;
    const tabProps: Omit<TabProps, "icon"> = {
      type: mode,
      state: selected ? "active" : "default",
      preview: state.preview === id,
      unsaved: !!visit && unsavedFiles.has(visit),
      unread: !concealed && hiddenUnread.has(id),
      onKeep: () => edit((s) => pinPreview(s, id)),
      title: label(id),
      onSelect: () => {
        if (mode === "vertical") dismissSidebarDrawer();
        edit((s) => (main ? focus(s, id) : toggleFloat(s, id)));
      },
      onClose: () => closeFrame(id),
    };
    return (
      <ContextMenu key={id}>
        <ContextMenuTrigger
          render={
            <fieldset
              onKeyDown={openKeyboardMenu}
              className="ws-tab"
              data-preview={state.preview === id || undefined}
              data-split={main?.panes.length === 2 || undefined}
              data-focused={main?.selected === id || undefined}
              data-scroll-active={
                (selected && (!main || main.selected === id)) || undefined
              }
            />
          }
        >
          {l.kind === "channel" && !concealed ? (
            <ChannelTab {...tabProps} id={l.id} session={session} />
          ) : (
            <Tab
              {...tabProps}
              icon={
                !concealed && threadAuthor ? (
                  <span role="img" aria-label={threadAuthor.name}>
                    <ThreadStackAvatar
                      person={threadAuthor}
                      className="data-[size=xs]:size-4"
                    />
                  </span>
                ) : threadIcon && "icon" in threadIcon ? (
                  <ListTodo size={16} aria-hidden="true" />
                ) : fileIcon ? (
                  <PluginImage
                    tab
                    src={fileIcon}
                    fallback={<FileIcon path={l.title ?? ""} />}
                  />
                ) : visit &&
                  !selected &&
                  !retainedNow.has(id) &&
                  installedCatalog.isSuccess ? (
                  <RestoredFileTabIcon
                    location={l}
                    session={session}
                    installed={installedCatalog.data}
                  />
                ) : DynamicIcon ? (
                  <DynamicIcon
                    size={16}
                    className={
                      l.tabIcon === "git-pull-request"
                        ? "text-success-foreground"
                        : undefined
                    }
                  />
                ) : (
                  (!concealed && visitIcon(l)) || <Icon size={16} />
                )
              }
            />
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>
          {main ? mainMenu(id, main) : floatingMenu(id)}
        </ContextMenuContent>
      </ContextMenu>
    );
  }
  function tabActions(mode: "horizontal" | "vertical") {
    const createTab = () => {
      if (mode === "vertical") dismissSidebarDrawer();
      edit(newTab);
    };
    const add =
      mode === "vertical" ? (
        <VerticalNewTabButton onClick={createTab} />
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0"
                aria-label="New tab"
                data-tab-end=""
                onClick={createTab}
              />
            }
          >
            <Plus />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            New tab <Kbd>{SHELL_SHORTCUTS.newTab}</Kbd>
          </TooltipContent>
        </Tooltip>
      );
    if (!tablet) return add;
    const inList = mode === "vertical";
    const label = inList
      ? "Switch to horizontal tabs"
      : vertical
        ? "Open Tabs"
        : "Switch to vertical tabs";
    return (
      <div className="ipad-tab-actions">
        {add}
        {floatingButton()}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                data-tab-layout=""
                onClick={() => {
                  if (!inList) return focusVerticalTabs();
                  dismissSidebarDrawer();
                  setTabList("horizontal");
                }}
              />
            }
          >
            {inList ? <PanelTop /> : <GalleryVerticalEnd />}
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      </div>
    );
  }
  function tabList(mode: "horizontal" | "vertical") {
    const items = state.tabs.map((t) => (
      <fieldset
        key={t.id}
        className="flex min-w-0"
        data-tab-item={t.id}
        data-split-group={t.panes.length === 2 || undefined}
        data-drop-before={
          (drag.preview?.target?.area === "main" &&
            drag.preview.target.before === t.id) ||
          undefined
        }
      >
        {t.panes.map((id) => paneTab(id, mode, t))}
      </fieldset>
    ));
    return (
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <fieldset
              onKeyDown={openKeyboardMenu}
              className={
                mode === "horizontal"
                  ? "flex min-w-0 flex-1 items-center gap-2 self-stretch"
                  : "flex min-w-0 w-full flex-1 flex-col gap-1 p-2"
              }
              data-tab-list={mode}
              data-drop-end={
                (drag.preview?.target?.area === "main" &&
                  !drag.preview.target.before) ||
                undefined
              }
            />
          }
        >
          {mode === "vertical" && tabActions(mode)}
          {mode === "vertical" ? (
            items
          ) : tablet ? (
            <TabletTabStrip tabs={state.tabs} selected={selectedMain}>
              {items}
            </TabletTabStrip>
          ) : (
            <div ref={topTabs} data-tab-scroll="" className="ws-tab-scroll">
              {items}
            </div>
          )}
          {mode === "horizontal" && tabActions(mode)}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TabListMenuItems
            tabList={mode}
            onTabListChange={setTabList}
            canReopen={state.closed.length > 0}
            onAction={(action) => edit(action === "new-tab" ? newTab : reopen)}
          />
        </ContextMenuContent>
      </ContextMenu>
    );
  }
  function floatingButton() {
    const button = (
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="New floating tab"
        className="shrink-0"
        data-tab-end=""
        data-new-floating=""
        onClick={() => {
          if (tablet && vertical) dismissSidebarDrawer();
          edit(newFloatingTab);
        }}
      >
        {tablet ? <PictureInPicture2 /> : <Plus />}
      </Button>
    );
    if (!tablet) return button;
    return (
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipContent>New floating tab</TooltipContent>
      </Tooltip>
    );
  }
  function body(id: string, children?: ReactNode) {
    const owner = state.tabs.find((t) => t.panes.includes(id));
    return (
      <FrameSlot id={id}>
        <MainFrameMenu
          key={id}
          frameId={id}
          menu={owner && mainMenu(id, owner)}
        >
          <FrameBody
            key={id}
            preferences={preferences}
            draftFrames={draftFrames}
            pluginContexts={pluginContexts}
            onFileIcon={onFileIcon}
            onFileUnsaved={onFileUnsaved}
            onThreadTabIcon={onThreadTabIcon}
            id={id}
            state={state}
            edit={edit}
            session={session}
            screens={screens}
            onScroll={() => {
              if (!state.drawers[id]) return;
              retract(id);
              window.clearTimeout(scrollTimer.current);
              scrollTimer.current = window.setTimeout(() => retract(null), 300);
            }}
          >
            {children}
          </FrameBody>
        </MainFrameMenu>
      </FrameSlot>
    );
  }
  function windowContent(
    id: string,
    kind: "floating" | "drawer",
  ): WindowContent {
    return {
      title: label(id),
      menu: kind === "drawer" ? drawerMenu(id) : floatingMenu(id),
      onEdit: () => edit((s) => pinPreview(s, id)),
      onFocus: () => {
        if (state.focus !== id) edit((s) => focus(s, id));
      },
      frameId: id,
      onMinimize:
        kind === "floating"
          ? () =>
              edit((s) => {
                if (s.dialog === id) toggleFloat(s, id);
              })
          : undefined,
      onExpand: () => edit((s) => expand(s, id)),
      onClose: () => closeFrame(id),
      children: (
        <FrameNotices key={id} overlay>
          {body(id)}
        </FrameNotices>
      ),
    };
  }
  function overlay(id: string, owner?: string): ReactNode {
    const content = windowContent(id, owner ? "drawer" : "floating");
    if (owner)
      return (
        <DrawerWindow
          key={id}
          content={content}
          retracted={retracted === owner}
        />
      );
    const drawer = state.drawers[id];
    return (
      <FloatingWindow
        key={id}
        content={content}
        drawer={drawer ? windowContent(drawer, "drawer") : undefined}
        preferred={floatingRects.current.get(id)}
        remember={(rect) => floatingRects.current.set(id, rect)}
      />
    );
  }
  const shell = (
    <div
      className="ws-shell flex-1"
      data-window-controls-in-banner={modelNeedsAttention || undefined}
      data-sidebar-overlay={narrow || undefined}
      data-sidebar-rail={hasRail || undefined}
      data-sidebar-cover={narrow || sidebarPreview || undefined}
      data-tablet-cover={tabletCover || undefined}
      data-tablet-layout={tablet && (tablet.columns ? "columns" : "stack")}
      data-tablet-single={tablet?.singlePane || undefined}
      {...drag.handlers}
      data-dragging={!!drag.preview || undefined}
    >
      {!nativeRelease.screen && screenDialog && DialogScreen && (
        <DialogScreen
          key={JSON.stringify(screenDialog.location)}
          location={screenDialog.location}
          session={session}
          command={callCommand}
          setTitle={() => {}}
          dismissDialog={() =>
            edit((s) => {
              s.screenDialogs?.pop();
            })
          }
          navigate={(location, options) =>
            edit((s) => {
              const source = s.frames[screenDialog.source]
                ? screenDialog.source
                : s.focus;
              if (!isScreenDialog(location)) delete s.screenDialogs;
              navigate(s, source, location, options, preferences);
            })
          }
        />
      )}
      <Sidebar
        appUpdate={nativeRelease.update}
        markAllNotificationsRead={markAllNotificationsRead}
        markingAllNotificationsRead={readAll.isPending}
        unread={unread}
        registrations={registrations}
        disconnected={disconnected}
        sidebarMode={sidebarMode}
        state={state}
        collapsed={sidebarCollapsed}
        tablet={tablet && { ...tablet, portrait: !railFits }}
        rail={hasRail && (!!tablet || !sidebarDrawer)}
        previewApp={peek?.app}
        onPreviewApp={previewApp}
        onKeepApp={(app) => {
          if (tabletCover && peek?.app === app) dismissSidebarDrawer();
          else setPeek({ app, sticky: true });
        }}
        narrow={narrow}
        preview={sidebarPreview && !tabletCover}
        reveal={revealSidebar}
        onToggle={toggleSidebar}
        onTogglePointerEnter={previewSidebar}
        onTogglePointerLeave={leaveSidebarToggle}
        onPointerLeave={() => {
          if (!peek?.sticky) setPeek(undefined);
        }}
        onDestination={() => dismissSidebarDrawer()}
        openNotifications={openNotifications}
        edit={edit}
        session={session}
        features={features}
        tabs={tabList("vertical")}
        vertical={vertical}
        settings={(section) => {
          dismissSidebarDrawer();
          openSettings(section);
        }}
        history={openHistory}
        historyTitle={title}
        historyButton={(button) => (
          <HistoryPopover
            trigger={button}
            open={modal === "history" && historyAnchored}
            onOpenChange={(open) => {
              if (open) openHistory();
              else if (modal === "history" && historyAnchored) show(null);
            }}
            {...historyList}
          />
        )}
        signOut={() =>
          void signOutOfWorkspace(session, onSignOut).catch(report)
        }
      />
      {overlayOpen && (!tablet || tabletCover) && (
        <button
          type="button"
          aria-label="Dismiss sidebar"
          tabIndex={-1}
          className="ws-sidebar-backdrop"
          onClick={() => dismissSidebarDrawer(true)}
        />
      )}
      {nativeRelease.screen && (
        <main className="ws-main" inert={blockMain}>
          <WorkspaceUpdateScreen {...nativeRelease.screen} />
        </main>
      )}
      <main
        className="ws-main"
        hidden={!!nativeRelease.screen}
        inert={blockMain}
        style={nativeRelease.screen ? { display: "none" } : undefined}
      >
        <div className={`ws-top ${vertical ? "is-vertical" : ""}`}>
          {!vertical && tabList("horizontal")}
          {tablet &&
            vertical &&
            (narrow || state.collapsed) &&
            !tabletCover &&
            tabActions("horizontal")}
        </div>
        <div className="ws-panes">
          {mountedPanes.map((id) => (
            <Pane
              tabletChannel={
                tabletMode &&
                !!state.frames[id] &&
                current(state.frames[id]).kind === "channel"
              }
              hidden={
                !tab.panes.includes(id) ||
                (!!tablet?.singlePane && tab.selected !== id)
              }
              key={id}
              index={tab.panes.indexOf(id)}
              ratio={tab.ratio}
              split={tab.panes.length === 2 && !tablet?.singlePane}
              frameId={id}
              displacesDrawer={tab.panes.some(
                (p) =>
                  state.drawers[p] && state.drawers[p] !== drag.preview?.frame,
              )}
              dragging={!!drag.preview?.frame}
              target={drag.preview?.target}
              onResize={(ratio) =>
                edit((s) => {
                  activeTab(s).ratio = ratio;
                })
              }
            >
              {body(id, state.drawers[id] && overlay(state.drawers[id], id))}
            </Pane>
          ))}
        </div>
        <div
          ref={floatingTabs}
          role="toolbar"
          className="ws-floats"
          aria-label="Floating tabs"
          data-tab-list="floating"
          data-drop-end={
            (drag.preview?.target?.area === "floating" &&
              !drag.preview.target.before) ||
            undefined
          }
        >
          {state.floating.map((id) => (
            <fieldset
              key={id}
              className="flex"
              data-tab-item={id}
              data-drop-before={
                (drag.preview?.target?.area === "floating" &&
                  drag.preview.target.before === id) ||
                undefined
              }
            >
              {paneTab(id, "floating")}
            </fieldset>
          ))}
          {!tablet && floatingButton()}
        </div>
        {state.floating
          .filter((id) => id === state.dialog || retainedNow.has(id))
          .map((id) => (
            <div
              key={id}
              className="ws-float-layer"
              hidden={id !== state.dialog}
            >
              {overlay(id)}
            </div>
          ))}
      </main>
      <MountedFrames hosts={hosts} />
      <Toaster toastManager={mergeNotices} />
      {error && (
        <div
          role="alert"
          className="absolute bottom-10 left-2 rounded-md bg-popover p-2 text-sm shadow"
        >
          {error}
          <Button variant="ghost" onClick={() => setError("")}>
            Dismiss
          </Button>
        </div>
      )}
      {modal === "new-message" && (
        <NewMessage
          session={session}
          onClose={() => show(null)}
          onOpen={(place) => {
            edit((s) => openSidebar(s, place, false, sidebarMode));
            show(null);
            focusComposer(place.id);
          }}
        />
      )}
      <Dialog
        open={modal === "settings"}
        onOpenChange={(open) => {
          if (!open) show(null);
        }}
      >
        <SettingsDialogContent
          showWorkspaceServer={showWorkspaceServer}
          showArchivedDatabases={
            !!archivedDatabases.data?.length ||
            archivedDatabases.isError ||
            settingsSection === "archived-databases"
          }
          section={settingsSection}
          onSectionChange={setSettingsSection}
          canManageWorkspace={session.member.role !== "member"}
        >
          {isAccountSection(settingsSection) ? (
            <AccountSettingsSection
              section={settingsSection}
              session={session}
              command={callCommand}
              navigate={(l) => {
                show(null);
                edit((s) => openSidebar(s, l, false, sidebarMode));
              }}
            />
          ) : settingsSection === "appearance" ? (
            <AppearanceSettings
              tabList={vertical ? "vertical" : "horizontal"}
              onTabListChange={setTabList}
            />
          ) : (
            <NavigationSettings
              sidebarMode={sidebarMode}
              floatingClickOutside={floatingClickOutside}
              session={session}
              preferences={preferences}
            />
          )}
        </SettingsDialogContent>
      </Dialog>
      <Dialog
        open={modal === "history" && !historyAnchored}
        onOpenChange={(open) => {
          if (!open) show(null);
        }}
      >
        <DialogContent className="max-w-90 gap-0 p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>History</DialogTitle>
          </DialogHeader>
          <HistoryList {...historyList} />
        </DialogContent>
      </Dialog>
    </div>
  );
  return (
    <div className="flex h-dvh flex-col">
      {modelNeedsAttention && (
        // The desktop app draws the native window controls over the first
        // 44 points of the window, so this row keeps their space and drags
        // the window like the App Menu.
        <Alert
          data-tauri-drag-region="deep"
          className="flex h-11 shrink-0 items-center gap-2 rounded-none border-x-0 border-t-0 px-2 py-0"
        >
          <div data-slot="window-controls" className="h-3.5 w-17 shrink-0" />
          <AlertTitle className="flex min-w-0 flex-1 items-center gap-2">
            <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">
              The workspace model needs attention.
            </span>
          </AlertTitle>
          <Button
            hidden={here.kind === "workspace-models"}
            variant="outline"
            size="sm"
            onClick={() => {
              edit((s) => {
                selectApp(s, "agents");
                openSidebar(
                  s,
                  { kind: "workspace-models" },
                  false,
                  sidebarMode,
                );
              });
              if (narrow) dismissSidebarDrawer();
              else revealSidebar();
              announceAppChosen();
            }}
          >
            Open models
          </Button>
        </Alert>
      )}
      <CaptureOwner
        onError={(message) =>
          mergeNotices.add({ type: "error", title: message })
        }
        session={session}
        command={callCommand}
        visible={(id) =>
          [state.focus, ...tab.panes].some((frameId) => {
            const target = state.frames[frameId];
            return (
              target &&
              current(target).kind === "channel" &&
              current(target).id === id
            );
          })
        }
        onOpen={(id) =>
          edit((s) =>
            navigate(
              s,
              s.focus,
              { kind: "channel", id },
              { target: "current" },
            ),
          )
        }
      />
      <FrameHosts.Provider value={hosts}>
        {/* Sidebar actions share the workspace toaster. FrameNotices overrides it in each tab. */}
        <FrameToast.Provider value={mergeNotices}>{shell}</FrameToast.Provider>
      </FrameHosts.Provider>
    </div>
  );
}

// Keep the scroller and its groups as direct children for tab drag/drop.
// Only the cells move. The track and edge controls stay in the toolbar.
function TabletTabStrip({
  tabs,
  selected,
  children,
}: {
  tabs: MainTab[];
  selected: string;
  children: ReactNode;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const pitch = useRef(0);
  const [edges, setEdges] = useState({
    left: false,
    right: false,
    passive: false,
  });
  useLayoutEffect(() => {
    const bar = scroll.current;
    if (!bar) return;
    const panes = tabs.flatMap((tab) => tab.panes);
    const cells = Array.from(bar.querySelectorAll(".ws-tab"));
    let slots = panes.length;
    let lane = 0;
    function updateEdges() {
      if (!bar) return;
      const left = lane > 0 && bar.scrollLeft > 1;
      const right =
        lane > 0 && bar.scrollWidth - bar.clientWidth - bar.scrollLeft > 1;
      const passive = lane === 18;
      setEdges((prev) =>
        prev.left === left && prev.right === right && prev.passive === passive
          ? prev
          : { left, right, passive },
      );
    }
    function reveal(index: number) {
      if (!bar || !lane || index < 0) return;
      const start = Math.round(bar.scrollLeft / pitch.current);
      const cell = cells[index];
      if (!cell) return;
      const pair = slots > 1 && cell.hasAttribute("data-split");
      const first = pair && cell.previousElementSibling ? index - 1 : index;
      const last = pair ? first + 1 : first;
      if (first < start || last >= start + slots) {
        const offset = Math.min(
          first,
          Math.max(last - slots + 1, index - Math.floor(slots / 2)),
        );
        bar.scrollLeft = Math.max(0, offset) * pitch.current;
      }
    }
    function resize() {
      if (!bar?.clientWidth) return;
      const width = bar.clientWidth;
      // Each pane needs 176pt plus its share of the gaps and end padding.
      const overflow = panes.length * 180 > width;
      lane = overflow ? (width < 264 ? 18 : 44) : 0;
      slots = overflow
        ? Math.max(1, Math.floor((width - 2 * lane) / 132))
        : panes.length;
      pitch.current = (width - 2 * lane) / slots;
      bar.style.setProperty("--ipad-pitch", `${pitch.current}px`);
      bar.style.setProperty("--ipad-lane", `${lane}px`);
      bar.toggleAttribute("data-tab-overflow", overflow);
      reveal(panes.indexOf(selected));
      updateEdges();
    }
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const cell = event.target.closest(".ws-tab");
      if (cell) reveal(cells.indexOf(cell));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    bar.addEventListener("focusin", focus);
    bar.addEventListener("scroll", updateEdges);
    return () => {
      observer.disconnect();
      bar.removeEventListener("focusin", focus);
      bar.removeEventListener("scroll", updateEdges);
    };
  }, [tabs, selected]);
  function arrow(side: "left" | "right") {
    if (!edges[side]) return null;
    const icon = side === "left" ? <ChevronLeft /> : <ChevronRight />;
    if (edges.passive)
      return (
        <span data-tab-edge={side} aria-hidden="true">
          {icon}
        </span>
      );
    return (
      <button
        type="button"
        data-tab-edge={side}
        aria-label={`Scroll tabs ${side}`}
        onClick={() => {
          const bar = scroll.current;
          if (!bar || !pitch.current) return;
          const start = Math.round(bar.scrollLeft / pitch.current);
          bar.scrollLeft = (start + (side === "left" ? -1 : 1)) * pitch.current;
        }}
      >
        {icon}
      </button>
    );
  }
  return (
    <>
      <div
        ref={scroll}
        data-tab-scroll=""
        data-more-left={edges.left || undefined}
        data-more-right={edges.right || undefined}
        className="ws-tab-scroll"
      >
        {children}
      </div>
      {arrow("left")}
      {arrow("right")}
    </>
  );
}

function watchActiveTab(bar: HTMLElement, beforeReveal?: () => void) {
  const item = bar.querySelector("[data-scroll-active]");
  function reveal() {
    beforeReveal?.();
    if (!item) return;
    const bounds = bar.getBoundingClientRect();
    const active = item.getBoundingClientRect();
    const right = Math.min(active.right, active.left + bounds.width);
    if (active.left < bounds.left) bar.scrollLeft += active.left - bounds.left;
    else if (right > bounds.right) bar.scrollLeft += right - bounds.right;
  }
  reveal();
  const observer = new ResizeObserver(reveal);
  observer.observe(bar);
  if (item) observer.observe(item);
  return () => observer.disconnect();
}

function splitBounds(handle: HTMLElement) {
  const parent = handle.parentElement;
  if (!parent) return;
  const rect = parent.getBoundingClientRect();
  const vertical = getComputedStyle(parent).flexDirection === "column";
  const span = vertical
    ? rect.height - handle.offsetHeight
    : rect.width - handle.offsetWidth;
  if (span <= 0) return;
  return {
    rect,
    vertical,
    span,
    min: Math.min(0.5, (vertical ? 320 : 480) / span),
  };
}

function clampSplit(value: number, min: number) {
  return Math.max(min, Math.min(1 - min, value));
}

// The pane can be resized without resizing the window. Measure the actual
// breadcrumb after the member count, notification controls and badges fit.
function watchChannelHeader(pane: HTMLFieldSetElement | null) {
  if (!pane) return;
  let header: HTMLElement | null = null;
  function fit() {
    if (!header?.clientWidth) return;
    const path = header.querySelector<HTMLElement>(
      'nav[aria-label="Breadcrumb"]',
    );
    const channel = path?.querySelector<HTMLButtonElement>(
      'button[aria-current="page"]',
    );
    if (!path || !channel) return;
    const labels = Array.from(
      path.querySelectorAll<HTMLElement>(":scope > button > .truncate"),
    );
    const clipped = () =>
      path.scrollWidth > path.clientWidth ||
      labels.some((label) => label.scrollWidth > label.clientWidth);
    header.removeAttribute("data-ipad-compact");
    header.removeAttribute("data-ipad-tight");
    if (clipped()) {
      header.setAttribute("data-ipad-compact", "");
      // Reserve a little slack for WebKit's rounded text metrics when a
      // split view shrinks before its button widths have settled.
      if (header.clientWidth < 340 || clipped())
        header.setAttribute("data-ipad-tight", "");
      const names = labels.map((label) => label.textContent);
      channel.setAttribute("aria-label", names.join(", "));
      channel.title = names.join(" / ");
    } else {
      channel.removeAttribute("aria-label");
      channel.title = labels.at(-1)?.textContent ?? "";
    }
  }
  const size = new ResizeObserver(fit);
  const update = () => {
    const next = pane.querySelector<HTMLElement>(
      '[data-slot="channel-screen"] [data-slot="tab-header"][data-layout="wide"]',
    );
    if (next !== header) {
      size.disconnect();
      header = next;
      if (header) size.observe(header);
    }
    fit();
  };
  // Frame portals can arrive after the pane mounts. Ignore changes in the
  // feed and editor once the header is attached.
  const changes = new MutationObserver((records) => {
    if (
      !header ||
      !pane.contains(header) ||
      records.some((record) => header?.contains(record.target))
    )
      update();
  });
  changes.observe(pane, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  document.fonts.addEventListener("loadingdone", fit);
  update();
  return () => {
    size.disconnect();
    changes.disconnect();
    document.fonts.removeEventListener("loadingdone", fit);
  };
}

function Pane({
  tabletChannel,
  hidden,
  index,
  ratio,
  split,
  dragging,
  frameId,
  displacesDrawer,
  target,
  onResize,
  children,
}: {
  tabletChannel: boolean;
  hidden: boolean;
  index: number;
  ratio: number;
  split: boolean;
  dragging: boolean;
  frameId: string;
  displacesDrawer: boolean;
  target?: TabDrop;
  onResize: (n: number) => void;
  children: ReactNode;
}) {
  return (
    <>
      {!hidden && split && index === 1 && (
        <button
          type="button"
          className="ws-divider"
          style={{ order: 1 }}
          aria-label="Resize split"
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
          onDoubleClick={() => onResize(0.5)}
          onKeyDown={(e) => {
            const bounds = splitBounds(e.currentTarget);
            if (!bounds) return;
            const { min, span, vertical } = bounds;
            const previous = vertical ? "ArrowUp" : "ArrowLeft";
            const next = vertical ? "ArrowDown" : "ArrowRight";
            const value =
              e.key === "Home"
                ? min
                : e.key === "End"
                  ? 1 - min
                  : e.key === previous
                    ? ratio - 16 / span
                    : e.key === next
                      ? ratio + 16 / span
                      : undefined;
            if (value === undefined) return;
            e.preventDefault();
            onResize(clampSplit(value, min));
          }}
          onPointerDown={(e) => {
            if (e.button === 0 && e.isPrimary)
              e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const bounds = splitBounds(e.currentTarget);
            if (!bounds) return;
            const { rect, vertical, span, min } = bounds;
            onResize(
              clampSplit(
                (vertical ? e.clientY - rect.top : e.clientX - rect.left) /
                  span,
                min,
              ),
            );
          }}
        />
      )}
      <fieldset
        ref={tabletChannel && !hidden ? watchChannelHeader : undefined}
        className="ws-pane"
        hidden={hidden}
        data-pane-id={frameId}
        data-split-side={split ? index : undefined}
        style={{
          order: index * 2,
          flexGrow: split ? (index === 0 ? ratio : 1 - ratio) : 1,
        }}
      >
        <FrameNotices
          drawerDrop={
            dragging
              ? target?.area === "drawer" && target.owner === frameId
                ? displacesDrawer
                  ? "replace"
                  : "drawer"
                : "edge"
              : undefined
          }
        >
          {children}
        </FrameNotices>
        {dragging && target?.area !== "drawer" && (
          <div className="ws-drop-zones pointer-events-none absolute inset-0 z-30 flex gap-2 text-sm text-muted-foreground">
            {(split ? [index] : [0, 1]).map((side) => {
              const active = target?.area === "split" && target.side === side;
              return (
                <div
                  key={side}
                  data-active={active || undefined}
                  className="grid min-h-0 flex-1 place-content-center rounded-lg data-[active]:bg-accent data-[active]:ring-1 data-[active]:ring-inset data-[active]:ring-ring"
                >
                  {active && "Open in split view"}
                </div>
              );
            })}
          </div>
        )}
      </fieldset>
    </>
  );
}
