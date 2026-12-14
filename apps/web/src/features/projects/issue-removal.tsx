import { useMutation, useQueryClient } from "@tanstack/react-query";
import { issueCommands } from "@work-system/protocol/projects";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { RemoveIssueDialogContent } from "@work-system/ui/screens/my-issues/issue-context-menu";
import { useRef, useState } from "react";
import type { z } from "zod";
import { type Connection, projectKey } from "./data";

export function useThreadIssueRemoval(
  p: Connection,
  issue: z.output<typeof issueCommands.get.output> | undefined,
) {
  const cache = useQueryClient();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const submitting = useRef(false);
  const remove = useMutation({
    mutationFn: (threadId: string) =>
      p.command(issueCommands.remove, { threadId }),
    onSettled: (_result, error, threadId) => {
      submitting.current = false;
      setConfirmId(null);
      // A private PR may have been added after this member opened the dialog.
      const key = projectKey(p);
      void cache.invalidateQueries({
        queryKey: error ? [...key, issueCommands.get.name, { threadId }] : key,
      });
    },
  });
  return {
    onRemove: issue?.canRemove
      ? () => {
          remove.reset();
          setConfirmId(issue.threadId);
        }
      : undefined,
    dialog: (
      <>
        {issue && confirmId === issue.threadId && (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open && !submitting.current) setConfirmId(null);
            }}
          >
            <RemoveIssueDialogContent
              issueId={issue.identifier}
              onConfirm={() => {
                if (submitting.current) return;
                submitting.current = true;
                remove.mutate(issue.threadId);
              }}
            />
          </AlertDialog>
        )}
        {remove.error && remove.variables === issue?.threadId && (
          <p role="alert">{remove.error.message}</p>
        )}
      </>
    ),
  };
}
