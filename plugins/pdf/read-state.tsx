import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  fileNameOf,
  formatFileSize,
} from "@work-system/ui/patterns/files/file-format";

export function PdfLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      className="min-h-0 flex-1 overflow-hidden bg-muted p-4"
    >
      <span className="sr-only">Loading PDF…</span>
      <Skeleton className="aspect-[612/792] w-full rounded-none bg-background shadow-sm" />
    </div>
  );
}

type Failure =
  | { kind: "no-access" }
  | { kind: "too-large"; name?: string; byteSize?: number }
  | {
      kind: "error";
      message: string;
      attachment: boolean;
      retry?: () => void;
    };

// Use the FileTabBody empty states without bundling its code/diff renderer.
export function PdfFailure(props: Failure) {
  if (props.kind === "no-access") {
    return (
      <Empty role="alert" className="p-8">
        <EmptyHeader className="max-w-none">
          <EmptyTitle>
            This page doesn't exist or you don't have access.
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  const description =
    props.kind === "too-large"
      ? [
          props.name && fileNameOf(props.name),
          props.byteSize === undefined
            ? undefined
            : formatFileSize(props.byteSize),
        ]
          .filter(Boolean)
          .join(" · ")
      : props.attachment &&
        "To save the original, choose Download from this tab.";
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>
          {props.kind === "too-large"
            ? "This file is too large to preview"
            : props.message}
        </EmptyTitle>
        {description && (
          <EmptyDescription className="wrap-anywhere">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {props.kind === "error" && props.retry && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={props.retry}>
            Try again
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
