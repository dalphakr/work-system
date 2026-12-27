import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuShortcut } from "@work-system/ui/components/ui/dropdown-menu";
import { Input } from "@work-system/ui/components/ui/input";
import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Command, Controls } from "./commands";

function Icon({ name }: { name: Command["icon"] | "down" }) {
  return (
    <svg
      aria-hidden="true"
      className={name === "down" ? "size-4 opacity-60" : "size-4"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "down" && <path d="m6 9 6 6 6-6" />}
      {name === "layout" && (
        <path d="M3 3h6v18H3zM13 3h8v7h-8zM13 14h8v7h-8z" />
      )}
      {name === "rows" && (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M3 12h18" />
        </>
      )}
      {name === "portrait" && (
        <rect x="5" y="2" width="14" height="20" rx="2" />
      )}
      {name === "book" && (
        <path d="M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15" />
      )}
      {name === "rotate" && (
        <path d="M4 10V6q0-2 2-2h6m-3-3 3 3-3 3m7-3h2q2 0 2 2v12q0 2-2 2H6q-2 0-2-2v-4" />
      )}
      {(name === "find" || name === "zoomIn" || name === "zoomOut") && (
        <>
          <circle cx="10.5" cy="10.5" r="7.5" />
          <path d="m16 16 5 5" />
          {name !== "find" && <path d="M7.5 10.5h6" />}
          {name === "zoomIn" && <path d="M10.5 7.5v6" />}
        </>
      )}
    </svg>
  );
}

// The sandbox is an opaque nested frame. Anchor to the local button and
// keep the popup outside the scrolling toolbar without consulting parent frames.
function Menu({ items, percent }: { items: Command[]; percent?: number }) {
  const view = percent === undefined;
  const title = view ? "View" : "Zoom";
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const end = useRef(false);
  useLayoutEffect(() => {
    const button = trigger.current;
    const menu = panel.current;
    if (!open || !button || !menu) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const left = view ? rect.left : rect.right - menu.offsetWidth;
      menu.style.left = `${Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.bottom = `${innerHeight - rect.top + 6}px`;
      menu.style.maxHeight = `${Math.max(0, rect.top - 14)}px`;
    };
    place();
    const entries = Array.from(menu.querySelectorAll("button"));
    entries.at(end.current ? -1 : 0)?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !button.contains(event.target) &&
        !menu.contains(event.target)
      )
        setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", close);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", place);
    };
  }, [open, view]);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={
          view
            ? "w-11 gap-1 px-1"
            : "w-17 justify-between px-2 font-normal tabular-nums"
        }
        onClick={() => {
          end.current = false;
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          end.current = event.key === "ArrowUp";
          setOpen(true);
        }}
      >
        {view ? <Icon name="layout" /> : `${percent}%`} <Icon name="down" />
      </Button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="menu"
            aria-label={title}
            data-slot="dropdown-menu-content"
            className="fixed z-50 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-border"
            style={{ width: view ? 232 : 184 }}
            onKeyDown={(event) => {
              const entries = Array.from(
                event.currentTarget.querySelectorAll("button"),
              );
              const index =
                document.activeElement instanceof HTMLButtonElement
                  ? entries.indexOf(document.activeElement)
                  : -1;
              if (event.key === "Tab") {
                close();
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
                return;
              }
              if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? entries.length - 1
                    : index + (event.key === "ArrowUp" ? -1 : 1);
              entries[(next + entries.length) % entries.length]?.focus();
            }}
          >
            {items.map((item) => (
              <Fragment key={item.id}>
                {item.separator && (
                  <div className="-mx-1 my-1 h-px bg-border" />
                )}
                <button
                  type="button"
                  tabIndex={-1}
                  {...(item.checked === undefined
                    ? { role: "menuitem" }
                    : {
                        role: "menuitemcheckbox",
                        "aria-checked": item.checked,
                      })}
                  className="relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    close();
                    item.run();
                  }}
                >
                  {item.icon && <Icon name={item.icon} />}
                  <span>{item.label}</span>
                  {item.shortcut && (
                    <DropdownMenuShortcut>{item.shortcut}</DropdownMenuShortcut>
                  )}
                  {item.checked && (
                    <svg
                      aria-hidden="true"
                      className="absolute right-2 size-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="m5 12 4 4 10-10" />
                    </svg>
                  )}
                </button>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

function ZoomStep({ item }: { item: Command }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={item.label}
      title={item.label}
      disabled={item.disabled}
      onClick={() => item.run()}
    >
      <Icon name={item.icon} />
    </Button>
  );
}

// Attachments and pinned files don't have a project file menu. Keep the same
// compact controls and expose the remaining read actions in View there.
export function Toolbar({
  tools,
  beside,
  fallback,
}: {
  tools: Controls;
  beside: boolean;
  fallback: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  const counter = tools.page.counter;
  if (!counter) return null;
  const items = fallback
    ? [
        ...tools.view,
        { ...tools.rotate, separator: true },
        { ...tools.find, checked: undefined },
      ]
    : tools.view;
  return (
    <div
      className="pdf-controls absolute inset-x-0 bottom-4 z-10 mx-auto flex w-max items-center gap-1 rounded-lg bg-popover p-1 shadow-md ring-1 ring-border"
      data-beside={beside}
      role="toolbar"
      aria-label="Page and zoom"
    >
      <Menu items={items} />
      <span className="mx-0.5 h-5 border-l" />
      <div className="mx-1 flex shrink-0 items-center gap-1.5 text-sm tabular-nums">
        <Input
          aria-label="Page"
          inputMode="numeric"
          className="h-7 w-9 rounded-md px-1 text-center"
          value={draft ?? counter.current}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              !["Enter", "Escape"].includes(event.key)
            )
              return;
            event.preventDefault();
            const text = event.currentTarget.value.trim();
            if (event.key === "Enter" && /^-?\d+$/.test(text))
              tools.page.run(
                Math.max(1, Math.min(counter.total, Number(text))),
              );
            event.currentTarget.blur();
          }}
        />
        <span className="whitespace-nowrap text-muted-foreground">
          / {counter.total}
        </span>
      </div>
      <span className="mx-0.5 h-5 border-l" />
      <ZoomStep item={tools.out} />
      <Menu items={tools.zoom} percent={tools.percent} />
      <ZoomStep item={tools.into} />
    </div>
  );
}
