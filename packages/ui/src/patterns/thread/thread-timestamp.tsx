import { cn } from "@work-system/ui/lib/utils";

import { DescribedTooltip } from "./described-tooltip";

/** T-08. Only an exact time adds a keyboard stop to the formatted date. */
export function ThreadTimestamp({
  label,
  exact,
  className,
  onOpen,
  ...attributes
}: {
  "data-slot"?: string;
  label: string;
  exact?: string;
  className?: string;
  /** "background" is ⌘ click, Ctrl click, or a middle click (02 S-63). */
  onOpen?: (target: "default" | "background") => void;
}) {
  if (!exact)
    return (
      <span {...attributes} className={className}>
        {label}
      </span>
    );
  const triggerClass = cn(
    "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
    className,
  );
  return (
    <DescribedTooltip title={exact} focusable>
      {onOpen ? (
        <button
          {...attributes}
          type="button"
          onClick={(event) =>
            onOpen(event.metaKey || event.ctrlKey ? "background" : "default")
          }
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            onOpen("background");
          }}
          className={triggerClass}
        >
          {label}
        </button>
      ) : (
        <span {...attributes} className={triggerClass}>
          {label}
        </span>
      )}
    </DescribedTooltip>
  );
}
