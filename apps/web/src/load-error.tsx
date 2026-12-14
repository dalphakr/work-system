import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { LoadErrorEmpty as LoadErrorPlace } from "@work-system/ui/screens/structured-data/structured-data-states";
import { RotateCwIcon } from "lucide-react";
import { useEffect } from "react";

/** Keeps the original failure in the console; the screen shows only the sentence. */
function useLogged(message: string, error: unknown) {
  useEffect(() => {
    console.error(message, error);
  }, [message, error]);
}

function TryAgain({ onRetry }: { onRetry: () => void }) {
  return (
    <Button variant="outline" size="sm" onClick={onRetry}>
      <RotateCwIcon data-icon="inline-start" />
      Try again
    </Button>
  );
}

/** Logs a failure whose sentence a screen component shows itself. */
export function LoggedLoadError({
  message,
  error,
}: {
  message: string;
  error: unknown;
}) {
  useLogged(message, error);
  return null;
}

/** A failed load that owns its whole place, centered like an empty state (P-243). */
export function LoadErrorEmpty({
  message,
  description,
  error,
  onRetry,
}: {
  message: string;
  description?: string;
  error: unknown;
  onRetry: () => void;
}) {
  useLogged(message, error);
  return (
    <LoadErrorPlace
      message={message}
      description={description}
      onRetry={onRetry}
    />
  );
}

/** A failed load inside a section, one line in place with Try again (P-243). */
export function LoadErrorLine({
  message,
  error,
  onRetry,
  className,
}: {
  message: string;
  error: unknown;
  onRetry: () => void;
  className?: string;
}) {
  useLogged(message, error);
  return (
    <div
      role="alert"
      data-slot="load-error"
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <span className="min-w-0 flex-1">{message}</span>
      <TryAgain onRetry={onRetry} />
    </div>
  );
}
