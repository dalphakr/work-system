import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { TriangleAlertIcon } from "lucide-react";
import type { ComponentProps } from "react";

/** A GitHub user or organization. */
export type GitHubAccount = {
  /** GitHub login without the @, for example `teamname`. */
  login: string;
  avatarSrc?: string;
};

export type GitHubAccountAvatarProps = Omit<
  ComponentProps<typeof PersonAvatar>,
  "person"
> & {
  account: GitHubAccount;
};

export function GitHubAccountAvatar({
  account,
  ...props
}: GitHubAccountAvatarProps) {
  return (
    <PersonAvatar
      person={{ name: account.login, avatarSrc: account.avatarSrc }}
      {...props}
    />
  );
}

export type WaitingForGitHubProps = {
  retrying?: boolean;
  onCancel?: () => void;
};

/**
 * Takes the place of the pressed button while the user finishes in GitHub,
 * which opens in the system browser (03 Workspace settings의 GitHub).
 */
export function WaitingForGitHub({
  onCancel,
  retrying,
}: WaitingForGitHubProps) {
  return (
    <div
      data-slot="waiting-for-github"
      className="flex flex-wrap items-center gap-2"
    >
      {retrying ? (
        <RetryButton pending size="xs" />
      ) : (
        <Spinner className="text-muted-foreground" />
      )}
      <span className="text-sm text-muted-foreground">Waiting for GitHub</span>
      <Button variant="ghost" size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/** Match the number of sections shown by the account and workspace views. */
export function GitHubSettingsSkeleton({ cards }: { cards: number }) {
  return (
    <div
      data-slot="github-settings-skeleton"
      aria-busy="true"
      className="flex flex-col gap-5"
    >
      {Array.from({ length: cards }, (_, index) => (
        <div
          key={index}
          className="flex flex-col gap-2 border-t pt-5 first:border-t-0 first:pt-0"
        >
          <Skeleton className="h-6 w-40 max-w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      ))}
    </div>
  );
}

export function GitHubSettingsLoadError({ onRetry }: { onRetry?: () => void }) {
  return (
    <Empty data-slot="github-settings-error">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TriangleAlertIcon />
        </EmptyMedia>
        <EmptyTitle>Couldn't load GitHub settings</EmptyTitle>
        <EmptyDescription>
          Check your connection and try again.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <RetryButton onClick={onRetry} />
      </EmptyContent>
    </Empty>
  );
}
