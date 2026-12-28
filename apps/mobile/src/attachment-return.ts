import { useLayoutEffect, useRef } from "react";
import type { WorkspaceUI } from "./workspace";

const returnKey = "post.attachmentReturn";

class Origin {
  constructor(
    readonly post: string,
    readonly file: string,
    readonly index: number,
    readonly count: number,
  ) {}
}

function occurrences(post: Element, file: string) {
  return Array.from(
    post.querySelectorAll<HTMLButtonElement>("button[data-post-file]"),
  ).filter((card) => card.dataset.postFile === file);
}

// Write synchronously before navigation unmounts the post. The workspace
// discards this map with the originating entry, even across tab switches.
export function rememberAttachment(
  { screens, entryId }: WorkspaceUI,
  card: HTMLButtonElement,
) {
  const post = card.closest<HTMLElement>(".m-post[data-post]");
  const file = card.dataset.postFile;
  if (!post?.dataset.post || !file) return;
  const cards = occurrences(post, file);
  const entry = screens.get(entryId) ?? new Map<string, unknown>();
  entry.set(
    returnKey,
    new Origin(post.dataset.post, file, cards.indexOf(card), cards.length),
  );
  screens.set(entryId, entry);
}

export function useAttachmentReturn(
  { screens, entryId }: WorkspaceUI,
  postId?: string,
) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!postId) return;
    const entry = screens.get(entryId);
    const origin = entry?.get(returnKey);
    if (!entry || !(origin instanceof Origin) || origin.post !== postId) return;

    // Reading position belongs to the timeline. Let its layout effects run
    // first, then focus only the original button without scrolling to it.
    let stream: HTMLElement | null = null;
    let timer: number | undefined;
    let card: HTMLButtonElement | undefined;
    function clear() {
      window.clearTimeout(timer);
      card?.removeAttribute("data-attachment-return");
      card?.removeEventListener("blur", clear);
    }
    const frame = requestAnimationFrame(() => {
      if (entry.get(returnKey) !== origin) return;
      entry.delete(returnKey);
      const post = body.current?.closest<HTMLElement>(".m-post[data-post]");
      if (!post?.isConnected || post.dataset.post !== postId) return;
      const matches = occurrences(post, origin.file);
      card = matches[origin.index];
      if (
        matches.length !== origin.count ||
        !card ||
        card.closest("[hidden], [inert], [data-removing]") ||
        document.querySelector("dialog[open]") ||
        !card.getClientRects().length
      )
        return;
      const fold = card.closest("[data-folded]");
      if (
        fold &&
        card.getBoundingClientRect().top >= fold.getBoundingClientRect().bottom
      )
        return;
      card.focus({ preventScroll: true });
      if (document.activeElement !== card) return;
      // A notification's original reply highlight must not replay on Back.
      stream = card.closest<HTMLElement>(".m-thread-stream");
      stream?.setAttribute("data-attachment-visit", "");
      card.dataset.attachmentReturn = "";
      card.addEventListener("blur", clear);
      timer = window.setTimeout(clear, 1600);
    });
    return () => {
      cancelAnimationFrame(frame);
      stream?.removeAttribute("data-attachment-visit");
      clear();
    };
  }, [screens, entryId, postId]);
  return body;
}
