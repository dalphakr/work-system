export function dataCommentFooter(
  count: number,
  pullId: string,
  origin: string,
) {
  const url = new URL("/#/thread/" + encodeURIComponent(pullId), origin);
  return `${count} comments on data changes: ${url.href}`;
}

// GitHub receives the link and count. Only a signed native submission with a
// matching stored review can turn that last paragraph back into local prose.
// Keep all other text intact, including edits and quoted or repeated links.
export function localReviewText(
  body: string,
  pullId: string,
  reviewId: string | undefined,
  receipt: { id: string; parent: string } | undefined,
  count: number | null | undefined,
) {
  if (
    !count ||
    !receipt ||
    receipt.id !== reviewId ||
    receipt.parent !== pullId
  )
    return body;
  const separator = body.lastIndexOf("\n\n");
  const footer = body.slice(separator < 0 ? 0 : separator + 2);
  const url = URL.parse(footer.slice(footer.indexOf(": ") + 2));
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    footer !== dataCommentFooter(count, pullId, url.origin)
  )
    return body;
  return body.slice(0, Math.max(0, separator));
}
