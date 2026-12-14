import { Input } from "@work-system/ui/components/ui/input";
import { Label } from "@work-system/ui/components/ui/label";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { type ComponentProps, type ReactNode, useId } from "react";

export function Field({
  label,
  ...props
}: ComponentProps<"input"> & { label: string }) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} required {...props} />
    </div>
  );
}

// A failed TanStack Query loses its error during a refetch without cached data.
// Keep the retry control mounted until the new result arrives.
export function retryingRead(query: {
  isPending: boolean;
  isFetching: boolean;
  errorUpdatedAt: number;
}) {
  return query.isPending && query.isFetching && query.errorUpdatedAt > 0;
}

export function ReadFailure({
  query,
}: {
  query: {
    error: unknown;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
}) {
  return (
    <Failure
      error={query.error}
      retrying={query.isFetching}
      retry={() => void query.refetch()}
    />
  );
}

export function Failure({
  error,
  retry,
  retrying,
}: {
  error: unknown;
  retry?: () => void;
  retrying?: boolean;
}) {
  if (!error && !retrying) return null;
  return (
    <div role="alert" className="grid gap-2 text-sm text-destructive">
      {!retrying &&
        (error instanceof Error ? error.message : "The request failed.")}
      {retry && <RetryButton pending={retrying} onClick={retry} />}
    </div>
  );
}

export function GatePanel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="grid min-h-dvh place-items-center bg-muted p-4 text-foreground">
      <section className="grid w-full max-w-sm gap-5 rounded-xl border bg-background p-6 shadow-sm">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </section>
    </main>
  );
}

export function value(data: FormData, name: string) {
  const field = data.get(name);
  return typeof field === "string" ? field : "";
}
