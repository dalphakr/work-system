import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { readDocument } from "./document.ts";

const pickerKeys = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
] as const;
type PickerKey = (typeof pickerKeys)[number];
type PickerKind = "member" | "file" | "app";
export type HostPickerScope = "app" | "all";

export type MarkdownHostPicker = (
  input: {
    kind: PickerKind;
    query: string;
    rect: { x: number; y: number; width: number; height: number };
  },
  signal: AbortSignal,
) => {
  result: Promise<string | null>;
  update(query: string): void;
  key(key: PickerKey): boolean | void;
};

function pickerTrigger(editor: Editor) {
  const { empty, $from } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock || editor.isActive("code")) return;
  if ($from.parent.type.spec.code) return;
  const before = $from.parent.textBetween(
    0,
    $from.parentOffset,
    "\n",
    "\ufffc",
  );
  const file = /(?<!\\)\[\[([^[\]\n\ufffc]*)$/.exec(before);
  const symbol = /(?:^|[\s(\ufffc])([@$])([^\s@$[\]\ufffc]*)$/.exec(before);
  const query = file?.[1] ?? symbol?.[2];
  if (query === undefined) return;
  const kind = file ? "file" : symbol?.[1] === "@" ? "member" : "app";
  return {
    kind,
    query,
    from: $from.pos - query.length - (kind === "file" ? 2 : 1),
    to: $from.pos,
  } satisfies { kind: PickerKind; query: string; from: number; to: number };
}

export function bindHostPicker(
  editor: Editor,
  open: MarkdownHostPicker,
  scope: HostPickerScope = "all",
) {
  type Trigger = NonNullable<ReturnType<typeof pickerTrigger>>;
  let active:
    | {
        trigger: Trigger;
        controller: AbortController;
        menu: ReturnType<MarkdownHostPicker>;
      }
    | undefined;
  let compositionFrame = 0;
  let composing = false;
  let applyingSelection = false;
  const dom = editor.view.dom;

  function close() {
    const previous = active;
    active = undefined;
    previous?.controller.abort();
  }

  function update(start: boolean) {
    if (editor.isDestroyed || composing || editor.view.composing) return;
    const trigger = editor.view.hasFocus() ? pickerTrigger(editor) : undefined;
    if (!trigger || (scope === "app" && trigger.kind !== "app")) {
      close();
      return;
    }
    if (
      active?.trigger.kind === trigger.kind &&
      active.trigger.from === trigger.from
    ) {
      if (!start && active.trigger.to !== trigger.to) {
        close();
        return;
      }
      if (active.trigger.query !== trigger.query)
        active.menu.update(trigger.query);
      active.trigger = trigger;
      return;
    }
    close();
    if (!start) return;
    const coords = editor.view.coordsAtPos(trigger.to);
    const controller = new AbortController();
    const menu = open(
      {
        kind: trigger.kind,
        query: trigger.query,
        rect: {
          x: coords.left,
          y: coords.top,
          width: Math.max(1, coords.right - coords.left),
          height: Math.max(1, coords.bottom - coords.top),
        },
      },
      controller.signal,
    );
    const session = { trigger, controller, menu };
    active = session;
    void menu.result
      .then((markdown) => {
        if (active !== session) return;
        active = undefined;
        if (
          !markdown ||
          editor.isDestroyed ||
          !editor.view.hasFocus() ||
          composing ||
          editor.view.composing
        )
          return;
        const target = pickerTrigger(editor);
        const selected = session.trigger;
        if (
          !target ||
          target.kind !== selected.kind ||
          target.from !== selected.from ||
          target.to !== selected.to ||
          target.query !== selected.query
        )
          return;
        const nodes = readDocument(markdown).content.content;
        if (
          nodes?.length === 1 &&
          nodes[0]?.type === "paragraph" &&
          nodes[0].content?.length
        ) {
          applyingSelection = true;
          try {
            editor.commands.insertContentAt(
              { from: target.from, to: target.to },
              nodes[0].content,
            );
          } finally {
            applyingSelection = false;
          }
        }
      })
      .catch(() => {
        if (active === session) close();
      });
  }

  function transaction({ transaction }: { transaction: Transaction }) {
    if (
      !applyingSelection &&
      (transaction.docChanged || transaction.selectionSet)
    )
      update(transaction.docChanged);
  }

  function compositionStart() {
    composing = true;
    cancelAnimationFrame(compositionFrame);
  }

  function compositionEnd() {
    composing = false;
    compositionFrame = requestAnimationFrame(() => update(true));
  }

  editor.on("transaction", transaction);
  editor.on("blur", close);
  dom.addEventListener("compositionstart", compositionStart);
  dom.addEventListener("compositionend", compositionEnd);
  return {
    key(event: KeyboardEvent) {
      if (
        !active ||
        event.isComposing ||
        event.keyCode === 229 ||
        composing ||
        editor.view.composing
      )
        return false;
      if (
        !event.isTrusted ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return false;
      const key = pickerKeys.find((key) => key === event.key);
      if (!key) return false;
      if (key === "Backspace") {
        if (active.trigger.kind !== "app") return false;
        const consumed = active.menu.key(key) === true;
        if (consumed) event.preventDefault();
        return consumed;
      }
      active.menu.key(key);
      event.preventDefault();
      return true;
    },
    destroy() {
      close();
      cancelAnimationFrame(compositionFrame);
      editor.off("transaction", transaction);
      editor.off("blur", close);
      dom.removeEventListener("compositionstart", compositionStart);
      dom.removeEventListener("compositionend", compositionEnd);
    },
  };
}
