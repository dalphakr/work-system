import { DrawerTab, FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type FloatingRect, FloatingResize } from "./floating-resize";
import { openKeyboardMenu, useOverlayHeaderMenu } from "./tab-context-menu";

export type FramePlacement = "main" | "split" | "floating" | "drawer";
export const PlacementContext = createContext<FramePlacement>("main");
export const FrameConcealed = createContext(false);
export const OverlayFooter = createContext<{
  slot: HTMLElement;
  onEdit: () => void;
} | null>(null);
export const OverlayHeader = createContext<{
  slot: HTMLElement | null;
  onContextMenu?: (event: MouseEvent) => void;
}>({ slot: null });
export const OverlayHeaderAction = createContext<HTMLElement | null>(null);

export function afterFrameDraftInput(
  { target, currentTarget }: SyntheticEvent<HTMLElement>,
  onEdit: () => void,
) {
  const frameBoundary = "[data-frame],[data-frame-footer]";
  if (
    !(target instanceof HTMLElement) ||
    target.closest(frameBoundary) !== currentTarget ||
    !target.closest("textarea,[contenteditable=true],[data-workspace-draft]") ||
    target.closest("[role=search],[role=searchbox],[type=search]")
  )
    return;
  // React dispatches onChange after onInput. Let the editor commit that value
  // before pinning the tab can synchronously render the surrounding frame.
  queueMicrotask(() => {
    if (target.isConnected && target.closest(frameBoundary) === currentTarget)
      onEdit();
  });
}

export function useFramePlacement() {
  return useContext(PlacementContext);
}
export function frameLayouts(placement: FramePlacement) {
  const header =
    placement === "drawer"
      ? "drawer"
      : placement === "floating"
        ? "narrow"
        : "wide";
  const body =
    placement === "drawer" || placement === "floating" ? "narrow" : "wide";
  return { header, body } as const;
}
export function FrameHeader({ children }: { children: ReactNode }) {
  const hidden = useContext(FrameConcealed);
  const placement = useFramePlacement(),
    { slot, onContextMenu } = useContext(OverlayHeader);
  if (placement === "main" || placement === "split")
    return (
      <div className="contents" data-frame-menu-header="">
        {children}
      </div>
    );
  return slot
    ? createPortal(
        <fieldset
          data-frame-header-layout={frameLayouts(placement).header}
          className={hidden ? "hidden" : "contents"}
          onContextMenu={onContextMenu}
          onKeyDown={openKeyboardMenu}
        >
          {children}
        </fieldset>,
        slot,
      )
    : null;
}
export function FrameFooter({ children }: { children: ReactNode }) {
  const hidden = useContext(FrameConcealed);
  const placement = useFramePlacement(),
    footer = useContext(OverlayFooter);
  if (placement === "main" || placement === "split") return children;
  return footer
    ? createPortal(
        <div
          data-frame-footer=""
          className={hidden ? "hidden" : "contents"}
          onInput={(event) => afterFrameDraftInput(event, footer.onEdit)}
        >
          {children}
        </div>,
        footer.slot,
      )
    : null;
}
export function FrameHeaderAction({ children }: { children: ReactNode }) {
  const hidden = useContext(FrameConcealed);
  const placement = useFramePlacement();
  const slot = useContext(OverlayHeaderAction);
  if (placement === "main" || placement === "split") return children;
  return slot
    ? createPortal(
        <div className={hidden ? "hidden" : "contents"}>{children}</div>,
        slot,
      )
    : null;
}
export interface WindowContent {
  title: string;
  menu?: ReactNode;
  onFocus: () => void;
  onEdit: () => void;
  /** Only floating tabs collapse; a Drawer has no Minimize action (S-53). */
  onMinimize?: () => void;
  onExpand: () => void;
  onClose: () => void;
  frameId: string;
  children: ReactNode;
}
function useWindowParts({
  title,
  menu,
  onFocus,
  onEdit,
  onMinimize,
  onExpand,
  onClose,
  frameId,
  children,
}: WindowContent) {
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [action, setAction] = useState<HTMLDivElement | null>(null);
  const headerMenu = useOverlayHeaderMenu(menu);
  return {
    title,
    onMinimize,
    onExpand,
    onClose,
    moreAction: (
      <div
        ref={setAction}
        onFocusCapture={onFocus}
        onPointerDownCapture={onFocus}
      />
    ),
    footer: (
      <div
        data-frame-footer-slot=""
        ref={setFooter}
        onFocusCapture={onFocus}
        onPointerDownCapture={onFocus}
      />
    ),
    header: (
      <fieldset
        data-window-drag={frameId}
        className="min-w-0"
        onPointerDownCapture={onFocus}
        onFocusCapture={onFocus}
        onContextMenu={headerMenu.onContextMenu}
        onKeyDown={openKeyboardMenu}
      >
        <div data-frame-header-slot="" ref={setSlot} />
        <div
          data-frame-header-fallback=""
          className="flex h-10 items-center px-3 text-sm"
        >
          <span className="truncate">{title}</span>
        </div>
        {headerMenu.portal}
      </fieldset>
    ),
    children: (
      <OverlayHeader.Provider
        value={{ slot, onContextMenu: headerMenu.onContextMenu }}
      >
        <OverlayHeaderAction.Provider value={action}>
          <OverlayFooter.Provider
            value={footer ? { slot: footer, onEdit } : null}
          >
            {children}
          </OverlayFooter.Provider>
        </OverlayHeaderAction.Provider>
      </OverlayHeader.Provider>
    ),
  };
}
export function DrawerWindow({
  content,
  retracted,
}: {
  content: WindowContent;
  retracted: boolean;
}) {
  return <DrawerTab {...useWindowParts(content)} retracted={retracted} />;
}
export function FloatingWindow({
  content,
  drawer,
  preferred,
  remember,
}: {
  content: WindowContent;
  drawer?: WindowContent;
  preferred?: FloatingRect;
  remember: (rect: FloatingRect) => void;
}) {
  const main = useWindowParts(content);
  const bottom = useWindowParts(drawer ?? content);
  return (
    <FloatingResize preferred={preferred} remember={remember}>
      <FloatingTabDialog
        {...main}
        drawerSide="bottom"
        drawer={drawer && bottom}
      />
    </FloatingResize>
  );
}
