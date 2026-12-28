import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  KeyRoundIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useAppleContext } from "../ios";
import { Header, Page } from "../ui";
import { useApp } from "../workspace";
import type { Filter } from "./read";
import { type MenuItem, MenuRows } from "./reader";
import "./options.css";

type Columns = OriginalTableDescription["columns"];

function useBack(close: () => void) {
  const leave = useEffectEvent(close);
  useLayoutEffect(() => {
    const back = (event: Event) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      event.preventDefault();
      leave();
    };
    window.addEventListener("reader-back", back);
    return () => window.removeEventListener("reader-back", back);
  }, []);
}

export function Columns({
  columns,
  hidden,
  change,
  close,
}: {
  columns: Columns;
  hidden: string[];
  change: (next: string[]) => void;
  close: () => void;
}) {
  useBack(close);
  const visible = columns.filter((c) => !hidden.includes(c.name)).length;
  return (
    <Page
      className="dr-settings dr-columns"
      customScroll
      header={
        <Header
          title="Visible columns"
          context={`${visible} of ${columns.length} shown`}
          onBack={close}
          action={
            !!hidden.length && (
              <button
                type="button"
                className="ab-text"
                onClick={() => change([])}
              >
                Show all
              </button>
            )
          }
        />
      }
    >
      <p className="dr-description">
        Hidden columns stay available in each row's details. At least one column
        stays visible.
      </p>
      <fieldset aria-label="Visible columns">
        {columns.map(({ name, type, primary_key }) => {
          const on = !hidden.includes(name);
          return (
            <label className="dr-option" key={name}>
              <span>
                <span>
                  {primary_key && <KeyRoundIcon size={14} aria-hidden />}
                  <span>{name}</span>
                </span>
                <small>
                  {type}
                  {primary_key && " · Primary key, stays first"}
                </small>
              </span>
              <input
                type="checkbox"
                aria-label={name}
                checked={on}
                disabled={on && visible === 1}
                onChange={() =>
                  change(
                    on ? [...hidden, name] : hidden.filter((n) => n !== name),
                  )
                }
              />
              <i aria-hidden>
                <CheckIcon size={14} strokeWidth={3} />
              </i>
            </label>
          );
        })}
      </fieldset>
    </Page>
  );
}

const operators = [
  "=",
  "≠",
  ">",
  "<",
  "contains",
  "is null",
  "is not null",
] as const;
type Draft = {
  id: number;
  column: string;
  operator: Filter["operator"];
  value: string;
  edited?: boolean;
  typed?: boolean;
  left?: boolean;
};
function condition({ column, operator, value }: Draft): Filter {
  return operator === "is null" || operator === "is not null"
    ? { column, operator }
    : { column, operator, value: value.trim() };
}
function missing(draft: Draft) {
  return !draft.operator.includes("null") && !draft.value.trim();
}
function choices(columns: Columns, draft: Draft) {
  // Do not replace a text input while an IME is composing or while editing
  // a pre-existing value that isn't in the current enum.
  if (draft.typed || (draft.operator !== "=" && draft.operator !== "≠")) return;
  const values = columns.find((c) => c.name === draft.column)?.enum_values;
  if (
    values?.length &&
    values.every((v) => v && v === v.trim()) &&
    (!draft.value || values.includes(draft.value))
  )
    return values;
}

