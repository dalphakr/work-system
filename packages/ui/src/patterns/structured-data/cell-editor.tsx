import { Button } from "@work-system/ui/components/ui/button";
import { Calendar } from "@work-system/ui/components/ui/calendar";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  FieldDescription,
  FieldError,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { cn } from "@work-system/ui/lib/utils";
import { SidebarItemsError } from "@work-system/ui/shell/sidebar-menu";
import { format, parseISO } from "date-fns";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { WorkSystemReferenceChip } from "./reference-chip";
import type {
  DataColumn,
  DataValue,
  WorkSystemReference,
} from "./structured-data-types";

/** A row a foreign key cell can point at, found by the Combobox (08 DE-02). */
export type ReferenceOption = {
  /** The referenced column's value, such as the member's id. */
  value: string;
  /**
   * The text that tells the row apart, shown after the value when the target isn't in
   * `work_system`: the representative column of the Entity keyed by the table, or else
   * the table's first text column.
   */
  label?: string;
  /** Shown as a chip when the target is in `work_system`. */
  reference?: WorkSystemReference;
};

/**
 * One row of a foreign key Combobox: the label, then the key that identifies the
 * row apart (08 DE-02). A row in `work_system` is its chip (DB-13).
 */
export function ReferenceOptionText({ option }: { option: ReferenceOption }) {
  if (option.reference) {
    return <WorkSystemReferenceChip reference={option.reference} />;
  }
  return (
    <span className="flex min-w-0 flex-1 flex-col text-left">
      {option.label !== undefined && (
        <span className="truncate text-sm/5" title={option.label}>
          {option.label}
        </span>
      )}
      <span
        title={option.value}
        className={cn(
          "truncate tabular-nums",
          option.label !== undefined &&
            "font-mono text-xs text-muted-foreground",
        )}
      >
        {option.value}
      </span>
    </span>
  );
}

export type CellEditorProps = {
  touchInput?: {
    input: Ref<HTMLInputElement>;
    errorId?: string;
    onChange: () => void;
  };
  column: DataColumn;
  value: DataValue;
  /** Rows of the referenced table the editor can pick. Only rows the viewer can see. */
  referenceOptions?: ReferenceOption[];
  /** Look up the rows by the typed search instead of filtering referenceOptions. */
  referenceSearch?: ReferenceSearch;
  /** Enter. Text, numbers, dates, and JSON are recorded in the form Postgres reads. */
  onCommit: (value: DataValue) => void;
  /** Esc. */
  onCancel: () => void;
};

/**
 * Finding rows of a large referenced table by what the viewer types (08 DE-02). The app
 * looks up rows that match query and passes them as the options.
 */
export type ReferenceSearch = {
  query: string;
  onQueryChange: (query: string) => void;
  /** loading: the rows for query are on the way. error: the lookup failed. */
  state: "ready" | "loading" | "error";
  onRetry?: () => void;
};

export type ReferenceCommandProps = {
  column: DataColumn;
  options: readonly ReferenceOption[];
  search?: ReferenceSearch;
  onSelect: (value: string) => void;
};

/**
 * The Combobox list of a foreign key column: the rows of the referenced table, found by
 * a search (08 DE-02). The cell editor and the Insert row Dialog use it in a Popover.
 * Like the other Comboboxes, it opens with an empty search: the app keeps the query,
 * so closing the list (Esc, a pick, or a click outside) clears it.
 */
