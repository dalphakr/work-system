import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemContent,
  ItemFooter,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import { ChevronRightIcon, RotateCwIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

export type RequestStatus =
  | "pending"
  | "answered"
  | "expired"
  | "canceled"
  | "other-device";

export interface RequestMetadata {
  status?: RequestStatus;
  /** Harness or server that issued this callback. */
  source?: string;
  kindLabel?: string;
  /** Provided to the owner on another device, omitted on a published read-only transcript. */
  deviceName?: string;
  resolution?: "Allowed" | "Denied" | "Answered" | "Canceled";
  /** The member who answered, when someone other than the viewer can answer. */
  respondedBy?: string;
  /** Relative response time shown in the transcript. */
  respondedAt?: string;
  /** Exact date and time in the viewer's time zone, shown on hover or focus. */
  respondedAtTitle?: string;
  sending?: boolean;
  /** Only offer Retry once the owner has verified that the same callback is still open. */
  sendError?: string;
  onRetry?: () => void;
}

export interface RequestFrameProps extends RequestMetadata {
  /** Stable harness callback ID. Scope the composer's lookup to its thread. */
  id: string;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** Display-safe response from the transcript. */
  record?: ReactNode;
  /** Stays visible under the card in every state, for example why an allowed action failed. */
  outcome?: ReactNode;
  className?: string;
}

export function RequestFrame({
  id,
  title,
  status = "pending",
  source,
  kindLabel,
  deviceName,
  resolution = "Answered",
  respondedBy,
  respondedAt,
  respondedAtTitle,
  sending,
  sendError,
  onRetry,
  children,
  actions,
  record,
  outcome,
  className,
}: RequestFrameProps) {
  const titleId = useId();
  const errorId = useId();
  const [retryId, setRetryId] = useState<string>();
  const retrying = sending && retryId === id;
  const locked = status === "pending" && Boolean(sending || sendError);
  const sourceLine = [kindLabel, source].filter(Boolean).join(" · ");
  return (
    <Item
      render={<section />}
      variant="outline"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={
        sendError && !sending && status === "pending" ? errorId : undefined
      }
      aria-busy={sending || undefined}
      data-slot="agent-request"
      data-request-id={id}
      data-status={status}
      className={cn(
        "max-w-2xl min-w-0 flex-col flex-nowrap items-stretch gap-2 bg-background text-foreground",
        className,
      )}
    >
      <ItemContent className="min-w-0 gap-1">
        {sourceLine && (
          <p className="text-xs text-muted-foreground">{sourceLine}</p>
        )}
        <ItemTitle id={titleId} className="max-w-full whitespace-normal">
          {title}
        </ItemTitle>
      </ItemContent>
      {status === "answered" ? (
        <details className="group/answer min-w-0">
          <DescribedTooltip title={respondedAt && respondedAtTitle}>
            <summary className="flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring">
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 shrink-0 group-open/answer:rotate-90"
              />
              {resolution}
              {respondedBy && <> by {respondedBy}</>}
              {respondedAt && <span>· {respondedAt}</span>}
            </summary>
          </DescribedTooltip>
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            {children}
            {record}
          </div>
        </details>
      ) : (
        <div
          inert={locked || undefined}
          className="flex min-w-0 flex-col gap-2"
        >
          {children}
          {status === "pending" && actions && (
            <ItemFooter className="min-w-0 flex-wrap">{actions}</ItemFooter>
          )}
        </div>
      )}
      {status === "expired" && (
        <p className="text-sm text-muted-foreground">Request expired</p>
      )}
      {status === "canceled" && (
        <p className="text-sm text-muted-foreground">Request canceled</p>
      )}
      {status === "other-device" && deviceName && (
        <p className="text-sm text-muted-foreground">
          Respond on {deviceName}.
        </p>
      )}
      {outcome}
      {sending && status === "pending" && (
        <p role="status" className="text-sm text-muted-foreground">
          {retrying ? (
            <Button size="xs" variant="outline" disabled>
              <Spinner data-icon="inline-start" />
              Try again
            </Button>
          ) : (
            "Sending…"
          )}
        </p>
      )}
      {sendError && !sending && status === "pending" && (
        <div
          id={errorId}
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
        >
          <span className="text-destructive">Couldn't send your response.</span>
          {sendError !== "Couldn't send your response." && (
            <span className="text-destructive wrap-anywhere">{sendError}</span>
          )}
          {onRetry && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setRetryId(id);
                onRetry();
              }}
            >
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          )}
        </div>
      )}
    </Item>
  );
}
