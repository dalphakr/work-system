import { ItemTitle } from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import type { MouseEvent, ReactNode } from "react";
import type { IssueSummary } from "./issue-types";

export type IssueLinkProps = {
  href?: string;
  onOpen?: (event: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
};

/**
 * Makes the whole issue item or row clickable without nesting its buttons in a link.
 * The parent needs `relative`; buttons inside the parent need `relative z-10`.
 */
export function IssueLink({ href, onOpen, children }: IssueLinkProps) {
  const className =
    "truncate text-left outline-none after:absolute after:inset-0";
  if (href !== undefined) {
    return (
      <a
        data-slot="issue-link"
        href={href}
        onClick={onOpen}
        className={className}
      >
        {children}
      </a>
    );
  }
  if (onOpen !== undefined) {
    return (
      <button
        data-slot="issue-link"
        type="button"
        onClick={onOpen}
        className={className}
      >
        {children}
      </button>
    );
  }
  return <span className="truncate">{children}</span>;
}

/** Keeps the same open target as the title arrives. Only the title is busy. */
export function IssueTitle({
  issue,
  titlePending,
  href,
  onOpen,
  showTitleOnHover,
}: Pick<IssueLinkProps, "href" | "onOpen"> & {
  issue: IssueSummary;
  titlePending?: boolean;
  showTitleOnHover?: boolean;
}) {
  return (
    <ItemTitle
      className={cn("w-full truncate", titlePending ? "flex gap-0" : "block")}
      aria-busy={titlePending || undefined}
      title={showTitleOnHover && !titlePending ? issue.title : undefined}
    >
      {titlePending && (
        <Skeleton
          aria-hidden="true"
          className="h-4 w-80 max-w-full motion-reduce:animate-none"
        />
      )}
      <IssueLink href={href} onOpen={onOpen}>
        {titlePending ? (
          <span className="sr-only">Generating title for {issue.id}</span>
        ) : (
          issue.title
        )}
      </IssueLink>
    </ItemTitle>
  );
}

/** Hover and focus styles for an item that contains an IssueLink. */
export const issueLinkContainerClassName =
  "relative has-[[data-slot=issue-link]]:hover:bg-muted has-[[data-slot=issue-link]:focus-visible]:border-ring has-[[data-slot=issue-link]:focus-visible]:ring-3 has-[[data-slot=issue-link]:focus-visible]:ring-ring";
