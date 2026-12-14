import "./focus.css";
import { Popover } from "@base-ui/react/popover";
import { Button } from "@work-system/ui/components/ui/button";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { MinusIcon, ScalingIcon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { SHELL_SHORTCUTS } from "./shell-menus";

export type TabFrameProps = {
  /** Tab Header, then the screen body. A DrawerTab may be added last. */
  children?: ReactNode;
  /** The shared Toaster with this tab's own toastManager. Closing the frame removes its notices (07 PB-17). */
  toaster?: ReactNode;
  /**
   * The Drawer place while a frame is dragged (02 S-66, S-68).
   * edge: the 32px strip at the right edge of the frame.
   * drawer: the pointer is on the strip; the outline shows the Drawer's place and width.
   * replace: the same, when a Drawer is already open and moves to a tab.
   */
  drawerDrop?: "edge" | "drawer" | "replace";
};

/**
 * The white frame that holds one tab ("Tab 1", "Tab 2" in Figma).
 * The frame is its own stacking context. Inside it, a DrawerTab sits above anything
 * the screen raises (sticky tab bars, table headers), and the drop outline sits above the Drawer.
 */
export function TabFrame({ children, drawerDrop, toaster }: TabFrameProps) {
  return (
    <section
      data-slot="tab-frame"
      className="relative isolate flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background"
    >
      {children}
      {toaster && <TabFrameToasterSlot>{toaster}</TabFrameToasterSlot>}
      {drawerDrop === "edge" && (
        <div
          aria-hidden="true"
          data-slot="drawer-drop"
          className="pointer-events-none absolute inset-y-0 right-0 z-40 w-8 border-l border-border bg-accent"
        />
      )}
      {(drawerDrop === "drawer" || drawerDrop === "replace") && (
        <div
          data-slot="drawer-drop"
          className="pointer-events-none absolute inset-y-0 right-0 z-40 flex w-120 flex-col items-center justify-center gap-1 rounded-l-xl border border-r-0 border-border bg-accent/70 text-center"
        >
          <p className="text-sm font-medium">Move to drawer</p>
          {drawerDrop === "replace" && (
            <p className="text-xs text-muted-foreground">
              Current drawer moves to a tab
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function TabFrameToasterSlot({ children }: { children: ReactNode }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setContainer}
      data-slot="tab-frame-toaster"
      className="pointer-events-none absolute inset-0 z-50 overflow-hidden contain-paint [&_[data-slot=toast-viewport]]:inset-x-4 [&_[data-slot=toast-viewport]]:ml-auto [&_[data-slot=toast-viewport]]:w-auto"
    >
      {container && (
        // The shared Toaster inherits the nearest Base UI portal as its container.
        <Popover.Root>
          <Popover.Portal container={container} keepMounted>
            {children}
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}

type TabWindowProps = {
  /** Accessible name, usually the tab title. */
  title: string;
  /** A TabHeader: layout "narrow" in a floating tab, "drawer" in a Drawer tab. */
  header: ReactNode;
  /** The screen's existing More trigger, including its menu. An empty portal target takes no space. */
  moreAction?: ReactNode;
  /** The screen body. It fills the remaining height without padding. */
  children?: ReactNode;
  /** Usually the Composer. */
  footer?: ReactNode;
  /** Moves this frame to the right of the active main tab. */
  onExpand?: () => void;
  onClose?: () => void;
};

export type FloatingTabDialogProps = TabWindowProps & {
  /** Collapses the Dialog and keeps the tab in the floating tab list (S-42). */
  onMinimize?: () => void;
  /** Rises inside the Dialog, covering its body and footer below the tab header (S-45, P-095). */
  drawer?: TabWindowProps;
  /** Optional for existing callers that specify the bottom placement explicitly. */
  drawerSide?: "bottom";
};

/** The 480×720 Dialog of an open floating tab. AppShell places it above the floating tab list. */
export function FloatingTabDialog({
  title,
  header,
  moreAction,
  children,
  footer,
  onMinimize,
  onExpand,
  onClose,
  drawer,
}: FloatingTabDialogProps) {
  return (
    <div data-slot="floating-tab-window" className="relative">
      <section
        role="dialog"
        aria-label={title}
        data-slot="floating-tab-dialog"
        className="relative flex h-180 w-120 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-sm"
      >
        <TabWindowContent
          header={header}
          actions={
            <HeaderActions
              moreAction={moreAction}
              minimizable
              onMinimize={onMinimize}
              onExpand={onExpand}
              onClose={onClose}
            />
          }
          footer={footer}
          cover={drawer && <DrawerTab {...drawer} side="bottom" />}
        >
          {children}
        </TabWindowContent>
      </section>
    </div>
  );
}

/**
 * right: inside a TabFrame, at its right side.
 * bottom: inside a floating tab Dialog, below its tab header.
 */
export type DrawerTabSide = "right" | "bottom";

export type DrawerTabProps = TabWindowProps & {
  side?: DrawerTabSide;
  /** While the main tab scrolls, a right Drawer slides right and only 80px stays visible. */
  retracted?: boolean;
};

/** A Drawer tab for previewing a link without leaving the current tab. */
export function DrawerTab({
  title,
  header,
  moreAction,
  children,
  footer,
  side = "right",
  retracted = false,
  onExpand,
  onClose,
}: DrawerTabProps) {
  return (
    <section
      role="dialog"
      aria-label={title}
      data-slot="drawer-tab"
      data-side={side}
      data-retracted={(side === "right" && retracted) || undefined}
      className={cn(
        "absolute flex flex-col overflow-hidden border-border bg-popover text-popover-foreground shadow-sm animate-in duration-200",
        // Above the layers the screen raises, such as sticky tab bars and table headers (up to z-30).
        side === "bottom"
          ? "inset-0 z-40 rounded-t-xl border-t transition-none slide-in-from-bottom"
          : "inset-y-0 right-0 z-40 w-120 rounded-l-xl border-l transition-transform ease-out slide-in-from-right data-retracted:translate-x-100",
      )}
    >
      <div className="relative flex min-h-0 w-full flex-1 flex-col">
        <TabWindowContent
          header={header}
          actions={
            <HeaderActions
              moreAction={moreAction}
              onExpand={onExpand}
              onClose={onClose}
            />
          }
          footer={footer}
        >
          {children}
        </TabWindowContent>
      </div>
    </section>
  );
}

function TabWindowContent({
  header,
  actions,
  children,
  footer,
  cover,
}: {
  header: ReactNode;
  actions: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Covers everything below the header, such as a bottom Drawer tab. */
  cover?: ReactNode;
}) {
  return (
    <>
      {/* One row: the screen header shrinks and truncates, the window actions keep their size,
          and a single bottom line spans the whole window (S-43, S-53). */}
      <div
        data-slot="header"
        className="flex shrink-0 items-center border-b border-border"
      >
        <div className="min-w-0 flex-1 [&_[data-slot=tab-header]]:pr-1 [&_header]:border-b-0">
          {header}
        </div>
        {actions}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          data-slot="body"
          inert={cover ? true : undefined}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {children}
        </div>
        {footer && (
          <div
            data-slot="footer"
            className="shrink-0"
            inert={cover ? true : undefined}
          >
            {footer}
          </div>
        )}
        {cover}
      </div>
    </>
  );
}

function HeaderActions({
  moreAction,
  minimizable = false,
  onMinimize,
  onExpand,
  onClose,
}: {
  moreAction?: ReactNode;
  /** Only a floating tab Dialog collapses. A Drawer tab has no Minimize (S-43). */
  minimizable?: boolean;
  onMinimize?: () => void;
  onExpand?: () => void;
  onClose?: () => void;
}) {
  const size = minimizable ? "icon-xs" : "icon-lg";
  return (
    <div
      data-slot="header-actions"
      className="mr-2 flex shrink-0 items-center gap-1 [&>:empty]:hidden"
    >
      {moreAction}
      {minimizable && (
        <HeaderActionTooltip
          label="Minimize"
          shortcut={SHELL_SHORTCUTS.minimizeFloatingTab}
        >
          <Button
            variant="ghost"
            size={size}
            aria-label="Minimize"
            onClick={onMinimize}
          >
            <MinusIcon />
          </Button>
        </HeaderActionTooltip>
      )}
      <HeaderActionTooltip label="Open in split view">
        <Button
          variant="ghost"
          size={size}
          aria-label="Open in split view"
          onClick={onExpand}
        >
          <ScalingIcon />
        </Button>
      </HeaderActionTooltip>
      {/* Esc collapses a floating Dialog and closes a Drawer tab (02 S-81). */}
      <HeaderActionTooltip
        label="Close"
        shortcut={
          minimizable ? SHELL_SHORTCUTS.closeFrame : SHELL_SHORTCUTS.closeDrawer
        }
      >
        <Button
          variant="ghost"
          size={size}
          aria-label="Close"
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </HeaderActionTooltip>
    </div>
  );
}

/** Tooltip of a header action, with its shortcut (02 S-82). */
function HeaderActionTooltip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
