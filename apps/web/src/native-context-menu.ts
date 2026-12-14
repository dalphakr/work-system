// Inputs whose browser menu offers nothing for editing text.
const nonTextInputs = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function editsText(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  const field = target.closest("input, textarea");
  if (field instanceof HTMLTextAreaElement) return true;
  if (field instanceof HTMLInputElement) return !nonTextInputs.has(field.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

function onSelectedText(view: Window, event: MouseEvent) {
  const selection = view.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let index = 0; index < selection.rangeCount; index++) {
    for (const rect of selection.getRangeAt(index).getClientRects()) {
      if (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      )
        return true;
    }
  }
  return false;
}

/**
 * The browser's own menu (Back, Reload, AutoFill) appears only where the app has no menu
 * of its own. It stays on editable text and on selected text for copy, paste and spelling.
 * App menus prevent the default first, so this runs last in the bubble phase.
 */
export function limitNativeContextMenu(view: Window) {
  view.addEventListener("contextmenu", (event) => {
    if (
      event.defaultPrevented ||
      editsText(event.target) ||
      onSelectedText(view, event)
    )
      return;
    event.preventDefault();
  });
}
