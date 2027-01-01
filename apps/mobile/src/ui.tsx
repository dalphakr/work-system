import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  type LucideIcon,
  RotateCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  isValidElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { messageOf } from "./api";
import { useFileNameFit } from "./file-card-name";
import { type MenuEntry, useAppleBar } from "./ios";
import { appleUI, native } from "./native";
import { useLargeReaderText } from "./reader-text";
import { useApp } from "./workspace";

export function IconButton({
  label,
  icon: Icon,
  className = "",
  ...props
}: {
  label: string;
  icon: LucideIcon;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`m-icon ${className}`}
      aria-label={label}
      {...props}
    >
      <Icon aria-hidden size={20} strokeWidth={1.75} />
    </button>
  );
}

export function useAvatarData(url?: string | null) {
  const { api } = useApp();
  const image = useQuery({
    enabled: !!url && /^\/api\/avatars\/[\w-]+(?:\?v=[\da-f]+)?$/.test(url),
    queryKey: ["avatar", url],
    queryFn: ({ signal }) =>
      native<string>("avatar", { origin: api.origin, path: url }, signal),
    staleTime: Infinity,
  });
  return image.isSuccess ? image.data : undefined;
}

function AvatarImage({ url, initials }: { url: string; initials: string }) {
  const data = useAvatarData(url);
  return data ? <img src={data} alt="" /> : initials;
}

export function avatarInitials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => Array.from(s)[0])
      .join("")
      .toUpperCase() || "?"
  );
}

export function Avatar({
  name,
  url,
  size = 32,
}: {
  name: string;
  url?: string | null;
  size?: number;
}) {
  const initials = avatarInitials(name);
  return (
    <span
      aria-hidden="true"
      className="f-avatar person"
      style={{ "--size": `${size}px` } as CSSProperties}
    >
      {url ? <AvatarImage url={url} initials={initials} /> : initials}
    </span>
  );
}

