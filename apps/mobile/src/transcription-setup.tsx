import { conversationCommands as c } from "@work-system/protocol/conversations";
import type {
  CaptureDevices,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import { discover } from "@work-system/protocol/transcription-media";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  FileAudioIcon,
  LaptopIcon,
  LoaderCircleIcon,
  MicIcon,
  RotateCwIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Channel, messageOf, unavailable } from "./api";
import { observe } from "./native";
import { canTranscribe, liveCapture, offset } from "./transcription";
import { phoneStart, protectStopGesture } from "./transcription-model";
import { AudioDetails, usePhoneModels } from "./transcription-privacy";
import {
  useCapture,
  useClient,
  usePhoneRecordings,
} from "./transcription-session";
import {
  type PhoneSource,
  repeatedSetupTap,
  type SetupTap,
  setupAction,
  setupTap,
} from "./transcription-setup-state";
import { fileSize } from "./transfer";
import { useApp, useRead, useTask } from "./workspace";

export type Destination = { channel: Channel; project?: string };

function RecordingFile({
  file,
  select,
  picker,
  onUnreadable,
}: {
  file?: File;
  picker: RefObject<HTMLInputElement | null>;
  onUnreadable: (invalid: boolean) => void;
  select: (file?: File) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const dot = file?.name.lastIndexOf(".") ?? -1;
  useEffect(() => {
    setExpanded(false);
    if (!file) return;
    if (!file.size) {
      onUnreadable(true);
      return;
    }
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onerror = () => onUnreadable(true);
    audio.src = url;
    return () => {
      audio.onerror = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file, onUnreadable]);
  return (
    <>
      <input
        ref={picker}
        hidden
        type="file"
        accept="audio/*,video/*"
        onChange={(event) => {
          const recording = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (recording) select(recording);
        }}
      />
      {file ? (
        <div className="tx-file">
          <FileAudioIcon size={16} />
          <button
            type="button"
            className="tx-file-name"
            aria-label={file.name}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              file.name
            ) : dot <= 0 ? (
              <span className="m-ellipsis">{file.name}</span>
            ) : (
              <>
                <span className="m-ellipsis">{file.name.slice(0, dot)}</span>
                <span>{file.name.slice(dot)}</span>
              </>
            )}
          </button>
          <small>{fileSize(file.size)}</small>
          <button
            type="button"
            aria-label="Remove file"
            onClick={() => select()}
          >
            <XIcon size={16} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="tx-outline"
          onClick={() => picker.current?.click()}
        >
          <UploadIcon size={16} />
          Choose audio file…
        </button>
      )}
    </>
  );
}

