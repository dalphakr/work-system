import { fromHtml } from "hast-util-from-html";
import type { PhrasingContent } from "mdast";

// Only the empty anchor with one name attribute is a navigation target.
const opening =
  /^<a[\t\r\n ]+name[\t\r\n ]*=[\t\r\n ]*(?:"[^"]+"|'[^']+'|[^\s"'=<>`]+)[\t\r\n ]*>$/iu;
export function namedAnchorPair(
  first?: PhrasingContent,
  next?: PhrasingContent,
) {
  if (
    first?.type !== "html" ||
    next?.type !== "html" ||
    !/^<\/a\s*>$/iu.test(next.value) ||
    !opening.test(first.value) ||
    first.position?.end.offset === undefined ||
    first.position.end.offset !== next.position?.start.offset
  )
    return;
  const element = fromHtml(first.value + next.value, { fragment: true })
    .children[0];
  const name = element?.type === "element" && element.properties.name;
  if (typeof name === "string" && name && !/[\p{Cc}]/u.test(name)) return name;
}

export function revealNamedAnchor(root: Element | null, name: string) {
  if (!root) return false;
  for (const target of root.querySelectorAll("[data-markdown-anchor]")) {
    if (target.getAttribute("data-markdown-anchor") !== name) continue;
    for (
      let parent = target.parentElement;
      parent && root.contains(parent);
      parent = parent.parentElement
    ) {
      if (
        target.closest("summary")?.closest("details,[data-type=details]") ===
        parent
      )
        continue;
      if (parent instanceof HTMLDetailsElement) parent.open = true;
      else if (
        parent.dataset.type === "details" &&
        !parent.classList.contains("is-open")
      )
        parent.dispatchEvent(new Event("work-system:reveal-markdown-anchor"));
    }
    target.scrollIntoView({ block: "nearest" });
    return true;
  }
  return false;
}
