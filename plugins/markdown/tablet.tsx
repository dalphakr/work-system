import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-react";
import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import {
  blockAction,
  blockAtCursor,
} from "../../packages/editor/src/block-actions";
import type { BlockMenu } from "../../packages/editor/src/block-menu";

type Editor = ComponentProps<typeof BlockMenu>["editor"];
type Action = "add" | "duplicate" | "up" | "down" | "delete";

function activeBlock(editor: Editor) {
  const { selection, doc } = editor.state;
  const pos = blockAtCursor(selection.$from);
  const node = doc.nodeAt(pos);
  if (!node?.isBlock) return;
  return { node, pos };
}

function move(editor: Editor, pos: number, direction: "up" | "down") {
  const { state, view } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return;
  const from = state.doc.resolve(pos);
  const sibling =
    direction === "up"
      ? from.nodeBefore
      : state.doc.resolve(pos + node.nodeSize).nodeAfter;
  if (!sibling) return;
  const start = direction === "up" ? pos - sibling.nodeSize : pos;
  const end = start + sibling.nodeSize + node.nodeSize;
  // Swap siblings in one transaction. Never take a nested block out of its parent.
  const replacement = direction === "up" ? [node, sibling] : [sibling, node];
  const content = state.doc.slice(start, end).content;
  const index = state.doc.resolve(start).index();
  const swapped = content
    .replaceChild(0, replacement[0])
    .replaceChild(1, replacement[1]);
  if (!from.parent.canReplace(index, index + 2, swapped)) return;
  const next = direction === "up" ? start : start + sibling.nodeSize;
  const tr = state.tr.replaceWith(start, end, swapped);
  const anchor =
    next + Math.max(0, Math.min(state.selection.head - pos, node.nodeSize));
  view.dispatch(tr);
  editor.commands.setTextSelection(anchor);
}

// The shell and keyboard guide resize this iframe. Only move the document's
// scroll offset, never the text selection or the IME composition.
export function TabletControls() {
  const grip = useRef<HTMLDivElement>(null);
  const target = useRef<ReturnType<typeof activeBlock>>(undefined);
  const [opened, setOpened] = useState(false);
  const [canMove, setCanMove] = useState({ up: false, down: false });
  const instance = () =>
    grip.current?.parentElement?.querySelector<
      HTMLElement & { editor?: Editor }
    >(".ProseMirror")?.editor;
  useLayoutEffect(() => {
    const handle = grip.current,
      section = handle?.parentElement,
      pane = section?.closest("main");
    if (!handle || !section || !pane) return;
    let frame = 0,
      reveal = false;
    function refresh() {
      frame = 0;
      if (!handle || !section || !pane) return;
      const editor = instance();
      if (!editor || editor.isDestroyed || editor.view.composing) return;
      const { view, state } = editor;
      const block = activeBlock(editor);
      const dom = block && view.nodeDOM(block.pos);
      handle.hidden = !(dom instanceof Element);
      if (!(dom instanceof Element)) return;
      const rect = dom.getBoundingClientRect();
      handle.style.top = `${Math.round(
        rect.top -
          section.getBoundingClientRect().top +
          Math.min(0, (rect.height - 44) / 2),
      )}px`;
      const area = pane.getBoundingClientRect();
      if (reveal && view.hasFocus()) {
        const caret = view.coordsAtPos(state.selection.head);
        const top =
          rect.height < 54 ? Math.min(rect.top, caret.top) : caret.top;
        const bottom =
          rect.height < 54 ? Math.max(rect.bottom, caret.bottom) : caret.bottom;
        if (bottom > area.bottom - 22)
          pane.scrollTop += Math.ceil(bottom - area.bottom + 22);
        else if (top < area.top + 16)
          pane.scrollTop -= Math.ceil(area.top + 16 - top);
      }
      reveal = false;
      const tools = document.querySelector<HTMLElement>(
        '.work-markdown-picker:has([aria-label="Column alignment"])',
      );
      if (!tools) return;
      const cell = view.domAtPos(state.selection.head).node;
      const row = (
        cell instanceof Element ? cell : cell.parentElement
      )?.closest("tr");
      if (!row) return;
      const line = row.getBoundingClientRect(),
        popup = tools.getBoundingClientRect();
      const baseline =
        popup.top -
        (Number.parseFloat(tools.style.getPropertyValue("--row-offset")) || 0);
      const above = line.top - popup.height - 6;
      const y = above >= area.top ? above : line.bottom + 6;
      tools.style.setProperty("--row-offset", `${Math.round(y - baseline)}px`);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(refresh);
    }
    function resize() {
      reveal = true;
      schedule();
    }
    const size = new ResizeObserver(resize);
    size.observe(pane);
    size.observe(section);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, { childList: true, subtree: true });
    section.addEventListener("input", resize);
    section.addEventListener("compositionend", resize);
    section.addEventListener("focusin", resize);
    document.addEventListener("selectionchange", schedule);
    pane.addEventListener("scroll", schedule);
    return () => {
      size.disconnect();
      overlays.disconnect();
      cancelAnimationFrame(frame);
      section.removeEventListener("input", resize);
      section.removeEventListener("compositionend", resize);
      section.removeEventListener("focusin", resize);
      document.removeEventListener("selectionchange", schedule);
      pane.removeEventListener("scroll", schedule);
    };
  }, []);
  function toggle(open: boolean) {
    if (open) {
      const editor = instance();
      if (!editor || editor.isDestroyed || editor.view.composing) return;
      const current = activeBlock(editor);
      if (!current) return;
      target.current = current;
      const from = editor.state.doc.resolve(current.pos);
      setCanMove({
        up: from.index() > 0,
        down: from.index() + 1 < from.parent.childCount,
      });
    }
    setOpened(open);
  }
  function act(action: Action) {
    const editor = instance(),
      current = target.current;
    if (
      !editor ||
      editor.isDestroyed ||
      editor.view.composing ||
      !editor.isEditable ||
      !current
    )
      return;
    const { pos, node } = current;
    if (
      pos >= editor.state.doc.content.size ||
      editor.state.doc.nodeAt(pos) !== node
    )
      return;
    if (action === "add") {
      const after = pos + node.nodeSize;
      editor
        .chain()
        .focus()
        .insertContentAt(after, {
          type: "paragraph",
          content: [{ type: "text", text: "/" }],
        })
        .setTextSelection(after + 2)
        .run();
      return;
    }
    if (action === "up" || action === "down") move(editor, pos, action);
    else {
      const tr = blockAction(editor.state, pos, action);
      if (tr) editor.view.dispatch(tr.scrollIntoView());
    }
    editor.commands.focus();
  }
  return (
    <div ref={grip} className="tablet-block">
      <DropdownMenu modal={false} open={opened} onOpenChange={toggle}>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-lg" aria-label="Block actions" />
          }
        >
          <GripVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" finalFocus={false} className="w-67">
          <DropdownMenuItem onClick={() => act("add")}>
            <Plus />
            Add block
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => act("duplicate")}>
            <Copy />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canMove.up} onClick={() => act("up")}>
            <ArrowUp />
            Move up
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canMove.down}
            onClick={() => act("down")}
          >
            <ArrowDown />
            Move down
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => act("delete")}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
