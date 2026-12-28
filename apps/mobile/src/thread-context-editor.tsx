import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import {
  type SummaryDraft,
  type SummaryPart,
  summaryMarkdown,
  validSummary,
} from "./context-summary";
import {
  fitSummaryField,
  revealSummaryCaret,
  summaryField,
} from "./thread-context-field";
import { Header } from "./ui";

export function ContextEditorBar({
  cancel,
  save,
  disabled,
}: {
  cancel: () => void;
  save: () => void;
  disabled: boolean;
}) {
  const action = (
    <button
      type="button"
      className="ab-text"
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={save}
    >
      Save
    </button>
  );
  return (
    <Header title="Thread context" onBack={cancel} cancel action={action} />
  );
}

export function ContextEditor({
  id,
  part,
  failed,
  label,
  origin,
  initial,
  draft,
  valid,
  setValid,
}: {
  id: string;
  part: SummaryPart;
  failed?: object;
  label: string;
  origin: string;
  initial: SummaryDraft;
  draft: RefObject<SummaryDraft | undefined>;
  valid: boolean | undefined;
  setValid: (valid: boolean | undefined) => void;
}) {
  const composing = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const [field] = useState(() => summaryField(origin));

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const host = field.render(initial);
    el.replaceChildren(...host.childNodes);
    el.focus({ preventScroll: true });
    const selection = el.ownerDocument.getSelection();
    selection?.collapse(el, el.childNodes.length);
    // The first layout can precede the native keyboard transition. Avoid
    // stealing the scroll position when the reader scrolls away by hand.
    let frame = 0;
    function reveal() {
      if (frame || !el || document.activeElement !== el) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        revealSummaryCaret(el);
      });
    }
    // Software keyboards can send beforeinput without a useful keydown.
    function beforeInput(event: InputEvent) {
      if (!el || !event.cancelable || composing.current || event.isComposing)
        return;
      if (
        event.inputType === "insertParagraph" ||
        event.inputType === "insertLineBreak"
      ) {
        field.insert(el, "\n");
      } else if (!field.removeChip(el, event.inputType)) return;
      event.preventDefault();
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    el.addEventListener("beforeinput", beforeInput);
    const resize = new ResizeObserver(() => {
      if (composing.current) reveal();
      else fitSummaryField(el);
    });
    resize.observe(el, { box: "border-box" });
    document.addEventListener("selectionchange", reveal);
    el.addEventListener("input", reveal);
    return () => {
      el.removeEventListener("beforeinput", beforeInput);
      resize.disconnect();
      document.removeEventListener("selectionchange", reveal);
      el.removeEventListener("input", reveal);
      cancelAnimationFrame(frame);
    };
  }, [initial, field]);

  useLayoutEffect(() => {
    const field = root.current;
    if (!failed || !field || composing.current) return;
    // The toolbar may receive focus on touch. Preserve an in-progress edit
    // and its selection if the keyboard never left the field.
    if (field.ownerDocument.activeElement !== field) {
      field.focus({ preventScroll: true });
      field.ownerDocument
        .getSelection()
        ?.collapse(field, field.childNodes.length);
    }
    fitSummaryField(field);
  }, [failed]);

  function capture(el: HTMLElement) {
    const value = field.read(el);
    draft.current = value;
    setValid(validSummary(id, part, summaryMarkdown(value)));
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: The editor contains atomic references.
    <div
      className="ctx-editor m-focus-field flush"
      ref={root}
      role="textbox"
      aria-label={`Edit ${label}`}
      aria-multiline="true"
      aria-invalid={valid === false || undefined}
      tabIndex={0}
      contentEditable
      suppressContentEditableWarning
      onScroll={(event) =>
        event.currentTarget.toggleAttribute(
          "data-more-above",
          event.currentTarget.scrollTop > 2,
        )
      }
      onCompositionStart={() => {
        composing.current = true;
        draft.current = undefined;
        setValid(undefined);
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        capture(event.currentTarget);
      }}
      onInput={(event) => {
        if (!composing.current) capture(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (
          composing.current ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        ) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          field.insert(event.currentTarget, "\n");
          capture(event.currentTarget);
        }
      }}
      onPaste={(event) => {
        event.preventDefault();
        if (composing.current) return;
        field.insert(
          event.currentTarget,
          event.clipboardData.getData("text/plain"),
        );
        capture(event.currentTarget);
      }}
      onDragStart={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    />
  );
}