export function ReferenceCommand({
  column,
  options,
  search,
  onSelect,
}: ReferenceCommandProps) {
  const state = search?.state ?? "ready";
  const latestSearch = useRef(search);
  latestSearch.current = search;
  useEffect(() => () => latestSearch.current?.onQueryChange(""), []);
  return (
    <Command shouldFilter={search === undefined}>
      <CommandInput
        autoFocus
        placeholder={`Search ${column.references?.table ?? "rows"}`}
        value={search?.query}
        onValueChange={search?.onQueryChange}
      />
      <CommandList>
        {state === "loading" ? (
          <span
            role="status"
            className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground"
          >
            <Spinner aria-hidden />
            Loading rows…
          </span>
        ) : state === "error" ? (
          <div className="p-1">
            <SidebarItemsError
              message="Couldn't load rows."
              onRetry={search?.onRetry}
            />
          </div>
        ) : (
          <>
            <CommandEmpty>No matching rows</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={`${option.reference?.label ?? option.label ?? ""} ${option.value}`}
                  onSelect={() => onSelect(option.value)}
                >
                  <ReferenceOptionText option={option} />
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </Command>
  );
}

const cellInput =
  "h-8 rounded-none border-0 bg-background px-2 shadow-none inset-ring-2 inset-ring-ring focus-visible:ring-0 dark:bg-background";

/** Under a JSON input whose text doesn't parse (08 DE-02). */
export const INVALID_JSON_MESSAGE = "Enter valid JSON.";

/** Under a timestamptz input. Postgres reads a time without an offset in the database's time zone. */
export const TIME_ZONE_HINT =
  "Without a UTC offset, the database's time zone is used.";

/** `timestamptz` and `timestamp with time zone`. */
export function hasTimeZone(type: string) {
  return type === "timestamptz" || type.endsWith("with time zone");
}

/** The length of `varchar(40)` or `character varying(40)`, which the input keeps to. */
export function columnMaxLength(type: string) {
  const match = /^(?:character varying|varchar|character|char)\((\d+)\)$/.exec(
    type,
  );
  return match ? Number(match[1]) : undefined;
}

/** Whether the text parses as JSON. */
export function isJson(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function textOf(value: DataValue) {
  if (value === null || typeof value === "object") return "";
  return String(value);
}

/** The editor of one cell by the column's type (08 DE-02). It fills the cell. */
export function CellEditor({
  touchInput,
  column,
  value,
  referenceOptions = [],
  referenceSearch,
  onCommit,
  onCancel,
}: CellEditorProps) {
  if (column.kind === "boolean") {
    return (
      <div className="flex h-8 items-center px-2 inset-ring-2 inset-ring-ring">
        <Switch
          autoFocus
          aria-label={column.name}
          defaultChecked={value === true || value === "t" || value === "true"}
          onCheckedChange={(checked) => onCommit(checked)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") onCancel();
          }}
        />
      </div>
    );
  }

  if (column.kind === "enum") {
    const items = (column.enumValues ?? []).map((label) => ({
      value: label,
      label,
    }));
    return (
      <Select
        items={items}
        defaultOpen
        defaultValue={textOf(value)}
        onValueChange={(next) => {
          if (typeof next === "string") onCommit(next);
        }}
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
      >
        <SelectTrigger
          aria-label={column.name}
          className="h-8 w-full rounded-none border-0 bg-background inset-ring-2 inset-ring-ring"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  }

  if (column.kind === "date") {
    const selected = textOf(value) === "" ? undefined : parseISO(textOf(value));
    return (
      <CellPopover label={textOf(value)} onCancel={onCancel}>
        <CellPopoverContent className="w-auto p-3">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected}
            onSelect={(date) => {
              if (date !== undefined) onCommit(format(date, "yyyy-MM-dd"));
            }}
            className="p-0"
          />
        </CellPopoverContent>
      </CellPopover>
    );
  }

  if (column.kind === "timestamp") {
    return (
      <TimestampEditor
        value={textOf(value)}
        withTimeZone={hasTimeZone(column.type)}
        onCommit={onCommit}
        onCancel={onCancel}
      />
    );
  }

  if (column.kind === "json") {
    return (
      <JsonEditor
        value={textOf(value)}
        onCommit={onCommit}
        onCancel={onCancel}
      />
    );
  }

  if (column.kind === "reference") {
    return (
      <CellPopover label="" onCancel={onCancel}>
        <CellPopoverContent className="w-64 p-0">
          <ReferenceCommand
            column={column}
            options={referenceOptions}
            search={referenceSearch}
            onSelect={onCommit}
          />
        </CellPopoverContent>
      </CellPopover>
    );
  }

  return (
    <Input
      autoFocus
      aria-label={column.name}
      ref={touchInput?.input}
      aria-invalid={touchInput?.errorId ? true : undefined}
      aria-describedby={touchInput?.errorId}
      onChange={touchInput?.onChange}
      inputMode={column.kind === "number" ? "decimal" : undefined}
      maxLength={columnMaxLength(column.type)}
      defaultValue={textOf(value)}
      className={cellInput}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return;
        if (event.key === "Enter") onCommit(event.currentTarget.value);
        if (event.key === "Escape") onCancel();
      }}
    />
  );
}

