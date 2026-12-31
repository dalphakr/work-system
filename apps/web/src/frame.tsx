import { conversationCommands } from "@work-system/protocol/conversations";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { callCommand } from "./api";
import type {
  Navigate,
  ScreenDefinition,
  ScreenProps,
  Session,
  TabIcon,
  ThreadTabIcon,
} from "./feature";
import { FrameAccessState } from "./frame-access-state";
import {
  drawerQuoteKey,
  fileTabKey,
  fileVisitKey,
  readFrameWidget,
  saveFrameWidget,
  setFrameFilePage,
} from "./frame-file-page";
import {
  afterFrameDraftInput,
  FrameConcealed,
  type FramePlacement,
  PlacementContext,
} from "./frame-header";
import {
  hasSavedScroll,
  isIgnoredScrollTarget,
  isScrollKey,
  resolveScrollTarget,
} from "./frame-scroll";
import {
  denyFrameLocation,
  historyAccessChanged,
  historyAccessOf,
  historyResourceDeleted,
} from "./history-access";
import {
  activeTab,
  bindFrameFile,
  close as closeFrame,
  current,
  focus,
  frameVisitMark,
  type Layout,
  navigate,
  oppositeSplitLocation,
  pinPreview,
  setFrameTitle,
  type WidgetState,
  where,
} from "./layout";
import { FrameNavigation } from "./location-link";
import { attachmentPostOf } from "./location-url";
import type { Preferences } from "./navigation-settings";
import { NewTab, RecentLocations } from "./new-tab";
import type { PinnedFile } from "./pinned-file";
import {
  draftReceiverKind,
  type pluginDraftFrames,
} from "./plugin-draft-frames";
import type { PluginScreenContexts } from "./plugin-screen-contexts";
import { FrameReleaseBoundary } from "./release-notice";
import { acceptsThreadTabIcon, threadTabVisit } from "./thread-tab-author";

