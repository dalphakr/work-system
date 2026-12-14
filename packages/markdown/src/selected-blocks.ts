// Only a selection covering complete rendered blocks carries block provenance.
// Ordinary partial text selections retain the browser's clipboard behavior.
export function selectedRenderedBlocks(body: HTMLElement, source: string) {
  const selection = body.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!body.contains(range.commonAncestorContainer)) return;
  const blocks = Array.from(
    body.querySelectorAll<HTMLElement>("[data-transfer-start]"),
  ).filter(
    (block) =>
      block.closest(".work-markdown-body") === body &&
      range.intersectsNode(block),
  );
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!first || !last) return;
  const outside = (block: HTMLElement, before: boolean) => {
    const part = body.ownerDocument.createRange();
    part.selectNodeContents(block);
    if (before) part.setEnd(range.startContainer, range.startOffset);
    else part.setStart(range.endContainer, range.endOffset);
    const fragment = part.cloneContents();
    return Boolean(
      fragment.textContent || fragment.querySelector("img,iframe,input,hr"),
    );
  };
  if (outside(first, true) || outside(last, false)) return;
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  return source.slice(
    bom + Number(first.dataset.transferStart),
    bom + Number(last.dataset.transferEnd),
  );
}