/** Keeps the cell's place while a Popover editor is open below it. */
function CellPopover({
  label,
  onCancel,
  children,
}: {
  label: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <Popover
      defaultOpen
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <PopoverTrigger
        render={
          <div className="flex h-8 w-full items-center truncate px-2 text-left inset-ring-2 inset-ring-ring" />
        }
      >
        {label}
      </PopoverTrigger>
      {children}
    </Popover>
  );
}

/**
 * The popover of a cell editor. The grid scrolls inside the tab and its cells can sit
 * partly or wholly outside the visible area, so the popover is kept inside the window
 * and slides along the cell instead of flipping off screen (08 DE-02).
 */
function CellPopoverContent({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <PopoverContent
      align="start"
      sticky
      collisionAvoidance={{
        side: "flip",
        align: "shift",
        fallbackAxisSide: "none",
      }}
      collisionBoundary={
        typeof document === "undefined" ? undefined : document.documentElement
      }
      className={className}
    >
      {children}
    </PopoverContent>
  );
}

function TimestampEditor({
  value,
  withTimeZone,
  onCommit,
  onCancel,
}: {
  value: string;
  withTimeZone: boolean;
  onCommit: (value: DataValue) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const date = draft === "" ? undefined : parseISO(draft.replace(" ", "T"));
  const validDate = date !== undefined && !Number.isNaN(date.getTime());
  return (
    <CellPopover label={value} onCancel={onCancel}>
      <CellPopoverContent className="w-auto gap-3 p-3">
        <Calendar
          mode="single"
          selected={validDate ? date : undefined}
          defaultMonth={validDate ? date : undefined}
          onSelect={(picked) => {
            if (picked === undefined) return;
            const time = draft.slice(10) || " 00:00:00";
            setDraft(`${format(picked, "yyyy-MM-dd")}${time}`);
          }}
          className="p-0"
        />
        <Input
          aria-label="Timestamp"
          value={draft}
          className="font-mono text-xs md:text-xs"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onCommit(draft);
          }}
        />
        {withTimeZone && (
          <FieldDescription className="max-w-64 text-xs">
            {TIME_ZONE_HINT}
          </FieldDescription>
        )}
        <EditorFooter onCancel={onCancel} onSave={() => onCommit(draft)} />
      </CellPopoverContent>
    </CellPopover>
  );
}

function JsonEditor({
  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (value: DataValue) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(() => prettyJson(value));
  const [invalid, setInvalid] = useState(false);
  const save = () => {
    if (isJson(draft)) onCommit(draft);
    else setInvalid(true);
  };
  return (
    <CellPopover label={value} onCancel={onCancel}>
      <CellPopoverContent className="w-96 gap-3 p-3">
        <Textarea
          autoFocus
          aria-label="JSON"
          aria-invalid={invalid || undefined}
          value={draft}
          rows={8}
          className="font-mono text-xs md:text-xs"
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.metaKey) save();
          }}
        />
        {invalid && <FieldError>{INVALID_JSON_MESSAGE}</FieldError>}
        <EditorFooter onCancel={onCancel} onSave={save} />
      </CellPopoverContent>
    </CellPopover>
  );
}

function EditorFooter({
  onCancel,
  onSave,
}: {
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex justify-end gap-2">
      <Button variant="outline" size="sm" onClick={onCancel}>
        Cancel
      </Button>
      <Button size="sm" onClick={onSave}>
        Save
      </Button>
    </div>
  );
}

/** JSON with two-space indents. Text that isn't JSON stays as it is. */
export function prettyJson(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
