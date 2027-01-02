import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useId } from "react";

export interface DeactivateMemberDialogContentProps {
  name: string;
  finalFocus?: () => HTMLElement | null;
  onDeactivate?: () => void;
  pending?: boolean;
  error?: string;
}

/** Confirms Deactivate (A-42). */
export function DeactivateMemberDialogContent({
  name,
  finalFocus,
  onDeactivate,
  pending = false,
  error,
}: DeactivateMemberDialogContentProps) {
  return (
    <AlertDialogContent finalFocus={finalFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle className="wrap-anywhere">{`Deactivate ${name}?`}</AlertDialogTitle>
        <AlertDialogDescription>
          They'll be signed out and lose access to all projects. Their threads
          and issues stay.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error && <FieldError>{error}</FieldError>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <Button
          variant="destructive"
          aria-busy={pending}
          disabled={pending}
          onClick={onDeactivate}
        >
          {pending && <Spinner />}
          Deactivate
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

export interface ResetLinkDialogContentProps {
  name: string;
  /** Absent while the server creates the link. */
  link?: string;
  error?: string;
  onCopyLink?: (link: string) => void;
  onDone?: () => void;
}

/** Create password reset link (A-52). The admin passes the link to the member. */
export function ResetLinkDialogContent({
  name,
  link,
  error,
  onCopyLink,
  onDone,
}: ResetLinkDialogContentProps) {
  const linkId = useId();
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{`Password reset link for ${name}`}</DialogTitle>
        <DialogDescription>
          This link works once and expires in 24 hours.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Field>
          <FieldLabel htmlFor={linkId}>Reset link</FieldLabel>
          {link === undefined && !error ? (
            <Skeleton className="h-8 w-full" />
          ) : (
            <div className="flex gap-2">
              <Input id={linkId} readOnly value={link ?? ""} />
              <Button
                variant="outline"
                disabled={link === undefined}
                onClick={() => link && onCopyLink?.(link)}
              >
                Copy link
              </Button>
            </div>
          )}
          {error && <FieldError>{error}</FieldError>}
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </DialogContent>
  );
}

export interface TransferOwnershipDialogContentProps {
  name: string;
  password: string;
  onPasswordChange?: (password: string) => void;
  /** Transfer ownership, or Enter in the password input. */
  onSubmit?: () => void;
  onCancel?: () => void;
  pending?: boolean;
  /** invalid_credentials shows under the password. Other errors pass { message }. */
  error?: "invalid_credentials" | { message: string };
}

/** Transfer ownership (A-44). The Owner confirms with their password. */
export function TransferOwnershipDialogContent({
  name,
  password,
  onPasswordChange,
  onSubmit,
  onCancel,
  pending = false,
  error,
}: TransferOwnershipDialogContentProps) {
  const passwordId = useId();
  return (
    <DialogContent className="sm:max-w-md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) onSubmit?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>Transfer ownership</DialogTitle>
          <DialogDescription>
            {`${name} becomes the workspace owner. You become an admin.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field data-invalid={error === "invalid_credentials" || undefined}>
            <FieldLabel htmlFor={passwordId}>Your password</FieldLabel>
            <Input
              id={passwordId}
              type="password"
              autoComplete="current-password"
              required
              disabled={pending}
              aria-invalid={error === "invalid_credentials" || undefined}
              value={password}
              onChange={(event) => onPasswordChange?.(event.target.value)}
            />
            {error === "invalid_credentials" && (
              <FieldError>Incorrect password.</FieldError>
            )}
          </Field>
          {typeof error === "object" && (
            <FieldError>{error.message}</FieldError>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending && <Spinner />}
            Transfer ownership
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