export function Row({
  label,
  icon: Icon,
  prefix,
  detail,
  trail,
  selected,
  danger,
  arrow = false,
  muted = false,
  className = "",
  ...props
}: {
  label: ReactNode;
  icon?: LucideIcon;
  prefix?: ReactNode;
  detail?: ReactNode;
  trail?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  arrow?: boolean;
  muted?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "prefix">) {
  return (
    <button
      type="button"
      className={`m-row ${className}`}
      data-danger={danger || undefined}
      data-muted={muted || undefined}
      aria-current={selected || undefined}
      {...props}
    >
      {prefix}
      {Icon && <Icon aria-hidden size={17} />}
      <span className="m-row-label">
        <span>{label}</span>
        {detail && <small>{detail}</small>}
      </span>
      {trail}
      {selected ? (
        <CheckIcon aria-hidden size={16} />
      ) : arrow ? (
        <ChevronRightIcon aria-hidden className="dim" size={16} />
      ) : null}
    </button>
  );
}

export function Group({
  title,
  action,
  children,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="m-group">
      {title && (
        <div className="m-group-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Count({ value }: { value: number }) {
  return value > 0 ? (
    <span className="m-count">{value > 99 ? "99+" : value}</span>
  ) : null;
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="m-loading" role="status">
      <LoaderCircleIcon className="spin" aria-hidden size={18} />
      {label}
    </div>
  );
}
export function Problem({
  error,
  retry,
  fill,
}: {
  error: unknown;
  retry?: () => void;
  fill?: boolean;
}) {
  if (!error) return null;
  return (
    <div role="alert" className="m-problem" data-fill={fill || undefined}>
      <CircleAlertIcon aria-hidden size={16} />
      <span>{messageOf(error)}</span>
      {retry && (
        <button type="button" className="m-outline" onClick={retry}>
          <RotateCwIcon size={15} /> Try again
        </button>
      )}
    </div>
  );
}
export function State({
  query,
  children,
  empty,
  fill,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  children?: ReactNode;
  empty?: string | false;
  fill?: boolean;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError)
    return (
      <Problem
        fill={fill}
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  return empty ? <Empty fill={fill}>{empty}</Empty> : children;
}
export function Empty({
  children,
  icon: Icon,
  fill,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  fill?: boolean;
}) {
  return (
    <div className="m-empty" data-fill={fill || undefined}>
      {Icon && <Icon size={25} />}
      {fill && typeof children === "string" ? (
        <span>{children}</span>
      ) : (
        children
      )}
    </div>
  );
}

export function Filter({
  value,
  onChange,
  placeholder = "Search",
  enterKeyHint = "search",
  initial = false,
  label,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  initial?: boolean;
  enterKeyHint?: "search" | "done";
  label?: string;
  onSubmit?: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (initial) ref.current?.focus();
  }, [initial]);
  const ios = document.documentElement.dataset.platform === "ios";
  return (
    <div className="f-searchrow" data-active={!!value || undefined}>
      <div
        className="f-search m-focus-field"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            ref.current?.focus();
          }
        }}
      >
        <SearchIcon size={ios ? 17 : 20} aria-hidden />
        <input
          ref={ref}
          value={value}
          type="search"
          enterKeyHint={enterKeyHint}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label={label ?? placeholder}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229 &&
              (onSubmit || enterKeyHint === "done")
            ) {
              e.preventDefault();
              onSubmit?.();
              e.currentTarget.blur();
            }
          }}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        {value && (
          <button
            type="button"
            className="f-iconbtn"
            aria-label="Clear search"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              ref.current?.focus();
            }}
          >
            {ios ? (
              <span className="xcirc">
                <XIcon size={11} strokeWidth={3} aria-hidden />
              </span>
            ) : (
              <XIcon size={20} aria-hidden />
            )}
          </button>
        )}
      </div>
      {ios && (
        <button
          type="button"
          className="f-cancel"
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            onChange("");
            ref.current?.blur();
            e.currentTarget.blur();
          }}
        >
          Cancel
        </button>
      )}
    </div>
  );
}
export function BrowsePage({
  kind,
  context,
  action,
  filter,
  onFilter,
  archived,
  onArchive,
  children,
}: {
  kind: "channel" | "project";
  context?: string;
  action?: ReactNode;
  filter: string;
  onFilter: (value: string) => void;
  archived: boolean;
  onArchive: (value: boolean) => void;
  children: ReactNode;
}) {
  const { api } = useApp();
  // Native text scaling updates the root font size, including while browsing.
  const large = useLargeReaderText(true, false, 22);
  return (
    <Page
      header={
        <>
          <Header title={`Browse ${kind}s`} context={context} action={action} />
          <div
            className={
              kind === "project"
                ? "page-head tight project-filter"
                : "page-head tight"
            }
          >
            <Filter
              value={filter}
              placeholder={`Find a ${kind}`}
              onChange={onFilter}
            />
            <fieldset className="f-seg wide browse-segments" aria-label="Show">
              {["Active", "Archived"].map((s, i) => (
                <button
                  type="button"
                  key={s}
                  aria-pressed={archived === !!i}
                  onClick={() => onArchive(!!i)}
                >
                  {api.platform === "android" && archived === !!i && (
                    <CheckIcon size={18} aria-hidden />
                  )}
                  {s}
                </button>
              ))}
            </fieldset>
          </div>
        </>
      }
    >
      <section
        aria-label={kind === "project" ? "Projects" : "Channels"}
        data-text={large ? "large" : undefined}
      >
        {children}
      </section>
    </Page>
  );
}

export function useDebounced(value: string, delay = 240) {
  const [text, setText] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setText(value), delay);
    return () => clearTimeout(handle);
  }, [value, delay]);
  return text;
}

