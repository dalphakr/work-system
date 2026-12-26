import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { Badge } from "@work-system/ui/components/ui/badge";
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { nameInitials } from "@work-system/ui/lib/initials";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ThreadTimestamp } from "@work-system/ui/patterns/thread/thread-timestamp";
import { GlobeIcon, MonitorIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useRef } from "react";
import { SettingsTextField } from "./settings-parts";

/** Kept for callers that import the initials from this screen. */
export { nameInitials };

export interface ProfileSettingsProps {
  name: string;
  avatarUrl?: string;
  draftName: string;
  onDraftNameChange?: (name: string) => void;
  onSaveName?: () => void;
  savingName?: boolean;
  nameError?: string;
  /** The chosen file. The server accepts PNG, JPEG, and WebP up to 5 MB (A-50). */
  onUploadPhoto?: (file: File) => void;
  onRemovePhoto?: () => void;
  photoPending?: boolean;
  photoError?: string;
}

/** Settings › Account › Profile (A-50). */
export function ProfileSettings({
  name,
  avatarUrl,
  draftName,
  onDraftNameChange,
  onSaveName,
  savingName,
  nameError,
  onUploadPhoto,
  onRemovePhoto,
  photoPending = false,
  photoError,
}: ProfileSettingsProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <Avatar className="size-16">
          {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
          <AvatarFallback className="text-base">
            {nameInitials(name)}
          </AvatarFallback>
        </Avatar>
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={photoPending}
              onClick={() => fileInput.current?.click()}
            >
              {photoPending && <Spinner />}
              Upload photo
            </Button>
            {avatarUrl && (
              <Button
                variant="ghost"
                size="sm"
                disabled={photoPending}
                onClick={onRemovePhoto}
              >
                Remove photo
              </Button>
            )}
          </div>
          {photoError ? (
            <FieldError>{photoError}</FieldError>
          ) : (
            <FieldDescription>PNG, JPEG, or WebP up to 5 MB.</FieldDescription>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Upload photo"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onUploadPhoto?.(file);
            }}
          />
        </div>
      </div>
      <SettingsTextField
        label="Name"
        value={name}
        draft={draftName}
        onDraftChange={onDraftNameChange}
        onSave={onSaveName}
        saving={savingName}
        error={nameError}
        inputProps={{ autoComplete: "name", maxLength: 50 }}
      />
    </div>
  );
}

export interface SignInSettingsProps {
  email: string;
  onChangeEmail?: () => void;
  onChangePassword?: () => void;
}

/** Settings › Account › Sign-in (A-51, A-53). The buttons open ChangeEmailDialogContent and ChangePasswordDialogContent. */
export function SignInSettings({
  email,
  onChangeEmail,
  onChangePassword,
}: SignInSettingsProps) {
  return (
    <ItemGroup>
      <Item className="px-0">
        <ItemContent className="basis-40">
          <ItemTitle>Email</ItemTitle>
          <ItemDescription className="line-clamp-none wrap-anywhere">
            {email}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button variant="outline" size="sm" onClick={onChangeEmail}>
            Change email
          </Button>
        </ItemActions>
      </Item>
      <Separator />
      <Item className="px-0">
        <ItemContent className="basis-40">
          <ItemTitle>Password</ItemTitle>
          <ItemDescription className="line-clamp-none">
            Changing it signs you out on your other devices.
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button variant="outline" size="sm" onClick={onChangePassword}>
            Change password
          </Button>
        </ItemActions>
      </Item>
    </ItemGroup>
  );
}

export interface ChangeEmailValues {
  email: string;
  currentPassword: string;
}

export interface ChangeEmailDialogContentProps {
  values: ChangeEmailValues;
  onValuesChange?: (values: ChangeEmailValues) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  pending?: boolean;
  error?: "email_taken" | "invalid_credentials" | { message: string };
}

