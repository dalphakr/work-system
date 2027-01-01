import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Switch } from "@work-system/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import type { useRecordingRetention } from "@work-system/ui/hooks/use-recording-retention";
import { formatTime } from "@work-system/ui/lib/date-time";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  duration,
  recordingStart,
} from "@work-system/ui/patterns/transcription/format";
import {
  description,
  row,
} from "@work-system/ui/screens/notifications/settings-row";
import {
  CircleAlert,
  FileAudio,
  Laptop,
  Mic,
  RotateCw,
  Trash2,
  TriangleAlert,
  Video,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import "./recording-settings.css";

const equipment = {
  mac: "this Mac",
  ipad: "this iPad",
  ios: "this iPhone",
  android: "this phone",
  web: "this device",
};
type Platform = keyof typeof equipment;
const icon = { room: Mic, mac: Laptop, call: Video, file: FileAudio };
type Original = {
  rootId: string;
  source: keyof typeof icon;
  recordedAt?: string;
  durationMs: number;
  isPrivate: boolean;
  incomplete: boolean;
};
type Settings = ReturnType<typeof useRecordingRetention<Original>>;
const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const label = "Delete local audio after organizing";
const hint =
  "On success, delete only the new recording. Keep existing audio, posts and transcripts.";
const removeTitle = "Delete saved audio?";

function metadata(item: Original, platform: Platform) {
  const phone = platform === "android" || platform === "ios";
  const recordedAt = recordingStart(item.recordedAt);
  const day = recordedAt
    ? date.format(Date.parse(recordedAt))
    : "Date unavailable";
  const time = recordedAt ? formatTime(recordedAt) : "";
  const stamp = recordedAt ? (
    <time dateTime={recordedAt}>
      {day}{" "}
      <span className="record-stamp">at {time.replace(" ", "\u00a0")}</span>
    </time>
  ) : (
    day
  );
  const source = {
    room:
      platform === "ipad"
        ? "iPad microphone"
        : phone
          ? "Microphone"
          : "In person",
    call: "Call",
    mac: "Meeting on my Mac",
    file: "Audio file",
  }[item.source];
  const length = duration(item.durationMs);
  const flags = [item.isPrivate && "Private", item.incomplete && "Incomplete"]
    .filter(Boolean)
    .join(" · ");
  const detail = [source, length, flags].filter(Boolean).join(" · ");
  return {
    stamp,
    info: phone ? (
      <>
        {source} · {length.replaceAll(" ", "\u00a0")}
        {flags && <span className="record-flags">{flags}</span>}
      </>
    ) : (
      detail
    ),
    action: `Delete audio, ${time ? `${day} at ${time}` : day}, ${detail}`,
  };
}

function Failure({
  phone,
  retry,
  load = false,
  disabled = false,
}: {
  phone: boolean;
  retry: () => void;
  load?: boolean;
  disabled?: boolean;
}) {
  const text = load
    ? "Couldn’t load recording settings."
    : "Couldn’t save this setting.";
  if (phone)
    return (
      <div className="f-problem" role="alert">
        <span className="slot">
          <CircleAlert size={20} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="record-problem">{text}</span>
        <button
          type="button"
          className="f-btn outlined sm"
          disabled={disabled}
          onClick={retry}
        >
          <RotateCw size={16} aria-hidden />
          Try again
        </button>
      </div>
    );
  return load ? (
    <div role="alert" className="flex items-center gap-3 py-2 text-sm">
      <TriangleAlert className="size-4 text-muted-foreground" aria-hidden />
      <span className="flex-1">{text}</span>
      <RetryButton size="sm" className="record-row-action" onClick={retry} />
    </div>
  ) : (
    <div className="record-save-alert">
      <span className="text-sm" role="alert">
        {text}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        className="record-row-action"
        onClick={retry}
      >
        Try again
      </Button>
    </div>
  );
}

function Preference({
  phone,
  checked,
  disabled,
  change,
}: {
  phone: boolean;
  checked: boolean;
  disabled: boolean;
  change: (enabled: boolean) => void;
}) {
  const id = useId();
  const attrs = {
    "aria-labelledby": `${id}-label`,
    "aria-describedby": `${id}-hint`,
    disabled,
  };
  if (phone)
    return (
      <div className="push-settings">
        <button
          type="button"
          className="push-privacy"
          role="switch"
          aria-checked={checked}
          {...attrs}
          onClick={() => change(!checked)}
        >
          <span className="push-title" id={`${id}-label`}>
            {label}
          </span>
          <span className="record-track" aria-hidden />
          <span className="push-detail" id={`${id}-hint`}>
            {hint}
          </span>
        </button>
      </div>
    );
  return (
    <div className={`${row} record-preference rounded-lg border bg-card`}>
      <div className="record-switch">
        <label htmlFor={id} id={`${id}-label`}>
          {label}
        </label>
        <p id={`${id}-hint`} className={description}>
          {hint}
        </p>
      </div>
      <Switch
        id={id}
        size="default"
        checked={checked}
        {...attrs}
        onCheckedChange={change}
      />
    </div>
  );
}

function RecordingRow({
  item,
  platform,
  select,
  line,
  disabled,
}: {
  item: Original;
  platform: Platform;
  select: (button: HTMLButtonElement) => void;
  line: boolean;
  disabled: boolean;
}) {
  const phone = platform === "android" || platform === "ios";
  const tablet = platform === "ipad";
  const { stamp, info, action: name } = metadata(item, platform);
  const Icon = icon[item.source];
  const [tip, setTip] = useState(false);
  useLayoutEffect(() => {
    if (!tip) return;
    // Dismiss the visible hint even when keyboard focus is elsewhere.
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setTip(false);
      }
    }
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [tip]);
  const action = {
    "aria-label": name,
    disabled,
    "aria-haspopup": "dialog" as const,
    "data-remove": item.rootId,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      setTip(false);
      select(event.currentTarget);
    },
  };
  const trash = (
    <Trash2
      aria-hidden
      size={phone || tablet ? 18 : 16}
      strokeWidth={phone || tablet ? 1.75 : 2}
      className={tablet ? "size-4.5" : undefined}
    />
  );
  const remove = (
    <Tooltip open={tip} onOpenChange={setTip}>
      <TooltipTrigger
        render={
          phone ? (
            <button
              type="button"
              className="f-iconbtn record-remove"
              {...action}
            >
              {trash}
            </button>
          ) : (
            <Button
              variant="ghost-destructive"
              size="icon"
              className="record-remove"
              {...action}
            >
              {trash}
            </Button>
          )
        }
      />
      <TooltipContent side="top" align="end">
        Delete audio
      </TooltipContent>
    </Tooltip>
  );
  if (phone)
    return (
      <li className={`f-row2${line ? " line" : ""}`}>
        <span className="slot">
          <Icon size={20} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="text">
          <span className="l1 record-name">
            <span>{stamp}</span>
          </span>
          <span className="l2 record-info">{info}</span>
        </span>
        <span className="trail">{remove}</span>
      </li>
    );
  return (
    <li className="record-item">
      <Item className="px-0">
        <ItemMedia variant="icon">
          <Icon className="text-muted-foreground" aria-hidden />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="record-name block w-full line-clamp-none">
            {stamp}
          </ItemTitle>
          <ItemDescription className="record-info line-clamp-none">
            {info}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="record-actions">{remove}</ItemActions>
      </Item>
    </li>
  );
}

