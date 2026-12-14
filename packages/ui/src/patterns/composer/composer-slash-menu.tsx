import { Button } from "@work-system/ui/components/ui/button";
import { EmptyTitle } from "@work-system/ui/components/ui/empty";
import { type ReactNode, useLayoutEffect, useRef } from "react";

export type ComposerSlashGroupName = "Commands" | "Skills" | "Blocks";

export interface ComposerSlashOption {
  /** Stable and unique across all groups in this listbox. */
  id: string;
  group: ComposerSlashGroupName;
  label: string;
  blockIcon?: ReactNode;
  description?: string;
  source?: string;
  keywords?: readonly string[];
  /** Still searchable. The editor skips disabled options when confirming a choice. */
  disabled?: boolean;
  unavailableReason?: string;
  onSelect: () => void;
}

const groupOrder: readonly ComposerSlashGroupName[] = [
  "Commands",
  "Skills",
  "Blocks",
];

export function filterComposerSlashOptions(
  options: readonly ComposerSlashOption[],
  query: string,
): ComposerSlashOption[] {
  const term = query.trim().toLowerCase();
  const matches = term
    ? options.filter(({ label, description, source, keywords = [] }) =>
        [label, description, source, ...keywords].some((value) =>
          value?.toLowerCase().includes(term),
        ),
      )
    : options;
  return groupOrder.flatMap((group) =>
    matches.filter((option) => option.group === group),
  );
}

/** Set the focused editor's aria-activedescendant to this ID for its active option. */
export function composerSlashOptionDomId(
  listboxId: string,
  optionId: string,
): string {
  return `${encodeURIComponent(listboxId)}:option:${encodeURIComponent(optionId)}`;
}

export interface ComposerSlashMenuProps {
  id: string;
  /** The result of filterComposerSlashOptions, also used for keyboard navigation. */
  options: readonly ComposerSlashOption[];
  activeId: string | null;
  onActiveChange?: (id: string) => void;
  /** Keep the group headings and width when filtering leaves just Blocks or no matches. */
  grouped?: boolean;
  label?: string;
}

function SlashOptionRow({
  option,
  domId,
  active,
  onActiveChange,
}: {
  option: ComposerSlashOption;
  domId: string;
  active: boolean;
  onActiveChange?: (id: string) => void;
}) {
  const isBlock = option.group === "Blocks";
  const details = [
    option.description,
    option.source,
    option.disabled && option.unavailableReason,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Button
      id={domId}
      type="button"
      role="option"
      tabIndex={-1}
      disabled={option.disabled}
      aria-disabled={option.disabled || undefined}
      aria-label={isBlock ? undefined : option.label}
      aria-describedby={!isBlock && details ? `${domId}:details` : undefined}
      aria-selected={active}
      variant={active ? "secondary" : "ghost"}
      className={
        isBlock
          ? "font-normal"
          : "h-auto min-w-0 flex-col items-stretch gap-0 py-0.5 text-start"
      }
      onMouseMove={() => {
        if (!active && !option.disabled) onActiveChange?.(option.id);
      }}
      onClick={option.disabled ? undefined : () => option.onSelect()}
    >
      {isBlock ? (
        <>
          {option.blockIcon}
          <span className="truncate">{option.label}</span>
        </>
      ) : (
        <>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate">{option.label}</span>
            <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
              {option.disabled ? "Unavailable" : "Available"}
            </span>
          </span>
          {details && (
            <span
              id={`${domId}:details`}
              className="text-xs font-normal wrap-anywhere whitespace-normal text-muted-foreground"
            >
              {details}
            </span>
          )}
        </>
      )}
    </Button>
  );
}

export function ComposerSlashMenu({
  id,
  options,
  activeId,
  onActiveChange,
  grouped = true,
  label = "Slash menu",
}: ComposerSlashMenuProps) {
  const listbox = useRef<HTMLDivElement>(null);
  const activeIndex = options.findIndex(
    (option) => option.id === activeId && !option.disabled,
  );
  const activeOption = options[activeIndex];
  const activeDomId =
    activeOption && composerSlashOptionDomId(id, activeOption.id);

  useLayoutEffect(() => {
    if (activeIndex < 0 || !activeDomId) return;
    const row = listbox.current?.querySelector<HTMLElement>(
      `[id="${activeDomId}"]`,
    );
    const popup = listbox.current?.closest<HTMLElement>(
      ".work-markdown-picker",
    );
    if (!row || !popup) return;
    // Follow the row inside the caret popup without scrolling the editor or page.
    const { top, bottom } = row.getBoundingClientRect();
    const viewportTop = popup.getBoundingClientRect().top + popup.clientTop;
    const topDelta = top - viewportTop;
    const bottomDelta = bottom - (viewportTop + popup.clientHeight);
    if (topDelta < 0 && bottomDelta < 0)
      popup.scrollTop += Math.max(topDelta, bottomDelta);
    else if (topDelta > 0 && bottomDelta > 0)
      popup.scrollTop += Math.min(topDelta, bottomDelta);
  }, [activeDomId, activeIndex]);

  return (
    <>
      <div
        ref={listbox}
        id={id}
        role="listbox"
        aria-label={label}
        className={grouped ? "grid w-88 max-w-full" : "grid"}
        onMouseDown={(event) => event.preventDefault()}
      >
        {groupOrder.map((group) => {
          const rows = options.filter((option) => option.group === group);
          if (!rows.length) return null;
          return (
            <fieldset key={group} className="m-0 grid min-w-0 border-0 p-0">
              <legend
                className={
                  grouped
                    ? "px-2 py-0.5 text-xs font-medium text-muted-foreground"
                    : "sr-only"
                }
              >
                {group}
              </legend>
              {rows.map((option) => (
                <SlashOptionRow
                  key={option.id}
                  domId={composerSlashOptionDomId(id, option.id)}
                  option={option}
                  active={option === activeOption}
                  onActiveChange={onActiveChange}
                />
              ))}
            </fieldset>
          );
        })}
      </div>
      {!options.length && <ComposerSlashEmpty />}
    </>
  );
}

export function ComposerSlashEmpty() {
  return (
    <EmptyTitle role="status" className="px-2 py-3 text-center">
      No results
    </EmptyTitle>
  );
}
