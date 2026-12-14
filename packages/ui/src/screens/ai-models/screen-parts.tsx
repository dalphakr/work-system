import { Button } from "@work-system/ui/components/ui/button";
import { Input } from "@work-system/ui/components/ui/input";
import { Item, ItemContent } from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import * as React from "react";

/** The scrolling body of an AI Models & Agents screen, below its tab header. */
export function ScreenBody({
  size,
  children,
}: {
  size: ThreadSize;
  children: React.ReactNode;
}) {
  return (
    <div
      data-slot="tab-body"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div
        className={cn(
          "flex w-full max-w-300 flex-col gap-8 py-6",
          threadPaddingX[size],
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** A titled group of cards or rows, with its actions on the right of the title. */
export function ScreenSection({
  title,
  actions,
  children,
}: {
  title: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section data-slot="screen-section" className="flex flex-col gap-3">
      <div className="flex h-8 items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Rows inside one bordered box, like the changed files list. */
export function RowList({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-slot="row-list"
      className="flex flex-col rounded-lg border *:not-last:border-b *:not-last:rounded-b-none *:not-first:rounded-t-none"
    >
      {children}
    </div>
  );
}

/** Item placeholders while a screen loads. */
export function ItemSkeletons({ count = 3 }: { count?: 2 | 3 | 5 }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {["first", "second", "third", "fourth", "fifth"]
        .slice(0, count)
        .map((key) => (
          <Item key={key} variant="outline">
            <Skeleton className="size-8 rounded-md" />
            <ItemContent>
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-64 max-w-full" />
            </ItemContent>
          </Item>
        ))}
    </div>
  );
}

/**
 * A value that becomes an input when clicked, such as an Agent's Prefix or a model alias.
 * Enter or leaving the input saves it and Escape cancels.
 */
export function InlineEdit({
  value,
  label,
  maxLength,
  onValueChange,
}: {
  value: string;
  /** Names the value for assistive technology, for example `Prefix`. */
  label: string;
  maxLength: number;
  onValueChange?: (value: string) => void;
}) {
  const [draft, setDraft] = React.useState<string | null>(null);

  if (draft === null) {
    return (
      <Button
        variant="ghost"
        size="sm"
        aria-label={`${label}, ${value}`}
        className="min-w-0"
        onClick={() => setDraft(value)}
      >
        <span className="truncate">{value}</span>
      </Button>
    );
  }

  const save = () => {
    const next = draft.trim();
    if (next && next !== value) onValueChange?.(next);
    setDraft(null);
  };
  return (
    <Input
      autoFocus
      aria-label={label}
      className="h-7 w-40"
      maxLength={maxLength}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
        if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}
