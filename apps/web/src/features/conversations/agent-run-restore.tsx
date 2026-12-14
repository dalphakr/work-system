import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import {
  RestoreFilesDialogContent,
  restoreFilesChangedError,
  type WorkLogItem,
} from "@work-system/ui/patterns/agent/index";
import { useState } from "react";
import { z } from "zod";
import { createUuid } from "../../uuid";
import { LocalCommandError } from "../local/client";
import type { LocalFileRestore } from "./agent-run-data";

/** The originating device's answer to local.agent.previewRestore for any harness (04 4-14). */
export const restorePreview = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("unavailable"),
    reason: z.string(),
    message: z.string(),
  }),
  z.object({
    status: z.literal("available"),
    /** Sent back with Restore files, so a changed preview is reviewed again. */
    version: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        /** Null when the harness can't tell. */
        action: z.enum(["restore", "delete"]).nullable(),
        changedLater: z.boolean().nullable(),
      }),
    ),
    insertions: z.number().nullable(),
    deletions: z.number().nullable(),
    /** Later runs whose file changes are undone too. */
    laterRuns: z.number().int().nonnegative(),
  }),
]);
export type RestorePreview = z.output<typeof restorePreview>;
type AvailableRestore = Extract<RestorePreview, { status: "available" }>;

/** Undo file changes results, shown in the run's work log (04 4-14). */
export function fileRestoreLogItems(
  restores: readonly LocalFileRestore[],
): WorkLogItem[] {
  return restores.map((r) => ({
    id: `file-restore:${r.id}`,
    type: "notice",
    category: r.state === "failed" ? "error" : "info",
    message:
      r.state === "failed"
        ? `Couldn't restore files: ${r.error ?? "Unknown error."}`
        : r.files.length === 1
          ? "Restored 1 file"
          : `Restored ${r.files.length} files`,
    time: relativeTime(r.finishedAt),
    timeTitle: formatExactDateTime(r.finishedAt),
  }));
}

/**
 * The Restore files Dialog of Undo file changes (04 4-14). A failed restore
 * keeps it open with the reason and View local changes, and a preview that
 * changed is read again before the member confirms.
 */
export function RunFileRestoreDialog({
  open,
  onOpenChange,
  preview,
  boundary,
  restore,
  onReviewAgain,
  onViewChanges,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: AvailableRestore;
  /** Claude Code restores to before the prompt, Work System to before the run. */
  boundary: "run" | "prompt";
  restore: (requestId: string, version: string) => Promise<LocalFileRestore>;
  onReviewAgain: () => Promise<unknown>;
  onViewChanges?: () => void;
}) {
  const [requestId, setRequestId] = useState(createUuid);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    if (restoring) return;
    setRestoring(true);
    setError("");
    try {
      const result = await restore(requestId, preview.version);
      // A failed restore is kept as its own record, so a new attempt needs a new ID.
      setRequestId(createUuid());
      if (result.state === "failed")
        setError(result.error ?? "Couldn't restore files.");
      else onOpenChange(false);
    } catch (e) {
      if (e instanceof LocalCommandError && e.code === "restore_changed") {
        await onReviewAgain();
        setError(restoreFilesChangedError);
      } else
        setError(e instanceof Error ? e.message : "Couldn't restore files.");
    } finally {
      setRestoring(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (restoring) return;
        onOpenChange(next);
        setError("");
      }}
    >
      <RestoreFilesDialogContent
        files={preview.files.map((file) => ({
          path: file.path,
          action: file.action ?? undefined,
          changedAfterRun: file.changedLater ?? undefined,
        }))}
        boundary={boundary}
        laterCount={preview.laterRuns}
        laterEditsUnknown={preview.files.some(
          (file) => file.changedLater === null,
        )}
        lineChanges={
          preview.insertions !== null && preview.deletions !== null
            ? { additions: preview.insertions, deletions: preview.deletions }
            : undefined
        }
        restoring={restoring}
        error={error || undefined}
        onViewChanges={
          onViewChanges &&
          (() => {
            onOpenChange(false);
            onViewChanges();
          })
        }
        onRestore={() => void submit()}
      />
    </Dialog>
  );
}
