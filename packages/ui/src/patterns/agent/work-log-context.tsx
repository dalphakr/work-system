import "./work-log-context.css";
import { Button } from "@work-system/ui/components/ui/button";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@work-system/ui/components/ui/code-block";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@work-system/ui/components/ui/trace";
import { cn } from "@work-system/ui/lib/utils";
import { DetailList } from "@work-system/ui/patterns/agent/work-log-details";
import { ThreadStatusBadge } from "@work-system/ui/patterns/thread/thread-parts";
import { BookOpenIcon, LockIcon } from "lucide-react";
import * as React from "react";

/** contextReceipt.mode. Missing modes have no label. */
export type WorkLogContextDelivery = "full" | "delta" | "rebuild";

/** contextReceipt.parts[part]. Counts only. */
export interface WorkLogContextPartCounts {
  asWritten: number;
  summarized: number;
  /** Private extracts and clipped posts. Shown as shortened. */
  abridged?: number;
  edited?: boolean;
  changesSinceEdit?: number;
}

/**
 * One delivered post, read from current data after the request is allowed. The run
 * keeps no names or text for it.
 */
export interface WorkLogContextSource {
  id: string;
  author?: string;
  /** First line of the post as it reads now. */
  firstLine: string;
  /** In contextReceipt.summarizedThreadIds. */
  summarized?: boolean;
  /** Only from abridgedThreadIds in the checked receipt. */
  shortened?: boolean;
  /** The viewer's own Private post. */
  private?: boolean;
  onOpen: () => void;
}

/**
 * What was sent, from contextReceipt.state and the explicit request.
 * available: the device can ask for it. checking: the request is checking access.
 * included: allowed for this request only. unavailable: refused, redacted, offline,
 * expired, or not recorded. error: the request didn't complete. elsewhere: another
 * device ran the Agent.
 */
export type WorkLogContextSent =
  | { state: "available" }
  | { state: "checking" }
  | {
      state: "included";
      /** The delivered text exactly as sent. Empty for a delta with nothing new. */
      text: string;
      sources: ReadonlyArray<WorkLogContextSource>;
      /** Delivered posts the viewer can't read now. Nothing else about them is shown. */
      unreadable: number;
    }
  | { state: "unavailable"; checked?: boolean }
  | { state: "error" }
  | { state: "elsewhere"; device?: string };

export interface WorkLogContextEntryProps {
  characters: number;
  delivery?: WorkLogContextDelivery;
  /** Built on this device without the server (04 13-5). */
  offline?: boolean;
  channelContextUpdatedAt?: string;
  eventCount?: number;
  /** contextReceipt.parts. Only the device that ran the Agent has them. */
  parts?: {
    earlier?: WorkLogContextPartCounts;
    body?: WorkLogContextPartCounts;
    replies?: WorkLogContextPartCounts;
  };
  /** contextReceipt.sharedOriginals.included */
  sharedOriginals?: number;
  /** Only from the numeric leftOutCount. */
  leftOut?: number;
  /** Safe source count, only when recorded. */
  sourceCount?: number;
  /** Leave it out for legacy and running runs. */
  sent?: WorkLogContextSent;
  /** Completed record with no stored text. Pending records are different. */
  textMissing?: boolean;
  onExpand?: () => void;
  onShowSent?: () => void;
  onHideSent?: () => void;
  defaultOpen?: boolean;
}

const deliveryLabels: Record<WorkLogContextDelivery, string | undefined> = {
  full: undefined,
  delta: "Changes only",
  rebuild: "Sent in full again",
};

function count(value: number, one: string, many: string) {
  return value === 1 ? `1 ${one}` : `${value.toLocaleString("en-US")} ${many}`;
}

