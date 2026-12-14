import { MarkdownView } from "@work-system/markdown";
import type { dataPullSummary } from "@work-system/protocol/data-pulls";
import type { summarySection } from "@work-system/protocol/projects";
import { HiddenDataChanges } from "@work-system/ui/patterns/pr/data-changes";
import { SummaryGroup } from "@work-system/ui/patterns/pr/summary";
import { DataTargetItem } from "@work-system/ui/patterns/structured-data/data-diff";
import { pluralize } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { z } from "zod";
import { dataChangeRows } from "./data-change-rows";

// File summaries are shared by Git head. Data sections come from the current
// reader's snapshot, with the generated description of that database when the
// server returned one for this reader (PR-16.5).
export function PullDatabaseSummary({
  summary,
  fileGroupCount,
  total,
  sections = [],
}: {
  summary: z.output<typeof dataPullSummary>;
  fileGroupCount: number;
  total: number;
  sections?: z.output<typeof summarySection>[];
}) {
  const visible = summary.databases.filter((db) => db.access === "visible");
  return (
    <>
      {visible.map((db, index) => {
        const { targets } = dataChangeRows({ ...summary, databases: [db] });
        const changes = db.targets.reduce(
          (count, target) => count + target.changeCount,
          0,
        );
        const generated = sections.find(
          (section) => section.rdbId === db.rdbId,
        );
        return (
          <SummaryGroup
            key={db.rdbId}
            index={fileGroupCount + index + 1}
            total={total}
            title={db.displayName}
            description={
              generated ? (
                <MarkdownView source={generated.description} />
              ) : (
                pluralize(changes, "data change", "data changes")
              )
            }
          >
            {targets.map((target) => (
              <DataTargetItem key={target.id} target={target} />
            ))}
          </SummaryGroup>
        );
      })}
      {summary.databases.some((db) => db.access === "restricted") && (
        <HiddenDataChanges />
      )}
    </>
  );
}
