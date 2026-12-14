import { type RefObject, useEffect } from "react";

export const threadRowFocusSelector = "[data-thread-row-focus]";

const blockedContainerSelector = [
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
  "[contenteditable='']",
  ".ProseMirror",
  "[role='textbox']",
  "[role='combobox']",
  "[role='menu']",
  "[role='menuitem']",
  "[role='listbox']",
  "[role='alertdialog']",
].join(", ");

/**
 * 01 단축키, 05 메뉴와 단축키: single-key shortcuts must not fire while focus
 * is inside an input, editor, or open popup menu.
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element =
    "closest" in target && typeof target.closest === "function"
      ? (target as Element)
      : "parentElement" in target
        ? ((target as Node).parentElement ?? null)
        : null;
  if (!element) return false;
  if (
    "isContentEditable" in element &&
    (element as HTMLElement).isContentEditable
  )
    return true;
  return Boolean(element.closest(blockedContainerSelector));
}

export type ShortcutEvent = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  repeat?: boolean;
  target: EventTarget | null;
};

export function acceptsRowShortcut(event: ShortcutEvent) {
  return (
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.isComposing &&
    !event.repeat &&
    !isEditableShortcutTarget(event.target)
  );
}

export type SingleKeyRowAction = "follow" | "later" | "complete";

export function singleKeyRowAction(
  event: ShortcutEvent,
  options: { hasLaterCompletion?: boolean } = {},
): SingleKeyRowAction | null {
  if (!acceptsRowShortcut(event) || event.shiftKey) return null;
  switch (event.key.toLowerCase()) {
    case "f":
      return "follow";
    case "a":
      return "later";
    case "c":
      return options.hasLaterCompletion ? "complete" : null;
    default:
      return null;
  }
}

export function openRowContextMenu(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(24, Math.max(4, rect.width / 4)),
      clientY: rect.top + Math.min(24, Math.max(4, rect.height / 2)),
    }),
  );
}

/**
 * 01 단축키: ArrowUp / ArrowDown move focus across thread rows; ArrowUp in an
 * empty composer focuses the last row; Escape in a composer blurs back to rows.
 */
export function handleThreadListNavigation(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "metaKey"
    | "ctrlKey"
    | "altKey"
    | "shiftKey"
    | "target"
    | "defaultPrevented"
    | "preventDefault"
  >,
  container: HTMLElement | null,
) {
  if (
    !container ||
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  )
    return;
  const rows = Array.from(
    container.querySelectorAll<HTMLElement>(threadRowFocusSelector),
  );
  if (!rows.length) return;

  const targetElement =
    event.target &&
    typeof event.target === "object" &&
    "closest" in event.target &&
    typeof event.target.closest === "function"
      ? (event.target as Element)
      : null;

  // Empty composer ArrowUp -> focus the bottom row (01 단축키).
  if (
    event.key === "ArrowUp" &&
    targetElement?.closest(".ProseMirror, [contenteditable='true']")
  ) {
    if (document.querySelector("[role='listbox'], [role='menu']")) return;
    const editor = targetElement.closest(
      ".ProseMirror, [contenteditable='true']",
    );
    if (editor && (editor.textContent ?? "").trim() === "") {
      const last = rows.at(-1);
      if (last) {
        event.preventDefault();
        last.focus();
        last.scrollIntoView?.({ block: "nearest" });
      }
    }
    return;
  }

  // Escape in composer -> blur and return focus to the bottom row (01 단축키).
  if (
    event.key === "Escape" &&
    targetElement?.closest(".ProseMirror, [contenteditable='true']")
  ) {
    if (document.querySelector("[role='listbox'], [role='menu']")) return;
    const last = rows.at(-1);
    if (last) {
      event.preventDefault();
      last.focus();
      last.scrollIntoView?.({ block: "nearest" });
    }
    return;
  }

  if (isEditableShortcutTarget(event.target)) return;
  const current = targetElement?.closest<HTMLElement>(threadRowFocusSelector);

  // "/" on a selected row focuses this list's composer (01 단축키).
  if (event.key === "/" && current) {
    const editor = container.querySelector<HTMLElement>(
      '[data-slot="composer"] [contenteditable="true"]',
    );
    if (editor) {
      event.preventDefault();
      editor.focus();
    }
    return;
  }

  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const index = current ? rows.indexOf(current) : -1;
  const nextIndex =
    index === -1
      ? event.key === "ArrowUp"
        ? rows.length - 1
        : 0
      : event.key === "ArrowDown"
        ? Math.min(rows.length - 1, index + 1)
        : Math.max(0, index - 1);
  const next = rows[nextIndex];
  if (next && next !== current) {
    event.preventDefault();
    next.focus();
    next.scrollIntoView?.({ block: "nearest" });
  }
}

export function useThreadListNavigation(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const element = ref.current;
      if (!element) return;
      if (!(event.target instanceof Node) || !element.contains(event.target))
        return;
      handleThreadListNavigation(event, element);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}
