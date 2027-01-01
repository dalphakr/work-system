import { useQueryClient } from "@tanstack/react-query";
import type {
  CaptureDevices,
  CaptureRequest,
  StartTranscription,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import {
  microphoneOffId,
  systemAudioId,
} from "@work-system/protocol/transcription-media";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@work-system/ui/components/ui/toggle-group";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { CapturePrivacy } from "@work-system/ui/patterns/transcription/live";
import {
  ChevronDown,
  CircleAlert,
  FileAudio,
  Info,
  Laptop,
  LoaderCircle,
  Lock,
  Mic,
  MicOff,
  RotateCw,
  Upload,
  Video,
  Volume2,
  X,
} from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { capturePlatform } from "./client";
import { recordingModels } from "./selection";
import { setupAction, setupInputs, useSetupDevices } from "./setup-action";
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
  renderModes?: (help: ReactNode) => ReactNode;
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
  request,
  isPrivate,
  source,
  inputs,
}: {
  request?: CaptureRequest;
  isPrivate: boolean;
  source: Source;
  inputs: ReturnType<typeof setupInputs>;
}) {
  const platform = capturePlatform();
  const device =
    source === "mac"
      ? "your Mac"
      : platform === "mac"
        ? "this Mac"
        : platform === "ipad"
          ? "this iPad"
          : "this device";
  const audio = inputs.systemAudio
    ? inputs.microphoneOff
      ? "All audio playing on this Mac. The microphone is off."
      : "All audio playing on this Mac and your microphone."
    : request
      ? inputs.appId
        ? "Only your microphone and the selected app are recorded."
        : "Choose the audio to include on this Mac."
      : undefined;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            aria-label="Audio and privacy"
            title="Audio and privacy"
            variant="ghost"
            size={request ? "icon-sm" : platform === "ipad" ? "lg" : "default"}
            className={cn(
              "text-muted-foreground hover:text-foreground aria-expanded:text-foreground",
              !request && "mr-auto",
            )}
          />
        }
      >
        <Info aria-hidden />
        {!request && (
          <span className="@max-[470px]/setup:hidden">Audio and privacy</span>
        )}
      </PopoverTrigger>
      <PopoverContent
        aria-label="Audio and privacy"
        data-transcription="audio-details"
        side={request ? "bottom" : "top"}
        sideOffset={request ? 6 : platform === "ipad" ? 8 : 16}
        align={request ? "end" : "start"}
        className={cn(
          "w-85 overflow-y-auto p-3 wrap-anywhere",
          request
            ? "max-h-(--available-height) max-w-[calc(100vw-2rem)]"
            : "max-h-[min(48dvh,var(--available-height))] max-w-[calc(100vw-2.5rem)]",
        )}
      >
        <dl className="flex flex-col gap-2.5">
          <div>
            <dt className="font-medium">Audio</dt>
            <dd className="text-muted-foreground">
              {audio
                ? `${audio} Audio stays on this Mac. Only text is sent.`
                : `Stays on ${device}. Only text is sent.`}
            </dd>
          </div>
          <div>
            <dt className="font-medium">Model</dt>
            <dd className="text-muted-foreground">
              {source === "mac"
                ? "Choose a model on your Mac. It gets the text only when you choose Organize there."
                : source === "file"
                  ? "Choose a model after posting. It gets the text only when you choose Organize."
                  : "Choose a model after you stop. It gets the text only when you choose Organize."}
            </dd>
          </div>
          <div>
            <dt className="font-medium">
              {request ? "Who can read it" : "Threads"}
            </dt>
            <dd className="text-muted-foreground">
              {request
                ? request.isPrivate
                  ? "This request is private. Only you can read the transcript and its threads."
                  : isPrivate
                    ? "Private is on. Only you can read the transcript and its threads."
                    : "Private is off. Everyone with access to this channel can read the transcript and its threads."
                : `Each topic gets its own thread. ${isPrivate ? "Only you" : "Everyone with channel access"} can read the threads and the original transcript.`}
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

const allAudio = { id: systemAudioId, name: "All system audio" };
const micOff = { id: microphoneOffId, name: "Off" };