// Forms describe the sources in this part. Changes overlap those sources.
function partValue(part?: WorkLogContextPartCounts) {
  if (!part) return undefined;
  const forms = [
    part.asWritten && count(part.asWritten, "as written", "as written"),
    part.summarized && count(part.summarized, "summarized", "summarized"),
    part.abridged && count(part.abridged, "shortened", "shortened"),
  ].filter(Boolean);
  const change = part.changesSinceEdit;
  if (!part.edited && !forms.length && !change) return undefined;
  return (
    <>
      {forms.length > 1 ? (
        <span className="flex flex-wrap gap-x-3">
          {forms.map((form, index) => (
            <span className="whitespace-nowrap" key={String(form)}>
              {part.edited && index === 0 ? "Edited · " : ""}
              {form}
            </span>
          ))}
        </span>
      ) : (
        [part.edited && "Edited", ...forms].filter(Boolean).join(" · ")
      )}
      {Boolean(change) && (
        <span className="block text-xs text-muted-foreground">
          {count(change ?? 0, "change since edit", "changes since edit")}
        </span>
      )}
    </>
  );
}

/**
 * The Context row of a work log (04 3-6, 8-11). The row and its detail hold counts
 * only. What was sent opens on request and is checked against the viewer's access
 * each time.
 */