function Confirmation({
  item,
  platform,
  cancel,
  accept,
  failed,
  pending,
}: {
  item: Original;
  platform: Platform;
  cancel: () => void;
  accept: () => void;
  failed?: boolean;
  pending?: Settings["state"]["pending"];
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const box = modal.current;
    if (!box) return;
    box.showModal();
    safe.current?.focus({ preventScroll: true });
    return () => box.close();
  }, []);
  const { stamp, info } = metadata(item, platform);
  const content = (
    <span className="record-dialog">
      <span>
        <span className="record-name">{stamp}</span>
        <span className="record-info">{info}</span>
      </span>
      <span className="record-dialog-note">
        This permanently deletes the audio from {equipment[platform]}. Posts and
        transcripts stay unchanged.
      </span>
      {failed && <span role="alert">Couldn’t delete this audio.</span>}
    </span>
  );
  const action = failed ? "Try again" : "Delete";
  if (platform === "ios" || platform === "android")
    return (
      <dialog
        className="m-sheet f-dialog in"
        aria-labelledby={id}
        aria-describedby={`${id}-why`}
        ref={modal}
        onCancel={(event) => {
          event.preventDefault();
          cancel();
        }}
      >
        <div className="m-sheet-panel">
          <header>
            <h2 id={id}>{removeTitle}</h2>
          </header>
          <section className="m-sheet-body">
            <div className="f-confirm">
              <p id={`${id}-why`}>{content}</p>
              <div className="dlg-actions">
                <button
                  type="button"
                  onClick={cancel}
                  ref={safe}
                  disabled={pending === "delete"}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-danger
                  disabled={!!pending}
                  onClick={accept}
                >
                  {action}
                </button>
              </div>
            </div>
          </section>
        </div>
      </dialog>
    );
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
    >
      <AlertDialogContent
        className="record-confirm"
        initialFocus={safe}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{removeTitle}</AlertDialogTitle>
          <AlertDialogDescription>{content}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={safe} disabled={pending === "delete"}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!!pending}
            onClick={accept}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RecordingSettings({
  platform,
  settings,
}: {
  platform: Platform;
  settings: Settings;
}) {
  const { state, refresh, select, confirm, cancel, setPreference } = settings;
  const { selected, archive, pending, readFailed, retryPreference } = state;
  const phone = platform === "ios" || platform === "android";
  const saved = useId();
  const page = useRef<HTMLDivElement>(null);
  const [announce, say] = useState("");
  const original = useRef<HTMLButtonElement | null>(null);
  const hintClass = phone ? "record-empty" : description;

  function focusSwitch() {
    page.current
      ?.querySelector<HTMLElement>('[role="switch"]')
      ?.focus({ preventScroll: true });
  }
  function close() {
    if (pending === "delete") return;
    cancel();
    const trigger = original.current;
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
  }
  async function remove() {
    if (!selected || !archive) return;
    const index = archive.originals.indexOf(selected);
    const sibling =
      archive.originals[index + 1] ?? archive.originals[index - 1];
    if (!(await confirm(selected.rootId))) return;
    say("Audio deleted.");
    requestAnimationFrame(() => {
      const buttons =
        page.current?.querySelectorAll<HTMLButtonElement>("[data-remove]");
      const next =
        buttons &&
        Array.from(buttons).find(
          (button) => button.dataset.remove === sibling?.rootId,
        );
      (
        next ?? page.current?.querySelector<HTMLElement>(".record-focus")
      )?.focus({ preventScroll: true });
    });
  }
  return (
    <div
      data-recordings=""
      ref={page}
      className={phone ? "record-page" : "text-sm"}
    >
      {readFailed ? (
        <Failure
          phone={phone}
          load
          retry={async () => {
            await refresh();
            focusSwitch();
          }}
        />
      ) : !archive ? (
        <p role="status" className={hintClass}>
          Loading recordings…
        </p>
      ) : (
        <>
          <Preference
            phone={phone}
            checked={archive.deleteAfterOrganizing}
            disabled={!!pending}
            change={setPreference}
          />
          {retryPreference !== undefined && (
            <Failure
              phone={phone}
              disabled={!!pending}
              retry={async () => {
                if (await setPreference(retryPreference)) focusSwitch();
              }}
            />
          )}
          {phone && <div className="f-sep" />}
          <section aria-labelledby={saved} className="record-saved">
            <div className={phone ? "f-section" : "mb-1"}>
              <h2
                id={saved}
                tabIndex={-1}
                className={
                  phone ? "record-focus" : "record-focus text-base font-medium"
                }
              >
                Saved audio
              </h2>
            </div>
            {!archive.originals.length ? (
              <p role="status" className={hintClass}>
                No saved recordings.
              </p>
            ) : (
              <ul className="record-rows" aria-label="Saved audio">
                {archive.originals.map((item, i) => (
                  <RecordingRow
                    key={item.rootId}
                    item={item}
                    platform={platform}
                    disabled={!!pending}
                    select={(button) => {
                      original.current = button;
                      say("");
                      select(item.rootId);
                    }}
                    line={i < archive.originals.length - 1}
                  />
                ))}
              </ul>
            )}
          </section>
          {selected && (
            <Confirmation
              item={selected}
              platform={platform}
              failed={state.deleteFailed}
              pending={pending}
              cancel={close}
              accept={remove}
            />
          )}
          <span className="sr-only" role="status">
            {announce}
          </span>
        </>
      )}
    </div>
  );
}