function Select({
  name,
  value,
  groups,
  error,
  label,
}: {
  name: string;
  value: string;
  groups: MenuItem[][];
  error?: string;
  label?: string;
}) {
  const ui = useApp(),
    menu = useAppleContext(name, groups);
  return (
    <label className={label ? "dr-wide" : undefined}>
      {name}
      <button
        className="dr-select"
        type="button"
        aria-label={`${label ?? name}, ${value || "Choose a value"}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error}
        data-apple-trigger={menu.token}
        onClick={(e) =>
          menu.token
            ? menu.present(e.currentTarget)
            : ui.show(name, <MenuRows groups={groups} />)
        }
      >
        <span className={value ? undefined : "dim"}>
          {value || "Choose a value"}
        </span>
        <ChevronsUpDownIcon size={16} aria-hidden />
      </button>
    </label>
  );
}

export function Filters({
  name,
  columns,
  initial,
  apply,
  close,
}: {
  name: string;
  columns: Columns;
  initial: Filter[];
  apply: (filters: Filter[]) => void;
  close: () => void;
}) {
  const ui = useApp();
  const blank = (id: number): Draft => ({
    column: columns[0]?.name ?? "",
    operator: "=",
    value: "",
    id,
  });
  const [items, set] = useState<Draft[]>(() =>
    initial.length
      ? initial.map((f, id) => ({
          ...f,
          value: "value" in f ? f.value : "",
          id,
        }))
      : [blank(0)],
  );
  const id = useRef(items.length);
  const [tried, attempt] = useState(false);
  const composing = useRef(false);
  const dirty =
    JSON.stringify(items.filter((f) => !missing(f)).map(condition)) !==
    JSON.stringify(initial);
  const incomplete = items.findIndex(missing);
  const ready = incomplete === -1;
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list) return;
    // The native keyboard resizes the WebView after focus has moved.
    const keepVisible = () => {
      const field = document.activeElement;
      if (!field?.matches(".dr-input") || !list.contains(field)) return;
      const frame = list.getBoundingClientRect();
      const input = field.getBoundingClientRect();
      if (input.bottom > frame.bottom - 16)
        list.scrollTop += input.bottom - frame.bottom + 16;
      else if (input.top < frame.top + 16)
        list.scrollTop += input.top - frame.top - 16;
    };
    const observer = new ResizeObserver(keepVisible);
    observer.observe(list);
    list.addEventListener("focusin", keepVisible);
    return () => {
      list.removeEventListener("focusin", keepVisible);
      observer.disconnect();
    };
  }, []);
  function submit() {
    if (composing.current) return;
    if (!ready) {
      attempt(true);
      return;
    }
    if (dirty) apply(items.map(condition));
  }
  function back() {
    if (!dirty) return close();
    ui.show(
      "Discard filter changes?",
      <div className="f-confirm">
        <p>The table keeps the filters it shows now.</p>
        <div className="dlg-actions">
          <button type="button" onClick={ui.close}>
            Keep editing
          </button>
          <button
            type="button"
            data-danger
            onClick={() => {
              ui.close();
              close();
            }}
          >
            Discard
          </button>
        </div>
      </div>,
      { dialog: true },
    );
  }
  useBack(back);
  return (
    <Page
      className="dr-settings dr-filters"
      scrollRef={scroll}
      onScroll={(list) =>
        list.parentElement?.classList.toggle("scrolled", list.scrollTop > 0)
      }
      customScroll
      header={
        <Header
          title="Filter rows"
          cancel
          context={name}
          onBack={back}
          action={
            <button
              type="button"
              className="ab-text"
              disabled={!dirty || !ready}
              onClick={submit}
            >
              Apply
            </button>
          }
        />
      }
    >
      <form
        className="dr-form"
        aria-label="Filter rows"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {items.length > 1 && (
          <p>
            Rows match all filters.
            {!ready && (
              <span className="dr-filter-help" role="status">
                Filter {incomplete + 1} needs a value.
              </span>
            )}
          </p>
        )}
        {items.map((f, i) => {
          const change = (patch: Partial<Draft>) =>
            set((current) =>
              current.map((v) => (v.id === f.id ? { ...v, ...patch } : v)),
            );
          const picker = choices(columns, f);
          const invalid =
            (tried || f.left || (!!picker && f.edited)) && missing(f);
          const needsValue = !f.operator.includes("null");
          const next = items
            .slice(i + 1)
            .some((v) => !v.operator.includes("null") && !choices(columns, v));
          const errorId = `dr-error-${f.id}`;
          const options = operators.map((op) => ({
            title: op,
            selected: op === f.operator,
            run: () => change({ operator: op, typed: false }),
          }));
          return (
            <fieldset
              className="dr-filter"
              key={f.id}
              aria-label={`Filter ${i + 1}`}
            >
              <div className="dr-rule-heading">
                <span>Filter {i + 1}</span>
                <button
                  className="dr-link"
                  type="button"
                  aria-label={`Remove filter ${i + 1}`}
                  onClick={() =>
                    set(
                      items.length === 1
                        ? [blank(id.current++)]
                        : items.filter((item) => item !== f),
                    )
                  }
                >
                  <XIcon size={16} aria-hidden />
                  Remove
                </button>
              </div>
              <Select
                name="Column"
                value={f.column}
                groups={[
                  columns.map((c) => ({
                    title: c.name,
                    subtitle: c.type,
                    selected: c.name === f.column,
                    run: () =>
                      change({ column: c.name, edited: true, typed: false }),
                  })),
                ]}
              />
              <Select
                name="Condition"
                value={f.operator}
                groups={[options.slice(0, 5), options.slice(5)]}
              />
              {picker ? (
                <Select
                  name="Value"
                  label={`Value for ${f.column}`}
                  value={f.value}
                  error={invalid ? errorId : undefined}
                  groups={[
                    picker.map((value) => ({
                      title: value,
                      selected: value === f.value,
                      run: () => change({ value, edited: true, left: false }),
                    })),
                  ]}
                />
              ) : (
                needsValue && (
                  <label className="dr-wide">
                    Value
                    <input
                      className="dr-input m-focus-field"
                      value={f.value}
                      aria-label={`Value for ${f.column}`}
                      autoCapitalize="none"
                      autoCorrect="off"
                      enterKeyHint={next ? "next" : "done"}
                      aria-invalid={invalid || undefined}
                      data-invalid={invalid || undefined}
                      aria-describedby={invalid ? errorId : undefined}
                      onCompositionStart={() => {
                        composing.current = true;
                      }}
                      onCompositionEnd={() => {
                        composing.current = false;
                      }}
                      onBlur={() => {
                        composing.current = false;
                        if (f.edited && !f.value.trim()) change({ left: true });
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key !== "Enter" ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229 ||
                          composing.current
                        )
                          return;
                        event.preventDefault();
                        const inputs = Array.from(
                          event.currentTarget.form?.querySelectorAll("input") ??
                            [],
                        );
                        const target =
                          inputs[inputs.indexOf(event.currentTarget) + 1];
                        if (target) target.focus();
                        else submit();
                      }}
                      onChange={(e) =>
                        change({
                          value: e.target.value,
                          typed: true,
                          edited: true,
                          left: false,
                        })
                      }
                    />
                  </label>
                )
              )}
              {invalid && (
                <div role="alert" className="dr-wide dr-error" id={errorId}>
                  <CircleAlertIcon size={16} strokeWidth={1.75} aria-hidden />
                  {picker
                    ? `Choose a ${f.column} to apply this filter.`
                    : "Enter a value."}
                </div>
              )}
            </fieldset>
          );
        })}
        <button
          type="button"
          className="dr-button"
          onClick={() => set([...items, blank(id.current++)])}
        >
          <PlusIcon size={16} aria-hidden />
          Add filter
        </button>
        {initial.length > 0 && (
          <button type="button" className="dr-link" onClick={() => apply([])}>
            Clear all filters
          </button>
        )}
      </form>
    </Page>
  );
}