export function WorkLogContextEntry(props: WorkLogContextEntryProps) {
  const [disclosure, setDisclosure] = React.useState<
    "initial" | "open" | "closed"
  >(props.defaultOpen ? "initial" : "closed");
  const open = disclosure !== "closed";
  const delivery = props.delivery && deliveryLabels[props.delivery];
  const changeOpen = (next: boolean) => {
    if (next) props.onExpand?.();
    else props.onHideSent?.();
    setDisclosure(next ? "open" : "closed");
  };
  return (
    <TraceCollapsible open={open} onOpenChange={changeOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine data-type="context" className="flex-wrap">
          <TraceIcon>
            <BookOpenIcon />
          </TraceIcon>
          <TraceTitle>Context</TraceTitle>{" "}
          <TraceDescription className="text-muted-foreground">
            {props.characters.toLocaleString("en-US")} characters
          </TraceDescription>
          {delivery && (
            <TraceDescription className="text-muted-foreground">
              {delivery}
            </TraceDescription>
          )}
          {props.offline && (
            <TraceDescription className="text-muted-foreground">
              Offline
            </TraceDescription>
          )}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="text-sm">
        <div data-slot="context-counts" className="flex min-w-0 flex-col gap-2">
          <DetailList
            muted
            rows={[
              {
                label: "Channel context",
                value:
                  props.channelContextUpdatedAt &&
                  `Updated ${props.channelContextUpdatedAt}`,
              },
              {
                label: props.channelContextUpdatedAt
                  ? "Events since"
                  : "Events",
                value: props.eventCount
                  ? props.eventCount.toLocaleString("en-US")
                  : undefined,
              },
              { label: "Earlier", value: partValue(props.parts?.earlier) },
              { label: "Body", value: partValue(props.parts?.body) },
              { label: "Replies", value: partValue(props.parts?.replies) },
              {
                label: "Shared",
                value: props.sharedOriginals
                  ? count(
                      props.sharedOriginals,
                      "original thread",
                      "original threads",
                    )
                  : undefined,
              },
              {
                label: "Left out",
                value: props.leftOut
                  ? count(props.leftOut, "entry", "entries")
                  : undefined,
              },
              {
                label: "Sources",
                value:
                  props.sourceCount === undefined
                    ? undefined
                    : props.sourceCount === 0
                      ? "None"
                      : count(props.sourceCount, "post", "posts"),
              },
            ]}
          />
          <p
            data-slot="context-scope"
            className="scroll-mt-4 text-xs text-muted-foreground"
          >
            Workspace conversation only. Excludes the request, attachments,
            plugin data, agent history and system instructions.
          </p>
          {open && !props.sent && props.textMissing && (
            <p className="text-muted-foreground">
              The sent text is unavailable for this run.
            </p>
          )}
          {open && props.sent && (
            <Sent
              revealOnMount={disclosure === "open"}
              mode={delivery}
              total={props.sourceCount}
              sent={props.sent}
              onShow={props.onShowSent}
              onHide={props.onHideSent}
            />
          )}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

// The live thread pins its section tabs over the top of the scrollport.
function conversationBounds(pane: HTMLElement) {
  const { top, bottom } = pane.getBoundingClientRect();
  const inset =
    Number.parseFloat(
      getComputedStyle(pane).getPropertyValue("--reply-tabs-height"),
    ) || 0;
  return { top: top + inset, bottom };
}

// Move the conversation just far enough to show the entire action and its
// focus ring. scrollIntoView would also move the enclosing drawer and window.
function fitAction(
  button: HTMLButtonElement,
  belowAction?: HTMLElement | null,
) {
  const pane = button.closest<HTMLElement>('[data-slot="thread-screen-body"]');
  if (!pane) return;
  const action = button.getBoundingClientRect();
  const bounds = conversationBounds(pane);
  const padding =
    Number.parseFloat(getComputedStyle(button).scrollMarginBottom) || 0;
  const below =
    (belowAction?.getBoundingClientRect().bottom ?? action.bottom) +
    padding -
    bounds.bottom;
  const above = action.top - padding - bounds.top;
  if (below > 0) pane.scrollTop += Math.ceil(below);
  else if (above < 0) pane.scrollTop += Math.floor(above);
}

// Reserve the entire source heading after the pinned tabs, count and disclosure.
// Relative distances stay the same when the member scrolls either reading area.
function fitSentText(pane: HTMLElement, anchor: Element, section: Element) {
  const text = section.querySelector<HTMLElement>(
    '[data-slot="code-block-content"]',
  );
  const heading = section.querySelector('[data-slot="context-source-heading"]');
  if (!text || !heading) return;
  const style = getComputedStyle(text);
  const normalMax = Number.parseFloat(style.maxHeight);
  const oneLine = Math.ceil(
    Number.parseFloat(style.lineHeight) +
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom),
  );
  const measure = () => {
    const bounds = conversationBounds(pane);
    const fixed =
      heading.getBoundingClientRect().bottom -
      anchor.getBoundingClientRect().top -
      text.getBoundingClientRect().height;
    // Leave one pixel for the scrollport rounding the initial alignment.
    const room = Math.floor(bounds.bottom - bounds.top - fixed) - 1;
    text.style.maxHeight =
      room < normalMax ? `${Math.max(oneLine, room)}px` : "";
  };
  measure();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(measure);
  // Only watch inputs to the calculation, never the area being resized.
  for (const node of [
    pane,
    anchor,
    heading,
    section.querySelector('[data-slot="context-scope"]'),
    section.querySelector('[data-slot="code-block-header"]'),
  ]) {
    if (node) observer.observe(node);
  }
  return () => {
    observer.disconnect();
    text.style.removeProperty("max-height");
  };
}

function Sent({
  sent,
  revealOnMount,
  total,
  mode,
  onShow,
  onHide,
}: {
  sent: WorkLogContextSent;
  revealOnMount: boolean;
  mode?: string;
  total?: number;
  onShow?: () => void;
  onHide?: () => void;
}) {
  const trigger = React.useRef<HTMLButtonElement>(null);
  const loading = React.useRef<HTMLDivElement>(null);
  const scope = React.useId();
  const expanded = sent.state === "included";
  const checking = sent.state === "checking";
  const failed = sent.state === "error";
  const unavailable = sent.state === "unavailable";

  // Opening a row changes its available scroll range over the height transition.
  // Follow that transition once. Pre-opened history and passive refreshes stay put.
  React.useLayoutEffect(() => {
    const button = trigger.current;
    if (!button || !revealOnMount) return;
    const panel = button.closest('[data-slot="trace-collapsible-content"]');
    if (!panel) return;
    fitAction(button);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      fitAction(button);
      if (
        panel.getBoundingClientRect().bottom >=
        button.getBoundingClientRect().bottom
      )
        observer.disconnect();
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [revealOnMount]);

  React.useLayoutEffect(() => {
    const button = trigger.current;
    if (button && document.activeElement === button)
      fitAction(button, loading.current);
  }, [sent.state]);

  // Keep a single stable focus target as Show becomes Checking, Hide or Retry.
  // On a short floating pane reveal the scope and the start of the text together.
  const requested = React.useRef(false);
  React.useLayoutEffect(() => {
    if (checking || !requested.current) return;
    requested.current = false;
    const button = trigger.current;
    if (!expanded || !button || document.activeElement !== button) return;
    const section = button.closest('[data-slot="context-counts"]');
    const lastRow = section?.querySelector("dl > div:last-child");
    const anchor =
      lastRow ?? section?.querySelector('[data-slot="context-scope"]');
    const body = button.closest<HTMLElement>(
      '[data-slot="thread-screen-body"]',
    );
    if (section && anchor && body) {
      const cleanup = fitSentText(body, anchor, section);
      // Align the last complete count row with the pane. Never leave a sliver of
      // the previous row above it. Reserve room for the scope and delivery mode.
      body.scrollTop +=
        anchor.getBoundingClientRect().top - conversationBounds(body).top;
      return cleanup;
    }
  }, [checking, expanded]);

  if (sent.state === "elsewhere")
    return (
      <p className="text-muted-foreground">
        The sent context is only on {sent.device ?? "the device that ran it"}.
      </p>
    );
  if (unavailable && !sent.checked)
    return <Locked>The sent context can't be shown on this device.</Locked>;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape bubbles from the trigger, text and source controls.
    <div
      className="flex min-w-0 flex-col gap-2"
      data-slot="context-disclosure"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !(checking || expanded || failed || unavailable)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        requested.current = false;
        trigger.current?.focus({ preventScroll: true });
        onHide?.();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {failed && (
          <span role="alert" className="text-destructive">
            Couldn't check access to the context sent for this run.
          </span>
        )}
        {unavailable && <Locked>The sent context can't be shown now.</Locked>}
        <Button
          ref={trigger}
          variant="outline"
          size="xs"
          className="scroll-my-3 text-foreground"
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible"))
              fitAction(event.currentTarget);
          }}
          aria-disabled={checking || undefined}
          aria-busy={checking || undefined}
          aria-expanded={expanded}
          aria-controls={expanded ? scope : undefined}
          onClick={(event) => {
            if (checking) return;
            event.currentTarget.focus({ preventScroll: true });
            if (expanded) {
              onHide?.();
              return;
            }
            requested.current = true;
            onShow?.();
          }}
        >
          {checking && <Spinner aria-hidden data-icon="inline-start" />}
          {checking
            ? "Checking access..."
            : failed || unavailable
              ? "Try again"
              : expanded
                ? "Hide sent context"
                : "Show sent context"}
        </Button>
      </div>
      {checking && (
        <div
          role="status"
          ref={loading}
          className="flex flex-col gap-2 rounded-lg border p-3"
          aria-busy="true"
        >
          <span className="sr-only">Checking access...</span>
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}
      {expanded && (
        <div
          id={scope}
          data-slot="sent-detail"
          className="flex min-w-0 flex-col gap-3"
        >
          {sent.text ? (
            <CodeBlock size="sm">
              <CodeBlockHeader className="flex-wrap justify-between gap-y-1 border-b pb-2">
                <CodeBlockTitle>Context sent for this run</CodeBlockTitle>
                {mode && <span className="text-xs">{mode}</span>}
              </CodeBlockHeader>
              <CodeBlockContent
                ref={scrollHints}
                aria-label="Context sent for this run"
                wrap
                className="max-h-80 scroll-my-3 [&>code]:wrap-anywhere"
              >
                {sent.text}
              </CodeBlockContent>
            </CodeBlock>
          ) : (
            <p className="text-muted-foreground">No new context was sent.</p>
          )}
          {(sent.sources.length > 0 || sent.unreadable > 0) && (
            <SourceList
              sources={sent.sources}
              unreadable={sent.unreadable}
              total={total}
            />
          )}
        </div>
      )}
    </div>
  );
}

// Native scrolling stays available. A soft edge indicates more content in
// that direction on systems that hide the scrollbar until the next gesture.
function scrollHints(node: HTMLElement | null) {
  if (!node) return;
  const update = () => {
    node.toggleAttribute("data-more-above", node.scrollTop > 1);
    node.toggleAttribute(
      "data-more-below",
      node.scrollHeight - node.clientHeight - node.scrollTop > 1,
    );
  };
  const observer =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(update)
      : undefined;
  observer?.observe(node);
  node.addEventListener("scroll", update, { passive: true });
  update();
  return () => {
    observer?.disconnect();
    node.removeEventListener("scroll", update);
  };
}

function SourceList({
  sources,
  unreadable,
  total,
}: {
  sources: ReadonlyArray<WorkLogContextSource>;
  unreadable: number;
  total?: number;
}) {
  const headerId = React.useId();

  // One tab stop for the group, even on a thousand-post run. Focus only moves
  // on an explicit navigation key. Tab and Shift+Tab keep their normal behavior.
  function showRow(button: HTMLButtonElement) {
    const list = button.closest("ul");
    const pane = button.closest<HTMLElement>(
      '[data-slot="thread-screen-body"]',
    );
    if (!list) return;
    const old = list.querySelector<HTMLButtonElement>('button[tabindex="0"]');
    if (old && old !== button) old.tabIndex = -1;
    button.tabIndex = 0;
    if (!button.matches(":focus-visible")) return;
    const row = button.getBoundingClientRect();
    const area = list.getBoundingClientRect();
    if (row.bottom > area.bottom)
      list.scrollTop += Math.ceil(row.bottom - area.bottom);
    if (row.top < area.top) list.scrollTop += Math.floor(row.top - area.top);
    if (!pane || !list.parentElement) return;
    const group = list.parentElement.getBoundingClientRect();
    const visible = conversationBounds(pane);
    const room = Number.parseFloat(getComputedStyle(list).paddingBottom) || 0;
    if (group.bottom + room > visible.bottom)
      pane.scrollTop += Math.ceil(group.bottom + room - visible.bottom);
    else if (group.top < visible.top)
      pane.scrollTop += Math.floor(group.top - visible.top);
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: This is a group of navigation buttons, not a form field set.
    <div
      role="group"
      aria-labelledby={headerId}
      className="@container flex min-w-0 flex-col rounded-lg border"
    >
      <div
        data-slot="context-source-heading"
        className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-2"
      >
        <p id={headerId} className="text-xs font-medium text-foreground">
          Source posts as they appear now
        </p>
        {total !== undefined && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {count(total, "post", "posts")}
          </span>
        )}
      </div>
      <ul
        ref={scrollHints}
        className="scrollbar-thin flex max-h-72 min-w-0 flex-col divide-y overflow-y-auto px-2 py-1"
        aria-description="Use up and down arrows to move between posts. Home and End go to the first and last posts."
      >
        {sources.map((item, index) => (
          <li key={item.id} className="min-w-0 shrink-0">
            <button
              type="button"
              tabIndex={index === 0 ? 0 : -1}
              onFocus={(event) => showRow(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                const last = sources.length - 1;
                const next =
                  event.key === "ArrowDown"
                    ? Math.min(index + 1, last)
                    : event.key === "ArrowUp"
                      ? Math.max(index - 1, 0)
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? last
                          : undefined;
                if (next === undefined) return;
                event.preventDefault();
                event.stopPropagation();
                const list = event.currentTarget.closest("ul");
                list?.children[next]
                  ?.querySelector("button")
                  ?.focus({ preventScroll: true });
              }}
              onClick={item.onOpen}
              className={cn(
                "group/source flex min-h-7 w-full min-w-0 items-start gap-x-2 gap-y-0.5 rounded-md px-1 py-1.5 text-left leading-5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                item.author && "flex-wrap @lg:flex-nowrap",
              )}
            >
              {item.author && (
                <span className="min-w-0 flex-1 text-xs font-medium text-foreground wrap-anywhere @lg:max-w-1/3 @lg:flex-initial @lg:truncate @lg:text-sm group-focus-visible/source:whitespace-normal">
                  {item.author}
                </span>
              )}
              {item.private && <ThreadStatusBadge status="private" />}
              {(item.summarized || item.shortened) && (
                <span
                  className={cn(
                    "shrink-0 text-xs leading-5 text-muted-foreground @lg:order-last",
                    !item.author && "order-last",
                  )}
                >
                  {item.shortened ? "Shortened" : "Summarized"}
                </span>
              )}
              <span
                className={cn(
                  "min-w-0 truncate text-foreground group-focus-visible/source:whitespace-normal group-focus-visible/source:wrap-anywhere",
                  item.author
                    ? "basis-full text-muted-foreground @lg:flex-1"
                    : "flex-1",
                )}
                title={item.firstLine}
              >
                {item.firstLine}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {unreadable > 0 && (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          {count(
            unreadable,
            "source preview unavailable",
            "source previews unavailable",
          )}
        </p>
      )}
    </div>
  );
}

function Locked({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <p
      className={cn("flex items-center gap-2 text-muted-foreground", className)}
    >
      <LockIcon aria-hidden className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}
