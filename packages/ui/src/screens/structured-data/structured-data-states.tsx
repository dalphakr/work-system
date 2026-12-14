import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import { RotateCwIcon, TriangleAlertIcon } from "lucide-react";

/** 02 P-09: the address points at something the viewer can't see. */
export function NoAccessState() {
  return (
    <Empty className="min-h-0 flex-1 p-8">
      <EmptyHeader className="max-w-none">
        <EmptyTitle>
          This page doesn't exist or you don't have access.
        </EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * A load error that has its place to itself, such as a screen or a list whose content didn't
 * load: the message in the middle of the place with Try again (P-243).
 */
export function LoadErrorEmpty({
  message,
  description,
  onRetry,
  className,
}: {
  message: string;
  description?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <Empty
      role="alert"
      data-slot="load-error"
      className={cn("min-h-0", className)}
    >
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {onRetry && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

/**
 * Alert of a load error with Try again, for an error that shows beside other content. When
 * nothing else fills the place, use LoadErrorEmpty.
 */
export function LoadErrorAlert({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="shrink-0 px-4 pt-3">
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>{message}</AlertTitle>
        <AlertDescription>
          <Button
            variant="outline"
            size="xs"
            className="mt-1"
            onClick={onRetry}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

const itemSkeletons = ["first", "second", "third", "fourth"];

/** Rows of Skeleton in place of the schema or table items that are loading. */
export function ItemListSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      {itemSkeletons.map((key) => (
        <div
          key={key}
          className="flex items-center gap-3 rounded-lg border px-3 py-2.5"
        >
          <Skeleton className="size-4" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-48" />
          </div>
        </div>
      ))}
    </div>
  );
}