const symbols: Record<string, string> = {
  "Create a channel": "plus",
  "Refresh files": "arrow.clockwise",
  Search: "magnifyingglass",
  "Search filters": "line.3.horizontal.decrease",
  Filter: "line.3.horizontal.decrease",
  "Table options": "ellipsis",
  "Show discussion": "bubble.left",
};
// Keep both ends of file and data names while retaining a single accessible title.
export function ReaderTitle({ text }: { text: string }) {
  const { element, parts } = useFileNameFit(text);
  return (
    <span ref={element} className="ab-reader-name" dir="auto">
      {parts.at ? (
        <>
          <span>{text.slice(0, parts.at)}</span>
          <span>{text.slice(parts.at)}</span>
        </>
      ) : (
        text
      )}
    </span>
  );
}
export function Header({
  title,
  middleTitle,
  context,
  fixedHeader,
  icon: Icon,
  action,
  onBack,
  cancel,
  onTitle,
  menuTitle,
  menu,
}: {
  title: string;
  context?: string;
  middleTitle?: boolean;
  fixedHeader?: boolean;
  icon?: LucideIcon;
  action?: ReactNode;
  onBack?: () => void;
  cancel?: boolean;
  onTitle?: () => void;
  menuTitle?: string;
  menu?: MenuEntry[][];
}) {
  const { back } = useApp();
  const control = isValidElement<{
    label?: string;
    children?: ReactNode;
    "aria-label"?: string;
    disabled?: boolean;
    onClick?: () => void;
  }>(action)
    ? action.props
    : undefined;
  const name =
    control?.label ??
    control?.["aria-label"] ??
    (typeof control?.children === "string" ? control.children : "More");
  useAppleBar({
    title,
    middleTitle,
    fixedHeader,
    subtitle: context,
    back: onBack ?? back,
    cancel,
    tap: onTitle,
    action: control
      ? {
          title: name,
          image:
            symbols[name] ??
            (typeof control.children === "string" ? undefined : "ellipsis"),
          disabled: control.disabled,
          run: control.onClick,
          menuTitle,
          menu,
        }
      : undefined,
  });
  if (appleUI) return null;
  const label = (
    <>
      <b>
        {Icon && <Icon size={16} aria-hidden />}
        {middleTitle ? <ReaderTitle text={title} /> : <span>{title}</span>}
      </b>
      {context && (
        <small>{middleTitle ? <ReaderTitle text={context} /> : context}</small>
      )}
    </>
  );
  return (
    <header className="f-appbar">
      <IconButton
        className="ab-btn"
        label={cancel ? "Cancel" : "Back"}
        icon={cancel ? XIcon : ArrowLeftIcon}
        onClick={onBack ?? back}
      />
      {onTitle ? (
        <button className="ab-title" type="button" onClick={onTitle}>
          {label}
        </button>
      ) : (
        <h1 className="ab-title">{label}</h1>
      )}
      {action}
    </header>
  );
}

