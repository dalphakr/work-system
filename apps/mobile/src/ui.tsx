import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronLeftIcon,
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
  isValidElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { messageOf } from "./api";
import { type MenuEntry, useAppleBar } from "./ios";
import { appleUI, native } from "./native";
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
      <Icon aria-hidden size={20} />
    </button>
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
  const { api } = useApp();
  const image = useQuery({
    queryKey: ["avatar", url],
    queryFn: ({ signal }) =>
      native<string>("avatar", { origin: api.origin, path: url }, signal),
    enabled: !!url && /^\/api\/avatars\/[\w-]+(?:\?v=[\da-f]+)?$/.test(url),
    staleTime: Infinity,
  });
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => Array.from(s)[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="m-avatar"
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.38) }}
    >
      {image.data && image.isSuccess ? (
        <img src={image.data} alt="" />
      ) : (
        initials || "?"
      )}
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
}: {
  error: unknown;
  retry?: () => void;
}) {
  if (!error) return null;
  return (
    <div role="alert" className="m-problem">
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
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  children?: ReactNode;
  empty?: string | false;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError)
    return <Problem error={query.error} retry={() => void query.refetch()} />;
  return empty ? <Empty>{empty}</Empty> : children;
}
export function Empty({
  children,
  icon: Icon,
}: {
  children: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="m-empty">
      {Icon && <Icon size={25} />}
      {children}
    </div>
  );
}

export function Filter({
  value,
  onChange,
  placeholder = "Search",
  initial = false,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  initial?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (initial) ref.current?.focus();
  }, [initial]);
  return (
    <div className="m-filter">
      <SearchIcon size={17} aria-hidden />
      <input
        ref={ref}
        value={value}
        type="search"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <IconButton
          label="Clear search"
          icon={XIcon}
          onClick={() => {
            onChange("");
            ref.current?.focus();
          }}
        />
      )}
    </div>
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
export function Header({
  title,
  context,
  icon: Icon,
  action,
  onBack,
  onTitle,
  menu,
}: {
  title: string;
  context?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  onBack?: () => void;
  onTitle?: () => void;
  menu?: MenuEntry[][];
}) {
  const { back } = useApp();
  const control = isValidElement<{
    label?: string;
    "aria-label"?: string;
    disabled?: boolean;
    onClick?: () => void;
  }>(action)
    ? action.props
    : undefined;
  const name = control?.label ?? control?.["aria-label"] ?? "More";
  useAppleBar({
    title,
    subtitle: context,
    back: onBack ?? back,
    tap: onTitle,
    action: control
      ? {
          title: name,
          image: symbols[name] ?? "ellipsis",
          disabled: control.disabled,
          run: control.onClick,
          menu,
        }
      : undefined,
  });
  if (appleUI) return null;
  const label = (
    <>
      {context && <small>{context}</small>}
      <span>
        {Icon && <Icon size={16} />}
        <span>{title}</span>
      </span>
    </>
  );
  return (
    <header className="m-header">
      <IconButton
        label="Back"
        icon={ChevronLeftIcon}
        onClick={onBack ?? back}
      />
      {onTitle ? (
        <button className="m-header-title" onClick={onTitle} type="button">
          {label}
        </button>
      ) : (
        <h1 className="m-header-title">{label}</h1>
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
    const el = ref.current;
    if (!el || customScroll) return;
    el.scrollTop = scroll.get(entryId) ?? 0;
    return () => {
      scroll.set(entryId, el.scrollTop);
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

export type SheetContent = { title: string; body: ReactNode; large?: boolean };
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
    el.showModal();
    return () => el.close();
  }, []);
  const sheet = sheets.at(-1);
  if (!sheet) return null;
  return (
    <dialog
      className="m-sheet"
      ref={layer}
      aria-labelledby="m-sheet-title"
      onKeyDown={(event) => {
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
          e.clientY < e.currentTarget.getBoundingClientRect().top
        )
          close();
      }}
    >
      <div className="m-sheet-panel" data-large={sheet.large || undefined}>
        <div
          className="m-sheet-grab"
          onPointerDown={(e) => {
            grab.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={(e) => {
            if (grab.current !== undefined && e.clientY - grab.current > 55)
              back();
            grab.current = undefined;
          }}
        >
          <span />
        </div>
        <header>
          {sheets.length > 1 && (
            <IconButton label="Back" icon={ArrowLeftIcon} onClick={back} />
          )}
          <h2 id="m-sheet-title">{sheet.title}</h2>
          <IconButton label="Close" icon={XIcon} onClick={close} />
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
    <div className="m-form">
      <p>{description}</p>
      <Problem error={error} />
      <div className="m-footer-actions">
        <button
          className="m-outline"
          type="button"
          onClick={close}
          disabled={pending}
        >
          Cancel
        </button>
        <button
          className={danger ? "m-danger" : "m-primary"}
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
