const layouts = new WeakMap<HTMLElement, string>();
const glyphs =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

// Keep the extension with enough of the name to distinguish two reports.
// Do not put a soft hyphen, no-break space or other text in the file name.
export function splitFileLabel(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot < 1 || dot === name.length - 1) return [name, ""] as const;
  let at = dot;
  if (glyphs) {
    const clusters = glyphs.segment(name);
    for (let i = 0; i < 4 && at > 0; i++)
      at = clusters.containing(at - 1)?.index ?? 0;
  } else {
    at -= Array.from(name.slice(0, dot)).slice(-4).join("").length;
  }
  return [name.slice(0, at), name.slice(at)] as const;
}

export function FileLabel({ name }: { name: string }) {
  const [start, end] = splitFileLabel(name);
  return (
    <>
      {start}
      {end && <span className="m-file-tail">{end}</span>}
    </>
  );
}

export function writeFileLabel(file: HTMLElement, name: string) {
  const [start, end] = splitFileLabel(name);
  file.textContent = start;
  if (end) {
    const tail = file.ownerDocument.createElement("span");
    tail.className = "m-file-tail";
    tail.textContent = end;
    file.append(tail);
  }
}

// At the end of a wrapped atomic link, Android can place a tap *before*
// the space inserted with the link. Return would then wrap the space onto
// another line. Keep range selections and all other positions intact.
export function finishFileTap(editor: HTMLElement) {
  const spacer = editor.lastChild;
  if (!(spacer instanceof Text) || !/^[ \u00a0]$/.test(spacer.data)) return;
  const file = spacer.previousSibling;
  if (
    !(file instanceof HTMLElement) ||
    !file.matches(
      '.m-compose-token:is([data-kind="file"], [data-kind="attachment"])',
    ) ||
    file.offsetHeight <=
      Number.parseFloat(getComputedStyle(editor).lineHeight) * 1.5
  )
    return;
  const selection = editor.ownerDocument.getSelection();
  if (
    selection?.isCollapsed &&
    ((selection.anchorNode === spacer && selection.anchorOffset === 0) ||
      (selection.anchorNode === editor &&
        selection.anchorOffset === editor.childNodes.length - 1))
  )
    selection.collapse(spacer, 1);
}

// A tall contenteditable=false box makes WebKit paint the insertion cursor
// at the height of the entire file name. Keep a single atomic editor token
// but let the caret sit beside just its last line. Never insert a newline
// or change data-source, which owns the Markdown and the selection offsets.
export function fitFileLines(editor: HTMLElement, fontsChanged = false) {
  if (
    editor.ownerDocument.documentElement.dataset.platform !== "ios" ||
    !glyphs ||
    !editor.classList.contains("m-writing") ||
    !editor.clientWidth
  )
    return;
  const files = editor.querySelectorAll<HTMLElement>(
    '.m-compose-token:is([data-kind="file"], [data-kind="attachment"])',
  );
  if (!files.length) return;
  const style = getComputedStyle(editor);
  const line = Number.parseFloat(style.lineHeight);
  const layout = [editor.clientWidth, line, style.fontSize].join("/");
  for (const file of files) {
    if (!fontsChanged && layouts.get(file) === layout) continue;
    layouts.set(file, layout);
    if (file.hasAttribute("data-file-lines")) {
      file.removeAttribute("data-file-lines");
      writeFileLabel(file, file.textContent ?? "");
    }
    if (file.offsetHeight < line * 1.5) continue;
    const walker = file.ownerDocument.createTreeWalker(
      file,
      NodeFilter.SHOW_TEXT,
    );
    const range = editor.ownerDocument.createRange();
    const lines: string[] = [];
    let top = -Infinity;
    while (walker.nextNode()) {
      const text = walker.currentNode;
      for (const { segment, index } of glyphs.segment(text.textContent ?? "")) {
        range.setStart(text, index);
        range.setEnd(text, index + segment.length);
        const y = range.getBoundingClientRect().top;
        if (y - top > line / 2) {
          lines.push("");
          top = y;
        }
        lines[lines.length - 1] += segment;
      }
    }
    if (lines.length < 2) continue;
    file.dataset.fileLines = String(lines.length);
    file.replaceChildren(
      ...lines.map((label) => {
        const part = editor.ownerDocument.createElement("span");
        part.textContent = label;
        return part;
      }),
    );
  }
}