export function Page({
  children,
  header,
  footer,
  className = "",
  scrollRef,
  onScroll,
  customScroll = false,
}: {
  children: ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
  className?: string;
  scrollRef?: RefObject<HTMLDivElement | null>;
  onScroll?: (el: HTMLDivElement) => void;
  customScroll?: boolean;
}) {
  const { entryId, scroll } = useApp();
  const own = useRef<HTMLDivElement>(null);
  const ref = scrollRef ?? own;
  useLayoutEffect(() => {
    const list = ref.current;
    if (!appleUI || !list?.matches(".m-shell[data-root] > .m-page > .m-scroll"))
      return;
    // The viewport changes when UIKit moves the shared web view between tabs.
    // Compute both edges from this list, including the first frame after layout.
    let previous = -1;
    let previousStart = -1;
    const update = () => {
      const extent = Math.max(0, list.scrollHeight - list.clientHeight);
      const top = Math.min(extent, Math.max(0, list.scrollTop));
      const start = Math.min(top / 12, 1);
      if (previousStart !== start) {
        previousStart = start;
        list.style.setProperty("--list-start", String(start));
      }
      const next = Math.min(1, (extent - top) / 12);
      if (previous === next) return;
      previous = next;
      list.style.setProperty("--list-end", String(next));
    };
    const size = new ResizeObserver(update);
    const sync = () => {
      size.disconnect();
      size.observe(list);
      for (const row of list.children) size.observe(row);
      update();
    };
    const rows = new MutationObserver(sync);
    rows.observe(list, { childList: true });
    list.addEventListener("scroll", update, { passive: true });
    sync();
    return () => {
      size.disconnect();
      rows.disconnect();
      list.removeEventListener("scroll", update);
      list.style.removeProperty("--list-start");
      list.style.removeProperty("--list-end");
    };
  }, [ref, entryId]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || customScroll) return;
    const saved = scroll.get(entryId) ?? 0;
    el.scrollTop = saved;
    // After a tab switch the list may initially contain only a loading row.
    // Keep the saved offset until the rows arrive, unless the user takes over.
    if (saved - el.scrollTop < 1)
      return () => {
        scroll.set(entryId, el.scrollTop);
      };
    const stop = new AbortController();
    const size = new ResizeObserver(restore);
    const rows = new MutationObserver(track);
    function done() {
      size.disconnect();
      rows.disconnect();
      stop.abort();
    }
    function restore() {
      if (stop.signal.aborted || !el) return;
      el.scrollTop = saved;
      if (saved - el.scrollTop < 1) done();
    }
    function track() {
      if (stop.signal.aborted || !el) return;
      size.disconnect();
      size.observe(el);
      for (const child of el.children) size.observe(child);
      restore();
    }
    for (const kind of ["pointerdown", "wheel", "keydown"])
      el.addEventListener(kind, done, {
        capture: true,
        passive: true,
        signal: stop.signal,
      });
    rows.observe(el, { childList: true });
    track();
    return () => {
      scroll.set(entryId, stop.signal.aborted ? el.scrollTop : saved);
      done();
    };
  }, [entryId, ref, scroll, customScroll]);
  return (
    <div className={`m-page ${className}`}>
      {header}
      <div
        ref={ref}
        className="m-scroll"
        onScroll={(e) => onScroll?.(e.currentTarget)}
      >
        {children}
      </div>
      {footer}
    </div>
  );
}

