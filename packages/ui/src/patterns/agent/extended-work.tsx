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
import {
  BotIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  ImageIcon,
  ListChecksIcon,
  SearchIcon,
} from "lucide-react";
import { Children, type ReactNode, useId } from "react";

export interface AgentTodoStep {
  /** Some harnesses supply only the ordered step text and status. */
  id?: string;
  step: string;
  status: "pending" | "in-progress" | "completed";
}

export interface AgentTodoListProps {
  /** Replace the list with the latest snapshot for the run. */
  steps: readonly AgentTodoStep[];
}

const todoStates = {
  pending: { label: "Pending", Icon: CircleIcon },
  "in-progress": { label: "In progress", Icon: CircleDotIcon },
  completed: { label: "Completed", Icon: CircleCheckIcon },
};

/** Mount beside the work-log disclosure so the current step remains visible. */
export function AgentTodoList({ steps }: AgentTodoListProps) {
  const titleId = useId();
  if (!steps.length) return null;
  const completed = steps.filter((item) => item.status === "completed").length;
  return (
    <section
      aria-labelledby={titleId}
      data-slot="agent-todos"
      className="flex min-w-0 flex-col gap-1.5 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <ListChecksIcon aria-hidden className="size-4 text-muted-foreground" />
        <h3 id={titleId} className="font-medium text-foreground">
          To-do list
        </h3>
        <span
          aria-live="polite"
          className="text-xs text-muted-foreground tabular-nums"
        >
          {completed} of {steps.length} completed
        </span>
      </div>
      <ol className="flex min-w-0 flex-col gap-1 pl-6">
        {steps.map(({ id, step, status }, index) => {
          const { Icon, label } = todoStates[status];
          const current = status === "in-progress";
          return (
            <li
              key={id ?? index}
              aria-current={current ? "step" : undefined}
              className="flex min-w-0 items-start gap-2"
            >
              <Icon
                aria-hidden
                className={cn(
                  "mt-0.5 size-4 shrink-0 text-muted-foreground",
                  current && "text-foreground",
                )}
              />
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span
                  className={cn(
                    "wrap-anywhere text-foreground",
                    current && "font-medium",
                  )}
                >
                  {step}
                </span>
                <span className="text-xs text-muted-foreground">{label}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export interface AgentSearchPage {
  url: string;
  /** The work log omitted characters from this URL. Display the retained text without a link. */
  urlTruncated?: boolean;
  title?: string;
}

export interface AgentSearchEntryProps {
  /** An open-page event may arrive without a search query. */
  query?: string;
  openedPages?: readonly AgentSearchPage[];
  sources?: readonly AgentSearchPage[];
  defaultOpen?: boolean;
}

function webHref(value: string) {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    ) {
      return url.href;
    }
  } catch {
    // A harness can report a page without a navigable absolute URL.
  }
  return undefined;
}

function SearchPages({
  heading,
  pages,
}: {
  heading: string;
  pages?: readonly AgentSearchPage[];
}) {
  if (!pages?.length) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{heading}</dt>
      <dd>
        <ul aria-label={heading} className="mt-1 flex min-w-0 flex-col gap-1.5">
          {pages.map(({ url, title, urlTruncated }, index) => {
            const href = urlTruncated ? undefined : webHref(url);
            const displayUrl = urlTruncated ? url : href;
            const label = (
              <>
                <span
                  className={href ? "underline underline-offset-4" : undefined}
                >
                  {title || displayUrl || "Unavailable link"}
                </span>
                {title && displayUrl && title !== displayUrl && (
                  <span className="block text-xs text-muted-foreground">
                    {displayUrl}
                  </span>
                )}
              </>
            );
            return (
              <li key={`${url}:${index}`} className="min-w-0 wrap-anywhere">
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-fit max-w-full flex-col rounded-sm text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring"
                  >
                    {label}
                  </a>
                ) : (
                  label
                )}
              </li>
            );
          })}
        </ul>
      </dd>
    </div>
  );
}

export function AgentSearchEntry({
  query,
  openedPages,
  sources,
  defaultOpen,
}: AgentSearchEntryProps) {
  const line = (
    <TraceLine data-type="web-search">
      <TraceIcon>
        <SearchIcon />
      </TraceIcon>
      <TraceTitle className="whitespace-pre-wrap wrap-anywhere text-foreground">
        {query ? `Web search for ${query}` : "Web search"}
      </TraceTitle>
    </TraceLine>
  );
  if (!openedPages?.length && !sources?.length) return line;
  return (
    <TraceCollapsible defaultOpen={defaultOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <dl className="flex min-w-0 flex-col gap-2 text-sm">
          <SearchPages heading="Opened pages" pages={openedPages} />
          <SearchPages heading="Sources" pages={sources} />
        </dl>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export interface AgentSubagentEntryProps {
  name: string;
  /** The harness status formatted for display. */
  status: string;
  children?: ReactNode;
  /** Last reported result, including when a child transcript is unavailable. */
  result?: ReactNode;
  defaultOpen?: boolean;
}

export function AgentSubagentEntry({
  name,
  status,
  children,
  result,
  defaultOpen,
}: AgentSubagentEntryProps) {
  const hasLog = Children.toArray(children).length > 0;
  const hasResult = Children.toArray(result).length > 0;
  const line = (
    <TraceLine data-type="subagent">
      <TraceIcon>
        <BotIcon />
      </TraceIcon>
      <TraceTitle className="text-foreground" title={name}>
        {name}
      </TraceTitle>{" "}
      <TraceDescription
        className="min-w-0 shrink truncate text-muted-foreground"
        title={status}
      >
        {status}
      </TraceDescription>
    </TraceLine>
  );
  if (!hasLog && !hasResult) return line;
  return (
    <TraceCollapsible defaultOpen={defaultOpen ?? !hasLog}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent
        keepMounted
        className="flex min-w-0 flex-col gap-2 text-sm"
      >
        {children}
        {hasResult && (
          <div className="whitespace-pre-wrap wrap-anywhere text-foreground">
            {result}
          </div>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export interface AgentImageEntryProps {
  kind: "generation" | "view";
  /** The thumbnail or image resolved for this viewer. Omit for a local-only image on another device. */
  src?: string;
  alt: string;
  name?: string;
  /** Pass when the full image is available only on the named execution device. */
  deviceName?: string;
  /** Open the authorized original in a file tab. A thumbnail alone need not have an action. */
  onOpen?: () => void;
}

export function AgentImageEntry({
  kind,
  src,
  alt,
  name,
  deviceName,
  onOpen,
}: AgentImageEntryProps) {
  const openOriginal = deviceName ? undefined : onOpen;
  const preview = src ? (
    <img
      src={src}
      alt={alt}
      className="block h-auto max-h-90 w-auto max-w-full rounded-lg object-contain"
    />
  ) : null;
  return (
    <figure
      data-slot="agent-image"
      data-kind={kind}
      className="flex w-fit max-w-full min-w-0 flex-col items-start gap-1.5"
    >
      <figcaption className="max-w-full">
        <TraceLine>
          <TraceIcon>
            <ImageIcon />
          </TraceIcon>
          <TraceTitle className="shrink-0 text-foreground">
            {kind === "generation" ? "Generated image" : "Viewed image"}
          </TraceTitle>
          {name && (
            <TraceDescription
              className="min-w-0 shrink truncate text-muted-foreground"
              title={name}
            >
              {name}
            </TraceDescription>
          )}
        </TraceLine>
      </figcaption>
      {openOriginal ? (
        <button
          type="button"
          aria-label={`Open ${name || alt || "image"} in file tab`}
          onClick={openOriginal}
          className="max-w-full cursor-pointer rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          {preview ?? (
            <span className="text-sm underline underline-offset-4">
              Open image
            </span>
          )}
        </button>
      ) : (
        preview
      )}
      {deviceName ? (
        <p className="max-w-full text-xs wrap-anywhere text-muted-foreground">
          Full details on {deviceName}.
        </p>
      ) : (
        !src &&
        !onOpen && (
          <p className="text-xs text-muted-foreground">Image unavailable.</p>
        )
      )}
    </figure>
  );
}
