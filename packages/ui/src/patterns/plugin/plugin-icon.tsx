import { cn } from "@work-system/ui/lib/utils";
import { PuzzleIcon } from "lucide-react";
import type { ReactNode } from "react";

export type PluginIconProps = {
  /** PluginIdentity's icon. */
  icon?: ReactNode;
  /** 16px by default. Set another size, such as size-10 in the plugin details. */
  className?: string;
};

/** A plugin's icon, or `puzzle` when the plugin has none (07 화면). */
export function PluginIcon({ icon, className }: PluginIconProps) {
  return (
    <span
      data-slot="plugin-icon"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center *:size-full",
        className,
      )}
    >
      {icon ?? <PuzzleIcon />}
    </span>
  );
}
