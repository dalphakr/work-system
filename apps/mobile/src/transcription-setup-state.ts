import type { CaptureDevices } from "@work-system/protocol/transcription-client";

export type PhoneSource = "room" | "mac" | "file";

export function setupAction(
  source: PhoneSource,
  devices: CaptureDevices | "failed" | undefined,
  unreadable: boolean,
) {
  if (source === "file")
    return unreadable
      ? {
          kind: "replace",
          label: "Choose another file",
          hint: "This file can’t be read.",
        }
      : { kind: "start", label: "Transcribe and post" };
  if (devices === "failed")
    return {
      kind: "refresh",
      label: "Try again",
      hint: "Couldn’t load audio devices.",
    };
  if (source === "mac")
    return devices && !devices.macName
      ? {
          kind: "offline",
          label: "Refresh",
          hint: "Open Work System on your Mac with the same account.",
        }
      : { kind: "start", label: "Send request to Mac" };
  return devices?.permission === "denied"
    ? {
        kind: "settings",
        label: "Open Settings",
        hint: "Microphone access is off.",
      }
    : { kind: "start", label: "Start transcribing" };
}

export type SetupTap = Pick<
  MouseEvent,
  "clientX" | "clientY" | "timeStamp" | "detail"
>;

// Retain only the input coordinates and event clock, never a DOM target.
export function setupTap({ clientX, clientY, timeStamp, detail }: SetupTap) {
  return { clientX, clientY, timeStamp, detail };
}

// A second tap can land on a different action at the same position, for
// example when the keyboard closes or a missing Mac comes online.
export function repeatedSetupTap(
  previous: SetupTap | undefined,
  next: SetupTap,
) {
  if (!previous?.detail || !next.detail) return false;
  const elapsed = next.timeStamp - previous.timeStamp;
  return (
    elapsed >= 0 &&
    (elapsed < 350 || next.detail > 1) &&
    Math.hypot(
      next.clientX - previous.clientX,
      next.clientY - previous.clientY,
    ) <= 32
  );
}
