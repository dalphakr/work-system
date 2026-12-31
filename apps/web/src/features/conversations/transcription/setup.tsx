import { useQueryClient } from "@tanstack/react-query";
import type {
  CaptureDevices,
  CaptureRequest,
  StartTranscription,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { duration } from "@work-system/ui/patterns/transcription/format";
import { CapturePrivacy } from "@work-system/ui/patterns/transcription/live";
import {
  AudioLines,
  Check,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  FileAudio,
  Hash,
  Info,
  Laptop,
  LoaderCircle,
  Mic,
  Upload,
  Video,
  X,
} from "lucide-react";
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { captureError, capturePlatform } from "./client";
import { recordingModels } from "./selection";
import { protectStopGesture } from "./stop-gesture";

type Source = TranscriptionSource;
type Channel = { id: string; name: string; project?: string };
type SetupProps = {
  client: TranscriptionClient;
  channel: Channel;
  initialPrivate: boolean;
  request?: CaptureRequest;
  waiting?: boolean;
  busy: boolean;
  error?: string;
  size: ThreadSize;
  onDismiss: () => void;
  onStart: (input: StartTranscription, appName?: string) => void;
};

export function destination(channel: Channel) {
  return `# ${channel.name}${channel.project ? ` in ${channel.project}` : ""}`;
}

export function audience(channel: Channel) {
  return `Everyone with access to # ${channel.name} can read it.`;
}

function AudioPrivacy({
  column,
  isPrivate,
  source,
}: {
  column: RefObject<HTMLDivElement | null>;
  isPrivate: boolean;
  source: Source;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const platform = capturePlatform();
  const device =
    source === "mac"
      ? "your Mac"
      : platform === "mac"
        ? "this Mac"
        : platform === "ipad"
          ? "this iPad"
          : "this device";
  return (
    <Popover>
      <PopoverTrigger
        ref={trigger}
        render={
          <Button
            variant="ghost"
            className="h-7 gap-1.5 rounded-md border-0 px-2 font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground"
          />
        }
      >
        <Info className="size-3.5" />
        Audio and privacy
      </PopoverTrigger>
      <PopoverContent
        aria-label="Audio and privacy"
        data-transcription="audio-details"
        side="top"
        sideOffset={6}
        align="end"
        alignOffset={() => {
          if (!column.current || !trigger.current) return 0;
          return (
            trigger.current.getBoundingClientRect().right -
            column.current.getBoundingClientRect().right
          );
        }}
        collisionAvoidance={{ align: "shift" }}
        className="max-h-(--available-height) w-85 max-w-[calc(100vw-1rem)] overflow-y-auto p-3 wrap-anywhere"
      >
        <dl className="flex flex-col gap-2.5">
          <div>
            <dt className="font-medium">Audio</dt>
            <dd className="text-muted-foreground">
              Stays on {device}. Only the text is sent.
            </dd>
          </div>
          <div>
            <dt className="font-medium">Model</dt>
            <dd className="text-muted-foreground">
              {source === "mac"
                ? "After you stop, choose a model on your Mac. It gets the text only when you choose Organize there."
                : source === "file"
                  ? "After Transcribe and post, choose a model. It gets the text only when you choose Organize."
                  : "After you stop, choose a model. It gets the text only when you choose Organize."}
            </dd>
          </div>
          <div>
            <dt className="font-medium">Threads</dt>
            <dd className="text-muted-foreground">
              Each topic gets its own thread when you choose Organize.{" "}
              {isPrivate
                ? "Only you can read them"
                : "Everyone with channel access can read them"}
              , including the original transcript.
            </dd>
          </div>
          <div>
            <dt className="font-medium">Before you start</dt>
            <dd className="text-muted-foreground">
              Let everyone know you’re transcribing this conversation.
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}

function DeviceSelect({
  name,
  items,
  value,
  onChange,
}: {
  name: string;
  items: CaptureDevices["apps"];
  value: string;
  onChange: (value: string) => void;
}) {
  const app = name === "Meeting app";
  const Icon = app ? Video : Mic;
  return (
    <label className="flex min-w-0 flex-col gap-2">
      <span className="font-medium">{name}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="relative flex min-w-0 flex-1 items-center">
          <Icon className="pointer-events-none absolute left-2.5 size-4" />
          <select
            aria-label={name}
            className="h-8 w-full min-w-0 appearance-none truncate rounded-[10px] border border-input bg-background pr-8 pl-8 shadow-xs"
            value={value}
            onChange={(e) => onChange(e.target.value)}
          >
            {(!items.length || !value) && (
              <option value="">
                {app
                  ? items.length
                    ? "Choose a meeting app"
                    : "No meeting app available"
                  : "Default microphone"}
              </option>
            )}
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 size-4 text-muted-foreground" />
        </span>
        {!app && (
          <AudioLines
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        )}
      </span>
    </label>
  );
}

function FileField({
  file,
  onChange,
}: {
  file?: File;
  onChange: (file?: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [length, setLength] = useState<number>();
  useEffect(() => {
    setLength(undefined);
    if (!file) return;
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration)) setLength(audio.duration * 1000);
    };
    audio.src = url;
    return () => {
      audio.onloadedmetadata = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <span className="font-medium">Audio file</span>
      <input
        hidden
        type="file"
        accept="audio/*,video/*,.wav,.m4a,.mp3,.aac,.ogg,.webm,.mp4,.mov"
        ref={input}
        onChange={(event) => {
          onChange(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {file ? (
        <div className="flex w-full items-center gap-2.5 rounded-[10px] border py-2 pr-2 pl-3">
          <FileAudio className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium" title={file.name}>
              {file.name}
            </div>
            <div className="text-muted-foreground">
              {length !== undefined && `${duration(length)} · `}
              {file.size < 1e6
                ? `${Math.ceil(file.size / 1000)} KB`
                : `${(file.size / 1e6).toFixed(1)} MB`}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove file"
            onClick={() => onChange()}
          >
            <X />
          </Button>
        </div>
      ) : (
        <Button variant="outline" onClick={() => input.current?.click()}>
          <Upload />
          Choose audio file…
        </Button>
      )}
      <p className="text-muted-foreground">
        Nothing is posted until you choose Transcribe and post.
      </p>
    </div>
  );
}

function choices(
  mac: boolean,
  tablet: boolean,
  macName?: string,
): [Source, string, string][] {
  return [
    !tablet
      ? [
          "room",
          "In the room",
          mac
            ? "This Mac’s microphone picks up everyone nearby."
            : "This device's microphone picks up everyone nearby.",
        ]
      : [
          "room",
          "This iPad's microphone",
          "People in the room, or a call on speaker.",
        ],
    !tablet
      ? [
          "call",
          "On a call",
          mac
            ? "Your microphone and the sound of one meeting app. Nothing else this Mac plays is captured."
            : "Your microphone and the sound of one meeting tab. Choose a tab and enable tab audio.",
        ]
      : [
          "mac",
          "Meeting on my Mac",
          `${macName ?? "Your Mac"} captures the meeting. You confirm there first.`,
        ],
    ["file", "An audio file", "A recorded call or meeting. No live view."],
  ];
}

export function Setup({
  client,
  channel,
  initialPrivate,
  request,
  waiting,
  busy,
  error,
  size,
  onDismiss,
  onStart,
}: SetupProps) {
  const sourceId = useId();
  const [devices, setDevices] = useState<CaptureDevices>();
  const [problem, setProblem] = useState("");
  const [source, setSource] = useState<Source>(
    request ? "call" : waiting ? "mac" : "room",
  );
  const [mic, setMic] = useState("");
  const [app, setApp] = useState("");
  const [file, setFile] = useState<File>();
  const [selectedPrivate, setPrivate] = useState(initialPrivate);
  const isPrivate = request?.isPrivate || selectedPrivate;
  const requestTitle = useRef<HTMLHeadingElement>(null);
  const cache = useQueryClient();
  useEffect(() => {
    if (file && source === "file")
      void cache.prefetchQuery(recordingModels(client, channel.id));
  }, [cache, client, channel.id, source, file]);
  const [attempt, reload] = useState(0);
  const details = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const mac = capturePlatform() === "mac";
  const tablet = capturePlatform() === "ipad";
  useEffect(() => {
    if (waiting || source === "file") return;
    let active = true;
    let sequence = 0;
    const read = () => {
      const seq = ++sequence;
      void client
        .devices()
        .then((list) => {
          if (!active || seq !== sequence) return;
          setDevices(list);
          setProblem("");
        })
        .catch((reason: unknown) => {
          if (active && seq === sequence) {
            setDevices(undefined);
            setProblem(captureError(reason));
          }
        });
    };
    read();
    window.addEventListener("focus", read);
    navigator.mediaDevices?.addEventListener?.("devicechange", read);
    return () => {
      active = false;
      window.removeEventListener("focus", read);
      navigator.mediaDevices?.removeEventListener?.("devicechange", read);
    };
  }, [client, waiting, source, attempt]);
  const microphones = devices?.microphones ?? [];
  const apps = devices?.apps ?? [];
  const permission = devices?.permission ?? "unknown";
  const disabled = permission === "denied";
  const microphoneId = mic || microphones[0]?.id;
  const appId = app || (apps.length === 1 ? apps[0]?.id : undefined);
  const selected = apps.find((item) => item.id === appId);
  const unavailable =
    source === "file"
      ? !file?.size
      : !devices ||
        (source === "mac"
          ? !devices.macName
          : disabled ||
            !!(mic && !microphones.some((item) => item.id === mic)) ||
            (source === "call" && !selected));
  const pad = threadPaddingX[size];
  useLayoutEffect(() => {
    const area = scroller.current;
    const fields = details.current;
    if (!area || !fields) return;
    const reveal = () => {
      const rect = fields.getBoundingClientRect();
      const outer = area.getBoundingClientRect();
      if (rect.bottom > outer.bottom)
        area.scrollTop += Math.min(
          rect.top - outer.top - 8,
          rect.bottom - outer.bottom + 16,
        );
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(fields);
    return () => observer.disconnect();
  }, [source, waiting, request]);
  const target = (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium wrap-anywhere">
      Posts to <Hash className={cn("size-4", request && "-mr-0.5")} />
      {channel.name}
      {channel.project && (
        <span className="font-normal text-muted-foreground">
          in {channel.project}
        </span>
      )}
    </div>
  );
  const destinationControls = (
    <div className="flex min-w-0 flex-[1_1_240px] flex-wrap items-center gap-x-2 gap-y-1">
      {target}
      <AudioPrivacy
        isPrivate={isPrivate}
        source={source}
        column={request ? details : column}
      />
    </div>
  );
  const fields = (
    <div className="flex min-w-0 flex-col gap-4" ref={details}>
      {source === "file" ? (
        <FileField file={file} onChange={setFile} />
      ) : source === "mac" ? (
        <div className="space-y-2">
          <p className="font-medium">Mac</p>
          <div className="flex flex-wrap items-center gap-2">
            <Laptop className="size-4" />
            <span className="font-medium">{devices?.macName ?? "Mac"}</span>
            <span className="text-muted-foreground">
              {devices?.macName ? "Online · same account" : "No Mac connected"}
            </span>
          </div>
          <p className="text-muted-foreground">
            You confirm the meeting app and microphone on your Mac. Nothing is
            captured until then.
          </p>
          {!devices?.macName && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => reload((n) => n + 1)}
            >
              Refresh
            </Button>
          )}
        </div>
      ) : (
        <>
          {source === "call" && (
            <DeviceSelect
              name="Meeting app"
              items={apps}
              value={selected?.id ?? ""}
              onChange={setApp}
            />
          )}
          {!tablet && (
            <DeviceSelect
              name="Microphone"
              items={microphones}
              value={microphoneId ?? ""}
              onChange={setMic}
            />
          )}
          <div className="flex flex-col gap-2">
            <p className="font-medium">Permissions</p>
            <div className="flex min-h-7 flex-wrap items-center gap-2">
              {disabled ? (
                <CircleAlert className="size-4 text-destructive" />
              ) : permission === "granted" ? (
                <Check className="size-4 text-success-foreground" />
              ) : (
                <CircleDashed className="size-4 text-muted-foreground" />
              )}
              <span className="font-medium">Microphone</span>
              <span
                className={
                  disabled ? "text-destructive" : "text-muted-foreground"
                }
              >
                {disabled
                  ? "Off for Work System"
                  : permission === "granted"
                    ? "Allowed"
                    : `${mac ? "macOS" : tablet ? "iPadOS" : "Your browser"} asks when you start.`}
              </span>
              {disabled && (mac || tablet) && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={() =>
                    void client
                      .settings()
                      .catch((reason: unknown) =>
                        setProblem(captureError(reason)),
                      )
                  }
                >
                  {mac ? "Open System Settings" : "Open Settings"}
                </Button>
              )}
            </div>
            {disabled && (
              <p className="text-destructive">
                Couldn't start transcribing. Microphone access is off for Work
                System.
              </p>
            )}
            {source === "call" && (
              <div
                className={cn(
                  "flex min-h-7 flex-wrap items-center gap-2",
                  request && "gap-y-0",
                )}
              >
                <CircleDashed className="size-4 text-muted-foreground" />
                <span className="font-medium">Meeting app audio</span>
                <span className="text-muted-foreground">
                  {!mac
                    ? selected
                      ? "Choose only the meeting tab and enable tab audio when you start."
                      : "Tab audio isn’t available in this browser."
                    : selected
                      ? `macOS asks when you start. Only ${selected.name}’s sound is captured.`
                      : "Open a meeting app and choose it here."}
                </span>
                {!selected && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setApp("");
                      reload((n) => n + 1);
                    }}
                  >
                    Refresh
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {problem && source !== "file" && (
        <p role="alert" className="text-destructive">
          {problem}{" "}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => reload((n) => n + 1)}
          >
            Try again
          </Button>
        </p>
      )}
    </div>
  );
  function start() {
    if (busy || unavailable) return;
    onStart(
      {
        channelId: channel.id,
        isPrivate,
        source,
        ...(source === "call" && { appId }),
        ...((source === "call" || source === "room") && { microphoneId }),
        ...(source === "file" && { file }),
      },
      selected?.name,
    );
  }
  const controls = (
    <div
      className={cn(
        "ml-auto flex flex-wrap items-center justify-end gap-2",
        request &&
          "[&>label]:gap-1.5 [&>label]:px-1 [&>label]:font-medium [&>label:has(:disabled)>span]:opacity-50",
      )}
    >
      <CapturePrivacy
        value={isPrivate}
        onChange={setPrivate}
        locked={busy || request?.isPrivate}
        iconOnly={size === "floating"}
      />
      <Button
        variant={request ? "outline" : "ghost"}
        disabled={busy}
        onClick={onDismiss}
      >
        {request ? "Decline" : "Cancel"}
      </Button>
      <Button
        disabled={busy || unavailable}
        onClick={(event) => {
          if (source === "file") protectStopGesture(event);
          start();
        }}
      >
        {busy && <LoaderCircle className="animate-spin" />}
        {source === "file"
          ? "Transcribe and post"
          : source === "mac"
            ? "Send request to Mac"
            : "Start transcribing"}
      </Button>
    </div>
  );
  const failure = error && (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  );
  if (request)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onDismiss();
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-auto shadow-none sm:max-w-120"
          initialFocus={requestTitle}
          showCloseButton={false}
        >
          <div>
            <DialogTitle
              ref={requestTitle}
              tabIndex={-1}
              className="leading-5 outline-none"
            >
              Transcribe this meeting?
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-pretty">
              Another device on your account asked to transcribe a meeting on
              this Mac. Nothing is captured until you start.
            </DialogDescription>
          </div>
          {fields}
          {failure}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            {destinationControls}
            {controls}
          </div>
        </DialogContent>
      </Dialog>
    );
  return (
    <div
      data-transcription="setup"
      className={cn(
        "@container flex min-h-0 flex-col overflow-y-auto border-t bg-background text-sm",
        size !== "floating" && "max-h-[min(78dvh,720px)]",
      )}
    >
      <div
        ref={scroller}
        className={cn("flex min-h-24 flex-col gap-4 overflow-y-auto py-4", pad)}
      >
        <div className="flex items-start gap-3">
          <AudioLines className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 flex-1 font-medium">Transcribe conversation</p>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close"
            className="-mt-1 -mr-1"
            disabled={busy && !waiting}
            onClick={onDismiss}
          >
            <X />
          </Button>
        </div>
        {waiting ? (
          <div className="flex max-w-140 items-start gap-3 rounded-[10px] border p-4">
            <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
            <div>
              <p className="font-medium">Waiting for your Mac</p>
              <p>Confirm the meeting app and microphone on your Mac.</p>
              <p className="text-muted-foreground">
                {devices?.macName && `${devices.macName} · `}Nothing is captured
                until you confirm there.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid max-w-240 grid-cols-2 gap-x-10 gap-y-4 @max-[680px]:grid-cols-1">
            <div className="flex min-w-0 flex-col gap-2" ref={column}>
              <span className="font-medium">Audio source</span>
              <RadioGroup
                aria-label="Audio source"
                disabled={busy}
                value={source}
                onValueChange={(value) => {
                  if (
                    value === "room" ||
                    value === "call" ||
                    value === "mac" ||
                    value === "file"
                  )
                    setSource(value);
                }}
              >
                {choices(mac, tablet, devices?.macName).map(
                  ([id, label, description]) => (
                    <label
                      htmlFor={`${sourceId}-${id}`}
                      key={id}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-[10px] border px-3 py-2.5 hover:bg-accent",
                        id === source && "border-ring bg-accent",
                      )}
                    >
                      <RadioGroupItem
                        id={`${sourceId}-${id}`}
                        value={id}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium">{label}</span>
                        <br />
                        <span className="text-muted-foreground">
                          {description}
                        </span>
                      </span>
                    </label>
                  ),
                )}
              </RadioGroup>
              {tablet && (
                <p className="text-muted-foreground">
                  iPadOS doesn't let apps capture another app's call audio. For
                  a call on this iPad, use the speaker or your Mac.
                </p>
              )}
            </div>
            {fields}
          </div>
        )}
      </div>
      {failure && <div className={cn("pb-2", pad)}>{failure}</div>}
      <div
        className={cn(
          "flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 pb-4",
          !waiting && "border-t pt-3",
          pad,
        )}
      >
        {waiting ? (
          <p className="min-w-0 flex-[1_1_240px] text-muted-foreground">
            Posts to {destination(channel)} when you stop.
          </p>
        ) : (
          destinationControls
        )}
        {waiting ? (
          <Button variant="ghost" onClick={onDismiss}>
            Cancel request
          </Button>
        ) : (
          controls
        )}
      </div>
    </div>
  );
}