export type Edit = (action: (s: Layout) => void) => void;
function VisitScreen({
  definition,
  fileVisit,
  ...props
}: ScreenProps & { definition: ScreenDefinition; fileVisit: boolean }) {
  const [openingId] = useState(props.location.id);
  const [openingRestoredScroll] = useState(Boolean(props.restoredScroll));
  const reporter = props.reportThreadTabIcon;
  const active = useRef(reporter);
  const localAuthor = definition.localAgentTabAuthor === true;
  useLayoutEffect(() => {
    active.current = reporter;
    return () => {
      active.current = undefined;
      if (localAuthor) reporter?.(null);
    };
  }, [reporter, localAuthor]);
  const reportThreadTabIcon = useMemo(
    () =>
      reporter &&
      ((icon: ThreadTabIcon | null) => {
        if (active.current === reporter) reporter(icon);
      }),
    [reporter],
  );
  return (
    <definition.component
      {...props}
      restoredScroll={openingRestoredScroll}
      reportThreadTabIcon={reportThreadTabIcon}
      reportThreadAuthor={reportThreadTabIcon}
      location={
        fileVisit ? { ...props.location, id: openingId } : props.location
      }
    />
  );
}
export function FrameBody({
  id,
  state,
  edit,
  session,
  preferences,
  screens,
  onScroll,
  onFileIcon,
  onFileUnsaved,
  draftFrames,
  pluginContexts,
  onThreadTabIcon,
  children,
}: {
  id: string;
  state: Layout;
  edit: Edit;
  session: Session;
  preferences: Preferences;
  screens: readonly ScreenDefinition[];
  onScroll?: () => void;
  onThreadTabIcon: (visit: string, icon: ThreadTabIcon | null) => void;
  draftFrames?: ReturnType<typeof pluginDraftFrames>;
  pluginContexts?: PluginScreenContexts;
  onFileIcon: (visit: string, image: string) => () => void;
  onFileUnsaved: (visit: string, unsaved: boolean) => void;
  children?: ReactNode;
}) {
  const frame = state.frames[id];
  const loc = frame && current(frame);
  const fileKey = fileVisitKey(loc);
  const index = frame?.index;
  const iconVisit = fileTabKey(session, frame);
  const publishFileIcon = useMemo(
    () =>
      iconVisit ? (image: string) => onFileIcon(iconVisit, image) : undefined,
    [iconVisit, onFileIcon],
  );
  const reportFileUnsaved = useMemo(
    () =>
      iconVisit
        ? (unsaved: boolean) => onFileUnsaved(iconVisit, unsaved)
        : undefined,
    [iconVisit, onFileUnsaved],
  );
  const setFilePage = useCallback(
    (page: number, lifetime: AbortSignal) => {
      if (!fileKey || index === undefined) return;
      edit((s) => {
        if (!lifetime.aborted) setFrameFilePage(s, id, index, fileKey, page);
      });
    },
    [id, index, fileKey, edit],
  );
  const saveWidgetState = useCallback(
    (
      entryIndex: number,
      locationId: string,
      state: WidgetState | null,
      owner?: string,
      signal?: AbortSignal,
    ) =>
      edit((s) => {
        if (!signal?.aborted)
          saveFrameWidget(s, id, entryIndex, locationId, state, owner);
      }),
    [id, edit],
  );
  const pane = useRef<HTMLDivElement>(null);
  const entryRef = useRef(loc);
  entryRef.current = loc;
  const go = useCallback<Navigate>(
    (place, opts) => edit((s) => navigate(s, id, place, opts, preferences)),
    [id, edit, preferences],
  );
  const placeKind = loc?.kind,
    placeId = loc?.id,
    replyId = loc?.replyId,
    activityId = loc?.activityId,
    pullReplyId = placeKind === "pull-request" ? replyId : undefined,
    revealMark = state.visitMarks?.[id]?.reveal,
    selectedFileMention = loc?.selectedFileMention;
  const epoch = state.historyAccess?.epoch ?? 0;
  const reportNotFound = useCallback(
    (options?: { immediate?: boolean }) => {
      if (!placeKind) return;
      edit((s) => {
        const location = {
          kind: placeKind,
          id: placeId,
          replyId,
          selectedFileMention,
        };
        // A 404 at the previous address can be a rename or deletion (08 DV-01).
        // The screen hides its content while the history check resolves that,
        // unless access to the database itself is already known to be revoked.
        const status = historyAccessOf(s.historyAccess, location);
        if (
          !options?.immediate &&
          (placeKind === "database-table" || placeKind === "database-schema") &&
          (status === "checking" || status === "failed")
        )
          return;
        denyFrameLocation(s, id, location, epoch);
      });
    },
    [id, edit, placeKind, placeId, replyId, selectedFileMention, epoch],
  );
  const permission = loc && historyAccessOf(state.historyAccess, loc);
  const panes = activeTab(state).panes;
  const draftFrameVisible =
    panes.includes(id) || panes.some((pane) => state.drawers[pane] === id);
  const frameVisible = draftFrameVisible || state.dialog === id;
  const draftVisit = useRef<{ key: string; signal: AbortSignal } | null>(null);
  const receiverKind = placeKind ? draftReceiverKind(placeKind) : undefined;
  const draftVisitKey =
    (placeKind === "plugin" || receiverKind) &&
    !permission &&
    draftFrameVisible &&
    JSON.stringify([
      session.workspace.id,
      session.member.id,
      id,
      index,
      placeKind,
      placeId,
    ]);
  useLayoutEffect(() => {
    if (!draftVisitKey) return;
    const current = new AbortController();
    draftVisit.current = { key: draftVisitKey, signal: current.signal };
    return () => {
      current.abort();
      draftVisit.current = null;
    };
  }, [draftVisitKey]);
  const registerPluginDraftReceiver = useMemo<
    ScreenProps["registerPluginDraftReceiver"]
  >(
    () =>
      draftFrames && draftVisitKey && receiverKind && placeId
        ? (receive) =>
            draftFrames.register(
              id,
              placeId,
              (draft, signal) => {
                const visit = draftVisit.current;
                if (visit?.key !== draftVisitKey || visit.signal.aborted)
                  return Promise.resolve({ status: "unavailable" });
                return receive(draft, AbortSignal.any([visit.signal, signal]));
              },
              receiverKind,
            )
        : undefined,
    [draftFrames, draftVisitKey, id, receiverKind, placeId],
  );
  const screen = screens.find((x) => x.kind === placeKind);
  const canReport =
    placeKind !== "local-agent-thread" || screen?.localAgentTabAuthor;
  const visit = threadTabVisit(session, frame, state.historyAccess);
  const reportThreadTabIcon = useMemo(
    () =>
      visit && canReport && placeKind && placeId
        ? (icon: ThreadTabIcon | null) => {
            if (
              !icon ||
              acceptsThreadTabIcon(
                { kind: placeKind, id: placeId },
                session.member.id,
                icon,
              )
            )
              onThreadTabIcon(visit, icon);
          }
        : undefined,
    [visit, canReport, placeKind, placeId, session.member.id, onThreadTabIcon],
  );
  const lastReadable = useRef<string | undefined>(undefined);
  const locationKey = JSON.stringify([
    placeKind,
    placeId,
    replyId,
    selectedFileMention,
  ]);
  useLayoutEffect(() => {
    if (!permission) lastReadable.current = locationKey;
    else if (permission === "denied") lastReadable.current = undefined;
  }, [permission, locationKey]);
  const mountContent =
    !permission ||
    (permission !== "denied" && lastReadable.current === locationKey);
  const bindFile = useCallback(
    (file: PinnedFile) => {
      if (placeKind && !permission)
        edit((s) =>
          bindFrameFile(
            s,
            id,
            { kind: placeKind, id: placeId, replyId, selectedFileMention },
            file,
            epoch,
          ),
        );
    },
    [
      id,
      placeKind,
      placeId,
      edit,
      replyId,
      selectedFileMention,
      epoch,
      permission,
    ],
  );
  const setTitle = useCallback(
    (title: string, tabIcon?: TabIcon) => {
      if (placeKind && !permission)
        edit((s) =>
          setFrameTitle(
            s,
            id,
            { kind: placeKind, id: placeId, replyId, selectedFileMention },
            title,
            tabIcon,
            epoch,
          ),
        );
    },
    [
      id,
      edit,
      placeId,
      placeKind,
      replyId,
      selectedFileMention,
      epoch,
      permission,
    ],
  );
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    function reload(e: Event) {
      if (e instanceof CustomEvent && e.detail === id)
        setRevision((n) => n + 1);
    }
    window.addEventListener("work-system:reload-frame", reload);
    return () => window.removeEventListener("work-system:reload-frame", reload);
  }, [id]);
  const scrollKey = fileKey ?? placeId;
  const scrollRestore = useRef<{
    element: HTMLElement | null;
    appliedTop: number;
    appliedClientHeight: number;
    appliedScrollHeight: number;
    reapply: () => void;
    stop: () => void;
  }>(null);
  useLayoutEffect(() => {
    const root = pane.current,
      saved = entryRef.current;
    if (
      !root ||
      !saved ||
      !mountContent ||
      !frameVisible ||
      !hasSavedScroll(saved)
    )
      return;
    let active = true;
    let settleTimer: number | undefined;
    let maxTimer: number | undefined;
    let observedTarget: HTMLElement | null = null;
    const observedChildren = new Set<Element>();
    const targetTop = saved.scroll;
    const targetPath = saved.scrollPath;
    const targetSlot = saved.scrollSlot;

    const restoreState = {
      element: null as HTMLElement | null,
      appliedTop: 0,
      appliedClientHeight: 0,
      appliedScrollHeight: 0,
      reapply: () => {
        apply();
      },
      stop: () => {
        stop();
      },
    };
    scrollRestore.current = restoreState;

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            apply();
          })
        : null;
    const mutationObserver = new MutationObserver(() => {
      apply();
    });

    function syncObserved(next: HTMLElement | null) {
      if (!resizeObserver) return;
      if (next !== observedTarget) {
        resizeObserver.disconnect();
        observedChildren.clear();
        observedTarget = next;
        if (next) resizeObserver.observe(next);
      }
      if (!next) return;
      const currentChildren = new Set<Element>(Array.from(next.children));
      for (const child of observedChildren) {
        if (!currentChildren.has(child)) {
          resizeObserver.unobserve(child);
          observedChildren.delete(child);
        }
      }
      for (const child of currentChildren) {
        if (!observedChildren.has(child)) {
          resizeObserver.observe(child);
          observedChildren.add(child);
        }
      }
    }

    function apply() {
      if (!active || !root) return false;
      const element = resolveScrollTarget(root, targetPath, targetSlot);
      syncObserved(element);
      if (!element) return false;
      if (Math.abs(element.scrollTop - targetTop) >= 0.5)
        element.scrollTop = targetTop;
      const reached = Math.abs(element.scrollTop - targetTop) < 1;
      restoreState.element = element;
      restoreState.appliedTop = element.scrollTop;
      restoreState.appliedClientHeight = element.clientHeight;
      restoreState.appliedScrollHeight = element.scrollHeight;
      if (reached) {
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(stop, 400);
      }
      return reached;
    }

    function stop() {
      if (!active) return;
      active = false;
      window.clearTimeout(settleTimer);
      window.clearTimeout(maxTimer);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      root?.removeEventListener("wheel", stop, true);
      root?.removeEventListener("pointerdown", stop, true);
      root?.removeEventListener("touchstart", stop, true);
      root?.removeEventListener("keydown", onKeyDown, true);
      if (scrollRestore.current === restoreState) scrollRestore.current = null;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (isScrollKey(event.key)) stop();
    }

    apply();
    if (!active) return;
    mutationObserver.observe(root, { childList: true, subtree: true });
    maxTimer = window.setTimeout(stop, 2500);
    root.addEventListener("wheel", stop, { capture: true, once: true });
    root.addEventListener("pointerdown", stop, { capture: true, once: true });
    root.addEventListener("touchstart", stop, { capture: true, once: true });
    root.addEventListener("keydown", onKeyDown, { capture: true });
    return stop;
  }, [
    frame?.index,
    scrollKey,
    placeKind,
    revision,
    mountContent,
    frameVisible,
  ]);
  // 6-d: a scroll keeps its position here. The layout takes it once the
  // scrolling settles or the frame leaves the entry.
  const pendingScroll = useRef<{
    index: number;
    kind: string;
    id?: string;
    top: number;
    path: number[];
    slot?: string;
  }>(undefined);
  const scrollTimer = useRef<number>(undefined);
  const saveScroll = useCallback(() => {
    window.clearTimeout(scrollTimer.current);
    const pending = pendingScroll.current;
    pendingScroll.current = undefined;
    if (!pending) return;
    edit((s) => {
      const entry = s.frames[id]?.entries[pending.index];
      if (entry?.kind === pending.kind && entry.id === pending.id) {
        entry.scroll = pending.top;
        entry.scrollPath = pending.path;
        entry.scrollSlot = pending.slot;
      }
    });
  }, [edit, id]);
  useEffect(
    () => saveScroll,
    [saveScroll, index, scrollKey, placeKind, frameVisible],
  );
  useEffect(() => {
    const root = pane.current;
    if (!root || !replyId || pullReplyId) return;
    let timer: number | undefined, row: Element | undefined;
    function reveal() {
      const link = root?.querySelector(
        `[data-thread-link="${CSS.escape(replyId ?? "")}"]`,
      );
      if (!link) return false;
      // The recording branch centers and highlights the entire entry, including its time gap.
      if (
        link
          .closest("[data-transcript-entry]")
          ?.getAttribute("data-transcript-entry") === replyId
      )
        return true;
      row = link.closest('[data-slot="thread-row"]') ?? link;
      row.setAttribute("data-notification-highlight", "true");
      row.scrollIntoView({ block: "center" });
      timer = window.setTimeout(
        () => row?.removeAttribute("data-notification-highlight"),
        1500,
      );
      return true;
    }
    const observer = new MutationObserver(() => {
      if (reveal()) observer.disconnect();
    });
    if (!reveal()) observer.observe(root, { subtree: true, childList: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      row?.removeAttribute("data-notification-highlight");
    };
  }, [replyId, placeId, pullReplyId]);
  useEffect(() => {
    const root = pane.current;
    if (!root || !mountContent || !frameVisible) return;
    const target = activityId || pullReplyId;
    if (!target) return;
    const attribute = activityId ? "data-activity-id" : "data-reply-id";
    const selector = `[${attribute}="${CSS.escape(target)}"]`;
    const input = new AbortController();
    const mutation = new MutationObserver(reveal);
    const resize = new ResizeObserver(reveal);
    let row: HTMLElement | undefined;
    let timer: number | undefined;
    function clearHighlight() {
      row?.removeAttribute("data-notification-highlight");
      if (pullReplyId) row?.removeAttribute("aria-current");
    }

    function reveal() {
      const next = root?.querySelector<HTMLElement>(selector);
      if (!root || !next?.getClientRects().length) return;
      const scrollport =
        next.closest<HTMLElement>('[data-slot="thread-screen-body"]') ?? root;
      const first = row !== next;
      if (first) {
        clearHighlight();
        row = next;
        resize.disconnect();
        resize.observe(scrollport);
        // A loaded reply list can also grow inside a fixed-size scrollport.
        const list =
          next.closest('[data-slot="reply-list"]') ?? next.parentElement;
        if (list && list !== scrollport) resize.observe(list);
      }
      const target = next.getBoundingClientRect();
      const top = scrollport.getBoundingClientRect().top + scrollport.clientTop;
      const bottom = top + scrollport.clientHeight;
      const visible =
        Math.min(bottom, target.bottom) - Math.max(top, target.top);
      if (
        !first &&
        visible >= 0.75 * Math.min(target.height, scrollport.clientHeight)
      )
        return;

      // The header and composer can resize the PR body after the row appears.
      scrollRestore.current?.stop();
      scrollport.scrollTop += (target.top + target.bottom - top - bottom) / 2;
      next.setAttribute("data-notification-highlight", "true");
      if (pullReplyId) next.setAttribute("aria-current", "true");
      window.clearTimeout(timer);
      timer = window.setTimeout(stop, 1500);
    }

    function stop() {
      mutation.disconnect();
      resize.disconnect();
      input.abort();
      window.clearTimeout(timer);
      clearHighlight();
    }

    for (const event of ["wheel", "pointerdown", "touchstart"])
      root.addEventListener(event, stop, {
        capture: true,
        signal: input.signal,
      });
    root.addEventListener(
      "keydown",
      (event) => {
        if (isScrollKey(event.key)) stop();
      },
      { capture: true, signal: input.signal },
    );
    mutation.observe(root, { childList: true, subtree: true });
    reveal();
    return stop;
  }, [
    activityId,
    pullReplyId,
    revealMark,
    frameVisible,
    mountContent,
    placeId,
    revision,
  ]);
  if (!frame || !loc) return null;
  const area = where(state, id);
  const placement: FramePlacement =
    area === "main"
      ? "main"
      : area === "mainSplitLeft" || area === "mainSplitRight"
        ? "split"
        : area;
  const drawer = placement === "drawer";
  function activate(event: { target: EventTarget }) {
    if (
      !(event.target instanceof Element) ||
      event.target.closest("[data-frame]")?.getAttribute("data-frame") !== id ||
      (!drawer && event.target.closest('[data-slot="drawer-tab"]'))
    )
      return;
    if (state.focus !== id) edit((s) => focus(s, id));
  }
  return (
    <PlacementContext.Provider value={placement}>
      <FrameNavigation.Provider
        value={{
          navigate:
            loc.kind === "new-tab"
              ? (l, o) =>
                  go(l, {
                    ...o,
                    target: o?.target ?? (o?.gesture ? undefined : "current"),
                  })
              : go,
          drawer,
          deliverPluginDraft:
            draftFrames && draftVisitKey
              ? async (pluginId, draft, delivery) => {
                  const visit = draftVisit.current;
                  if (visit?.key !== draftVisitKey || visit.signal.aborted)
                    return { status: "unavailable" };
                  const signal = AbortSignal.any([
                    visit.signal,
                    delivery.signal,
                  ]);
                  const result = await draftFrames.deliver(
                    state,
                    id,
                    pluginId,
                    draft,
                    { kind: delivery.kind, target: delivery.target, signal },
                  );
                  if (result) return result;
                  // 07 AG-06: with no conversation beside the app (or
                  // `target: new`), open the self chat in the right frame.
                  const rooms = await callCommand(
                    conversationCommands.listDirect,
                    {},
                    signal,
                  );
                  const self = rooms.find((room) => room.type === "self");
                  if (!self || signal.aborted) return { status: "unavailable" };
                  edit((s) => {
                    const panes = activeTab(s).panes;
                    const owner =
                      panes.find((pane) => s.drawers[pane] === id) ?? id;
                    const location = {
                      kind: "channel",
                      id: self.id,
                      title: self.name,
                    };
                    if (panes[0] && owner === panes[1])
                      navigate(s, panes[0], location, { target: "current" });
                    else navigate(s, owner, location, { target: "split" });
                  });
                  return draftFrames.deliverWhenOpen(self.id, draft, signal);
                }
              : undefined,
          pluginContext: pluginContexts && {
            registry: pluginContexts,
            frameId: id,
            layout: state,
            locationId:
              loc.kind === "plugin" && !permission ? loc.id : undefined,
            saveWidgetState: permission ? undefined : saveWidgetState,
          },
          fileWidgetState:
            !permission && loc.kind === "file" && fileKey && index !== undefined
              ? {
                  state: readFrameWidget(
                    frame.entries[index],
                    fileKey,
                    "text-viewer",
                  ),
                  setState: (state, signal) =>
                    saveWidgetState(
                      index,
                      fileKey,
                      state,
                      "text-viewer",
                      signal,
                    ),
                }
              : undefined,
          drawerQuoteKey: !permission ? drawerQuoteKey(state, id) : undefined,
          attachmentPost: permission ? undefined : attachmentPostOf(loc),
          bindFile,
          reportFileUnsaved: permission ? undefined : reportFileUnsaved,
          publishFileIcon: permission ? undefined : publishFileIcon,
          setFilePage: fileKey ? setFilePage : undefined,
        }}
      >
        <div
          data-frame={id}
          onInput={(event) => {
            if (state.preview)
              afterFrameDraftInput(event, () => edit((s) => pinPreview(s, id)));
          }}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          onFocusCapture={activate}
          onPointerDownCapture={activate}
        >
          {permission && (
            <FrameAccessState
              status={permission}
              onRetry={() =>
                window.dispatchEvent(new Event(historyAccessChanged))
              }
            />
          )}
          <FrameConcealed.Provider value={!!permission}>
            <div
              ref={pane}
              className={
                permission
                  ? "hidden"
                  : "flex min-h-0 flex-1 flex-col overflow-auto"
              }
              inert={!!permission}
              onScrollCapture={(e) => {
                if (!frameVisible) return;
                const root = pane.current,
                  target = e.target;
                if (
                  root &&
                  target instanceof HTMLElement &&
                  root.contains(target)
                ) {
                  if (isIgnoredScrollTarget(target)) return;
                  const restore = scrollRestore.current;
                  if (restore && restore.element === target) {
                    if (Math.abs(target.scrollTop - restore.appliedTop) < 1)
                      return;
                    if (
                      target.clientHeight !== restore.appliedClientHeight ||
                      target.scrollHeight !== restore.appliedScrollHeight
                    ) {
                      restore.reapply();
                      return;
                    }
                    restore.stop();
                  }
                  const path: number[] = [];
                  let element: Element | null = target;
                  while (element && element !== root) {
                    const parent: Element | null = element.parentElement;
                    if (!parent) break;
                    path.unshift(
                      Array.prototype.indexOf.call(parent.children, element),
                    );
                    element = parent;
                  }
                  const top = target.scrollTop;
                  pendingScroll.current = {
                    index: frame.index,
                    kind: loc.kind,
                    id: loc.id,
                    top,
                    path,
                    slot: target.getAttribute("data-slot") ?? undefined,
                  };
                  window.clearTimeout(scrollTimer.current);
                  scrollTimer.current = window.setTimeout(saveScroll, 200);
                }
                onScroll?.();
              }}
            >
              {!mountContent ? null : screen ? (
                <FrameReleaseBoundary
                  key={JSON.stringify([
                    loc.kind,
                    fileKey ?? screen.instanceKey?.(loc) ?? loc.id,
                    fileKey ? index : undefined,
                    revision,
                  ])}
                >
                  <VisitScreen
                    definition={screen}
                    fileVisit={!!fileKey}
                    focused={!permission && state.focus === id}
                    session={session}
                    location={
                      frame.issuesRequestId
                        ? { ...loc, issuesRequestId: frame.issuesRequestId }
                        : loc
                    }
                    placement={placement}
                    dismissDrawer={
                      placement === "drawer"
                        ? () => edit((s) => closeFrame(s, id, false))
                        : undefined
                    }
                    registerPluginDraftReceiver={registerPluginDraftReceiver}
                    oppositeSplitLocation={oppositeSplitLocation(state, id)}
                    visitMark={frameVisitMark(state, id)}
                    revealMark={revealMark}
                    restoredScroll={hasSavedScroll(loc)}
                    command={callCommand}
                    navigate={go}
                    setTitle={setTitle}
                    reportNotFound={reportNotFound}
                    resourceDeleted={historyResourceDeleted(
                      state.historyAccess,
                      loc,
                    )}
                    reportThreadTabIcon={reportThreadTabIcon}
                  />
                </FrameReleaseBoundary>
              ) : loc.kind === "new-tab" ? (
                <NewTab
                  active={state.focus === id}
                  session={session}
                  recent={RecentLocations(state.visits, 5, state.historyAccess)}
                  screens={screens}
                  open={(l) => go(l, { target: "current" })}
                />
              ) : (
                <p className="m-auto text-sm text-muted-foreground">
                  This page doesn't exist or you don't have access.
                </p>
              )}
            </div>
          </FrameConcealed.Provider>
          {children}
        </div>
      </FrameNavigation.Provider>
    </PlacementContext.Provider>
  );
}
