import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { OpenMenuItems } from "@work-system/ui/shell/open-menu-items";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from "react";
import { copyText } from "./clipboard";
import type {
  ElementKind,
  Navigate,
  OpenTarget,
  ScreenLocation,
} from "./feature";
import { useFrameToastManager } from "./frame-toast";
import { locationUrl } from "./location-url";

export { browserLocation, locationUrl } from "./location-url";

import type {
  PluginDraft,
  PluginDraftReceiver,
} from "./features/conversations/plugin-composer";
import type { WidgetState } from "./layout";
import type { PinnedFile } from "./pinned-file";
import type { DraftFrameKind } from "./plugin-draft-frames";
import type { PluginContextFrame } from "./plugin-screen-contexts";

export const FrameNavigation = createContext<{
  navigate: Navigate;
  drawer: boolean;
  deliverPluginDraft?: (
    pluginId: string,
    draft: PluginDraft,
    delivery: {
      kind?: DraftFrameKind;
      target: "active" | "new";
      signal: AbortSignal;
    },
  ) => ReturnType<PluginDraftReceiver>;
  pluginContext?: PluginContextFrame;
  fileWidgetState?: {
    state: WidgetState | null;
    setState(state: WidgetState | null, signal: AbortSignal): void;
  };
  drawerQuoteKey?: string;
  attachmentPost?: { attachmentId: string; postId: string };
  bindFile?: (file: PinnedFile) => void;
  reportFileUnsaved?: (unsaved: boolean) => void;
  publishFileIcon?: (image: string) => () => void;
  setFilePage?: (page: number, lifetime: AbortSignal) => void;
} | null>(null);
export function LocationLink({
  location,
  element = "link",
  className,
  contextMenuItems,
  children,
}: {
  location: ScreenLocation;
  element?: ElementKind;
  className?: string;
  contextMenuItems?: ReactNode;
  children: ReactNode;
}) {
  const frame = useContext(FrameNavigation);
  const toast = useFrameToastManager();
  const timer = useRef<number | undefined>(undefined);
  const start = useRef({ x: 0, y: 0, opened: false });
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!frame) throw new Error("LocationLink requires a workspace frame");
  const go = (target?: OpenTarget) =>
    frame.navigate(location, { element, target });
  const url = locationUrl(location);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <a
            href={url.href}
            data-thread-link={
              location.kind === "thread" ? location.id : undefined
            }
            className={className}
          />
        }
        onPointerDown={(event) => {
          start.current = { x: event.clientX, y: event.clientY, opened: false };
          if (event.button === 0 && !frame.drawer) {
            timer.current = window.setTimeout(() => {
              start.current.opened = true;
              frame.navigate(location, { element, gesture: "longPress" });
            }, 500);
          }
        }}
        onPointerMove={(event) => {
          if (
            Math.hypot(
              event.clientX - start.current.x,
              event.clientY - start.current.y,
            ) > 8
          )
            window.clearTimeout(timer.current);
        }}
        onPointerUp={() => window.clearTimeout(timer.current)}
        onPointerLeave={() => window.clearTimeout(timer.current)}
        onPointerCancel={() => window.clearTimeout(timer.current)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            go("background");
          }
        }}
        onClick={(event) => {
          event.preventDefault();
          if (!start.current.opened)
            go(event.metaKey || event.ctrlKey ? "background" : undefined);
          start.current.opened = false;
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {contextMenuItems ?? (
          <OpenMenuItems
            frame={frame.drawer ? "drawer" : "main"}
            onOpen={(target) => go(target === "default" ? undefined : target)}
            onCopyLink={() =>
              void copyText(url.href).catch(() =>
                toast?.add({ type: "error", title: "Couldn't copy link." }),
              )
            }
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
