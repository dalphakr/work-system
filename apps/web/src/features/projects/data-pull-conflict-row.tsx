import type { pullRowConflict } from "@work-system/protocol/data-pulls";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { type ReactNode, useState } from "react";
import type { z } from "zod";
import { ConflictValues } from "../structured-data/conflict-values";

export type PullConflict = z.output<typeof pullRowConflict>;
export type PullConflictChoice = PullConflict["choices"][number];

const messages: Record<PullConflict["kind"], string> = {
  update_update: "The original row changed.",
  delete_update: "The original row changed after this deletion was recorded.",
  identity_unverified: "The original row could not be verified.",
  key_occupied: "The new key is already in the original data.",
  insert_collision: "A row with the same key is already in the original data.",
  constraint: "This change breaks a database constraint.",
  unclassified: "This change conflicts with the original data.",
};

export function DataPullConflictRow({
  conflict,
  busy,
  resolve,
  insertTarget,
}: {
  conflict: PullConflict;
  busy: boolean;
  insertTarget?: ReactNode;
  resolve: (conflict: PullConflict, choice: PullConflictChoice) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="sticky left-0 flex w-[100cqi] min-w-0 flex-col items-start gap-2 px-3 py-2">
      <Badge
        variant="amber"
        render={<button type="button" aria-expanded={expanded} />}
        onClick={() => setExpanded(!expanded)}
      >
        Conflict
      </Badge>
      {expanded && (
        <>
          <p>{messages[conflict.kind]}</p>
          {conflict.columns.length > 0 && (
            <ConflictValues
              columns={conflict.columns.map(({ pullRequest, ...column }) => ({
                ...column,
                proposed: pullRequest,
              }))}
              proposedLabel="Pull request"
              className="@max-sm/data-pull:w-96 @max-sm/data-pull:table-fixed @max-sm/data-pull:[&_th]:whitespace-normal @max-sm/data-pull:[&_td]:whitespace-normal @max-sm/data-pull:[&_td]:wrap-anywhere"
            />
          )}
          {insertTarget}
          {conflict.choices.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {conflict.choices.map((choice) => (
                <Button
                  key={choice}
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => resolve(conflict, choice)}
                >
                  {choice === "keep_original"
                    ? "Keep original"
                    : "Keep pull request"}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
