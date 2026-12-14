import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RotateCwIcon } from "lucide-react";
import type { ComponentProps } from "react";

export function RetryButton({
  pending,
  disabled,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "variant"> & {
  pending?: boolean;
}) {
  return (
    <Button
      type="button"
      {...props}
      variant="outline"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {pending ? (
        <Spinner aria-hidden data-icon="inline-start" />
      ) : (
        <RotateCwIcon aria-hidden data-icon="inline-start" />
      )}
      Try again
    </Button>
  );
}
