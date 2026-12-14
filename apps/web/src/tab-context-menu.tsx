import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useRef,
} from "react";

export { FloatingTabMenuItems as FloatingTabMenu } from "@work-system/ui/shell/shell-menus";

const interactiveHeaderTarget =
  'button:not([aria-current="page"]):not(:disabled),a,input,textarea,[role=button],[contenteditable=true]';

/** Web and native webviews do not consistently dispatch contextmenu for Shift+F10. */
export function openKeyboardMenu(event: KeyboardEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.key !== "F10" ||
    !event.shiftKey ||
    !(event.target instanceof HTMLElement)
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  const rect = event.target.getBoundingClientRect();
  event.target.dispatchEvent(
    new window.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left,
      clientY: rect.bottom,
    }),
  );
}

/** Shared context menu trigger for Floating Dialog and Drawer headers (02, shell menus). */
export function useOverlayHeaderMenu(menu?: ReactNode) {
  const trigger = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLElement | null>(null);
  function onContextMenu(event: MouseEvent) {
    const target = event.target;
    if (
      !menu ||
      !trigger.current ||
      event.defaultPrevented ||
      !(target instanceof Element) ||
      target.closest(interactiveHeaderTarget)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    focus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    trigger.current.dispatchEvent(
      new window.MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: event.clientX,
        clientY: event.clientY,
      }),
    );
  }
  const portal = menu ? (
    <ContextMenu>
      <ContextMenuTrigger ref={trigger} render={<div hidden />} />
      <ContextMenuContent finalFocus={focus}>{menu}</ContextMenuContent>
    </ContextMenu>
  ) : null;
  return { onContextMenu, portal };
}

/** Only the non-interactive part of the screen header forwards to the frame menu. */
export function MainFrameMenu({
  frameId,
  menu,
  children,
}: {
  frameId: string;
  menu?: ReactNode;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLElement | null>(null);
  function open(event: MouseEvent) {
    const target = event.target;
    if (
      !menu ||
      !trigger.current ||
      event.defaultPrevented ||
      !(target instanceof Element) ||
      target.closest("[data-frame]")?.getAttribute("data-frame") !== frameId ||
      !target.closest(
        "[data-frame-menu-header],[data-slot=tab-header],[data-slot=dm-tab-header]",
      ) ||
      target.closest(interactiveHeaderTarget)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    focus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    trigger.current.dispatchEvent(
      new window.MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: event.clientX,
        clientY: event.clientY,
      }),
    );
  }
  return (
    <fieldset className="contents" onContextMenu={open}>
      {children}
      {menu && (
        <ContextMenu>
          <ContextMenuTrigger ref={trigger} render={<div hidden />} />
          <ContextMenuContent finalFocus={focus}>{menu}</ContextMenuContent>
        </ContextMenu>
      )}
    </fieldset>
  );
}