function DeviceSelect({
  name,
  items,
  extra,
  value,
  labeled,
  loading,
  disabled,
  describedBy,
  onChange,
}: {
  name: "Meeting app" | "Call audio" | "Microphone";
  items: CaptureDevices["apps"];
  extra?: CaptureDevices["apps"][number];
  value?: string;
  labeled: boolean;
  loading: boolean;
  disabled: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const app = name !== "Microphone";
  const DeviceIcon = app ? Video : Mic;
  const ExtraIcon = app ? Volume2 : MicOff;
  const special = !!extra && value === extra.id;
  const Icon = special ? ExtraIcon : DeviceIcon;
  const label = (item: CaptureDevices["apps"][number]) =>
    app && item.id === "tab" && !labeled ? "Meeting tab" : item.name;
  const current = special ? extra : items.find((item) => item.id === value);
  const placeholder = loading
    ? "Loading…"
    : name === "Call audio"
      ? "Choose audio"
      : !items.length && !extra
        ? app || labeled
          ? "Unavailable"
          : "Default microphone"
        : app
          ? "Choose app"
          : "Choose microphone";
  const display =
    special && !app && !labeled
      ? "Mic off"
      : current
        ? label(current)
        : placeholder;
  const unavailable = disabled || (!items.length && !extra);
  const selected = current?.id ?? "";
  if (!labeled) {
    const fixed =
      special ||
      (app && current?.id === "tab") ||
      (name === "Call audio" && !selected);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={unavailable}
          render={
            <Button
              type="button"
              variant="outline"
              data-picker={name}
              data-value={selected}
              aria-label={`${name}, ${display}`}
              aria-describedby={describedBy}
              title={display}
              className={cn(
                "font-normal",
                fixed
                  ? "min-w-max flex-none"
                  : "min-w-0 max-w-80 flex-initial shrink",
                !fixed && name === "Call audio" && "min-w-[min(9.25rem,50%)]",
              )}
            />
          }
        >
          <Icon aria-hidden />
          <span className="truncate">{display}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          sideOffset={6}
          className="w-max min-w-[min(14rem,100vw-2rem)] max-w-[min(20rem,100vw-2rem)] wrap-anywhere"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>{name}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={selected} onValueChange={onChange}>
              {items.map((item) => (
                <DropdownMenuRadioItem
                  closeOnClick
                  key={item.id}
                  value={item.id}
                  className={extra ? "gap-2" : undefined}
                >
                  {extra && (
                    <DeviceIcon aria-hidden className="text-muted-foreground" />
                  )}
                  <span className="min-w-0 whitespace-normal wrap-anywhere">
                    {label(item)}
                  </span>
                </DropdownMenuRadioItem>
              ))}
              {extra && (
                <>
                  {items.length > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuRadioItem
                    closeOnClick
                    value={extra.id}
                    className="gap-2"
                  >
                    <ExtraIcon aria-hidden className="text-muted-foreground" />
                    {extra.name}
                  </DropdownMenuRadioItem>
                </>
              )}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  const options = items.map((item) => (
    <option key={item.id} value={item.id}>
      {item.name}
    </option>
  ));
  return (
    <label className="flex max-w-full min-w-[min(12.25rem,100%)] flex-1 flex-col gap-1.5 font-medium">
      {name}
      <span className="relative flex min-w-0 items-center rounded-lg font-normal shadow-xs has-disabled:text-muted-foreground">
        <Icon
          aria-hidden
          className="pointer-events-none absolute left-2.5 size-4"
        />
        <select
          aria-label={name}
          aria-describedby={describedBy}
          title={display}
          disabled={unavailable}
          className="h-8 w-full min-w-0 cursor-pointer appearance-none truncate rounded-lg border border-input bg-background px-8 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-default"
          value={selected}
          onChange={(e) => onChange(e.target.value)}
        >
          {!current && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {extra && items.length > 0 ? (
            <optgroup label={app ? "Meeting apps" : "Microphones"}>
              {options}
            </optgroup>
          ) : (
            options
          )}
          {extra && <option value={extra.id}>{extra.name}</option>}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute right-2 size-4 text-muted-foreground"
        />
      </span>
    </label>
  );
}

function FileField({
  file,
  input,
  busy,
  onChange,
}: {
  file?: File;
  input: RefObject<HTMLInputElement | null>;
  busy: boolean;
  onChange: (file?: File) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const tablet = capturePlatform() === "ipad";
  const name = file?.name ?? "";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot) : "";
  return (
    <div className="min-w-0">
      <input
        hidden
        type="file"
        accept="audio/*,video/*,.wav,.m4a,.mp3,.aac,.ogg,.webm,.mp4,.mov"
        disabled={busy}
        ref={input}
        onChange={(event) => {
          const next = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!next) return;
          setExpanded(false);
          onChange(next);
        }}
      />
      {file ? (
        <div className="flex min-h-8 min-w-0 items-center gap-2 pl-2.5">
          <FileAudio className="size-4 shrink-0" />
          <button
            type="button"
            disabled={busy}
            aria-label={name}
            aria-expanded={expanded}
            title={name}
            onClick={() => setExpanded(!expanded)}
            className="flex min-w-0 items-center text-left font-medium wrap-anywhere hover:underline"
          >
            {expanded ? (
              name
            ) : (
              <>
                <span className="truncate">
                  {name.slice(0, name.length - extension.length)}
                </span>
                <span className="max-w-1/2 shrink-0 truncate">{extension}</span>
              </>
            )}
          </button>
          <span className="shrink-0 text-[13px] text-muted-foreground">
            {file.size < 1e6
              ? `${Math.ceil(file.size / 1000)} KB`
              : `${(file.size / 1e6).toFixed(1)} MB`}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={tablet ? "size-11" : undefined}
            disabled={busy}
            aria-label="Remove file"
            onClick={() => onChange()}
          >
            <X />
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size={tablet ? "lg" : "default"}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Upload />
          Choose file…
        </Button>
      )}
    </div>
  );
}

function Waiting({
  name,
  isPrivate,
  busy,
  error,
  onDismiss,
  size,
}: Pick<SetupProps, "busy" | "error" | "onDismiss" | "size"> & {
  name?: string;
  isPrivate: boolean;
}) {
  return (
    <div
      data-transcription="setup"
      className={cn(
        "flex min-w-0 items-center justify-between gap-4 border-t bg-background py-4 text-sm",
        threadPaddingX[size],
      )}
    >
      <div
        className="flex min-w-0 items-start gap-3 wrap-anywhere"
        role="status"
      >
        <LoaderCircle className="size-5 shrink-0 animate-spin" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">Waiting for your Mac</p>
          <p className="mt-1 text-pretty text-muted-foreground">
            Confirm the meeting app and microphone on {name || "your Mac"}.
            Nothing is captured until then.
          </p>
          {isPrivate && (
            <p className="mt-1.5 text-xs">Private · Only you can read it.</p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={onDismiss}
      >
        Cancel request
      </Button>
    </div>
  );
}

export function Setup({
  client,
  channel,
  initialPrivate,
  request,
  waiting = false,
  busy,
  error,
  size,
  renderModes,
  onDismiss,
  onStart,
}: SetupProps) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<Source>(
    request ? "call" : waiting ? "mac" : "room",
  );
  const [mic, setMic] = useState("");
  const [app, setApp] = useState("");
  const [system, setSystem] = useState<"mixed" | "off">();
  const [file, setFile] = useState<File>();
  const [invalidFile, setInvalidFile] = useState<File>();
  const [selectedPrivate, setPrivate] = useState(initialPrivate);
  const isPrivate = request?.isPrivate || selectedPrivate;
  const platform = capturePlatform();
  const tablet = platform === "ipad";
  const lookup = useSetupDevices(
    client,
    source,
    waiting,
    error,
    system === "off",
  );
  const { devices, failed, checking } = lookup;
  const inputs = setupInputs(platform, source, devices, app, mic, system);
  const {
    microphones,
    apps,
    microphoneId,
    appId,
    appName,
    disconnected,
    capable,
    systemAudio,
  } = inputs;
  // Dropping host support invalidates the local choice, even if it returns.
  useEffect(() => {
    if (!capable || waiting) setSystem(undefined);
  }, [capable, waiting]);
  const unreadable =
    !!file &&
    (file === invalidFile || !file.size || file.size > 512 * 1024 ** 2);
  const cache = useQueryClient();
  useEffect(() => {
    if (!file || source !== "file" || unreadable) return;
    void cache.prefetchQuery(recordingModels(client, channel.id));
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onerror = () => setInvalidFile(file);
    audio.src = url;
    return () => {
      audio.onerror = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [cache, client, channel.id, source, file, unreadable]);
  const lastPress = useRef(-Infinity);
  if (waiting)
    return (
      <Waiting
        name={devices?.macName ?? client.snapshot().macName}
        isPrivate={isPrivate}
        busy={busy}
        error={error}
        onDismiss={onDismiss}
        size={size}
      />
    );

  const action = setupAction(
    source,
    platform,
    devices,
    failed,
    unreadable,
    inputs,
  );
  const recovery = action.kind !== "start";
  const live = source === "room" || source === "call";
  const unavailable =
    source === "file"
      ? !file
      : !devices ||
        (live && (disconnected || (!!request && !microphoneId))) ||
        (source === "call" && !appId);
  const disabled = busy || checking || (!recovery && unavailable);
  const failure =
    !busy && !checking && !recovery
      ? live && disconnected
        ? "Microphone disconnected. Choose another."
        : lookup.failure
      : undefined;
  const hint =
    (action.kind === "settings" && lookup.settingsError) ||
    failure ||
    action.hint;
  const hintId = `${id}-hint`;
  const help = (
    <AudioPrivacy
      request={request}
      source={source}
      isPrivate={isPrivate}
      inputs={inputs}
    />
  );

  function activate(event: MouseEvent<HTMLButtonElement>) {
    const now = performance.now();
    if (
      disabled ||
      event.detail > 1 ||
      ((event.clientX || event.clientY) && now - lastPress.current < 350)
    )
      return;
    if (event.detail) lastPress.current = now;
    switch (action.kind) {
      case "check":
      case "refresh":
        lookup.refresh();
        return;
      case "settings":
        lookup.openSettings();
        return;
      case "replace":
        input.current?.click();
        return;
    }
    if (source === "file") protectStopGesture(event);
    onStart(
      {
        channelId: channel.id,
        isPrivate,
        source,
        ...(source === "call" && { appId }),
        ...(live && { microphoneId }),
        ...(source === "file" && { file }),
      },
      appName,
    );
  }
  const appField = (
    <DeviceSelect
      name={capable ? "Call audio" : "Meeting app"}
      extra={capable ? allAudio : undefined}
      labeled={!!request}
      items={apps}
      value={appId}
      loading={!devices && !failed}
      disabled={busy}
      describedBy={
        recovery && (failed || (!apps.length && !capable)) ? hintId : undefined
      }
      onChange={(value) => {
        if (busy) return;
        lookup.clearFailure();
        if (value === systemAudioId && capable) {
          setSystem((previous) => previous ?? "mixed");
        } else if (apps.some((item) => item.id === value)) {
          setSystem(undefined);
          setApp(value);
        }
      }}
    />
  );
  const micField = (
    <DeviceSelect
      name="Microphone"
      extra={systemAudio ? micOff : undefined}
      labeled={!!request}
      items={microphones}
      value={microphoneId}
      loading={!devices && !failed}
      disabled={busy}
      describedBy={action.alert || disconnected ? hintId : undefined}
      onChange={(value) => {
        if (busy) return;
        lookup.clearFailure();
        if (value === microphoneOffId && systemAudio) {
          setSystem("off");
        } else if (microphones.some((item) => item.id === value)) {
          if (systemAudio) setSystem("mixed");
          setMic(value);
        }
      }}
    />
  );
  if (request) {
    const settings = action.kind === "settings";
    const stack = [...apps, ...microphones].some(
      (item) => item.name.length > 23,
    );
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onDismiss();
        }}
      >
        <DialogContent
          className="@container/request max-h-[calc(100dvh-2rem)] max-w-[min(30rem,100vw-2rem)] gap-0 overflow-hidden p-0 shadow-none sm:max-w-120"
          initialFocus={title}
          showCloseButton={false}
        >
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 [&>*]:min-w-0 [&>*]:shrink-0">
            <header>
              <div className="-my-1 flex items-center gap-0.5">
                <DialogTitle
                  ref={title}
                  tabIndex={-1}
                  className="leading-5 outline-none"
                >
                  Transcribe this meeting?
                </DialogTitle>
                {help}
              </div>
              <DialogDescription className="mt-1 text-pretty">
                Another device on your account requested a transcript in{" "}
                <bdi className="font-medium text-foreground wrap-anywhere">
                  #{request.channelName}
                </bdi>
                . This Mac won’t record until you start.
              </DialogDescription>
            </header>
            <section aria-label="Audio sources">
              <div
                className={cn(
                  "flex flex-wrap gap-3",
                  stack && "[&>label]:basis-full",
                )}
              >
                {appField}
                {micField}
              </div>
              {(recovery || disconnected) && (
                <div
                  className={cn(
                    "mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere",
                    settings &&
                      "@max-[25rem]/request:mt-2.5 @max-[25rem]/request:flex-col @max-[25rem]/request:items-start @max-[25rem]/request:gap-0",
                  )}
                >
                  <span
                    role="alert"
                    id={hintId}
                    className="flex items-start gap-1.5"
                  >
                    {(action.alert || disconnected) && (
                      <CircleAlert
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-destructive"
                      />
                    )}
                    {hint}
                  </span>
                  {settings ? (
                    <button
                      type="button"
                      className="inline-flex min-h-8 shrink-0 cursor-pointer items-center font-medium whitespace-nowrap underline decoration-1 underline-offset-3 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring @max-[25rem]/request:ml-5.5"
                      aria-describedby={hintId}
                      disabled={disabled}
                      onClick={activate}
                    >
                      {action.label}
                    </button>
                  ) : (
                    recovery && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={activate}
                      >
                        {action.label}
                      </Button>
                    )
                  )}
                </div>
              )}
            </section>
            <section
              aria-label="Transcript visibility"
              className="grid justify-items-start font-medium"
            >
              {request.isPrivate ? (
                <span className="inline-flex items-center gap-1.5">
                  <Lock aria-hidden className="size-4" />
                  Private
                </span>
              ) : (
                <label
                  htmlFor={id}
                  className="inline-flex cursor-pointer items-center gap-1.5"
                >
                  <Checkbox
                    id={id}
                    aria-label="Private"
                    disabled={busy}
                    checked={isPrivate}
                    onCheckedChange={setPrivate}
                  />
                  Private
                </label>
              )}
            </section>
            {failure && !disconnected && (
              <p role="alert" className="text-destructive wrap-anywhere">
                {failure}
              </p>
            )}
          </div>
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3 @max-[25rem]/request:grid @max-[25rem]/request:grid-cols-[minmax(min-content,2fr)_minmax(min-content,3fr)] @max-[16.5rem]/request:grid-cols-1">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onDismiss}
            >
              Decline
            </Button>
            <Button
              type="button"
              className="min-w-34"
              disabled={disabled || recovery}
              onClick={activate}
            >
              {busy ? (
                <>
                  <LoaderCircle className="animate-spin" />
                  Starting…
                </>
              ) : (
                "Start transcribing"
              )}
            </Button>
          </footer>
        </DialogContent>
      </Dialog>
    );
  }
  const choices: [Source, string, typeof Mic][] = [
    ["room", tablet ? "iPad microphone" : "In person", Mic],
    tablet ? ["mac", "Meeting on my Mac", Laptop] : ["call", "Call", Video],
    ["file", "Audio file", FileAudio],
  ];
  const alert = action.alert || !!failure;
  const note = hint && (
    <p
      id={hintId}
      role={alert ? "alert" : undefined}
      className={cn(
        "-mt-1.5 flex min-w-0 items-start gap-1.5 pl-2.5 wrap-anywhere",
        !alert && "text-muted-foreground",
      )}
    >
      {alert && (
        <CircleAlert
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-destructive"
        />
      )}
      {hint}
    </p>
  );
  const options = (
    <ToggleGroup
      aria-label="Audio source"
      disabled={busy}
      spacing={1}
      size={tablet ? "lg" : "default"}
      className="flex-none gap-0.5"
      value={[source]}
      onValueChange={([value]) => {
        const choice = choices.find(([key]) => key === value);
        if (!choice || busy) return;
        lookup.clearFailure();
        lastPress.current = -Infinity;
        if (choice[0] !== source) setSystem(undefined);
        setSource(choice[0]);
      }}
    >
      {choices.map(([key, label, Icon]) => (
        <ToggleGroupItem
          key={key}
          value={key}
          aria-label={label}
          className={cn(
            "text-muted-foreground hover:text-foreground aria-pressed:text-foreground",
            tablet && "@max-[402px]/setup:px-1.5",
          )}
        >
          {tablet && <Icon aria-hidden className="@max-[540px]/setup:hidden" />}
          <span>{label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
  const fields =
    source === "file" ? (
      <FileField
        input={input}
        file={file}
        busy={busy}
        onChange={(next) => {
          lookup.clearFailure();
          lastPress.current = -Infinity;
          setInvalidFile(undefined);
          setFile(next);
        }}
      />
    ) : source === "mac" ? (
      devices?.macName && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 wrap-anywhere @max-[800px]/setup:pl-2.5">
          <span title={devices.macName} className="min-w-0 font-medium">
            {devices.macName}
          </span>
          <span className="text-muted-foreground">Online · same account</span>
        </div>
      )
    ) : !tablet && !failed ? (
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          source === "call" &&
            "@max-[456px]/setup:[&_button>svg:first-child]:hidden",
        )}
      >
        {source === "call" && (capable || apps.length > 0) && appField}
        {micField}
      </div>
    ) : null;
  const stackInputs = source === "call" || (source === "file" && !!file);
  return (
    <div
      data-transcription="setup"
      className={cn(
        "@container/setup flex min-h-0 min-w-0 flex-col border-t bg-background text-sm",
        tablet ? "border-input" : "shadow-[0_-1px_2px_rgb(0_0_0/5%)]",
      )}
    >
      {renderModes?.(null)}
      <div
        className={cn(
          "flex max-h-[calc(78dvh-3.5rem)] min-w-0 flex-col gap-3 overflow-y-auto pb-4 [&>*]:shrink-0",
          tablet
            ? "pt-3 [&_button]:relative [&_button]:after:absolute [&_button]:after:inset-x-0 [&_button]:after:inset-y-[calc(50%-22px)]"
            : "border-t pt-3.5 @max-[540px]/setup:pt-3",
          threadPaddingX[size],
        )}
      >
        <div
          className={cn(
            "flex min-h-8 min-w-0 items-center gap-2.5",
            tablet
              ? "@max-[800px]/setup:flex-col @max-[800px]/setup:items-start @max-[800px]/setup:gap-2"
              : stackInputs
                ? "@max-[640px]/setup:flex-col @max-[640px]/setup:items-start @max-[640px]/setup:gap-2"
                : "@max-[456px]/setup:flex-col @max-[456px]/setup:items-start @max-[456px]/setup:gap-2",
          )}
        >
          {options}
          {fields && (
            <div
              className={cn(
                "flex max-w-full min-w-0 items-center gap-2.5 before:h-5 before:w-px before:shrink-0 before:bg-input",
                tablet
                  ? "@max-[800px]/setup:before:hidden"
                  : stackInputs
                    ? "@max-[640px]/setup:before:hidden"
                    : "@max-[456px]/setup:before:hidden",
              )}
            >
              {fields}
            </div>
          )}
        </div>
        {note}
        <div
          className={cn(
            "flex min-w-0 items-center justify-end gap-3",
            tablet && "[&>label]:min-h-11",
          )}
        >
          {help}
          <CapturePrivacy
            value={isPrivate}
            onChange={(value) => {
              lastPress.current = -Infinity;
              setPrivate(value);
            }}
            locked={busy}
          />
          <Button
            key={action.kind}
            type="button"
            size={tablet ? "lg" : "default"}
            aria-describedby={hint ? hintId : undefined}
            disabled={disabled}
            onKeyDown={(event) => {
              if (event.repeat && (event.key === "Enter" || event.key === " "))
                event.preventDefault();
            }}
            onClick={activate}
          >
            {busy ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              action.kind === "refresh" && <RotateCw />
            )}
            {busy ? "Starting…" : action.label}
          </Button>
        </div>
      </div>
    </div>
  );
}