export function Setup({
  channel,
  privateDraft,
  openingTap,
  onDismiss,
}: Destination & {
  privateDraft: boolean;
  openingTap?: SetupTap;
  onDismiss?: () => void;
}) {
  const ui = useApp();
  const client = useClient();
  const state = useCapture();
  const current = useRead(c.getChannel, { channelId: channel.id });
  const authorized =
    canTranscribe(current.data ?? channel) && !unavailable(current.error);
  const [source, setSource] = useState<PhoneSource>(
    state.phase === "requesting" ? "mac" : "room",
  );
  const [isPrivate, setPrivate] = useState(
    privateDraft || (state.phase === "requesting" && state.isPrivate),
  );
  const [file, setFile] = useState<File>();
  const [unreadable, setUnreadable] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [devices, setDevices] = useState<CaptureDevices | "failed">();
  const [revision, refresh] = useState(0);
  const hintId = useId();
  const lastTap = useRef(openingTap);
  const recordings = usePhoneRecordings();
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const task = useTask();
  const cancel = useTask();
  const waiting = state.phase === "requesting";
  const busy = state.phase === "starting" || task.pending;
  const mac = devices && devices !== "failed" ? devices.macName : undefined;
  const action = setupAction(source, devices, unreadable);
  const refreshDevices = action.kind === "refresh" || action.kind === "offline";
  const checking = source !== "file" && !devices;
  usePhoneModels(
    authorized && source === "file" && file ? channel.id : undefined,
  );
  useLayoutEffect(() => {
    const panel = sheet.current;
    // The shared dialog host calls showModal after its children mount.
    queueMicrotask(() => {
      if (panel?.isConnected)
        panel.querySelector("h2")?.focus({ preventScroll: true });
    });
    return () => {
      const snapshot = client.snapshot();
      if (
        snapshot.phase === "starting" &&
        snapshot.source !== "file" &&
        snapshot.channelId === channel.id
      )
        void client.discard().catch(() => {});
      if (onDismiss && !liveCapture(snapshot))
        queueMicrotask(() => {
          if (!panel?.isConnected) onDismiss();
        });
    };
  }, [client, channel.id, onDismiss]);
  const choices = [
    [
      "room",
      ui.api.platform === "ios" ? "iPhone microphone" : "Phone microphone",
    ],
    ["mac", "Meeting on my Mac"],
    ["file", "Audio file"],
  ] as const;
  const error =
    busy || checking
      ? undefined
      : task.error
        ? messageOf(task.error)
        : state.error;
  const hint = action.hint ?? error;
  const disabled =
    !authorized || busy || checking || (source === "file" && !file);
  function retry() {
    client.resetError();
    task.reset();
    setDevices(undefined);
    refresh((n) => n + 1);
  }
  function activate(event: React.MouseEvent<HTMLButtonElement>) {
    if (
      disabled ||
      waiting ||
      repeatedSetupTap(lastTap.current, event.nativeEvent) ||
      ui.api.lifetime.signal.aborted ||
      !["idle", "error"].includes(client.snapshot().phase)
    )
      return;
    lastTap.current = setupTap(event.nativeEvent);
    if (refreshDevices) return retry();
    if (action.kind === "replace") return picker.current?.click();
    if (action.kind === "settings") {
      task.run(() => client.settings());
      return;
    }
    const input = phoneStart({
      channelId: channel.id,
      source,
      isPrivate,
      file,
    });
    if (!input) return;
    client.resetError();
    if (input.source === "file") {
      protectStopGesture(event.nativeEvent);
      const saving = client.start(input);
      const { rootId } = client.snapshot();
      ui.close();
      void saving.then(
        () => {
          if (rootId) void recordings.refresh(rootId);
        },
        (error) => {
          if (rootId) recordings.forget(rootId);
          if (
            !ui.api.lifetime.signal.aborted &&
            client.snapshot().phase !== "error"
          )
            ui.toast(messageOf(error));
        },
      );
      return;
    }
    protectStopGesture(event.nativeEvent);
    // Start must run in this gesture. On failure, re-read the actual permission
    // before exposing a generic error, even when the OS rejected immediately.
    const starting = client.start(input);
    setDevices(undefined);
    task.run(async () => {
      try {
        await starting;
      } catch (error) {
        refresh((n) => n + 1);
        throw error;
      }
    });
  }
  useLayoutEffect(() => {
    if (waiting || busy || source === "file") return;
    let request = 0;
    const inspect = () => {
      const tick = ++request;
      // The microphone is local. Do not wait for Mac discovery on this path.
      const read = source === "room" ? discover() : client.devices();
      void read.then(
        (result) => {
          if (tick === request) setDevices(result);
        },
        () => {
          if (tick === request) setDevices("failed");
        },
      );
    };
    inspect();
    const interval = source === "mac" ? setInterval(inspect, 5000) : undefined;
    return () => {
      request++;
      clearInterval(interval);
    };
  }, [client, source, waiting, busy, revision]);
  useEffect(() => {
    if (waiting || source === "file") return;
    return observe((event) => {
      if (
        event.event !== "resume" ||
        !["idle", "error"].includes(client.snapshot().phase)
      )
        return;
      client.resetError();
      if (!task.pending) task.reset();
      refresh((n) => n + 1);
    });
  }, [client, source, waiting, task.reset, task.pending]);
  useLayoutEffect(() => {
    if (
      !authorized ||
      liveCapture(state) ||
      state.phase === "stopping" ||
      state.phase === "pending"
    ) {
      ui.close();
    }
  }, [ui, state, authorized]);
  useLayoutEffect(() => {
    if (waiting || !body.current) return;
    // The selected input and any permission error stay above the footer.
    body.current.scrollTop = source === "room" ? 0 : body.current.scrollHeight;
  }, [source, hint, file, mac, waiting]);
  if (!authorized) return null;
  return (
    <div className="tx-setup tx-sheet tx-entry" ref={sheet}>
      <div className="tx-title">
        <h2 tabIndex={-1}>Transcribe conversation</h2>
        <button
          type="button"
          className="tx-round"
          aria-label={waiting ? "Close" : "Close and return to message"}
          onClick={ui.close}
        >
          <XIcon size={20} />
        </button>
      </div>
      {waiting ? (
        <>
          <div className="tx-wait" role="status">
            <LoaderCircleIcon className="spin" size={20} />
            <div>
              <b>Waiting for your Mac</b>
              <p>
                Confirm the meeting app and microphone on{" "}
                {mac ?? state.macName ?? "your Mac"}. Nothing is captured until
                then.
              </p>
              {state.isPrivate && (
                <small>Private · Only you can read it.</small>
              )}
              {(state.error || cancel.error) && (
                <span className="tx-error" role="alert">
                  {state.error ?? messageOf(cancel.error)}
                </span>
              )}
            </div>
          </div>
          <div className="tx-footer">
            <button
              type="button"
              className="tx-primary tx-cancel"
              disabled={cancel.pending}
              onClick={(event) => {
                if (repeatedSetupTap(lastTap.current, event.nativeEvent))
                  return;
                lastTap.current = setupTap(event.nativeEvent);
                cancel.run(async () => {
                  await client.discard();
                  if (
                    sheet.current?.isConnected &&
                    client.snapshot().phase === "idle"
                  )
                    ui.close();
                });
              }}
            >
              Cancel request
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="tx-settings" ref={body}>
            <fieldset className="tx-choices" aria-label="Audio source">
              {choices.map(([value, title]) => (
                <div key={value}>
                  <label>
                    <input
                      type="radio"
                      name="source"
                      value={value}
                      checked={source === value}
                      disabled={busy}
                      onChange={() => {
                        client.resetError();
                        task.reset();
                        setDevices(undefined);
                        setSource(value);
                      }}
                    />
                    <b>{title}</b>
                  </label>
                  {source === value && (
                    <div className="tx-input-detail">
                      {source === "file" ? (
                        <RecordingFile
                          file={file}
                          picker={picker}
                          onUnreadable={setUnreadable}
                          select={(recording) => {
                            setUnreadable(false);
                            setFile(recording);
                          }}
                        />
                      ) : source === "mac" ? (
                        mac && (
                          <>
                            <div className="tx-mac">
                              <LaptopIcon size={16} />
                              <span className="m-ellipsis">{mac}</span>
                              <small>Online · same account</small>
                            </div>
                            <p>Confirm the app and microphone on your Mac.</p>
                          </>
                        )
                      ) : (
                        !hint && <p>Use speakerphone for calls.</p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </fieldset>
          </div>
          <div className="tx-footer">
            <div className="tx-audience">
              <label>
                <input
                  type="checkbox"
                  checked={isPrivate}
                  disabled={busy}
                  onChange={(event) => setPrivate(event.target.checked)}
                />
                Private
              </label>
              <button
                type="button"
                className="tx-audio-link"
                disabled={busy}
                onClick={() => {
                  const height = sheet.current?.getBoundingClientRect().height;
                  if (height === undefined) return;
                  ui.show(
                    "Audio and privacy",
                    <AudioDetails
                      height={Math.round(height)}
                      source={source}
                      isPrivate={isPrivate}
                    />,
                    { nested: true },
                  );
                }}
              >
                Audio and privacy
                <ChevronRightIcon size={16} />
              </button>
            </div>
            {hint && (
              <p
                className="tx-hint"
                id={hintId}
                role={action.kind === "offline" ? "status" : "alert"}
              >
                {action.kind !== "offline" && <CircleAlertIcon size={16} />}
                {hint}
              </p>
            )}
            <button
              type="button"
              className="tx-primary"
              disabled={disabled}
              aria-describedby={hint ? hintId : undefined}
              onKeyDown={(event) => {
                if (event.repeat || event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
              onClick={activate}
            >
              {busy ? (
                <LoaderCircleIcon className="spin" size={16} />
              ) : (
                refreshDevices && <RotateCwIcon size={16} />
              )}
              {busy && action.kind === "start" ? "Starting…" : action.label}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

type Voice = Awaited<ReturnType<TranscriptionClient["recordVoice"]>>;

export function VoiceClip({ recording }: { recording: Promise<Voice> }) {
  const ui = useApp();
  const task = useTask();
  const [voice, setVoice] = useState<Voice>();
  const [error, setError] = useState<string>();
  const [elapsed, setElapsed] = useState(0);
  const finished = useRef(false);
  useEffect(() => {
    let active = true;
    let clock: ReturnType<typeof setInterval> | undefined;
    void recording.then(
      (control) => {
        if (!active) return;
        setVoice(control);
        const start = Date.now();
        clock = setInterval(() => setElapsed(Date.now() - start), 500);
      },
      (error) => {
        if (active) setError(messageOf(error));
      },
    );
    return () => {
      active = false;
      clearInterval(clock);
      if (!finished.current)
        void recording.then((control) => control.cancel()).catch(() => {});
    };
  }, [recording]);
  return (
    <div className="tx-voice">
      <div>
        <MicIcon size={20} />
        {error ?? offset(elapsed)}
      </div>
      {task.error && <span role="alert">{messageOf(task.error)}</span>}
      <button type="button" className="tx-outline" onClick={ui.close}>
        Cancel
      </button>
      <button
        type="button"
        className="tx-primary"
        disabled={!voice || task.pending}
        onClick={() =>
          task.run(async () => {
            if (!voice) return;
            await voice.finish();
            finished.current = true;
            ui.close();
          })
        }
      >
        Attach audio
      </button>
    </div>
  );
}
