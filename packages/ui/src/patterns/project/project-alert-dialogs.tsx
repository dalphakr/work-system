import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Input } from "@work-system/ui/components/ui/input";
import type { ProjectVisibility } from "./new-project-dialog";

export type ChangeVisibilityDialogContentProps = {
  projectName: string;
  /** The visibility the project changes to. */
  visibility: ProjectVisibility;
  workspaceName: string;
  /** Making private: workspace members outside the project who lose access (PJ-15). */
  membersLosingAccess: number;
  onConfirm?: () => void;
};

/** Confirms a visibility change (PJ-15). */
export function ChangeVisibilityDialogContent({
  projectName,
  visibility,
  workspaceName,
  membersLosingAccess,
  onConfirm,
}: ChangeVisibilityDialogContentProps) {
  const makingPrivate = visibility === "private";
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          Make {projectName} {makingPrivate ? "private" : "public"}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          {makingPrivate
            ? `${membersLosingAccess} members who aren't in this project will lose access to it and to the repository.`
            : `Everyone in ${workspaceName} will be able to find it and will get access to the repository.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>
          {makingPrivate ? "Make private" : "Make public"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type RemoveMemberDialogContentProps = {
  memberName: string;
  projectName: string;
  visibility: ProjectVisibility;
  onConfirm?: () => void;
};

/** Confirms Remove from project (PJ-13). */
export function RemoveMemberDialogContent({
  memberName,
  projectName,
  visibility,
  onConfirm,
}: RemoveMemberDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          Remove {memberName} from {projectName}?
        </AlertDialogTitle>
        {visibility === "private" && (
          <AlertDialogDescription>
            They will lose the repository access that Work System gave them.
          </AlertDialogDescription>
        )}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onConfirm}>
          Remove
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type LeaveProjectDialogContentProps = {
  projectName: string;
  onConfirm?: () => void;
};

/**
 * Confirms Leave project for a private project, which takes an invitation to
 * join again (PM decision on PJ-13). A public project is left right away.
 */
export function LeaveProjectDialogContent({
  projectName,
  onConfirm,
}: LeaveProjectDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Leave {projectName}?</AlertDialogTitle>
        <AlertDialogDescription>
          You'll need an invitation to join again.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onConfirm}>
          Leave project
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type ArchiveProjectDialogContentProps = {
  projectName: string;
  onConfirm?: () => void;
};

/** Confirms Archive project (PJ-16). */
export function ArchiveProjectDialogContent({
  projectName,
  onConfirm,
}: ArchiveProjectDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Archive {projectName}?</AlertDialogTitle>
        <AlertDialogDescription>
          It will disappear from everyone's sidebar. Channels, threads, issues,
          and pull requests are kept and you can unarchive it later.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>Archive</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export type DeleteProjectDialogContentProps = {
  projectName: string;
  /** What the owner typed to confirm. */
  confirmName: string;
  onConfirmNameChange?: (name: string) => void;
  onConfirm?: () => void;
};

/** Confirms Delete project with the project name (PJ-17). */
export function DeleteProjectDialogContent({
  projectName,
  confirmName,
  onConfirmNameChange,
  onConfirm,
}: DeleteProjectDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete {projectName}?</AlertDialogTitle>
        <AlertDialogDescription>
          All channels, threads, and issues will be permanently deleted. The
          GitHub repository is not deleted. Type {projectName} to confirm.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <Input
        aria-label="Project name"
        value={confirmName}
        placeholder={projectName}
        onChange={(event) => onConfirmNameChange?.(event.target.value)}
      />
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={confirmName !== projectName}
          onClick={onConfirm}
        >
          Delete project
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
