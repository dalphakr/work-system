import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Switch } from "@work-system/ui/components/ui/switch";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  BellIcon,
  BellOffIcon,
  ChevronDownIcon,
  CircleAlertIcon,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { description, RowError, row } from "./settings-row";

export type BannerPermission =
  | "granted"
  | "denied"
  | "undecided"
  | "unavailable";

interface DevicePreferences {
  pauseUntil: number;
  quietHours: boolean;
  quietStart: string;
  quietEnd: string;
  previews: boolean;
  sound: boolean;
  dockBadge: boolean;
}

const deviceText = {
  ipad: {
    here: "on this iPad",
    undecided: "Allow Work System to send notifications on this iPad.",
    denied: "Notifications for Work System are off on this iPad.",
    allow: "Allow notifications",
    settings: "Open Settings",
    badge: "Show unread count on the app icon",
  },
  mac: {
    here: "on this Mac",
    undecided: "Allow Work System to show banners on this Mac.",
    denied: "Banners are turned off for Work System in System Settings.",
    allow: "Allow banners",
    settings: "Open System Settings",
    badge: "Show unread count on Dock icon",
  },
  browser: {
    here: "in this browser",
    undecided: "Allow this browser to show banners.",
    denied: "Notifications are blocked for this site.",
    allow: "Allow banners",
    settings: null,
    badge: null,
  },
};

const tabletErrors = {
  read: "Couldn't check notification access on this iPad.",
  request: "Couldn't request notification access on this iPad.",
  settings: "Couldn't open Settings.",
};

export interface TabletPush {
  state: "pending" | "unavailable" | "failed" | "sync" | "saving";
  onRetry: () => void;
}

export interface DeviceSettingsProps {
  push?: TabletPush;
  workspace: string;
  account: string;
  client: keyof typeof deviceText;
  permission?: BannerPermission;
  permissionError?: string | { operation: keyof typeof tabletErrors };
  onAllow?: () => void;
  onOpenSystemSettings?: () => void;
  soundAvailable: boolean;
  preferences: DevicePreferences;
  update: (patch: Partial<DevicePreferences>) => boolean;
}

