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
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useEffect, useId, useRef, useState } from "react";

export type InviteRole = "member" | "admin";

export interface InviteValues {
  email: string;
  role: InviteRole;
}

/** Errors of invitation.create (A-33). Other errors pass { message }. */
export type InviteError =
  | "invalid_email"
  | "already_a_member"
  | "member_deactivated"
  | { message: string };

export type InviteDialogState =
  | {
      step: "form";
      values: InviteValues;
      pending?: boolean;
      error?: InviteError;
    }
  | {
      step: "created";
      email: string;
      link: string;
      /** disabled: the server has no SMTP settings. failed: sending failed but the invite exists (A-31). */
      emailStatus: "sent" | "disabled" | "failed";
    };

export interface InviteDialogContentProps {
  state: InviteDialogState;
  onValuesChange?: (values: InviteValues) => void;
  /** Create invite, or Enter in the email input. */
  onSubmit?: () => void;
  onCancel?: () => void;
  onCopyLink?: (link: string) => void;
  onInviteAnother?: () => void;
  onDone?: () => void;
  /** Only the Owner invites admins (A-30). Admins get Role fixed to Member. */
  canInviteAdmin: boolean;
}

const roleOptions: { value: InviteRole; label: string }[] = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
];

// Match invitation.create's email syntax, including its dotted domain.
const inviteEmailPattern = String.raw`(?:[\w'+\-]+\.)*[\w'+\-]*[\w+\-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}`;

function emailError(error: InviteError | undefined, email: string) {
  if (error === "invalid_email") return "Enter a valid email address.";
  if (error === "already_a_member") return `${email} is already a member.`;
  if (error === "member_deactivated")
    return `${email} was deactivated. Reactivate the account instead.`;
  return undefined;
}

/** Invite people Dialog. After Create invite the same Dialog shows the link. */
export function InviteDialogContent(props: InviteDialogContentProps) {
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Invite people</DialogTitle>
        {props.state.step === "created" && (
          <DialogDescription>
            {createdMessage(props.state.emailStatus, props.state.email)}
          </DialogDescription>
        )}
      </DialogHeader>
      {props.state.step === "form" ? (
        <InviteForm {...props} state={props.state} />
      ) : (
        <InviteCreated {...props} state={props.state} />
      )}
    </DialogContent>
  );
}

function createdMessage(
  emailStatus: Extract<InviteDialogState, { step: "created" }>["emailStatus"],
  email: string,
) {
  if (emailStatus === "sent") return `We sent the invite to ${email}.`;
  return `Share this link with ${email}. It expires in 7 days.`;
}

function InviteForm({
  state,
  onValuesChange,
  onSubmit,
  onCancel,
  canInviteAdmin,
}: InviteDialogContentProps & {
  state: Extract<InviteDialogState, { step: "form" }>;
}) {
  const emailId = useId();
  const roleId = useId();
  const emailInput = useRef<HTMLInputElement>(null);
  const [invalidEmail, setInvalidEmail] = useState(false);
  const submitted = useRef(false);
  const { values, pending = false, error } = state;
  const fieldError = emailError(
    invalidEmail ? "invalid_email" : error,
    values.email.trim(),
  );

  // Guard the interval between a valid submit and the caller's mutation update.
  useEffect(() => {
    if (pending || error) submitted.current = false;
  }, [pending, error]);

  function changeValues(next: InviteValues) {
    submitted.current = false;
    onValuesChange?.(next);
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || submitted.current) return;
        if (!emailInput.current?.validity.valid) {
          setInvalidEmail(true);
          emailInput.current?.focus();
          return;
        }
        if (onSubmit) {
          submitted.current = true;
          onSubmit();
        }
      }}
    >
      <DialogBody>
        <FieldSet disabled={pending}>
          <Field data-invalid={fieldError ? true : undefined}>
            <FieldLabel htmlFor={emailId}>Email</FieldLabel>
            <Input
              ref={emailInput}
              id={emailId}
              type="email"
              required
              pattern={inviteEmailPattern}
              placeholder="anna@example.com"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? `${emailId}-error` : undefined}
              value={values.email}
              onChange={(event) => {
                setInvalidEmail(false);
                changeValues({ ...values, email: event.target.value });
              }}
            />
            {fieldError && (
              <FieldError id={`${emailId}-error`}>{fieldError}</FieldError>
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor={roleId}>Role</FieldLabel>
            <Select
              items={roleOptions}
              value={canInviteAdmin ? values.role : "member"}
              disabled={!canInviteAdmin}
              onValueChange={(value) => {
                const role = roleOptions.find(
                  (option) => option.value === value,
                );
                if (role) changeValues({ ...values, role: role.value });
              }}
            >
              <SelectTrigger id={roleId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {roleOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </FieldSet>
        {typeof error === "object" && <FieldError>{error.message}</FieldError>}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner />}
          Create invite
        </Button>
      </DialogFooter>
    </form>
  );
}

function InviteCreated({
  state,
  onCopyLink,
  onInviteAnother,
  onDone,
}: InviteDialogContentProps & {
  state: Extract<InviteDialogState, { step: "created" }>;
}) {
  const linkId = useId();
  return (
    <>
      <DialogBody>
        <Field>
          <FieldLabel htmlFor={linkId}>Invite link</FieldLabel>
          <div className="flex gap-2">
            <Input id={linkId} readOnly value={state.link} />
            <Button variant="outline" onClick={() => onCopyLink?.(state.link)}>
              Copy link
            </Button>
          </div>
          {state.emailStatus === "failed" && (
            <FieldDescription className="text-destructive">
              Couldn't send the email. Copy the link instead.
            </FieldDescription>
          )}
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onInviteAnother}>
          Invite another
        </Button>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}