export type SheetContent = {
  canDismiss?: () => boolean;
  title: string;
  body: ReactNode;
  grab?: ReactNode;
  large?: boolean;
  fullScreen?: boolean;
  dialog?: boolean;
  subtitle?: string;
};
export function Sheet({
  sheets,
  back,
  close,
}: {
  sheets: SheetContent[];
  back: () => void;
  close: () => void;
}) {
  const layer = useRef<HTMLDialogElement>(null);
  const grab = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    // Android WebView can ignore autofocus on <dialog> and focus its
    // first input. Keep search out of the initial focus traversal only.
    const picker = el.querySelector<HTMLElement>(
      ".m-sheet-body:not([hidden]) > .m-emoji-picker",
    );
    if (picker) picker.inert = true;
    try {
      el.showModal();
    } finally {
      if (picker) picker.inert = false;
    }
    // After typing, showModal() can transfer the editor's focus indicator
    // to the first command. Touch opened the sheet, not that command.
    if (
      document.documentElement.dataset.input === "touch" &&
      el.querySelector("button:focus:not([autofocus])")
    ) {
      el.focus({ preventScroll: true });
    }
    return () => el.close();
  }, []);
  const sheet = sheets.at(-1);
  const depth = sheets.length;
  useLayoutEffect(() => {
    const dialog = layer.current;
    const scroller = dialog?.querySelector<HTMLElement>(
      ".m-sheet-body:not([hidden])",
    );
    if (!dialog || !scroller) return;
    if (!scroller.contains(document.activeElement)) {
      // Keep touch focus on the dialog. Refocusing the grab button here
      // makes WebKit paint a keyboard outline immediately after a tap.
      const control =
        sheet?.grab &&
        document.documentElement.dataset.input === "keyboard" &&
        dialog.querySelector<HTMLButtonElement>(".m-sheet-grab > button");
      (control || dialog).focus({ preventScroll: true });
    }
    const sync = () =>
      scroller.classList.toggle(
        "fade-end",
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 2,
      );
    const size = new ResizeObserver(sync);
    size.observe(scroller);
    scroller.addEventListener("scroll", sync);
    return () => {
      size.disconnect();
      scroller.removeEventListener("scroll", sync);
    };
  }, [depth, sheet]);
  if (!sheet) return null;
  return (
    <dialog
      className={sheet.dialog ? "m-sheet f-dialog in" : "m-sheet"}
      data-full-screen={sheet.fullScreen || undefined}
      ref={layer}
      aria-labelledby="m-sheet-title"
      onKeyDown={(event) => {
        // WebKit can skip the first button when tabbing from a dialog.
        if (
          sheet.grab &&
          event.key === "Tab" &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          event.target === event.currentTarget
        ) {
          const button = event.currentTarget.querySelector<HTMLButtonElement>(
            ".m-sheet-grab > button",
          );
          if (button) {
            event.preventDefault();
            button.focus({ preventScroll: true });
          }
        }
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          back();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onClick={(e) => {
        if (
          e.target === layer.current &&
          (e.clientY < e.currentTarget.getBoundingClientRect().top ||
            e.clientY > e.currentTarget.getBoundingClientRect().bottom ||
            e.clientX < e.currentTarget.getBoundingClientRect().left ||
            e.clientX > e.currentTarget.getBoundingClientRect().right)
        )
          close();
      }}
    >
      <div className="m-sheet-panel" data-large={sheet.large || undefined}>
        <div
          className="m-sheet-grab"
          onPointerDown={(e) => {
            grab.current = e.clientY;
            // Capture on the button itself so a tap still clicks it after release.
            const target =
              sheet.grab && e.target instanceof Element
                ? e.target
                : e.currentTarget;
            target.setPointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            grab.current = undefined;
          }}
          onPointerUp={(e) => {
            if (grab.current !== undefined && e.clientY - grab.current > 55)
              back();
            grab.current = undefined;
          }}
        >
          {sheet.grab ?? <span />}
        </div>
        <header>
          {sheets.length > 1 && !sheet.dialog && (
            <IconButton label="Back" icon={ArrowLeftIcon} onClick={back} />
          )}
          <h2 id="m-sheet-title">
            {sheet.title}
            {sheet.subtitle && <small>{sheet.subtitle}</small>}
          </h2>
          {!sheet.dialog &&
            document.documentElement.dataset.platform !== "android" && (
              <IconButton label="Close" icon={XIcon} onClick={close} />
            )}
        </header>
        {sheets.map((panel, i) => (
          <section
            key={panel.title + i}
            className="m-sheet-body"
            hidden={panel !== sheet}
          >
            {panel.body}
          </section>
        ))}
      </div>
    </dialog>
  );
}

export function Confirm({
  description,
  action,
  danger = false,
  pending = false,
  error,
  onAccept,
}: {
  description: string;
  action: string;
  danger?: boolean;
  pending?: boolean;
  error?: unknown;
  onAccept: () => void;
}) {
  const { close } = useApp();
  return (
    <div className="f-confirm">
      <p>{description}</p>
      <Problem error={error} />
      <div className="dlg-actions">
        <button type="button" onClick={close} disabled={pending}>
          Cancel
        </button>
        <button
          data-danger={danger || undefined}
          type="button"
          onClick={onAccept}
          disabled={pending}
        >
          {action}
        </button>
      </div>
    </div>
  );
}
