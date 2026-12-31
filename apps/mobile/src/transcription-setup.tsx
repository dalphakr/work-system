import { conversationCommands as c } from "@work-system/protocol/conversations";
import type {
  CaptureDevices,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  FileAudioIcon,
  LaptopIcon,
  LoaderCircleIcon,
  MicIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Channel, messageOf, unavailable } from "./api";
import { observe } from "./native";
import { canTranscribe, duration, liveCapture, offset } from "./transcription";
import { type PhoneModel, phoneStart } from "./transcription-model";
import {
  ModelDetails,
  PrivateConsent,
  usePhoneModel,
} from "./transcription-privacy";
import { useCapture, useClient } from "./transcription-session";
import { fileSize } from "./transfer";
import { useApp, useRead, useTask } from "./workspace";

export type Destination = { channel: Channel; project?: string };

function RecordingFile({
  file,
  select,
}: {
  file?: File;
  select: (file?: File) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [length, setLength] = useState<number>();
  useEffect(() => {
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
    <div className="tx-field">
      <strong>Audio file</strong>
      <input
        ref={picker}
        hidden
        type="file"
        accept="audio/*,video/*"
        onChange={(event) => {
          const recording = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (recording) {
            setLength(undefined);
            select(recording);
          }
        }}
      />
      {file ? (
        <div className="tx-file">
          <FileAudioIcon size={16} />
          <div>
            <b className="m-ellipsis">{file.name}</b>
            <small>
              {length !== undefined && `${duration(length)} · `}
              {fileSize(file.size)}
            </small>
          </div>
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
      <small>Nothing is posted until you choose Transcribe and post.</small>
    </div>
  );
}

export function Setup({
  channel,
  project,
  privateDraft,
}: Destination & { privateDraft: boolean }) {
  const ui = useApp();
  const client = useClient();
  const state = useCapture();
  const current = useRead(c.getChannel, { channelId: channel.id });
  const authorized =
    canTranscribe(current.data ?? channel) && !unavailable(current.error);
  const [source, setSource] = useState<TranscriptionSource>(
    state.phase === "requesting" ? "mac" : "room",
  );
  const [isPrivate, setPrivate] = useState(
    privateDraft || (state.phase === "requesting" && state.isPrivate),
  );
  const [file, setFile] = useState<File>();
  const [devices, setDevices] = useState<CaptureDevices>();
  const [failure, setFailure] = useState<string>();
  const [confirmation, ask] = useState<PhoneModel>();
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const task = useTask();
  const cancel = useTask();
  const waiting = state.phase === "requesting";
  const busy = state.phase === "starting" || task.pending;
  const denied = devices?.permission === "denied" && source === "room";
  const remote = source === "mac";
  const models = usePhoneModel(channel.id, authorized && !waiting && !remote);
  // Dismissing while the microphone is still being prepared must not
  // activate it later. Once capture begins only the live controls stop it.
  useLayoutEffect(
    () => () => {
      const snapshot = client.snapshot();
      if (snapshot.phase === "starting" && snapshot.channelId === channel.id)
        void client.discard().catch(() => {});
    },
    [client, channel.id],
  );
  const mac = devices ? devices.macName : state.macName;
  const ios = ui.api.platform === "ios";
  const device = ios ? "iPhone" : "phone";
  const os = ios ? "iOS" : "Android";
  const choices = [
    [
      "room",
      `This ${device}'s microphone`,
      "People in the room, or a call on speaker.",
    ],
    [
      "mac",
      "Meeting on my Mac",
      `${remote && mac ? mac : "Your Mac"} captures the meeting. You confirm there first.`,
    ],
    ["file", "An audio file", "A recorded call or meeting. No live view."],
  ] as const;
  const target = (
    <span className="tx-destination">
      <b>Posts to</b> <b># {channel.name}</b>{" "}
      {project && <span>in {project}</span>}
    </span>
  );
  const label =
    source === "file"
      ? "Transcribe and post"
      : source === "mac"
        ? "Send request to Mac"
        : "Start transcribing";
  const error = denied
    ? "Couldn't start transcribing. Microphone access is off for Work System."
    : (failure ?? (task.error ? messageOf(task.error) : state.error));
  const disabled =
    !authorized ||
    busy ||
    denied ||
    (!remote && (!models.model || models.loading)) ||
    (source === "file" && !file) ||
    (source === "mac" && !mac);
  function start(approved?: PhoneModel) {
    if (disabled || waiting || ui.api.lifetime.signal.aborted) return;
    if (!remote && isPrivate && !approved) {
      ask(models.model);
      return;
    }
    ask(undefined);
    const input = phoneStart(
      { channelId: channel.id, source, isPrivate, file },
      models.model,
      approved,
    );
    if (!input) return;
    task.run(async () => {
      client.resetError();
      await client.start(input);
    });
  }
  useLayoutEffect(() => {
    if (
      confirmation &&
      (disabled || !isPrivate || remote || models.model !== confirmation)
    )
      ask(undefined);
  }, [confirmation, models.model, disabled, isPrivate, remote]);
  useEffect(() => {
    let stale = false;
    let request = 0;
    if (waiting || busy || source === "file") return;
    const refresh = () => {
      const tick = ++request;
      void client.devices().then(
        (result) => {
          if (!stale && tick === request) {
            setDevices(result);
            setFailure(undefined);
          }
        },
        (error) => {
          if (!stale && tick === request) setFailure(messageOf(error));
        },
      );
    };
    refresh();
    const stop = observe((event) => {
      if (event.event === "resume") {
        client.resetError();
        task.reset();
        refresh();
      }
    });
    const interval = source === "mac" ? setInterval(refresh, 5000) : undefined;
    return () => {
      stale = true;
      stop();
      clearInterval(interval);
    };
  }, [client, source, waiting, busy, task.reset]);
  useLayoutEffect(() => {
    if (
      !authorized ||
      (!remote && unavailable(models.error)) ||
      liveCapture(state) ||
      state.phase === "stopping" ||
      state.phase === "pending"
    ) {
      ui.close();
    }
  }, [ui, state, authorized, remote, models.error]);
  useLayoutEffect(() => {
    if (waiting || !body.current) return;
    // The selected input and any permission error stay above the footer.
    body.current.scrollTop =
      source === "room" && !error ? 0 : body.current.scrollHeight;
  }, [source, denied, error, file, mac, waiting]);
  if (!authorized) return null;
  return (
    <div className="tx-setup tx-sheet" ref={sheet}>
      <div className="tx-title">
        <h2>Transcribe conversation</h2>
        <button
          type="button"
          className="tx-round"
          aria-label="Close"
          onClick={ui.close}
        >
          <XIcon size={20} />
        </button>
      </div>
      {waiting ? (
        <>
          <div className="tx-settings">
            <div className="tx-wait" role="status">
              <LoaderCircleIcon className="spin" size={24} />
              <div>
                <b>Waiting for your Mac</b>
                <p>Confirm the meeting app and microphone on your Mac.</p>
                <small>
                  {mac && `${mac} · `}Nothing is captured until you confirm
                  there. Only text is sent from your Mac.
                </small>
              </div>
            </div>
            {target}
            {state.isPrivate && <small>Private · Only you can read it.</small>}
            {(error || cancel.error) && (
              <span className="tx-error" role="alert">
                {error ?? messageOf(cancel.error)}
              </span>
            )}
          </div>
          <div className="tx-footer">
            <button
              type="button"
              className="tx-primary tx-cancel"
              disabled={cancel.pending}
              onClick={() => cancel.run(() => client.discard())}
            >
              Cancel request
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="tx-settings" ref={body}>
            <div className="tx-field">
              <strong>Audio source</strong>
              {choices.map(([value, title, help]) => (
                <label key={value} className="tx-source">
                  <input
                    type="radio"
                    name="source"
                    checked={source === value}
                    disabled={busy}
                    onChange={() => {
                      client.resetError();
                      task.reset();
                      setFailure(undefined);
                      setSource(value);
                    }}
                  />
                  <span>
                    <b>{title}</b>
                    <small>{help}</small>
                  </span>
                </label>
              ))}
              <small>
                {os} doesn't let apps capture another app's call audio. For a
                call on this {device}, use the speaker or your Mac.
              </small>
            </div>
            {source === "file" ? (
              <RecordingFile file={file} select={setFile} />
            ) : (
              <div className="tx-field">
                {source === "mac" ? (
                  <>
                    <strong>Mac</strong>
                    <div className="tx-permission">
                      <LaptopIcon size={20} />
                      <b>{mac ?? "Your Mac"}</b>
                      <span>
                        {mac
                          ? "Online · same account"
                          : "Open Work System on your Mac with the same account."}
                      </span>
                    </div>
                    <small>
                      You confirm the meeting app and microphone on your Mac.
                      Nothing is captured until then. Only text is sent from
                      your Mac.
                    </small>
                  </>
                ) : (
                  <>
                    <strong>Permissions</strong>
                    <div
                      className="tx-permission"
                      data-denied={denied || undefined}
                    >
                      {denied ? (
                        <CircleAlertIcon size={20} />
                      ) : devices?.permission === "granted" ? (
                        <CheckIcon size={20} />
                      ) : (
                        <CircleDashedIcon size={20} />
                      )}
                      <b>Microphone</b>
                      <span>
                        {denied
                          ? "Off for Work System"
                          : devices?.permission === "granted"
                            ? "Allowed"
                            : `${os} asks when you start.`}
                      </span>
                      {denied && (
                        <button
                          className="tx-outline"
                          type="button"
                          onClick={() => task.run(() => client.settings())}
                        >
                          Open Settings
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
            {error && (
              <span className="tx-error" role="alert">
                {error}
              </span>
            )}
          </div>
          <div className="tx-footer">
            <div>
              <div className="tx-audience">
                {target}
                <label>
                  <input
                    type="checkbox"
                    checked={isPrivate}
                    disabled={busy}
                    onChange={(event) => setPrivate(event.target.checked)}
                  />
                  Private
                </label>
              </div>
            </div>
            <button
              type="button"
              className="tx-primary"
              disabled={disabled}
              onClick={() => start()}
            >
              {busy && <LoaderCircleIcon className="spin" size={16} />}
              {label}
            </button>
            <button
              type="button"
              className="tx-model-link"
              data-problem={models.missing || undefined}
              disabled={busy || (!remote && models.loading && !models.missing)}
              onClick={() => {
                const height = sheet.current?.getBoundingClientRect().height;
                if (height === undefined) return;
                ui.show(
                  "Model and privacy",
                  <ModelDetails
                    channelId={channel.id}
                    height={Math.round(height)}
                    source={source}
                    isPrivate={isPrivate}
                  />,
                  { nested: true },
                );
              }}
            >
              {models.missing && <CircleAlertIcon size={16} />}
              {models.missing ? "No model available" : "Model and privacy"}
              <ChevronRightIcon size={16} />
            </button>
          </div>
          {confirmation && (
            <PrivateConsent
              cancel={() => ask(undefined)}
              allow={() => start(confirmation)}
            />
          )}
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
