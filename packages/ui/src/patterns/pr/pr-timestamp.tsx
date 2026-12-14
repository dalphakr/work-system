import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import type { IssueLinkProps } from "@work-system/ui/patterns/issue/issue-link";
import { useId } from "react";

type PRTimestampProps = Pick<IssueLinkProps, "href" | "onOpen"> & {
  children: string;
  title?: string;
  compactText?: string;
  className: string;
};

export function PRTimestamp({
  children,
  title,
  compactText,
  href,
  onOpen,
  className,
}: PRTimestampProps) {
  const tooltipId = useId();
  const text = compactText ? (
    <>
      <span data-slot="pr-timestamp-full">{children}</span>
      <span data-slot="pr-timestamp-compact" className="hidden" aria-hidden>
        {compactText}
      </span>
    </>
  ) : (
    children
  );
  if (!title) return <span className={className}>{text}</span>;

  // A Reviews timestamp above the stretched link opens the same pull request.
  let trigger = <span>{text}</span>;
  if (href !== undefined) {
    trigger = (
      <a href={href} onClick={onOpen}>
        {text}
      </a>
    );
  } else if (onOpen !== undefined) {
    trigger = (
      <button type="button" onClick={onOpen}>
        {text}
      </button>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={trigger}
        tabIndex={0}
        aria-describedby={tooltipId}
        className={cn(
          "rounded-sm focus-visible:outline-2 focus-visible:outline-ring",
          (href !== undefined || onOpen !== undefined) && "relative z-10",
          className,
        )}
      />
      <TooltipContent role="tooltip" id={tooltipId}>
        {title}
      </TooltipContent>
    </Tooltip>
  );
}
