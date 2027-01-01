import { Button } from "@work-system/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { CircleAlertIcon, RotateCwIcon } from "lucide-react";
import type { ComposerAgentLookup } from "./composer-context";

export function ComposerAgentNotice({
  lookup,
  small,
}: {
  lookup: Exclude<ComposerAgentLookup, { state: "loading" }>;
  small: boolean;
}) {
  const failed = lookup.state === "failed";
  return (
    <div
      data-slot="composer-agent-notice"
      className={cn(
        "mb-3 flex min-w-0 shrink-0 items-center gap-3 text-sm @max-[358px]/composer:mx-4 @max-[358px]/composer:gap-2",
        small ? "mx-4" : "mx-6",
      )}
    >
      <div
        role="alert"
        className="grid min-w-0 flex-1 items-start gap-x-1 gap-y-0.5 wrap-anywhere @max-[358px]/composer:gap-x-3"
      >
        <CircleAlertIcon
          aria-hidden
          className={cn(
            "mt-0.5 size-4 justify-self-center",
            failed ? "text-destructive" : "text-muted-foreground",
          )}
        />
        {failed ? (
          <strong className="font-medium">Couldn't load agents.</strong>
        ) : (
          <span className="text-balance">
            {lookup.harness} is not available on this device.
          </span>
        )}
        {failed && lookup.reason && (
          <span className="col-start-2 text-pretty text-muted-foreground @max-[358px]/composer:text-xs">
            {lookup.reason}
          </span>
        )}
      </div>
      {!failed ? (
        <Button variant="outline" size="sm" onClick={lookup.onManageAgents}>
          Open agents
        </Button>
      ) : (
        lookup.onRetry && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Try again"
                  className="@max-[358px]/composer:size-7 @max-[358px]/composer:px-0"
                  onClick={lookup.onRetry}
                />
              }
            >
              <RotateCwIcon aria-hidden />
              <span className="@max-[358px]/composer:hidden">Try again</span>
            </TooltipTrigger>
            <TooltipContent>Try again</TooltipContent>
          </Tooltip>
        )
      )}
    </div>
  );
}