/** Change email (A-53). */
export function ChangeEmailDialogContent({
  values,
  onValuesChange,
  onSubmit,
  onCancel,
  pending = false,
  error,
}: ChangeEmailDialogContentProps) {
  const emailId = useId();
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
          <DialogTitle>Change email</DialogTitle>
          <DialogDescription>
            You'll sign in with the new email.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <FieldSet disabled={pending}>
            <Field data-invalid={error === "email_taken" || undefined}>
              <FieldLabel htmlFor={emailId}>New email</FieldLabel>
              <Input
                id={emailId}
                type="email"
                autoComplete="email"
                required
                aria-invalid={error === "email_taken" || undefined}
                value={values.email}
                onChange={(event) =>
                  onValuesChange?.({ ...values, email: event.target.value })
                }
              />
              {error === "email_taken" && (
                <FieldError>Another member uses this email.</FieldError>
              )}
            </Field>
            <Field data-invalid={error === "invalid_credentials" || undefined}>
              <FieldLabel htmlFor={passwordId}>Current password</FieldLabel>
              <Input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                required
                aria-invalid={error === "invalid_credentials" || undefined}
                value={values.currentPassword}
                onChange={(event) =>
                  onValuesChange?.({
                    ...values,
                    currentPassword: event.target.value,
                  })
                }
              />
              {error === "invalid_credentials" && (
                <FieldError>Incorrect password.</FieldError>
              )}
            </Field>
          </FieldSet>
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
            Change email
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

export interface ChangePasswordValues {
  currentPassword: string;
  newPassword: string;
}

export interface ChangePasswordDialogContentProps {
  values: ChangePasswordValues;
  onValuesChange?: (values: ChangePasswordValues) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  pending?: boolean;
  error?: "invalid_credentials" | { message: string };
}

/** Change password (A-51). */
export function ChangePasswordDialogContent({
  values,
  onValuesChange,
  onSubmit,
  onCancel,
  pending = false,
  error,
}: ChangePasswordDialogContentProps) {
  const currentId = useId();
  const newId = useId();
  return (
    <DialogContent className="sm:max-w-md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) onSubmit?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>
            Your other devices will be signed out.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <FieldSet disabled={pending}>
            <Field data-invalid={error === "invalid_credentials" || undefined}>
              <FieldLabel htmlFor={currentId}>Current password</FieldLabel>
              <Input
                id={currentId}
                type="password"
                autoComplete="current-password"
                required
                aria-invalid={error === "invalid_credentials" || undefined}
                value={values.currentPassword}
                onChange={(event) =>
                  onValuesChange?.({
                    ...values,
                    currentPassword: event.target.value,
                  })
                }
              />
              {error === "invalid_credentials" && (
                <FieldError>Incorrect password.</FieldError>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor={newId}>New password</FieldLabel>
              <Input
                id={newId}
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={128}
                value={values.newPassword}
                onChange={(event) =>
                  onValuesChange?.({
                    ...values,
                    newPassword: event.target.value,
                  })
                }
              />
              <FieldDescription>At least 8 characters.</FieldDescription>
            </Field>
          </FieldSet>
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
            Change password
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

export interface SessionRowData {
  id: string;
  client: "desktop" | "web";
  deviceName: string;
  /** ISO time of the last request from this session. */
  lastUsedAt: string;
  current: boolean;
}

// For unnamed web sessions the server falls back to the request's User-Agent.
// Keep explicit device names intact, including names supplied by the desktop.
function webSessionName(name: string) {
  if (!/^Mozilla\//i.test(name)) return name;
  const browser = [
    [/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge"],
    [/\bOPR\/(\d+)/, "Opera"],
    [/\b(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/\b(?:HeadlessChrome|Chrome|CriOS)\/(\d+)/, "Chrome"],
    [/\bVersion\/(\d+).*\bSafari\//, "Safari"],
  ] as const;
  const platform = [
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android"],
    [/CrOS/, "ChromeOS"],
    [/Windows/, "Windows"],
    [/Macintosh/, "macOS"],
    [/Linux/, "Linux"],
  ] as const;
  let label = "Web browser";
  for (const [pattern, product] of browser) {
    const version = pattern.exec(name)?.[1];
    if (version) {
      label = `${product} ${version}`;
      break;
    }
  }
  const os = platform.find(([pattern]) => pattern.test(name))?.[1];
  return os ? `${label} on ${os}` : label;
}

function namedSessions(rows: SessionRowData[]) {
  const groups = new Map<string, SessionRowData[]>();
  const sessions = rows.map((row) => {
    if (row.client !== "web") return row;
    const deviceName = webSessionName(row.deviceName);
    const session = { ...row, deviceName };
    const group = groups.get(deviceName) ?? [];
    group.push(session);
    groups.set(deviceName, group);
    return session;
  });
  // A last-used refresh can reorder the list. Number equal names independently
  // of recency without showing session IDs or changing the sign-out target.
  for (const [name, group] of groups) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.id.localeCompare(b.id));
    for (const [index, session] of group.entries()) {
      session.deviceName = `${name} (${index + 1})`;
    }
  }
  return sessions.sort((a, b) => Number(b.current) - Number(a.current));
}

export type SessionsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void; retrying?: boolean }
  | { state: "ready"; sessions: SessionRowData[] };

export interface SessionsSettingsProps {
  content: SessionsContent;
  onSignOut?: (sessionId: string) => void;
  onSignOutOthers?: () => void;
  /** Sessions whose Sign out is running, or "others" for Sign out of all other sessions. */
  pending?: string[];
  now?: Date;
}

/** Settings › Account › Sessions (A-54). */
export function SessionsSettings({
  content,
  onSignOut,
  onSignOutOthers,
  pending = [],
  now = new Date(),
}: SessionsSettingsProps) {
  if (content.state === "loading") {
    return (
      <div aria-busy="true" className="flex flex-col gap-4 py-2">
        {["w-40", "w-32", "w-44"].map((width) => (
          <div key={width} className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-md" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className={`h-4 ${width}`} />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (content.state === "error") {
    return (
      <div className="flex items-center gap-3 py-2 text-sm">
        <TriangleAlertIcon className="size-4 text-muted-foreground" />
        <span className="flex-1">Couldn't load sessions.</span>
        <RetryButton
          size="sm"
          pending={content.retrying}
          onClick={content.onRetry}
        />
      </div>
    );
  }
  const sessions = namedSessions(content.sessions);
  const hasOthers = sessions.some((session) => !session.current);
  const endingSessions = pending.length > 0;
  const endingOthers = pending.includes("others");
  return (
    <div className="flex flex-col gap-4">
      <ItemGroup>
        {sessions.map((session, index) => (
          <div key={session.id}>
            {index > 0 && <Separator />}
            <Item className="px-0">
              <ItemMedia variant="icon">
                {session.client === "desktop" ? <MonitorIcon /> : <GlobeIcon />}
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="block w-full line-clamp-none wrap-anywhere">
                  {session.deviceName}
                </ItemTitle>
                <ItemDescription>
                  {session.client === "desktop" ? "Desktop" : "Web"} ·{" "}
                  <ThreadTimestamp
                    label={
                      session.current
                        ? "Active now"
                        : relativeTime(session.lastUsedAt, now)
                    }
                    exact={formatExactDateTime(session.lastUsedAt)}
                  />
                </ItemDescription>
              </ItemContent>
              <ItemActions
                className={session.current ? "self-start" : undefined}
              >
                {session.current ? (
                  <Badge variant="secondary">This device</Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Sign out ${session.deviceName}`}
                    aria-busy={pending.includes(session.id) || undefined}
                    disabled={endingSessions}
                    onClick={() => onSignOut?.(session.id)}
                  >
                    {pending.includes(session.id) && <Spinner aria-hidden />}
                    Sign out
                  </Button>
                )}
              </ItemActions>
            </Item>
          </div>
        ))}
      </ItemGroup>
      <div className="border-t pt-4">
        <Button
          variant="outline"
          size="sm"
          aria-busy={endingOthers || undefined}
          disabled={!hasOthers || endingSessions}
          onClick={onSignOutOthers}
        >
          {endingOthers && <Spinner aria-hidden />}
          Sign out of all other sessions
        </Button>
      </div>
    </div>
  );
}
