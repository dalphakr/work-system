import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { GitPullRequest, TriangleAlert } from "lucide-react";

export type CompleteIssueDialogContentProps = {
  issueId: string;
  /** The linked pull request that Completed merges. */
  pullRequest: {
    title: string;
    branch: string;
    baseBranch: string;
  };
  /**
   * Name of the merge method chosen for this project on this device (MG-03), for
   * example "Squash and merge". The Dialog can't change it.
   */
  mergeLabel: string;
  /**
   * The ST-07 sentence before "and marks the issue as completed", for example
   * "This squashes and merges the linked pull request into main". The verb is
   * "merges" for a merge commit and "rebases and merges" for a rebase.
   * A pull request with data changes adds ", applies its data changes to {RDB names}".
   */
  mergeDescription: string;
  /**
   * A data pull request (ST-07.3): mergeDescription is "This applies the data
   * changes of the linked pull request to {RDB names}", mergeLabel is "Merge",
   * and the description leaves out "A merge can't be undone."
   */
  dataOnly?: boolean;
  /**
   * The Dialog opened again after the server answered `pull_request_changed`: the
   * pull request, its head commit, or its data changed since the first confirmation (ST-07).
   */
  changed?: boolean;
  onConfirm?: () => void;
};

/**
 * ST-07: confirms completing an issue, which merges its pull request (P-039).
 * Figma: Confirm Dialog of My issues, with the pull request added.
 */
export function CompleteIssueDialogContent({
  issueId,
  pullRequest,
  mergeLabel,
  mergeDescription,
  dataOnly = false,
  changed = false,
  onConfirm,
}: CompleteIssueDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Complete {issueId}?</AlertDialogTitle>
        <AlertDialogDescription>
          {mergeDescription} and marks the issue as completed.
          {!dataOnly && " A merge can't be undone."}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {changed && (
        <Alert>
          <TriangleAlert />
          <AlertTitle>
            The pull request changed since you opened this. Review it again
            before completing.
          </AlertTitle>
        </Alert>
      )}
      <Item
        data-slot="merged-pull-request"
        variant="outline"
        size="sm"
        className="min-w-0"
      >
        <ItemMedia>
          <GitPullRequest className="size-4 text-success-foreground" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="block w-full truncate">
            {pullRequest.title}
          </ItemTitle>
          <ItemDescription className="truncate">
            {pullRequest.branch} into {pullRequest.baseBranch}
          </ItemDescription>
        </ItemContent>
      </Item>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="success" onClick={onConfirm}>
          {mergeLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
