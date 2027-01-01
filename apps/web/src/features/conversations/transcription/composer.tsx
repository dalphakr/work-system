import type {
  ConversationChannel,
  ConversationThread,
} from "@work-system/protocol/conversations";
import type {
  StartTranscription,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  ComposerContext,
  type ComposerWritingModeValue,
} from "@work-system/ui/patterns/composer/composer-context";
import {
  CapturePill,
  LiveCapture,
  LiveTimer,
} from "@work-system/ui/patterns/transcription/live";
import { Mic, Square, Trash2 } from "lucide-react";
import {
  type MouseEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ScreenProps } from "../../../feature";
import { usePeople } from "../data";
import {
  captureError,
  capturePlatform,
  useCaptureClient,
  useCaptureState,
} from "./client";
import { needsPrivateConsent, PrivateConfirmation } from "./legacy";
import { useDecisions } from "./selection";
import { audience, destination, Setup } from "./setup";
import { protectStopGesture } from "./stop-gesture";

type Clip = Awaited<ReturnType<TranscriptionClient["recordVoice"]>>;
type Props = ScreenProps & {
  channel: ConversationChannel;
  parent?: ConversationThread;
  projectName?: string;
};

function VoiceClip({
  onFinish,
  onCancel,
  disabled,
}: {
  onFinish: () => void;
  onCancel: () => void;
  disabled: boolean;
}) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(() => setMs(performance.now() - start), 500);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2 text-sm">
      <LiveTimer ms={ms} />
      <Button
        className="ml-auto"
        size="sm"
        variant="ghost"
        onClick={onCancel}
        disabled={disabled}
      >
        <Trash2 />
        Discard
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={onFinish}
        disabled={disabled}
      >
        <Square className="fill-current text-destructive" />
        Attach audio
      </Button>
    </div>
  );
}

