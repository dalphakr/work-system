import { CircleAlertIcon, type LucideIcon, RotateCwIcon } from "lucide-react";
import { type ReactNode, type RefObject, useLayoutEffect } from "react";
import { messageOf } from "./api";
import { withFailureTitle } from "./failure-text";

/** Tie the pressed tint to the lifetime of the sheet, including system Back. */
export function HeldRow({
  source,
  children,
  titled = false,
}: {
  source: RefObject<HTMLElement | null>;
  children: ReactNode;
  titled?: boolean;
}) {
  useLayoutEffect(() => {
    const row = source.current;
    row?.setAttribute("data-held", "");
    return () => row?.removeAttribute("data-held");
  }, [source]);
  return (
    <div className={titled ? undefined : "f-context-actions"}>{children}</div>
  );
}

export function EmptyList({
  icon: Icon,
  title,
  children,
  action,
  fill,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  fill?: boolean;
}) {
  return (
    <div className="f-empty" role="status" data-fill={fill || undefined}>
      <Icon size={24} aria-hidden strokeWidth={1.75} />
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
export function LoadError({
  title,
  error,
  retry,
  fill,
}: {
  title: string;
  error: unknown;
  retry: () => unknown;
  fill?: boolean;
}) {
  const message = withFailureTitle(title, messageOf(error));
  const action = (
    <button
      className="f-btn outlined"
      type="button"
      onClick={() => void retry()}
    >
      <RotateCwIcon size={16} aria-hidden />
      Try again
    </button>
  );
  if (fill) {
    const detail = message.slice(title.length).trimStart();
    return (
      <div className="f-empty" role="alert" data-fill>
        <CircleAlertIcon aria-hidden size={24} strokeWidth={1.75} />
        <b>{title}</b>
        {detail && <p>{detail}</p>}
        {action}
      </div>
    );
  }
  return (
    <div className="f-problem" role="alert">
      <span className="slot">
        <CircleAlertIcon aria-hidden size={20} strokeWidth={1.75} />
      </span>
      <span>{message}</span>
      {action}
    </div>
  );
}
export function Skeleton({
  widths,
  label,
  lead = "icon",
  child = false,
  single = false,
}: {
  widths: number[];
  label: string;
  lead?: "icon" | "avatar";
  child?: boolean;
  single?: boolean;
}) {
  return (
    <div role="status" aria-busy="true">
      <span className="f-sr">{label}</span>
      {widths.map((width, i) => (
        <div
          key={width}
          aria-hidden
          className={
            single
              ? `f-row${child && i > 0 ? " child" : ""}`
              : `f-row2${lead === "avatar" ? " line" : ""}`
          }
        >
          {lead === "icon" ? (
            <span className="slot">
              <i className="f-skel icon" />
            </span>
          ) : (
            <i
              className="f-skel circle"
              style={{ width: 40, height: 40, flex: "none" }}
            />
          )}
          {single ? (
            <i className="f-skel" style={{ width }} />
          ) : (
            <span className="text" style={{ gap: 10 }}>
              <i className="f-skel" style={{ width }} />
              <i
                className="f-skel"
                style={{
                  width: lead === "icon" ? "70%" : `${60 + ((i * 13) % 30)}%`,
                }}
              />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function Unread({
  value,
  badge = false,
}: {
  value: number;
  badge?: boolean;
}) {
  return value > 0 ? (
    <span className={badge ? "f-count" : "f-num"}>
      {value > 99 ? "99+" : value}
    </span>
  ) : null;
}

export function MenuRow({
  icon: Icon,
  label,
  action,
  danger,
  detail,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  action: () => void;
  danger?: boolean;
  detail?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="f-menu-row"
      data-danger={danger || undefined}
      disabled={disabled}
      onClick={action}
    >
      <Icon size={20} aria-hidden strokeWidth={1.75} />
      <span>{label}</span>
      {detail && <em>{detail}</em>}
    </button>
  );
}
