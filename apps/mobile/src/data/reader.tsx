import { type UseQueryResult, useQueryClient } from "@tanstack/react-query";
import type { DataChannelAddress } from "@work-system/protocol/data-channels";
import {
  ArrowLeftIcon,
  CheckIcon,
  CircleAlertIcon,
  EllipsisVerticalIcon,
  type LucideIcon,
  MessageCircleIcon,
  RotateCwIcon,
  WifiOffIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { RequestError, unavailable } from "../api";
import { type MenuEntry, useAppleBar } from "../ios";
import { appleUI } from "../native";
import { useReaderDiscussion } from "../reader-discussion";
import { IconButton, Page, Problem } from "../ui";
import { useApp } from "../workspace";

// A retry after access is restored must recheck canPost independently.
// A visible database is not evidence of permission to start a discussion.
export function useDataDiscussion(data: DataChannelAddress, enabled = true) {
  const cache = useQueryClient();
  const target = { kind: "data" as const, data };
  const discussion = useReaderDiscussion(enabled ? target : undefined);
  const refreshDiscussion = () =>
    void cache.invalidateQueries({
      queryKey: ["chat", "discussion", target],
      exact: true,
    });
  return { discussion, refreshDiscussion };
}

export type MenuItem = MenuEntry & {
  icon?: LucideIcon;
  subtitle?: string;
  code?: boolean;
  run: () => void;
};
export function MenuRows({ groups }: { groups: MenuItem[][] }) {
  const ui = useApp();
  return (
    <>
      {groups.map((group, i) => (
        <div className="dr-menu" key={i}>
          {group.map(
            (
              { title, subtitle, code, icon: Icon, disabled, selected, run },
              index,
            ) => (
              <button
                type="button"
                key={index}
                className="f-menu-row"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => {
                  ui.back();
                  run();
                }}
              >
                {Icon && <Icon size={20} strokeWidth={1.75} aria-hidden />}
                <span>
                  {title}
                  {subtitle && (
                    <small>{code ? <code>{subtitle}</code> : subtitle}</small>
                  )}
                </span>
                {selected && (
                  <CheckIcon size={20} strokeWidth={1.75} aria-hidden />
                )}
              </button>
            ),
          )}
        </div>
      ))}
    </>
  );
}

export function ReaderBar({
  fixedHeader,
  title,
  context,
  discussion,
  menu,
  back,
}: {
  title: string;
  context?: string;
  fixedHeader?: boolean;
  discussion?: ReturnType<typeof useReaderDiscussion>;
  menu?: { label: string; groups: MenuItem[][]; subtitle?: string };
  back?: () => void;
}) {
  const ui = useApp();
  const label =
    discussion?.label.replace(/^Comments/, "Discussion") ?? "Discussion";
  const goBack = back ?? ui.back;
  useAppleBar({
    title,
    fixedHeader,
    subtitle: context,
    back: goBack,
    actions: [
      ...(discussion
        ? [
            {
              title: label,
              image: "bubble.left",
              count: discussion.count,
              run: discussion.open,
            },
          ]
        : []),
      ...(menu
        ? [
            {
              title: menu.label,
              menuTitle: title,
              image: "ellipsis",
              menu: menu.groups,
            },
          ]
        : []),
    ],
  });
  if (appleUI) return null;
  const chars = Array.from(title);
  const tail = chars.length > 24 ? chars.slice(-19).join("") : "";
  return (
    <header className="f-appbar">
      <IconButton
        className="ab-btn"
        label="Back"
        icon={ArrowLeftIcon}
        onClick={goBack}
      />
      <h1
        className="ab-title"
        aria-label={[title, context].filter(Boolean).join(", ")}
      >
        <b>
          {tail ? (
            <span className="dr-title">
              <span>{title.slice(0, -tail.length)}</span>
              <span>{tail}</span>
            </span>
          ) : (
            <span>{title}</span>
          )}
        </b>
        {context && <small>{context}</small>}
      </h1>
      {discussion && (
        <button
          className="ab-btn fr-comments"
          type="button"
          aria-label={label}
          onClick={discussion.open}
        >
          <MessageCircleIcon size={20} strokeWidth={1.75} aria-hidden />
          {!!discussion.count && (
            <span aria-hidden>
              {discussion.count > 99 ? "99+" : discussion.count}
            </span>
          )}
        </button>
      )}
      {menu && (
        <IconButton
          className="ab-btn"
          label={menu.label}
          icon={EllipsisVerticalIcon}
          onClick={() =>
            ui.show(title, <MenuRows groups={menu.groups} />, {
              subtitle: menu.subtitle,
            })
          }
        />
      )}
    </header>
  );
}

