import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { type ReactElement, useId } from "react";

/** Adds the explanation to the trigger's accessible description and the visual Tooltip. */
export function DescribedTooltip({
  title,
  children,
  focusable = false,
}: {
  title?: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
  focusable?: boolean;
}) {
  const id = useId();
  if (!title) return children;
  const previousId = children.props["aria-describedby"];
  return (
    <Tooltip>
      <TooltipTrigger
        render={children}
        aria-describedby={previousId ? `${previousId} ${id}` : id}
        {...(focusable && { tabIndex: 0 })}
      />
      <TooltipContent id={id} role="tooltip">
        {title}
      </TooltipContent>
    </Tooltip>
  );
}
