import type { EditorView } from "@tiptap/pm/view";

// The grip is a sibling of the editable. Its dragend never reaches
// ProseMirror, so a cancelled move can replace the next external drop.
export function bindBlockDrag(handle: HTMLElement, view: EditorView) {
  const doc = handle.ownerDocument;
  let active: AbortController | undefined;
  function finish() {
    if (!active) return;
    active.abort();
    active = undefined;
    view.dragging = null;
    // Tiptap hides the controls on dragend but remembers the hovered node.
    // Reset its target so moving within the same block reveals them again.
    if (!view.isDestroyed && view.dom.isConnected)
      view.dispatch(view.state.tr.setMeta("hideDragHandle", true));
  }
  function cancel() {
    if (!active) return;
    finish();
    // Tiptap owns the handle lock and the preview appended to document.body.
    // Use its normal cleanup even when the browser lost the end of the drag.
    const target = handle.isConnected ? handle : doc;
    target.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
  }
  function start() {
    active = new AbortController();
    const options = { capture: true, signal: active.signal };
    // Some tabs keep their editor mounted under a hidden ancestor.
    // Observe only this editor's ancestors and only for this drag.
    const visibility = new MutationObserver(() => {
      if (view.dom.closest("[hidden], [inert]")) cancel();
    });
    for (
      let parent = view.dom.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      visibility.observe(parent, { attributeFilter: ["hidden", "inert"] });
    }
    active.signal.addEventListener("abort", () => visibility.disconnect());
    doc.addEventListener("pointerdown", cancel, options);
    doc.addEventListener("mousedown", cancel, options);
    doc.addEventListener("dragstart", cancel, options);
    doc.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") cancel();
      },
      options,
    );
  }
  handle.addEventListener("dragstart", start);
  handle.addEventListener("dragend", finish);
  return () => {
    cancel();
    handle.removeEventListener("dragstart", start);
    handle.removeEventListener("dragend", finish);
  };
}
