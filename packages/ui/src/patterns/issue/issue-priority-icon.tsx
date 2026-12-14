import { cn } from "@work-system/ui/lib/utils";
import {
  createLucideIcon,
  type LucideIcon,
  SignalHigh,
  SignalLow,
  SignalMedium,
} from "lucide-react";
import type { IssuePriority } from "./issue-types";

/** Five dots on the baseline. Figma calls it `Lucide / signal-unknown`; lucide-react has no equivalent. */
export const SignalUnknown = createLucideIcon("signal-unknown", [
  ["path", { d: "M2 12h.01", key: "dot-1" }],
  ["path", { d: "M7 12h.01", key: "dot-2" }],
  ["path", { d: "M12 12h.01", key: "dot-3" }],
  ["path", { d: "M17 12h.01", key: "dot-4" }],
  ["path", { d: "M22 12h.01", key: "dot-5" }],
]);

const priorityIcon: Record<IssuePriority, LucideIcon> = {
  none: SignalUnknown,
  high: SignalHigh,
  medium: SignalMedium,
  low: SignalLow,
};

export type IssuePriorityIconProps = {
  priority: IssuePriority;
  className?: string;
};

export function IssuePriorityIcon({
  priority,
  className,
}: IssuePriorityIconProps) {
  const Icon = priorityIcon[priority];
  return <Icon aria-hidden className={cn("size-4", className)} />;
}