export function Skeleton({
  label,
  widths = [46, 62, 38, 54, 70, 42, 58, 34],
  shape,
  oneLine = false,
}: {
  label: string;
  widths?: number[];
  shape?: "field" | "text";
  oneLine?: boolean;
}) {
  return (
    <div role="status" aria-label={label}>
      {widths.map((w, i) => (
        <div
          key={i}
          className="dr-skeleton"
          data-shape={shape}
          data-single={oneLine || undefined}
          aria-hidden
        >
          {!shape && <i />}
          <div>
            <i
              style={{
                width: `${shape === "field" ? Math.round(w * 0.5) : w}%`,
              }}
            />
            {!oneLine && (
              <i
                style={{
                  width: `${shape === "field" ? w : Math.round(w * 0.6)}%`,
                }}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DataState({
  title,
  icon: Icon,
  text,
  action,
  alert = false,
  center = false,
}: {
  title: string;
  icon: LucideIcon;
  text?: ReactNode;
  action?: ReactNode;
  alert?: boolean;
  center?: boolean;
}) {
  return (
    <div
      className="dr-state"
      data-center={center || undefined}
      role={alert ? "alert" : "status"}
    >
      <Icon aria-hidden size={24} strokeWidth={1.75} />
      <b>{title}</b>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

type Lookup = Pick<
  UseQueryResult,
  "error" | "isFetching" | "isPending" | "refetch"
>;

// A missing resource and lost visibility can produce the same response.
// Keep the failed observer in place when a first-load retry clears its error.
export function useLookupFailure(
  kind: "Database" | "Schema" | "Table" | "Row" | "Entity" | "Metric view",
  ...reads: (Lookup | undefined)[]
) {
  const [last, remember] = useState(-1);
  const previous = reads[last];
  const index =
    previous?.isFetching && previous.isPending
      ? last
      : reads.findIndex((read) => {
          const error = read?.error;
          return (
            error instanceof RequestError &&
            error.code !== "unauthenticated" &&
            (error.status === 403 || error.status === 404)
          );
        });
  if (index !== last) remember(index);
  const read = reads[index];
  if (!read) return null;
  const { isFetching, refetch } = read;
  return (
    <Page className="dr-recovery" header={<ReaderBar title={kind} />}>
      <DataState
        alert
        center
        icon={CircleAlertIcon}
        title={`Couldn't load this ${kind.toLowerCase()}`}
        text={
          <>
            If retrying doesn't help, ask <span>a database admin</span> to check
            your access.
          </>
        }
        action={
          <button
            type="button"
            className="dr-button"
            aria-disabled={isFetching}
            aria-busy={isFetching}
            onClick={() => {
              if (!isFetching) void refetch({ cancelRefetch: false });
            }}
          >
            <RotateCwIcon size={16} strokeWidth={1.75} aria-hidden />
            Try again
          </button>
        }
      />
    </Page>
  );
}

export function DataFailure({
  error,
  noun,
  retry,
  center,
}: {
  error: unknown;
  noun: string;
  retry: () => void;
  center?: boolean;
}) {
  const offline = !(error instanceof RequestError) || error.status === 0;
  if (unavailable(error)) return <Problem error={error} retry={retry} />;
  return (
    <DataState
      alert
      center={center}
      icon={offline ? WifiOffIcon : CircleAlertIcon}
      title={`Couldn't load ${noun}`}
      text={
        offline
          ? "Can't reach the server."
          : "The database didn't respond in time."
      }
      action={
        <button className="dr-button" type="button" onClick={retry}>
          <RotateCwIcon size={16} aria-hidden />
          Try again
        </button>
      }
    />
  );
}
