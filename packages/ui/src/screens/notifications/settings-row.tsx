import { Button } from "@work-system/ui/components/ui/button";
import type { ReactNode } from "react";

// token-check-ignore-next-line: The approved Notifications list uses 14px vertical insets.
export const row = "flex min-w-0 items-center gap-3 px-3 py-3.5";
export const description =
  "text-caption/5 font-normal tracking-normal text-muted-foreground wrap-anywhere";

export function RowError({
  children,
  onRetry,
}: {
  children: ReactNode;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2 text-caption/5 tracking-normal text-destructive"
    >
      {children}
      <Button
        size="xs"
        variant="ghost"
        className="text-foreground"
        onClick={onRetry}
      >
        Try again
      </Button>
    </div>
  );
}
