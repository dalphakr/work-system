// Read positions follow the order of the rendered replies, including ties in publication time.
export function observeVisibleReplies(
  pane: HTMLElement,
  onVisible: (lastVisibleReplyId: string | null) => void,
) {
  const port = pane.querySelector<HTMLElement>(
    '[data-slot="thread-screen-body"]',
  );
  const root = port?.querySelector<HTMLElement>('[data-slot="root-post"]');
  const list = port?.querySelector<HTMLElement>('[data-slot="reply-list"]');
  if (!port || !root || !list) return;

  const tabs = root.querySelector<HTMLElement>(
    '[data-slot="root-post-section-tabs"]',
  );
  let frame = 0;
  const measure = () => {
    frame = 0;
    if (
      document.visibilityState !== "visible" ||
      !document.hasFocus() ||
      pane.closest('[inert], [aria-hidden="true"]')
    )
      return;
    const box = port.getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(window.innerHeight, box.bottom);
    if (
      top >= bottom ||
      box.right <= 0 ||
      box.left >= window.innerWidth ||
      !box.width
    )
      return;
    const tabsBox = tabs?.getBoundingClientRect();
    // A pinned tab strip can cover the first reply in the scrollport.
    const replyTop = Math.max(top, tabsBox?.bottom ?? top);
    const elements = list.querySelectorAll<HTMLElement>(
      ":scope > [data-visible-reply]",
    );
    for (let i = elements.length - 1; i >= 0; i--) {
      const element = elements.item(i);
      const rect = element.getBoundingClientRect();
      if (rect.bottom <= replyTop) break;
      if (rect.height > 0 && rect.top < bottom && replyTop < bottom) {
        onVisible(element.dataset.visibleReply ?? null);
        return;
      }
    }
    const post = root.getBoundingClientRect();
    if (
      post.top < bottom &&
      Math.min(post.bottom, tabsBox?.top ?? bottom) > top
    )
      onVisible(null);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const resize = new ResizeObserver(schedule);
  for (const element of [root, list, port]) resize.observe(element);
  port.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("focus", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    resize.disconnect();
    port.removeEventListener("scroll", schedule);
    window.removeEventListener("focus", schedule);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("visibilitychange", schedule);
    cancelAnimationFrame(frame);
  };
}