export function useCaptureComposer(
  p: Props,
  options: {
    enabled: boolean;
    modes?: {
      issueDisabled: boolean | string;
      onEnter: () => void;
      onReturn: (mode: ComposerWritingModeValue | "issue") => void;
    };
    draft: boolean;
    isPrivate: boolean;
    attach: (file: File) => void;
    focus: () => void;
    onError: (message: string) => void;
  },
) {
  const client = useCaptureClient(p);
  const state = useCaptureState(client);
  const decisions = useDecisions(client);
  const ended = !!state.rootId && decisions.has(state.rootId);
  const people = usePeople(p);
  const [setup, setSetup] = useState(false);
  const restoreFocus = useRef(false);
  const [consentFor, askConsent] = useState<string>();
  const [write, setWrite] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [clip, setClip] = useState<"starting" | "recording">();
  const [app, setApp] = useState("");
  const recorder = useRef<Clip | undefined>(undefined);
  const generation = useRef(0);
  const stopGuardUntil = useRef(0);
  const channel = {
    id: p.channel.id,
    name: p.channel.name,
    project: p.projectName,
  };
  const channelComposer =
    !p.parent &&
    p.location.kind === "channel" &&
    (p.channel.type === "workspace" || p.channel.type === "project");
  const here = channelComposer && state.channelId === channel.id;
  const active =
    here && !ended && (state.phase === "recording" || state.phase === "paused");
  const waiting = here && state.phase === "requesting";
  const failed = here && state.phase === "error";
  const busy = working || state.phase === "starting";
  const available = state.phase === "idle" || state.phase === "error";
  const size =
    p.placement === "split"
      ? "compact"
      : p.placement === "floating" || p.placement === "drawer"
        ? "floating"
        : "standard";
  const tablet = capturePlatform() === "ipad";
  const canConfigure = channelComposer && !!options.modes && !clip;
  useEffect(() => {
    if (!active || state.isPrivate) askConsent(undefined);
    if (!active) {
      setExpanded(false);
      setWrite(false);
    }
    if (
      !canConfigure ||
      active ||
      state.phase === "stopping" ||
      state.phase === "pending" ||
      (!here && !available)
    )
      setSetup(false);
  }, [active, here, available, state.phase, state.isPrivate, canConfigure]);
  useEffect(
    () => () => {
      generation.current++;
      const current = recorder.current;
      recorder.current = undefined;
      void current?.cancel().catch(() => {});
    },
    [],
  );
  async function startClip() {
    if (clip || !available) return;
    const id = ++generation.current;
    setClip("starting");
    try {
      const next = await client.recordVoice((file) => {
        if (generation.current !== id) return;
        generation.current++;
        recorder.current = undefined;
        setClip(undefined);
        options.attach(file);
      });
      if (id !== generation.current) {
        await next.cancel();
        return;
      }
      recorder.current = next;
      setClip("recording");
    } catch (reason) {
      if (id === generation.current) {
        setClip(undefined);
        options.onError(captureError(reason));
      }
    }
  }
  async function finishClip(discard: boolean) {
    const current = recorder.current;
    if (!current) return;
    recorder.current = undefined;
    if (discard) generation.current++;
    setWorking(true);
    try {
      if (discard) await current.cancel();
      else await current.finish();
    } catch (reason) {
      options.onError(captureError(reason));
    } finally {
      setWorking(false);
      setClip(undefined);
    }
  }
  async function run(command: () => Promise<void>) {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await command();
    } catch (reason) {
      setError(captureError(reason));
    } finally {
      setWorking(false);
    }
  }
  const start = (input: StartTranscription, appName?: string) => {
    // Start and Stop share a hit target. Ignore a second tap of the start gesture.
    stopGuardUntil.current = performance.now() + 600;
    setApp(input.appId === "tab" ? "meeting tab" : (appName ?? ""));
    if (state.phase === "error") client.resetError();
    if (input.source === "file") setSetup(false);
    void run(async () => {
      await client.start(input);
      if (client.snapshot().phase !== "error") setSetup(false);
    });
  };
  const showSetup =
    channelComposer &&
    !ended &&
    (waiting ||
      (setup && canConfigure && available) ||
      (here && state.phase === "starting"));
  const enter =
    canConfigure && available && !working && !ended
      ? () => {
          options.modes?.onEnter();
          setError("");
          setSetup(true);
        }
      : undefined;
  function dismiss(mode?: ComposerWritingModeValue | "issue") {
    if (busy) return;
    if (waiting) void run(() => client.discard());
    else if (failed) client.resetError();
    if (mode) options.modes?.onReturn(mode);
    restoreFocus.current = true;
    setSetup(false);
    setError("");
  }
  const dismissOnEscape = useEffectEvent(() => dismiss());
  useLayoutEffect(() => {
    if (!showSetup && restoreFocus.current) {
      restoreFocus.current = false;
      options.focus();
    }
  }, [showSetup, options.focus]);
  useEffect(() => {
    if (!p.focused || busy || (!showSetup && (!active || !expanded || write)))
      return;
    const handleCaptureEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="menu"],[aria-modal="true"],[data-transcription="audio-details"],[data-transcription="private-confirm"]',
        )
      )
        return;
      if (event.target instanceof HTMLSelectElement) return;
      event.preventDefault();
      if (showSetup) dismissOnEscape();
      else setExpanded(false);
    };
    window.addEventListener("keydown", handleCaptureEscape);
    return () => window.removeEventListener("keydown", handleCaptureEscape);
  }, [p.focused, busy, active, showSetup, expanded, write]);
  const entries = options.enabled && !clip && available && !working;
  const panel = showSetup ? (
    <Setup
      key={channel.id}
      client={client}
      channel={channel}
      initialPrivate={waiting ? state.isPrivate : options.isPrivate}
      busy={busy}
      waiting={waiting}
      size={size}
      renderModes={
        waiting
          ? undefined
          : (help) => (
              <ComposerContext
                context="channel"
                tablet={tablet}
                size={size === "standard" ? "default" : "small"}
                onClickCapture={(event) => {
                  // Holding Enter to return must not send the newly focused draft.
                  if (
                    event.detail === 0 &&
                    event.target instanceof Element &&
                    event.target.closest('[role="tab"]')
                  )
                    protectStopGesture(event);
                }}
                issueDisabled={options.modes?.issueDisabled ?? true}
                onComposeChange={(value) => {
                  if (value === "issue") dismiss(value);
                }}
                writingMode={{
                  transcription: {
                    active: true,
                    draft: options.draft,
                    busy,
                    help,
                  },
                  onValueChange: dismiss,
                }}
              />
            )
      }
      onStart={start}
      error={error || (here ? state.error : undefined)}
      onDismiss={() => dismiss()}
    />
  ) : active && !write ? (
    <>
      <LiveCapture
        state={state}
        size={size}
        tablet={tablet}
        expanded={expanded}
        paused={state.phase === "paused"}
        draft={options.draft}
        busy={busy}
        error={error || state.error}
        source={
          state.systemAudio
            ? state.microphoneOff
              ? "All system audio · Mic off"
              : "All system audio + mic"
            : state.source === "call"
              ? `Microphone and ${capturePlatform() === "web" ? "meeting tab" : app || "meeting app"}`
              : state.source === "mac"
                ? (state.macName ?? "Meeting on my Mac")
                : tablet
                  ? "iPad microphone"
                  : "Microphone"
        }
        scope={
          state.isPrivate
            ? `Private thread in # ${channel.name}. Only you can read it.`
            : `To ${destination(channel)}. ${audience(channel)}`
        }
        avatar={(id) =>
          (id === p.session.member.id
            ? p.session.member.avatar
            : people.data?.members.find((member) => member.id === id)
                ?.avatar) ?? undefined
        }
        onWrite={() => {
          setWrite(true);
          requestAnimationFrame(options.focus);
        }}
        onToggle={() => setExpanded(!expanded)}
        onPause={() =>
          void run(() =>
            state.phase === "paused" ? client.resume() : client.pause(),
          )
        }
        onStop={(event?: MouseEvent) => {
          if (
            state.phase === "recording" &&
            !state.error &&
            performance.now() < stopGuardUntil.current
          )
            return;
          protectStopGesture(event);
          void run(() => client.stop());
        }}
        onDiscard={() => void run(() => client.discard())}
        privacyLocked={
          state.isPrivate &&
          (state.source === "mac" || (state.incomplete && state.cannotResume))
        }
        onPrivate={(value) => {
          if (value && needsPrivateConsent(state)) askConsent(state.rootId);
          else void run(() => client.setPrivate(value));
        }}
      />
      {consentFor &&
        consentFor === state.rootId &&
        !state.isPrivate &&
        needsPrivateConsent(state) && (
          <PrivateConfirmation
            open
            workspaceName={p.session.workspace.name}
            disabled={busy}
            onCancel={() => askConsent(undefined)}
            onAllow={() => {
              askConsent(undefined);
              const current = client.snapshot();
              if (
                current.rootId !== consentFor ||
                current.isPrivate ||
                !needsPrivateConsent(current)
              )
                return;
              void run(() => client.setPrivate(true, true));
            }}
          />
        )}
    </>
  ) : null;
  return {
    panel,
    transcription: enter && !panel ? { onSelect: enter } : undefined,
    voiceActive: !!clip,
    status:
      active && write && (error || state.error) ? (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {error || state.error}
        </p>
      ) : clip === "recording" ? (
        <VoiceClip
          disabled={working}
          onFinish={() => void finishClip(false)}
          onCancel={() => void finishClip(true)}
        />
      ) : clip === "starting" ? (
        <p className="px-4 py-2 text-sm text-muted-foreground" role="status">
          Starting microphone…
        </p>
      ) : failed && !setup ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-destructive"
        >
          {state.error || error || "Couldn't start transcription."}
          {enter && (
            <Button size="sm" variant="outline" onClick={enter}>
              Try again
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => client.resetError()}>
            Dismiss
          </Button>
        </div>
      ) : null,
    pill:
      active && write ? (
        <CapturePill
          state={state}
          paused={state.phase === "paused"}
          onShow={() => {
            setWrite(false);
            setExpanded(false);
          }}
        />
      ) : undefined,
    menu: entries ? (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="items-start"
          onClick={() => void startClip()}
        >
          <Mic className="mt-0.5" />
          <span>
            <span>Record audio</span>
            <span className="block text-xs text-muted-foreground">
              Attach a voice clip to your message
            </span>
          </span>
        </DropdownMenuItem>
      </>
    ) : null,
  };
}
