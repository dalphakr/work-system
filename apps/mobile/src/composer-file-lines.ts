const layouts = new WeakMap<HTMLElement, string>();

// A tall contenteditable=false box makes WebKit paint the insertion cursor
// at the height of the entire file name. Keep a single atomic editor token
// but let the caret sit beside just its last line. Never insert a newline
// or change data-source, which owns the Markdown and the selection offsets.
export function fitFileLines(editor: HTMLElement, fontsChanged = false) {
  if (
    editor.ownerDocument.documentElement.dataset.platform !== "ios" ||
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
      file.replaceChildren(file.textContent ?? "");
    }
    const text = file.firstChild;
    if (!(text instanceof Text) || file.offsetHeight < line * 1.5) continue;
    const range = editor.ownerDocument.createRange();
    const lines: string[] = [];
    let top = -Infinity;
    const parts = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    for (const { segment, index } of parts.segment(text.data)) {
      range.setStart(text, index);
      range.setEnd(text, index + segment.length);
      const y = range.getBoundingClientRect().top;
      if (y - top > line / 2) {
        lines.push("");
        top = y;
      }
      lines[lines.length - 1] += segment;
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
