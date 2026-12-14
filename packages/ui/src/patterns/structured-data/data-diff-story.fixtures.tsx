import { DiffCommentThread } from "@work-system/ui/patterns/pr/diff";
import { anna } from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { useState } from "react";
import { DataDiff, type DataDiffProps } from "./data-diff";
import type { DataDiffFilter } from "./structured-data-types";

/** DataDiff whose filter picks from the given rows, as the server would. */
export function FilteredDataDiff(props: DataDiffProps) {
  const [filter, setFilter] = useState<DataDiffFilter>("all");
  const rows = props.rows?.filter(
    (row) => filter === "all" || row.change === filter,
  );
  return (
    <DataDiff
      {...props}
      rows={rows}
      filter={filter}
      onFilterChange={setFilter}
    />
  );
}

/** A review comment on the status of Acme Corporation (08 DR-09). */
export function CustomerRowComment() {
  return (
    <DiffCommentThread>
      <ThreadRow
        size="compact"
        author={anna}
        timestamp="1 day ago"
        actions={<ThreadActions context="review" />}
      >
        <p>Acme Corporation signed last week, so active is right.</p>
      </ThreadRow>
    </DiffCommentThread>
  );
}
