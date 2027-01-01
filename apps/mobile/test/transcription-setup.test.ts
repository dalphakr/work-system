import assert from "node:assert/strict";
import test from "node:test";
import type { CaptureDevices } from "@work-system/protocol/transcription-client";
import {
  repeatedSetupTap,
  setupAction,
  setupTap,
} from "../src/transcription-setup-state.ts";

const blocked: CaptureDevices = {
  permission: "denied",
  microphones: [],
  apps: [],
};

test("first use and restored access offer manual Start, denial replaces it with one recovery", () => {
  const action = (permission: CaptureDevices["permission"]) =>
    setupAction("room", { ...blocked, permission }, false);
  const start = { kind: "start", label: "Start transcribing" };
  assert.deepEqual(action("unknown"), start);
  assert.deepEqual(action("denied"), {
    kind: "settings",
    label: "Open Settings",
    hint: "Microphone access is off.",
  });
  assert.deepEqual(action("granted"), start);
  assert.equal(setupAction("room", "failed", false).label, "Try again");
});

test("a local denial never blocks a Mac request or a file", () => {
  assert.deepEqual(setupAction("mac", blocked, false), {
    kind: "offline",
    label: "Refresh",
    hint: "Open Work System on your Mac with the same account.",
  });
  assert.deepEqual(
    setupAction("mac", { ...blocked, macName: "Conference room" }, false),
    {
      kind: "start",
      label: "Send request to Mac",
    },
  );
  assert.deepEqual(setupAction("file", blocked, false), {
    kind: "start",
    label: "Transcribe and post",
  });
  assert.deepEqual(setupAction("file", "failed", true), {
    kind: "replace",
    label: "Choose another file",
    hint: "This file can’t be read.",
  });
});

test("the first deliberate Start tap works 320 ms after opening from a draft", () => {
  const waveform = setupTap({
    clientX: 352,
    clientY: 768,
    timeStamp: 100,
    detail: 1,
  });
  const start = setupTap({
    clientX: 195,
    clientY: 798,
    timeStamp: 420,
    detail: 1,
  });
  assert.equal(repeatedSetupTap(waveform, start), false);
  assert.equal(repeatedSetupTap(undefined, start), false);
  assert.equal(repeatedSetupTap(waveform, { ...start, detail: 2 }), false);
});

test("double taps cannot start capture through a sheet or a changed recovery action", () => {
  const first = setupTap({
    clientX: 195,
    clientY: 798,
    timeStamp: 100,
    detail: 1,
  });
  const next = { ...first, clientX: 207, clientY: 794, timeStamp: 449 };
  assert.ok(repeatedSetupTap(first, next));
  assert.ok(repeatedSetupTap(first, { ...next, timeStamp: 451, detail: 2 }));
  assert.equal(repeatedSetupTap(first, { ...next, timeStamp: 450 }), false);
  assert.equal(repeatedSetupTap(first, { ...next, detail: 0 }), false);
  assert.equal(repeatedSetupTap({ ...first, detail: 0 }, next), false);
});
