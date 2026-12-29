import { editor, Range } from "monaco-editor/editor";
import "monaco-editor/features/codeEditor/register";
import "monaco-editor/features/codicon/register";
import "monaco-editor/features/tokenization/register";
import "monaco-editor/features/bracketMatching/register";
import "monaco-editor/features/clipboard/register";
import "monaco-editor/features/comment/register";
import "monaco-editor/features/find/register";
import "monaco-editor/features/folding/register";
import "monaco-editor/features/readOnlyMessage/register";
import "monaco-editor/features/toggleTabFocusMode/register";
import "monaco-editor/features/wordOperations/register";
import type { FileState } from "../markdown/file-sync";
import { type Lines, lineSelection } from "./anchors";
import { type LinkedFile, unsupportedEol } from "./document";
import { languageOf } from "./languages";
import { type DisplayOptions, display } from "./preferences";
import { defineTheme } from "./theme";

defineTheme(false);
defineTheme(true);
export function appearance(theme?: "dark" | "light") {
  if (!theme) return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  editor.setTheme(`ws-${theme}`);
}

type Events = {
  edit: (text: string) => void;
  activity: () => void;
  blur: () => void;
  readOnly: () => void;
};
export function mountEditor(
  node: HTMLElement,
  file: LinkedFile,
  preview: boolean,
  initial: FileState,
  options: DisplayOptions | undefined,
  events: Events,
) {
  const language = languageOf(file.name);
  const tablet = node.dataset.reader === "ipad";
  let source = initial.text;
  let updating = false;
  let writable = false;
  let wide = node.clientWidth >= 600;
  function preferences() {
    const prefs = display(options, node.clientWidth, preview);
    node.dataset.minimap = String(prefs.minimap.enabled);
    return prefs;
  }
  const prefs = preferences();
  const view = editor.create(node, {
    value: source,
    language,
    theme: document.documentElement.classList.contains("dark")
      ? "ws-dark"
      : "ws-light",
    ariaLabel: preview ? `${file.name} preview` : `${file.name}, Text Editor`,
    accessibilitySupport: "auto",
    editContext: false,
    automaticLayout: true,
    fontFamily:
      '"Geist Mono Variable", ui-monospace, "Pretendard Variable", monospace',
    fontSize: 13,
    lineHeight: 20,
    fontLigatures: false,
    ...prefs,
    lineNumbersMinChars: 3,
    glyphMargin: false,
    showFoldingControls: tablet ? "always" : "mouseover",
    minimap: {
      ...prefs.minimap,
      side: "right",
      renderCharacters: false,
      maxColumn: 80,
      scale: 1,
      showSlider: "always",
      size: "proportional",
    },
    scrollbar: {
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      useShadows: false,
      vertical: preview ? "hidden" : "auto",
      horizontal: preview ? "hidden" : "auto",
      alwaysConsumeMouseWheel: false,
    },
    overviewRulerLanes: 0,
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    padding: { top: 12, bottom: 12 },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    cursorBlinking: "smooth",
    cursorSmoothCaretAnimation: "off",
    readOnly: true,
    domReadOnly: preview,
    guides: { indentation: true, bracketPairs: false },
    bracketPairColorization: { enabled: false },
    matchBrackets: "near",
    renderWhitespace: "selection",
    stickyScroll: { enabled: false },
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: "off",
    parameterHints: { enabled: false },
    hover: { enabled: "off" },
    codeLens: false,
    lightbulb: { enabled: editor.ShowLightbulbIconMode.Off },
    occurrencesHighlight: "off",
    links: false,
    contextmenu: false,
    fixedOverflowWidgets: true,
    tabSize: 2,
    insertSpaces: true,
    unusualLineTerminators: "off",
    trimAutoWhitespace: false,
    find: { addExtraSpaceOnTop: false, seedSearchStringFromSelection: "never" },
    scrollBeyondLastColumn: 2,
  });
  if (tablet) {
    // The native keyboard resizes the guest after the tap, without a cursor event.
    view.onDidLayoutChange(() => {
      const cursor = view.getPosition();
      if (cursor && view.hasTextFocus())
        view.revealPosition(cursor, editor.ScrollType.Immediate);
    });
  }
  const model = view.getModel();
  if (!model) throw new Error("Missing text model.");
  const highlight = view.createDecorationsCollection();
  let disposed = false;
  void document.fonts
    .load('13px "Geist Mono Variable"')
    .then(() => {
      if (!disposed) editor.remeasureFonts();
    })
    .catch(() => {});
  function previewKeys(event: KeyboardEvent) {
    // Keep Find in the containing document when this is an inline preview.
    if (
      (event.metaKey || event.ctrlKey) &&
      (event.code === "KeyF" || event.code === "KeyH")
    )
      event.stopPropagation();
  }
  if (preview) node.addEventListener("keydown", previewKeys, true);
  const observer = new ResizeObserver(() => {
    const next = node.clientWidth >= 600;
    if (next === wide) return;
    wide = next;
    view.updateOptions(preferences());
  });
  observer.observe(node);
  let previousEditable: boolean | undefined;
  const apply = (state: FileState) => {
    const changed = source !== state.text;
    if (changed) {
      source = state.text;
      updating = true;
      try {
        highlight.clear();
        view.setValue(source);
      } finally {
        updating = false;
      }
    }
    if (!changed && previousEditable === state.editable) return;
    previousEditable = state.editable;
    // A read must round-trip exactly before allowing even the first edit.
    const mixed = unsupportedEol(source);
    writable =
      !preview &&
      state.editable &&
      !mixed &&
      source === model.getValue(undefined, true);
    const message = mixed
      ? "This file is read-only to preserve its line endings."
      : file.refOrigin?.kind === "project"
        ? "You're viewing main from GitHub. Link a local folder to edit this file."
        : "This file is read-only.";
    view.updateOptions({
      readOnly: !writable,
      readOnlyMessage: { value: message },
      renderLineHighlight: writable ? "line" : "none",
    });
  };
  apply(initial);
  view.onDidChangeModelContent(() => {
    if (updating || !writable) return;
    source = model.getValue(undefined, true);
    events.edit(source);
    events.activity();
  });
  view.onDidAttemptReadOnlyEdit(() => {
    if (preview) return;
    view.updateOptions({ renderLineHighlight: "line" });
    if (!unsupportedEol(source)) events.readOnly();
  });
  view.onDidChangeCursorSelection(events.activity);
  view.onDidScrollChange(events.activity);
  view.onDidBlurEditorWidget(events.blur);

  const showLines = (lines?: Lines) => {
    highlight.clear();
    if (!lines || lines.start > model.getLineCount()) return;
    const end = Math.min(model.getLineCount(), lines.end);
    highlight.set([
      {
        range: new Range(lines.start, 1, end, 1),
        options: {
          isWholeLine: true,
          className: "ws-anchor-line",
          lineNumberClassName: "ws-anchor-num",
        },
      },
    ]);
    view.setPosition({ lineNumber: lines.start, column: 1 });
    view.revealLineNearTop(Math.max(1, lines.start - 3));
  };
  showLines(file.lines);
  return {
    apply,
    showLines,
    setOptions(next: DisplayOptions | undefined) {
      options = next;
      view.updateOptions(preferences());
    },
    get editable() {
      return writable;
    },
    text: () => model.getValue(),
    selection() {
      const range = view.getSelection();
      if (!range) return null;
      return lineSelection(
        model.getValue(),
        model.getOffsetAt(range.getStartPosition()),
        model.getOffsetAt(range.getEndPosition()),
        range.startLineNumber,
      );
    },
    context() {
      const range = view.getSelection();
      const visible = view.getVisibleRanges();
      const position = view.getPosition();
      if (!range || !position) return;
      const selected = range.isEmpty()
        ? ""
        : model.getValueInRange(range).slice(0, 2000);
      const label = `${file.name}, ${language}, line ${position.lineNumber}, column ${position.column}`;
      return {
        content: [
          { type: "text", text: selected ? `${label}\n${selected}` : label },
        ],
        structuredContent: {
          name: file.name,
          language,
          line: position.lineNumber,
          column: position.column,
          ...(visible.length && {
            visibleLines: {
              start: visible[0]?.startLineNumber,
              end: visible.at(-1)?.endLineNumber,
            },
          }),
          ...(!range.isEmpty() && {
            selection: {
              start: range.startLineNumber,
              end: range.endLineNumber,
            },
          }),
        },
      };
    },
    async find(replace: boolean) {
      if (preview || (replace && !writable)) return false;
      view.focus();
      const action = view.getAction(
        replace ? "editor.action.startFindReplaceAction" : "actions.find",
      );
      if (!action) return false;
      await action.run();
      return true;
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      node.removeEventListener("keydown", previewKeys, true);
      view.dispose();
    },
  };
}
