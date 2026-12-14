import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { LaptopIcon } from "lucide-react";
import { DataTargetItem } from "./data-diff";
import { EDIT_UNAVAILABLE_HINT } from "./structured-data-parts";
import type {
  DataChangeTarget,
  StructuredDataClient,
} from "./structured-data-types";

export type DataChangesPickerProps = {
  client: StructuredDataClient;
  /** The Issue's local changes on this device, by target (08 DR-01). */
  targets: DataChangeTarget[];
  /** IDs of the targets the pull request takes. All start selected. */
  selected: string[];
  /** Picks targets. Targets that depend on each other come and go together (08 DR-01). */
  onSelectedChange?: (id: string, selected: boolean) => void;
  className?: string;
};

/**
 * The `Data changes` part of the change list in the composer's PR type, under
 * the files (08 화면의 PR 스레드에 더하는 것). An app that isn't connected to its
 * local runtime can't add data changes to a pull request (DV-16).
 */
export function DataChangesPicker({
  client,
  targets,
  selected,
  onSelectedChange,
  className,
}: DataChangesPickerProps) {
  return (
    <section
      data-slot="data-changes-picker"
      aria-label="Data changes"
      className={cn("flex flex-col gap-1", className)}
    >
      <span className="px-2 text-xs font-medium text-muted-foreground">
        Data changes
      </span>
      {client === "runtime-disconnected" ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          {EDIT_UNAVAILABLE_HINT}
        </p>
      ) : (
        targets.map((target) => (
          <DataTargetItem
            key={target.id}
            target={target}
            leading={
              <Checkbox
                aria-label={`Include ${target.name}`}
                checked={selected.includes(target.id)}
                onCheckedChange={(checked) =>
                  onSelectedChange?.(target.id, checked === true)
                }
              />
            }
            media={
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      role="img"
                      aria-label="Local changes on this device"
                      className="flex size-7 items-center justify-center"
                    />
                  }
                >
                  <LaptopIcon className="size-4" />
                </TooltipTrigger>
                <TooltipContent>Local changes on this device</TooltipContent>
              </Tooltip>
            }
          />
        ))
      )}
    </section>
  );
}