function PushNotice({ state, onRetry, id }: TabletPush & { id: string }) {
  const preview = state === "sync" || state === "saving";
  const failed = state === "failed" || state === "sync";
  const message = {
    pending: "Checking push alerts…",
    unavailable:
      "Push alerts are unavailable. Background refresh may still show mentions.",
    failed: "Couldn’t set up push alerts.",
    sync: "Couldn’t sync this setting.",
    saving: "Updating push alerts… Alerts may still show names and messages.",
  }[state];
  return (
    <div
      data-push={preview ? "preview" : "delivery"}
      role={failed ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-3 wrap-anywhere text-muted-foreground ${preview ? "mt-2 basis-full" : ""}`}
    >
      <div id={id} className="min-w-0 max-w-full grow shrink-0 basis-60">
        {failed ? (
          <p className="flex items-start gap-2 text-destructive leading-5">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>{message}</span>
          </p>
        ) : (
          <p className={`${description} text-pretty`}>{message}</p>
        )}
        {state === "sync" && (
          <p className={`${description} ml-6 text-pretty`}>
            Alerts may still show names and messages.
          </p>
        )}
      </div>
      {failed && (
        <RetryButton
          aria-describedby={id}
          className="my-1 min-h-11 rounded-md border-input px-3 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-muted-foreground active:bg-accent has-data-[icon=inline-start]:pl-3 dark:bg-background dark:hover:bg-accent"
          onClick={onRetry}
        />
      )}
    </div>
  );
}

function PermissionNotice({
  permission,
  client,
  onAllow,
  onOpenSystemSettings,
}: DeviceSettingsProps) {
  if (!permission || permission === "granted") return null;
  const text = deviceText[client];
  const allow = permission === "undecided";
  if (permission === "unavailable") {
    return (
      <Alert role="status">
        <BellOffIcon aria-hidden />
        <AlertTitle>This browser can't show banners.</AlertTitle>
      </Alert>
    );
  }
  const action = allow ? text.allow : text.settings;
  return (
    <Alert role="status">
      {allow ? <BellIcon aria-hidden /> : <BellOffIcon aria-hidden />}
      <AlertTitle>{text[permission]}</AlertTitle>
      <AlertDescription>
        {action ? (
          <Button
            variant="outline"
            size="xs"
            className="mt-1 text-foreground"
            onClick={allow ? onAllow : onOpenSystemSettings}
          >
            {action}
          </Button>
        ) : (
          <p className={description}>
            To see banners, allow notifications in your browser’s site settings.
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}

const pauses = [
  { label: "For 30 minutes", minutes: 30 },
  { label: "For 1 hour", minutes: 60 },
  { label: "For 4 hours", minutes: 240 },
  { label: "Until tomorrow at 8:00 AM", minutes: 0 },
];

function pauseEnd(minutes: number) {
  const now = new Date();
  if (minutes) return now.getTime() + minutes * 60_000;
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    8,
  ).getTime();
}

function clock(hour: number, minute: number) {
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

const times = Array.from({ length: 48 }, (_, i) => {
  const hour = Math.floor(i / 2);
  return {
    value: `${String(hour).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
    label: clock(hour, (i % 2) * 30),
  };
});

function Pause({
  until,
  save,
}: {
  until: number;
  save: (attempt: () => number) => void;
}) {
  const id = useId();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!until) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [until]);
  const end = new Date(until);
  const tomorrow = end.toDateString() !== new Date(now).toDateString();
  return (
    <>
      <div className="min-w-0 flex-1">
        <p id={id}>Pause banners</p>
        <p className={description} role="status">
          {until > now
            ? `Paused until ${tomorrow ? "tomorrow at " : ""}${clock(end.getHours(), end.getMinutes())}`
            : "Notifications still arrive in the list."}
        </p>
      </div>
      {until > now ? (
        <Button
          size="sm"
          variant="outline"
          aria-describedby={id}
          onClick={() => save(() => 0)}
        >
          Resume
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="sm" variant="outline" />}
            aria-describedby={id}
          >
            Pause <ChevronDownIcon aria-hidden data-icon="inline-end" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-56">
            {pauses.map(({ label, minutes }) => (
              <DropdownMenuItem
                key={label}
                onClick={() => save(() => pauseEnd(minutes))}
              >
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

type Range = Pick<DevicePreferences, "quietStart" | "quietEnd">;

function useTimePosition() {
  const popup = useRef<HTMLDivElement>(null);
  const opening = useRef(false);
  function center() {
    if (!opening.current) return;
    const list = popup.current?.querySelector<HTMLElement>('[role="listbox"]');
    const choice = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !choice || !list.clientHeight) return;
    const top = choice.offsetTop - list.scrollTop;
    const height = choice.offsetHeight;
    // Allow one neighboring option plus one arrow row on each scrollable side.
    if (
      (list.scrollTop > 0 && top < 2 * height) ||
      (list.scrollTop + list.clientHeight < list.scrollHeight &&
        top + 3 * height > list.clientHeight)
    ) {
      list.scrollTop = choice.offsetTop - (list.clientHeight - height) / 2;
    }
  }
  function cancel() {
    opening.current = false;
  }
  return {
    onOpenChange(open: boolean) {
      opening.current = open;
      if (open) requestAnimationFrame(center);
    },
    onOpenChangeComplete(open: boolean) {
      // Initial focus may scroll to the nearest edge after the first frame.
      if (open) center();
      cancel();
    },
    content: {
      ref: popup,
      onWheelCapture: cancel,
      onPointerDownCapture: cancel,
      onKeyDownCapture: cancel,
    },
  };
}

function QuietTimes({
  quietStart,
  quietEnd,
  save,
}: Range & { save: (range: Range) => void }) {
  const error = useId();
  const start = useTimePosition();
  const end = useTimePosition();
  // An equal pair is a temporary edit. Never replace the last valid schedule with it.
  const [draft, setDraft] = useState<{ saved: Range; value: Range }>();
  const range =
    draft?.saved.quietStart === quietStart && draft.saved.quietEnd === quietEnd
      ? draft.value
      : { quietStart, quietEnd };
  const invalid = range.quietStart === range.quietEnd;
  function select(key: keyof Range, label: string) {
    const position = key === "quietStart" ? start : end;
    return (
      <>
        <span>{label}</span>
        <Select
          items={times}
          value={range[key]}
          onOpenChange={position.onOpenChange}
          onOpenChangeComplete={position.onOpenChangeComplete}
          onValueChange={(value) => {
            if (!value) return;
            const next = { ...range, [key]: value };
            if (next.quietStart === next.quietEnd) {
              setDraft({ saved: { quietStart, quietEnd }, value: next });
              return;
            }
            setDraft(undefined);
            save(next);
          }}
        >
          <SelectTrigger
            className="w-32"
            aria-label={label}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? error : undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            alignItemWithTrigger={false}
            side="top"
            align="start"
            {...position.content}
            // token-check-ignore-next-line: Nine 28px time rows with one row reserved per scroll arrow.
            className="max-h-[min(var(--available-height),15.75rem)] overflow-hidden [&>[role=listbox]]:relative [&>[role=listbox]]:max-h-[inherit] [&>[role=listbox]]:overflow-y-auto [&>[role=listbox]]:overscroll-contain [&>[role=listbox]]:scroll-py-7 [&>[role=listbox]]:snap-y [&>[role=listbox]]:snap-mandatory [&_[role=option]]:snap-start"
          >
            {times.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </>
    );
  }
  return (
    <>
      <fieldset
        aria-label="Quiet hours"
        className="mt-3 flex min-w-0 basis-full flex-wrap items-center gap-2"
      >
        {select("quietStart", "From")}
        {select("quietEnd", "to")}
        {range.quietEnd < range.quietStart && (
          <span className={description}>Ends the next day</span>
        )}
      </fieldset>
      {invalid && (
        <p
          role="alert"
          id={error}
          className="mt-1.5 basis-full text-caption/5 tracking-normal text-destructive"
        >
          Choose different start and end times.
        </p>
      )}
    </>
  );
}

type Toggle = "quietHours" | "previews" | "sound" | "dockBadge";
type Setting = Toggle | "pauseUntil";
type Attempt = () => Partial<DevicePreferences>;

function revealTabletError(error: HTMLElement | null) {
  const body = error?.closest<HTMLElement>('[data-slot="settings-body"]');
  if (!error || !body) return;
  // Clear the scroll fade without moving focus away from the action.
  const bottom = body.getBoundingClientRect().bottom - 16;
  const overflow = error.getBoundingClientRect().bottom - bottom;
  if (overflow > 0) body.scrollTop += overflow;
}

export function DeviceSettings(props: DeviceSettingsProps) {
  const id = useId();
  const { preferences, update, client, soundAvailable, permissionError } =
    props;
  const { here, badge } = deviceText[client];
  const push =
    client === "ipad" && props.permission === "granted" && !permissionError
      ? props.push
      : undefined;
  const previewStatus = push?.state === "sync" || push?.state === "saving";
  const previewWarning = previewStatus && !preferences.previews;
  const pushId = `${id}-push`;
  const previewRow = useRef<HTMLDivElement>(null);
  const revealPreview = useRef(false);
  useLayoutEffect(() => {
    if (previewWarning && revealPreview.current) {
      revealTabletError(previewRow.current);
      if (push?.state === "sync") revealPreview.current = false;
    }
  }, [previewWarning, push?.state]);
  const [failed, setFailed] = useState<Partial<Record<Setting, Attempt>>>({});
  const permissionAlert = useRef<HTMLParagraphElement>(null);
  const badgeAlert = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof permissionError === "object") {
      revealTabletError(permissionAlert.current);
    }
  }, [permissionError]);
  useLayoutEffect(() => {
    if (client === "ipad" && failed.dockBadge) {
      revealTabletError(badgeAlert.current);
    }
  }, [client, failed.dockBadge]);

  const lastAction = useRef<{
    button: HTMLButtonElement;
    group: HTMLElement;
  } | null>(null);

  // Removing a focused permission or retry button otherwise makes the dialog
  // restore focus to its popup on the next frame, interrupting the next key.
  useLayoutEffect(() => {
    const previous = lastAction.current;
    if (!previous || previous.button.isConnected) return;
    lastAction.current = null;
    const doc = previous.button.ownerDocument;
    if (doc.activeElement === doc.body) {
      previous.group
        .querySelector<HTMLElement>('button, [role="switch"]')
        ?.focus({ preventScroll: true });
    }
  });

  function save(key: Setting, attempt: Attempt) {
    const patch = attempt();
    const ok = update(patch);
    if (ok && key === "previews") revealPreview.current = !patch.previews;
    setFailed((current) => ({ ...current, [key]: ok ? undefined : attempt }));
  }

  function setting(key: Setting, children: ReactNode) {
    const retry = failed[key];
    return (
      <div
        ref={key === "previews" ? previewRow : undefined}
        data-setting={key}
        className={`${row} flex-wrap gap-y-0`}
      >
        {children}
        {retry && (
          <div
            ref={key === "dockBadge" ? badgeAlert : undefined}
            className="mt-1.5 basis-full"
          >
            <RowError onRetry={() => save(key, retry)}>
              Couldn't save this setting {here}.
            </RowError>
          </div>
        )}
      </div>
    );
  }

  function toggle(
    key: Toggle,
    label: string,
    hint?: string,
    children?: ReactNode,
  ) {
    const disabled = key === "sound" && !soundAvailable;
    return setting(
      key,
      <>
        <div className="min-w-0 flex-1">
          <p id={`${id}-${key}`}>{label}</p>
          {hint && (
            <p id={`${id}-${key}-hint`} className={description}>
              {hint}
            </p>
          )}
        </div>
        <Switch
          className={
            client === "ipad"
              ? "after:inset-y-auto after:top-1/2 after:h-11 after:-translate-y-1/2"
              : undefined
          }
          aria-labelledby={`${id}-${key}`}
          aria-describedby={
            hint
              ? `${id}-${key}-hint${key === "previews" && previewWarning ? ` ${pushId}` : ""}`
              : undefined
          }
          checked={!disabled && preferences[key]}
          disabled={disabled}
          onCheckedChange={(value) => save(key, () => ({ [key]: value }))}
        />
        {children}
      </>,
    );
  }
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-4"
      onFocusCapture={(event) => {
        const button = event.target;
        if (
          button instanceof HTMLButtonElement &&
          event.currentTarget.contains(button)
        ) {
          lastAction.current = {
            button,
            group:
              button.closest<HTMLElement>("[data-setting]") ??
              event.currentTarget,
          };
        }
      }}
    >
      <div className="-mb-1 flex flex-col gap-1">
        <h3 id={id} className="text-base font-medium">
          On this device
        </h3>
        <p className={description}>
          Applies to {props.workspace} as {props.account} {here}.
        </p>
      </div>
      <PermissionNotice {...props} />
      {push && !previewStatus && <PushNotice {...push} id={pushId} />}
      {typeof permissionError === "object" ? (
        <p ref={permissionAlert} role="alert" className={description}>
          <span className="block text-sm/5 text-destructive">
            {tabletErrors[permissionError.operation]}
          </span>
          {permissionError.operation !== "request" && (
            <span className="block">
              Go to Settings › Notifications › Work System.
            </span>
          )}
        </p>
      ) : (
        permissionError && (
          <p role="status" className={description}>
            {permissionError}
          </p>
        )
      )}
      {props.permission !== "unavailable" && (
        <div className="divide-y overflow-hidden rounded-lg border bg-card">
          {setting(
            "pauseUntil",
            <Pause
              until={preferences.pauseUntil}
              save={(end) => save("pauseUntil", () => ({ pauseUntil: end() }))}
            />,
          )}
          {toggle(
            "quietHours",
            "Quiet hours",
            "Pause banners at the same time every day.",
            preferences.quietHours && (
              <QuietTimes
                quietStart={preferences.quietStart}
                quietEnd={preferences.quietEnd}
                save={(range) => save("quietHours", () => range)}
              />
            ),
          )}
          {toggle(
            "previews",
            "Show message previews",
            previewWarning
              ? "Saved on this iPad."
              : "When off, banners hide the sender, channel, and message.",
            previewWarning && push && <PushNotice {...push} id={pushId} />,
          )}
          {toggle(
            "sound",
            "Play a sound",
            soundAvailable
              ? "Plays when a banner shows."
              : "This browser can't play notification sounds.",
          )}
          {badge && toggle("dockBadge", badge)}
        </div>
      )}
    </section>
  );
}
