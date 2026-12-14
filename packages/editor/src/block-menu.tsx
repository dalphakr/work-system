import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection, type Selection } from "@tiptap/pm/state";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Copy,
  GripVertical,
  Pencil,
  RemoveFormatting,
  Trash2,
} from "lucide-react";
import {
  type FocusEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type BlockAction, blockAction, changeCallout } from "./block-actions";
import { bindBlockDrag } from "./block-drag";
import { CalloutChoices } from "./callout-node";

export function BlockMenu({
  editor,
  grip,
  pointer,
  keyboard,
  dragged,
  onFocus,
  onBlur,
}: {
  editor: Editor;
  grip: RefObject<HTMLButtonElement | null>;
  pointer: RefObject<number>;
  keyboard: RefObject<number | null>;
  dragged: RefObject<boolean>;
  onFocus: (event: FocusEvent<HTMLButtonElement>) => void;
  onBlur: (event: FocusEvent<HTMLButtonElement>) => void;
}) {
  const id = useId();
  const [target, setTarget] = useState<{
    pos: number;
    node: Node;
    previous: Selection;
  }>();
  const resumeEditing = useRef(false);
  useLayoutEffect(() => {
    const handle = grip.current?.parentElement;
    if (handle && !editor.isDestroyed)
      return bindBlockDrag(handle, editor.view);
  }, [editor, grip]);
  function open(pos: number) {
    if (
      editor.isDestroyed ||
      !editor.isEditable ||
      editor.view.composing ||
      pos < 0 ||
      pos >= editor.state.doc.content.size
    )
      return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node?.isBlock) return;
    // Keep the keyboard anchor in place when focus moves into the portal.
    const controls = grip.current?.parentElement;
    if (controls?.hasAttribute("data-keyboard")) {
      controls.style.left =
        controls.style.getPropertyValue("--block-keyboard-x");
      controls.style.top =
        controls.style.getPropertyValue("--block-keyboard-y");
    }
    resumeEditing.current = false;
    // A click opens the menu on the block under the handle. Pointer down
    // alone may start a drag and must not replace the current selection.
    const previous = editor.state.selection;
    const tr = editor.state.tr.setMeta("lockDragHandle", true);
    if (NodeSelection.isSelectable(node))
      tr.setSelection(NodeSelection.create(tr.doc, pos));
    editor.view.dispatch(tr);
    setTarget({ pos, node, previous });
  }
  function close(cancel = false) {
    if (!editor.isDestroyed) {
      const tr = editor.state.tr.setMeta("lockDragHandle", false);
      // Escape cancels the selection as well. A disk reload or another edit
      // may already have replaced the document while the menu was open.
      if (cancel && target?.previous.$from.doc === tr.doc)
        tr.setSelection(target.previous);
      editor.view.dispatch(tr);
    }
    setTarget(undefined);
  }
  function act(action: BlockAction | "icon", name?: string) {
    if (
      !target ||
      editor.isDestroyed ||
      !editor.isEditable ||
      editor.view.composing
    )
      return;
    const { pos, node } = target;
    const { state, view } = editor;
    if (pos >= state.doc.content.size || state.doc.nodeAt(pos) !== node) return;
    const tr =
      action === "icon"
        ? name && changeCallout(state, pos, name)
        : blockAction(state, pos, action);
    if (!tr) return;
    resumeEditing.current = true;
    view.dispatch(tr.scrollIntoView());
    // The portal still handles this click. Restore the selection after it closes.
    editor.commands.focus();
  }
  return (
    <DropdownMenu
      modal={false}
      open={!!target}
      triggerId={id}
      onOpenChange={(next, details) => {
        if (!next) {
          close(details.reason === "escape-key");
          if (
            details.reason === "escape-key" &&
            !editor.isDestroyed &&
            editor.isEditable
          ) {
            resumeEditing.current = true;
            editor.commands.focus(null, { scrollIntoView: false });
          }
        } else if (details.event.type === "keydown")
          open(keyboard.current ?? pointer.current);
      }}
    >
      <DropdownMenuTrigger
        id={id}
        onPointerDown={() => {
          dragged.current = false;
        }}
        onMouseDown={(e) => {
          e.preventBaseUIHandler();
          // WebKit can omit pointerdown on the first click after a drop.
          dragged.current = false;
        }}
        onClick={(e) => {
          e.preventBaseUIHandler();
          if (target) {
            close();
            resumeEditing.current = true;
            editor.commands.focus(null, { scrollIntoView: false });
          } else if (!e.detail || !dragged.current) {
            open(keyboard.current ?? pointer.current);
          }
        }}
        render={
          <Button
            ref={grip}
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Block menu"
            title="Block menu"
            className="work-markdown-grip"
            onFocus={onFocus}
            onBlur={onBlur}
          />
        }
      >
        <GripVertical />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="Block actions"
        className="w-max min-w-40"
        finalFocus={() => (resumeEditing.current ? false : grip.current)}
      >
        {target?.node.type.name === "callout" && (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Pencil />
                Change icon
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <CalloutChoices
                  name={String(target.node.attrs.name)}
                  choose={(name) => act("icon", name)}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={() => act("unwrap")}>
              <RemoveFormatting />
              Remove callout
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem onClick={() => act("duplicate")}>
          <Copy />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => act("delete")}>
          <Trash2 />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
