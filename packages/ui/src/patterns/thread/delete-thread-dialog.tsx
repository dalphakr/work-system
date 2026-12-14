import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";

export interface DeleteThreadDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Replies stay, and the thread shows as deleted (01 T-21). */
  hasReplies: boolean;
  /** The thread is an Issue without PR threads. Deleting it removes the Issue too (03 IS-18). */
  issueId?: string;
  onDelete?: () => void;
}

/** Confirms deleting a thread (01 삭제 확인). */
export function DeleteThreadDialog({
  open,
  onOpenChange,
  hasReplies,
  issueId,
  onDelete,
}: DeleteThreadDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-slot="delete-thread-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this thread?</AlertDialogTitle>
          <AlertDialogDescription>
            {hasReplies
              ? "This can't be undone. Replies will stay, and this thread will show as deleted."
              : "This can't be undone."}
            {issueId
              ? ` The issue ${issueId} will be removed. Its ID won't be reused.`
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDelete}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
