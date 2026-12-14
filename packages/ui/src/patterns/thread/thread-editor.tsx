import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import type * as React from "react";

export interface ThreadEditorProps {
  /** The app's Markdown editor with the post's body and attachments (01 I-16, I-19). */
  children: React.ReactNode;
  onCancel: () => void;
  onSave: () => void;
  /** Nothing is left to save: no text and no attachments (01 I-16). */
  saveDisabled?: boolean;
  /** The save is on its way. Both buttons wait. */
  saving?: boolean;
  /** The save failed. The first sentence and the reason (P-257). The edit stays open. */
  error?: string;
  className?: string;
}

/**
 * The body of a post while its author edits it (01 I-16): a bordered editor with `Cancel`
 * and `Save` under its right end. Pass it as `editor` to ThreadRow or RootPost.
 */
export function ThreadEditor({
  children,
  onCancel,
  onSave,
  saveDisabled = false,
  saving = false,
  error,
  className,
}: ThreadEditorProps) {
  return (
    <div
      data-slot="thread-editor"
      className={cn("flex flex-col gap-2", className)}
    >
      <div className="min-w-0 rounded-lg border border-border px-3 py-2 text-paragraph-small transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        {children}
      </div>
      <div className="flex items-start justify-end gap-2">
        {error ? (
          <p
            role="alert"
            className="me-auto min-w-0 pt-1 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={saveDisabled || saving} onClick={onSave}>
          {saving ? <Spinner data-icon="inline-start" /> : null}
          Save
        </Button>
      </div>
    </div>
  );
}
