import { Button } from "@work-system/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@work-system/ui/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ChevronLeftIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";

/** An error without a code the screen knows. The screen shows the message above the button. */
export interface AuthMessageError {
  message: string;
}

export interface AuthScreenProps {
  /** Button at the top left of the window, such as Back. */
  start?: ReactNode;
  /** Local navigation back to the workspace chooser or address form. */
  onBack?: () => void;
  /** Button at the top right of the window, such as Sign out. */
  end?: ReactNode;
  /** Message above the card. */
  notice?: ReactNode;
  /** Button below the card. */
  footer?: ReactNode;
  children: ReactNode;
}

/** Window before sign-in: one card in the middle of the sidebar background, without the shell. */
export function AuthScreen({
  start,
  onBack,
  end,
  notice,
  footer,
  children,
}: AuthScreenProps) {
  return (
    <main className="flex min-h-dvh w-full flex-col bg-sidebar text-foreground">
      <div
        data-tauri-drag-region="deep"
        className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between bg-sidebar px-4"
      >
        <div>
          {start ??
            (onBack && (
              <Button variant="ghost" onClick={onBack}>
                <ChevronLeftIcon data-icon="inline-start" />
                Back
              </Button>
            ))}
        </div>
        <div>{end}</div>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 pb-12">
        {notice}
        {children}
        {footer}
      </div>
    </main>
  );
}

export interface AuthCardProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}

/** Card of width 400 with a title, a description, and the form. */
export function AuthCard({ title, description, children }: AuthCardProps) {
  return (
    <Card className="w-full max-w-100">
      <CardHeader>
        <CardTitle className="wrap-anywhere" role="heading" aria-level={1}>
          {title}
        </CardTitle>
        {description && (
          <CardDescription className="wrap-anywhere">
            {description}
          </CardDescription>
        )}
      </CardHeader>
      {children && <CardContent>{children}</CardContent>}
    </Card>
  );
}

/** Card shown while the screen reads what it needs, such as an invite. */
export function AuthCardSkeleton({ fields }: { fields: number }) {
  return (
    <Card className="w-full max-w-100" aria-busy="true">
      <CardHeader>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-4 w-32" />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {Array.from({ length: fields }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
        <Skeleton className="h-8 w-full" />
      </CardContent>
    </Card>
  );
}

export interface AuthFormProps {
  submitLabel: string;
  retry?: boolean;
  onSubmit: () => void;
  /** The request is running: the button shows a Spinner and the inputs are disabled. */
  pending?: boolean;
  /** Error that is not about one input. Shown above the button. */
  error?: string;
  children: ReactNode;
}

/** Vertical fields and the Primary button. Enter in any input presses the button. */
export function AuthForm({
  submitLabel,
  retry,
  onSubmit,
  pending = false,
  error,
  children,
}: AuthFormProps) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onSubmit();
      }}
    >
      <FieldSet disabled={pending}>{children}</FieldSet>
      <div className="flex flex-col gap-3">
        {error && <FieldError>{error}</FieldError>}
        {retry ? (
          <RetryButton type="submit" pending={pending} className="w-full" />
        ) : (
          <Button type="submit" disabled={pending} className="w-full">
            {pending && <Spinner />}
            {submitLabel}
          </Button>
        )}
      </div>
    </form>
  );
}

export type AuthFieldProps = ComponentProps<typeof Input> & {
  label: string;
  description?: string;
  /** Error about this input. Shown below it. */
  error?: string;
  /** Reject whitespace-only names and show this message on an invalid submit. */
  blankError?: string;
};

/** Vertical Field: label, input, description, and error. */
export function AuthField({
  label,
  description,
  error,
  blankError,
  ...props
}: AuthFieldProps) {
  const generatedId = useId();
  const id = props.id ?? generatedId;
  const [showBlankError, setShowBlankError] = useState(false);
  const message = (showBlankError && blankError) || error;
  const errorId = message ? `${id}-error` : undefined;
  const describedBy =
    [props["aria-describedby"], errorId].filter(Boolean).join(" ") || undefined;
  return (
    <Field data-invalid={message ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        aria-invalid={message ? true : undefined}
        pattern={blankError ? /\s*\S[\s\S]*/.source : undefined}
        {...props}
        aria-describedby={describedBy}
        onInvalid={(event) => {
          const input = event.currentTarget;
          if (blankError && !input.value.trim()) {
            event.preventDefault();
            setShowBlankError(true);
            if (input === input.form?.querySelector("input:invalid"))
              input.focus();
          }
          props.onInvalid?.(event);
        }}
        onChange={(event) => {
          if (showBlankError) setShowBlankError(false);
          props.onChange?.(event);
        }}
      />
      {description && <FieldDescription>{description}</FieldDescription>}
      {message && <FieldError id={errorId}>{message}</FieldError>}
    </Field>
  );
}
