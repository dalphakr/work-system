const opening = /^\{%\s+(details|accordion_item)(?=\s|%\})/u;
const attribute =
  /\s+(?:(title|icon)\s*=\s*("(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*')|(open_mobile|open)\s*=\s*(true|false))/y;

export function readEvidenceDisclosureOpening(source: string) {
  const tag = opening.exec(source);
  const kind = tag?.[1];
  if (!tag || (kind !== "details" && kind !== "accordion_item")) return;
  let cursor = tag[0].length;
  let title: string | undefined;
  let titleStart = 0;
  let titleEnd = 0;
  let open: boolean | undefined;
  let openMobile: boolean | undefined;
  let hasIcon = false;
  for (;;) {
    attribute.lastIndex = cursor;
    const attr = attribute.exec(source);
    if (!attr) break;
    cursor = attribute.lastIndex;
    if (attr[1] === "title" && attr[2] && title === undefined) {
      const quote = attr[2];
      title = quote.slice(1, -1).replace(/\\([\\"'])/gu, "$1");
      titleStart = cursor - quote.length;
      titleEnd = cursor;
    } else if (kind === "accordion_item" && attr[1] === "icon" && !hasIcon) {
      hasIcon = true;
    } else if (attr[3] === "open" && open === undefined) {
      open = attr[4] === "true";
    } else if (
      kind === "details" &&
      attr[3] === "open_mobile" &&
      openMobile === undefined
    ) {
      openMobile = attr[4] === "true";
    } else return;
  }
  const end = /^\s*%\}(?=[ \t]*(?:\r?\n|$))/u.exec(source.slice(cursor));
  if (!end || title === undefined) return;
  return {
    kind,
    source: source.slice(0, cursor + end[0].length),
    title,
    titleStart,
    titleEnd,
    open: open ?? false,
    openMobile,
  };
}

export function readEvidenceDetailsOpening(source: string) {
  const details = readEvidenceDisclosureOpening(source);
  return details?.kind === "details" ? details : undefined;
}

export function evidenceDetailsInitialOpen(
  open: boolean,
  openMobile: boolean | undefined,
  view: Window | null | undefined,
) {
  return view?.matchMedia?.("(max-width: 767px)").matches
    ? (openMobile ?? open)
    : open;
}
