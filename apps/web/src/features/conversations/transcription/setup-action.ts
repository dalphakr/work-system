import type {
  CaptureDevices,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import {
  microphoneOffId,
  systemAudioId,
} from "@work-system/protocol/transcription-media";
import type { TranscriptionSource } from "@work-system/protocol/transcriptions";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { captureError, type capturePlatform } from "./client";

type Platform = ReturnType<typeof capturePlatform>;

// System capture is a per-setup choice on the recorder. It is deliberately
// separate from ordinary device selection and the one-app default.
export function setupInputs(
  platform: Platform,
  source: TranscriptionSource,
  devices: CaptureDevices | undefined,
  app: string,
  mic: string,
  system?: "mixed" | "off",
) {
  const capable =
    platform === "mac" && source === "call" && devices?.systemAudio === true;
  const systemAudio = capable && !!system;
  const microphoneOff = systemAudio && system === "off";
  const microphones =
    capable && !devices?.microphones.length
      ? [{ id: "default", name: "Default microphone" }]
      : (devices?.microphones ?? []);
  const apps = devices?.apps ?? [];
  const selected = app
    ? apps.find(({ id }) => id === app)
    : apps.length === 1
      ? apps[0]
      : undefined;
  const input = mic ? microphones.find(({ id }) => id === mic) : microphones[0];
  const disconnected = !microphoneOff && !!mic && !input;
  return {
    apps,
    microphones,
    capable,
    systemAudio,
    microphoneOff,
    disconnected,
    appId: systemAudio ? systemAudioId : selected?.id,
    appName: systemAudio ? undefined : selected?.name,
    microphoneId: microphoneOff ? microphoneOffId : input?.id,
  };
}

// A failed Start may be the first time the OS tells us access is off.
// Discovery never requests permission or retries the recording.
export function useSetupDevices(
  client: TranscriptionClient,
  source: TranscriptionSource,
  waiting: boolean,
  error?: string,
  microphoneOff = false,
) {
  const [devices, setDevices] = useState<CaptureDevices>();
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string>();
  const [settingsError, setSettingsError] = useState<string>();
  const generation = useRef(0);
  const clearBlockedFailure = useEffectEvent((list: CaptureDevices) => {
    if (
      source === "mac"
        ? !list.macName
        : !microphoneOff && list.permission === "denied"
    )
      setFailure(undefined);
  });
  useEffect(() => {
    setFailure(error);
  }, [error]);
  useEffect(() => {
    if (waiting || source === "file") return;
    const read = async () => {
      const current = ++generation.current;
      setChecking(true);
      setSettingsError(undefined);
      try {
        const list = await client.devices();
        if (current !== generation.current) return;
        // Neither reserved command can be the only app or the first microphone.
        setDevices({
          ...list,
          apps: list.apps.filter(({ id }) => id !== systemAudioId),
          microphones: list.microphones.filter(
            ({ id }) => id !== microphoneOffId,
          ),
        });
        setFailed(false);
        clearBlockedFailure(list);
      } catch {
        if (current !== generation.current) return;
        setDevices(undefined);
        setFailed(true);
        setFailure(undefined);
      } finally {
        if (current === generation.current) setChecking(false);
      }
    };
    const resume = () => {
      if (document.visibilityState === "visible") void read();
    };
    void read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", resume);
    navigator.mediaDevices?.addEventListener?.("devicechange", read);
    return () => {
      generation.current++;
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", resume);
      navigator.mediaDevices?.removeEventListener?.("devicechange", read);
    };
  }, [client, waiting, source, attempt, error]);
  return {
    devices,
    failed,
    checking: !waiting && source !== "file" && checking,
    failure,
    settingsError,
    clearFailure: () => setFailure(undefined),
    refresh: () => {
      setFailure(undefined);
      setAttempt((value) => value + 1);
    },
    openSettings: () => {
      const current = generation.current;
      setSettingsError(undefined);
      void client.settings().catch((reason: unknown) => {
        if (current === generation.current)
          setSettingsError(captureError(reason));
      });
    },
  };
}

export type SetupAction = {
  kind: "start" | "refresh" | "check" | "settings" | "replace";
  label: string;
  hint?: string;
  alert?: boolean;
};

export function setupAction(
  source: TranscriptionSource,
  platform: Platform,
  devices: CaptureDevices | undefined,
  problem: boolean,
  unreadable: boolean,
  inputs: ReturnType<typeof setupInputs>,
): SetupAction {
  if (source === "file") {
    return unreadable
      ? {
          kind: "replace",
          label: "Choose another file",
          hint: "This file can’t be read.",
          alert: true,
        }
      : { kind: "start", label: "Transcribe and post" };
  }
  if (problem) {
    return {
      kind: "refresh",
      label: "Try again",
      hint: "Couldn’t load audio devices.",
      alert: true,
    };
  }
  if (source === "mac") {
    return devices && !devices.macName
      ? {
          kind: "refresh",
          label: "Refresh",
          hint: "Open Work System on your Mac with the same account.",
        }
      : {
          kind: "start",
          label: "Send request to Mac",
          hint: "Confirm the app and microphone on your Mac.",
        };
  }
  if (devices?.permission === "denied" && !inputs.microphoneOff) {
    return {
      kind: platform === "web" ? "check" : "settings",
      label:
        platform === "web"
          ? "Check again"
          : platform === "ipad"
            ? "Open Settings"
            : "Open System Settings",
      hint:
        platform === "web"
          ? "Allow microphone access in site settings."
          : "Microphone access is off.",
      alert: true,
    };
  }
  if (source === "call" && devices && !inputs.capable && !devices.apps.length) {
    return {
      kind: "refresh",
      label: "Refresh",
      hint:
        platform === "web"
          ? "Tab audio isn’t available in this browser."
          : "Open a meeting app.",
    };
  }
  return {
    kind: "start",
    label: "Start transcribing",
    hint:
      source === "call" && platform === "web"
        ? "Share only the meeting tab with tab audio on."
        : platform === "ipad"
          ? "Use speakerphone for calls."
          : undefined,
  };
}
