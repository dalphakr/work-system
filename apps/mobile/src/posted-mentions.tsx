import { type RefObject, useLayoutEffect } from "react";
import { MessagePerson } from "./channels";
import { useApp, type usePeople } from "./workspace";

// Keep a name intact when it fits on a fresh line. An oversized name should
// still flow with the sentence, without a full-width box or a changed label.
export function usePostedMentions(
  root: RefObject<HTMLElement | null>,
  people: ReturnType<typeof usePeople>["people"],
  active: boolean,
) {
  const { show } = useApp();
  useLayoutEffect(() => {
    const host = root.current;
    if (!host || !active) return;
    // Read the whole group before writing any wrapping exceptions.
    const fit = () => {
      const labels = host.querySelectorAll<HTMLElement>(
        "a[data-member-mention]",
      );
      for (const label of labels) label.removeAttribute("data-wrap-name");
      const long = Array.from(labels).filter((label) => {
        const line = label.closest<HTMLElement>(
          "p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,.work-markdown-body",
        );
        if (!line) return true;
        const style = getComputedStyle(line);
        const available =
          line.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight);
        return label.getBoundingClientRect().width > available;
      });
      for (const label of long) label.setAttribute("data-wrap-name", "");
    };
    const resize = new ResizeObserver(fit);
    resize.observe(host);
    const names = new MutationObserver(fit);
    names.observe(host, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    document.fonts.addEventListener("loadingdone", fit);
    fit();
    return () => {
      resize.disconnect();
      names.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [active, root]);

  if (!active) return;
  return (event: React.MouseEvent<HTMLElement>) => {
    const id =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("a[data-member-mention]")?.dataset
            .memberMention
        : undefined;
    const member = id && people.get(id);
    if (!member) return;
    event.preventDefault();
    show(member.name, <MessagePerson id={member.id} />);
  };
}
