import { type RefObject, useLayoutEffect } from "react";
import { isIPad } from "./platform.ts";
import { tabletViewport } from "./shell.ts";

// Hold the end through focus, keyboard and composer growth. Once the reader
// moves away from the latest reply, leave their reading position alone.
export function useTabletReplyScroll(container: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (!isIPad()) return;
    const composer = container.current;
    const view = composer?.closest("[data-conversation-thread]");
    const body = view?.querySelector<HTMLElement>(
      '[data-slot="thread-screen-body"]',
    );
    if (!composer) return;
    const update = () =>
      composer.toggleAttribute("data-short", tabletViewport().height < 610);
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    const stop = () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
    if (!body) return stop;
    let follow = false;
    const remember = () => {
      if (body.clientHeight)
        follow = body.scrollHeight - body.clientHeight - body.scrollTop < 6;
    };
    const toEnd = () => {
      if (follow && body.clientHeight) body.scrollTop = body.scrollHeight;
    };
    const focus = (event: FocusEvent) => {
      if (
        !(event.target instanceof HTMLElement && event.target.isContentEditable)
      )
        return;
      if (
        !composer.contains(
          event.relatedTarget instanceof Node ? event.relatedTarget : null,
        )
      ) {
        follow = true;
        toEnd();
      }
    };
    const observer = new ResizeObserver(toEnd);
    observer.observe(body);
    composer.addEventListener("focusin", focus);
    body.addEventListener("scroll", remember);
    return () => {
      stop();
      observer.disconnect();
      composer.removeEventListener("focusin", focus);
      body.removeEventListener("scroll", remember);
    };
  }, [container]);
}

export function useTabletMention(
  container: RefObject<HTMLElement | null>,
  open: boolean,
  selected: string | undefined,
  close: (visible: boolean) => void,
) {
  useLayoutEffect(() => {
    if (!isIPad() || !open) return;
    const composer = container.current;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !composer?.contains(event.target))
        close(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [container, open, close]);
  useLayoutEffect(() => {
    if (!isIPad() || !open || !selected) return;
    const list = container.current?.querySelector<HTMLElement>(
      "[data-ipad-mentions]",
    );
    const option = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !option) return;
    const bounds = list.getBoundingClientRect();
    const target = option.getBoundingClientRect();
    // Do not scroll any ancestors, particularly a sheet or the page itself.
    if (target.left < bounds.left) list.scrollLeft += target.left - bounds.left;
    else if (target.right > bounds.right)
      list.scrollLeft += target.right - bounds.right;
    if (target.top < bounds.top) list.scrollTop += target.top - bounds.top;
    else if (target.bottom > bounds.bottom)
      list.scrollTop += target.bottom - bounds.bottom;
  }, [container, open, selected]);
}
