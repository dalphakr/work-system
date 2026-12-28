import { type ReactNode, type RefObject, useLayoutEffect } from "react";
import { useApp } from "../workspace";
import { postedRange } from "./report-layout";

function* blockEnds(markdown: Element, offset: number) {
  const folded = markdown.closest(".m-body[data-folded] > div:first-child");
  const edge = folded?.getBoundingClientRect().bottom ?? Infinity;
  for (const block of markdown.children) {
    const { bottom, height } = block.getBoundingClientRect();
    if (!height) continue;
    if (bottom > edge) break;
    yield bottom - offset;
  }
}

function* earlierAuthors(post: Element, offset: number) {
  // A divider, event or thread boundary ends the contiguous group.
  let row = post.parentElement?.closest("[data-day], .m-thread-panel > div");
  while (row?.previousElementSibling) {
    row = row.previousElementSibling;
    const author = row.querySelector(":scope > .m-post > .m-byline");
    if (!author) break;
    yield author.getBoundingClientRect().top - offset;
  }
}

// Move only the paint of the real transcript. Its layout, scrollTop and
// reading anchor stay under the control of the conversation throughout.
function revealPost(post: HTMLElement, sheet: HTMLDialogElement) {
  const stream = post.closest<HTMLElement>(".m-stream");
  const port = stream?.closest<HTMLElement>(".m-scroll");
  const author = post.querySelector(":scope > .m-byline");
  const markdown = post.querySelector(".fr-report .work-markdown-body");
  if (!stream || !port || !author || !markdown) return;
  let shift = 0;
  stream.toggleAttribute("data-query-origin", true);
  const place = () => {
    const top = port.getBoundingClientRect().top;
    sheet.style.setProperty("--fr-bar-end", `${top}px`);
    const offset = top + shift;
    const range = postedRange(
      sheet.getBoundingClientRect().top - top,
      author.getBoundingClientRect().top - offset,
      blockEnds(markdown, offset),
      earlierAuthors(post, offset),
    );
    const bounds = stream.getBoundingClientRect();
    shift = range?.shift ?? 0;
    const y = top + shift;
    stream.style.setProperty("--fr-shift", `${shift}px`);
    stream.style.setProperty(
      "--fr-whole",
      range
        ? `inset(${y + range.first - bounds.top - 2}px 0 ${bounds.bottom - y - range.last - 2}px)`
        : "inset(100%)",
    );
  };
  const observer = new ResizeObserver(place);
  for (const node of [sheet, port, stream, post, markdown])
    observer.observe(node);
  document.fonts.addEventListener("loadingdone", place);
  port.addEventListener("scroll", place);
  window.addEventListener("resize", place);
  place();
  return () => {
    observer.disconnect();
    document.fonts.removeEventListener("loadingdone", place);
    port.removeEventListener("scroll", place);
    window.removeEventListener("resize", place);
    stream.removeAttribute("data-query-origin");
    stream.style.removeProperty("--fr-whole");
    stream.style.removeProperty("--fr-shift");
    sheet.style.removeProperty("--fr-bar-end");
  };
}

function dragTitle(header: HTMLElement, dismiss: () => void) {
  let drag: { id: number; y: number } | undefined;
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button"))
      return;
    drag = { id: event.pointerId, y: event.clientY };
    header.setPointerCapture(event.pointerId);
  };
  const up = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    if (event.clientY - drag.y > 56) dismiss();
    drag = undefined;
  };
  const cancel = () => {
    drag = undefined;
  };
  header.addEventListener("pointerdown", down);
  header.addEventListener("pointerup", up);
  header.addEventListener("pointercancel", cancel);
  return () => {
    header.removeEventListener("pointerdown", down);
    header.removeEventListener("pointerup", up);
    header.removeEventListener("pointercancel", cancel);
  };
}

export function PostedSheet({
  ref,
  threadId,
  name,
  opener,
  children,
}: {
  ref: RefObject<HTMLElement | null>;
  threadId: string;
  name: string;
  opener: HTMLElement | null;
  children: ReactNode;
}) {
  const { back } = useApp();
  useLayoutEffect(() => {
    const body = ref.current;
    const sheet = body?.closest<HTMLDialogElement>("dialog.m-sheet");
    if (!body || !sheet) return;
    const header = sheet.querySelector<HTMLElement>(".m-sheet-panel > header");
    const stopDrag = header && dragTitle(header, back);
    const post =
      (opener?.isConnected && opener.closest<HTMLElement>(".m-post")) ||
      document.querySelector<HTMLElement>(
        `.m-post[data-post="${CSS.escape(threadId)}"]`,
      );
    const restore = post && revealPost(post, sheet);
    const trigger = opener?.isConnected
      ? opener
      : post?.querySelector<HTMLElement>(
          `.fr-query[aria-label="${CSS.escape(`Query ${name}`)}"] .fr-query-head > button:last-child`,
        );
    const update = () => {
      const remaining = body.scrollHeight - body.scrollTop - body.clientHeight;
      body.toggleAttribute("data-more", remaining > 1);
      body.toggleAttribute("data-scrolled", body.scrollTop > 0);
      // The horizontal scroll container would trap a sticky thead. Move its
      // real controls together, preserving the first field and snap targets.
      const table = body.querySelector<HTMLElement>(".fr-table-scroll");
      if (!table) return;
      const pin =
        body.getBoundingClientRect().top - table.getBoundingClientRect().top;
      table.style.setProperty("--fr-pin", `${Math.max(0, pin)}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(body);
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    body.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", update);
      stopDrag?.();
      restore?.();
      if (trigger)
        requestAnimationFrame(() => {
          if (trigger.isConnected && !document.querySelector("dialog[open]"))
            trigger.focus({ preventScroll: true });
        });
    };
  }, [ref, threadId, name, opener, back]);
  return (
    <section
      ref={ref}
      className="fr-posted-query"
      aria-label="SQL and result"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Allow keyboard scrolling even when a result has no interactive columns.
      tabIndex={0}
    >
      {children}
    </section>
  );
}
