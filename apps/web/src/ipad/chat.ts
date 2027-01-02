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
    if (!body) {
      // A composer mode change or keyboard resize can move an already
      // visible New divider under the pinned day after typing released
      // the opening anchor. Do not follow a divider the user scrolled past.
      const list = composer
        .closest("[data-conversation-channel]")
        ?.querySelector<HTMLElement>('[data-slot="thread-list"]');
      if (!list) return stop;
      const resize = new ResizeObserver(() => {
        const marker = list.querySelector<HTMLElement>(
          '[data-slot="unread-boundary"]',
        );
        const day = marker?.parentElement?.querySelector<HTMLElement>(
          ':scope > [data-slot="conversation-day"]',
        );
        if (!marker || !day) return;
        const gap =
          marker.getBoundingClientRect().top - list.getBoundingClientRect().top;
        if (gap >= 0 && gap < day.offsetHeight)
          list.scrollTop += Math.floor(gap - day.offsetHeight);
      });
      resize.observe(list);
      return () => {
        resize.disconnect();
        stop();
      };
    }
    let follow = false;
    let frame = 0;
    const toEnd = () => {
      // With no replies the parent is the reading target. Following the
      // empty placeholder on resize can hide it beneath the channel header.
      if (
        !follow ||
        !body.clientHeight ||
        body.querySelector('[data-slot="reply-list-empty"]')
      )
        return;
      body.scrollTop = body.scrollHeight;
    };
    const align = () => {
      if (!follow) return;
      toEnd();
      // The keyboard guide and visual viewport can settle on different
      // frames. Recheck after WebKit clamps the intermediate scroll offset.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(toEnd);
    };
    const focus = (event: FocusEvent) => {
      // Private and the editor share a composer. Moving from its checkbox
      // into the editor is still the first deliberate request to write.
      if (
        event.target instanceof HTMLElement &&
        event.target.isContentEditable
      ) {
        follow = true;
        align();
      }
    };
    const release = () => {
      follow = false;
      cancelAnimationFrame(frame);
    };
    // The private group expands after the queued row arrives. Its height
    // can change without changing the size of the surrounding scrollport.
    const observer = new ResizeObserver(align);
    observer.observe(body);
    const replies = body.querySelector('[data-slot="reply-list"]');
    if (replies) observer.observe(replies);
    composer.addEventListener("focusin", focus);
    window.visualViewport?.addEventListener("resize", align);
    // A scroll event alone does not distinguish a keyboard resize from a
    // reader moving the list. Yield to the gesture before it scrolls.
    body.addEventListener("touchmove", release, { passive: true });
    body.addEventListener("wheel", release, { passive: true });
    body.addEventListener("pointerdown", release);
    body.addEventListener("keydown", release);
    return () => {
      stop();
      release();
      observer.disconnect();
      composer.removeEventListener("focusin", focus);
      window.visualViewport?.removeEventListener("resize", align);
      body.removeEventListener("touchmove", release);
      body.removeEventListener("wheel", release);
      body.removeEventListener("pointerdown", release);
      body.removeEventListener("keydown", release);
    };
  }, [container]);
}

// The bottom-aligned channel and the first unread answer can both scroll
// out of sight when the split stacks. Yield to manual scrolling and typing.
export function useTabletReadingAnchor(
  container: RefObject<HTMLElement | null>,
  rowId: string | undefined,
  openingUnread?: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const pane = container.current;
    if (!isIPad() || !pane) return;
    const marker = !rowId ? openingUnread?.current : null;
    if (!rowId && !marker) return;
    const list = marker
      ? marker.closest<HTMLElement>('[data-slot="thread-list"]')
      : pane.querySelector<HTMLElement>(
          '[data-slot="thread-list"], [data-slot="thread-screen-body"]',
        );
    const row = rowId
      ? list?.querySelector<HTMLElement>(
          `[data-thread-row-focus="${CSS.escape(rowId)}"]`,
        )
      : marker;
    if (
      !list ||
      !row ||
      pane.querySelector("[data-ipad-composer]:focus-within")
    )
      return;
    // A late issue card grows the bottom-aligned stack without resizing the
    // list or the New divider. Only follow the rows present at opening.
    const stack = marker?.parentElement;
    const count = stack?.childElementCount;
    const observer = new ResizeObserver(() => {
      if (!list.clientHeight || !row.offsetHeight) return;
      if (marker) {
        if (stack?.childElementCount !== count) return observer.disconnect();
        const day = stack?.querySelector<HTMLElement>(
          ':scope > [data-slot="conversation-day"]',
        );
        const gap =
          marker.getBoundingClientRect().top - list.getBoundingClientRect().top;
        if (day) {
          // A negative scroll offset is valid in a bottom-aligned channel.
          // Keep the New divider below its sticky date after resizing too.
          const inset = day.offsetHeight;
          if (gap < inset) list.scrollTop += Math.floor(gap - inset);
        } else if (gap < 0) marker.scrollIntoView({ block: "start" });
        return;
      }
      // In a short source pane the post can be taller than its viewport.
      // Keep the nearest part of that post, without displacing a long
      // reply's unread marker in the thread pane.
      if (
        list.dataset.slot === "thread-list" ||
        row.offsetHeight <= list.clientHeight
      )
        row.scrollIntoView({ block: "nearest" });
      if (list.dataset.slot !== "thread-list") return;
      // A tall selected post can straddle both edges after a rotation.
      // In that case "nearest" is a no-op. Keep the linked issue visible
      // below the floating date, scrolling only the source pane.
      const issue = row.querySelector<HTMLElement>('[data-slot="issue-link"]');
      if (!issue) return;
      const port = list.getBoundingClientRect();
      const link = issue.getBoundingClientRect();
      const day = list.querySelector('[data-slot="conversation-day"]');
      const inset = day?.getBoundingClientRect().height ?? 0;
      const available = port.height - link.height;
      if (!link.height || available < 0) return;
      const top = port.top + Math.min(inset + 4, available / 2);
      const bottom = port.bottom - Math.min(8, available / 2);
      if (link.bottom > bottom)
        list.scrollTop += Math.ceil(link.bottom - bottom);
      else if (link.top < top) list.scrollTop += Math.floor(link.top - top);
    });
    observer.observe(list);
    observer.observe(row);
    if (stack) observer.observe(stack);
    const stop = () => observer.disconnect();
    const focus = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        (marker || event.target.closest("[data-ipad-composer]"))
      )
        stop();
    };
    pane.addEventListener("focusin", focus);
    if (marker) list.addEventListener("pointerdown", stop);
    list.addEventListener("touchmove", stop, { passive: true });
    list.addEventListener("wheel", stop, { passive: true });
    list.addEventListener("keydown", stop);
    return () => {
      stop();
      pane.removeEventListener("focusin", focus);
      if (marker) list.removeEventListener("pointerdown", stop);
      list.removeEventListener("touchmove", stop);
      list.removeEventListener("wheel", stop);
      list.removeEventListener("keydown", stop);
    };
  }, [container, rowId, openingUnread]);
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
