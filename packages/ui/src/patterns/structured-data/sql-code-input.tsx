import { useHighlightedCode } from "@work-system/ui/hooks/use-highlighted-code";
import { cn } from "@work-system/ui/lib/utils";
import { Columns3Icon, Table2Icon } from "lucide-react";

/** A table or column name the editor offers at the caret (08 SQL 편집기). */
export type SqlCompletionItem = {
  label: string;
  kind: "table" | "column";
  /** The schema of a table, or the type of a column. */
  detail?: string;
};

export type SqlCompletion = {
  items: SqlCompletionItem[];
  activeIndex: number;
  /** 1-based line and 0-based column of the caret. The list opens below it. */
  line: number;
  column: number;
};

export type SqlCodeInputProps = {
  value: string;
  onChange?: (value: string) => void;
  onCaretChange?: (caret: number | undefined) => void;
  /** The Metric View's YAML uses the same input (08 MT-03). */
  language?: "sql" | "yaml";
  /** 1-based line of the error, highlighted (08 DQ-05). */
  errorLine?: number;
  completion?: SqlCompletion;
  onCompletionSelect?: (item: SqlCompletionItem) => void;
  onCompletionMove?: (direction: -1 | 1) => void;
  /** ⌘Enter. The selected text, or undefined to run everything (08 DQ-04). */
  onRun?: (selection: string | undefined) => void;
  placeholder?: string;
  readOnly?: boolean;
};

/**
 * The code input of the SQL editor: line numbers, SQL highlighting, the error
 * line, and the completion list. A transparent textarea lies over the
 * highlighted lines so the browser keeps native editing.
 */
export function SqlCodeInput({
  value,
  onChange,
  onCaretChange,
  language = "sql",
  errorLine,
  completion,
  onCompletionSelect,
  onCompletionMove,
  onRun,
  placeholder,
  readOnly,
}: SqlCodeInputProps) {
  const highlighted = useHighlightedCode(value, language);
  const sourceLines = value.split("\n");
  const longestLine = Math.max(...sourceLines.map((line) => line.length), 1);

  return (
    <div
      data-slot="sql-code-input"
      className="relative min-h-0 flex-1 overflow-auto font-mono text-sm/6"
    >
      <div className="relative flex min-h-full min-w-max py-2">
        <div
          aria-hidden="true"
          className="sticky left-0 z-10 w-12 shrink-0 bg-background pr-3 text-right text-muted-foreground select-none"
        >
          {sourceLines.map((_, index) => (
            <div
              // Line numbers never reorder.
              key={index}
              className={cn(
                "h-6",
                index + 1 === errorLine && "text-destructive",
              )}
            >
              {index + 1}
            </div>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          {errorLine !== undefined && (
            <div
              aria-hidden="true"
              data-slot="sql-error-line"
              className="absolute inset-x-0 h-6 bg-destructive-surface"
              style={{ top: `${(errorLine - 1) * 1.5}rem` }}
            />
          )}
          <pre aria-hidden="true" className="relative pr-4 whitespace-pre">
            {value === "" ? (
              <div className="h-6 text-muted-foreground">{placeholder}</div>
            ) : (
              highlighted.map((line, index) => (
                // Lines are positional; the text decides what each one holds.
                <div key={index} className="h-6">
                  {line}
                </div>
              ))
            )}
          </pre>
          <textarea
            aria-label={language === "sql" ? "SQL" : "YAML"}
            value={value}
            readOnly={readOnly}
            spellCheck={false}
            wrap="off"
            className="absolute inset-0 resize-none overflow-hidden bg-transparent pr-4 whitespace-pre text-transparent caret-foreground outline-hidden selection:bg-ring/30"
            style={{ minWidth: `${longestLine + 2}ch` }}
            onChange={(event) => {
              onChange?.(event.target.value);
              onCaretChange?.(event.target.selectionStart);
            }}
            onSelect={(event) =>
              onCaretChange?.(
                event.currentTarget.selectionStart ===
                  event.currentTarget.selectionEnd
                  ? event.currentTarget.selectionStart
                  : undefined,
              )
            }
            onKeyDown={(event) => {
              if (event.key === "Escape") onCaretChange?.(undefined);
              if (
                completion?.items.length &&
                onCompletionMove &&
                (event.key === "ArrowUp" || event.key === "ArrowDown")
              ) {
                event.preventDefault();
                onCompletionMove(event.key === "ArrowUp" ? -1 : 1);
                return;
              }
              const suggested = completion?.items[completion.activeIndex];
              if (
                (event.key === "Tab" ||
                  (event.key === "Enter" && !event.metaKey)) &&
                suggested &&
                onCompletionSelect
              ) {
                event.preventDefault();
                onCompletionSelect(suggested);
                return;
              }
              if (event.key !== "Enter" || !event.metaKey) return;
              event.preventDefault();
              const { selectionStart, selectionEnd } = event.currentTarget;
              onRun?.(
                selectionStart === selectionEnd
                  ? undefined
                  : value.slice(selectionStart, selectionEnd),
              );
            }}
          />
          {completion && completion.items.length > 0 && (
            <CompletionList
              completion={completion}
              onSelect={onCompletionSelect}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function CompletionList({
  completion,
  onSelect,
}: {
  completion: SqlCompletion;
  onSelect?: (item: SqlCompletionItem) => void;
}) {
  return (
    <div
      data-slot="sql-completion"
      className="absolute z-20 flex w-72 flex-col rounded-lg bg-popover p-1 font-sans text-sm text-popover-foreground shadow-md ring-1 ring-border"
      style={{
        top: `${completion.line * 1.5}rem`,
        left: `${completion.column}ch`,
      }}
    >
      {completion.items.map((item, index) => {
        const Icon = item.kind === "table" ? Table2Icon : Columns3Icon;
        return (
          <button
            key={`${item.kind}-${item.label}`}
            type="button"
            className={cn(
              "flex h-8 items-center gap-2 rounded-md px-2 text-left outline-hidden hover:bg-muted",
              index === completion.activeIndex && "bg-muted",
            )}
            onClick={() => onSelect?.(item)}
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.detail !== undefined && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.detail}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
