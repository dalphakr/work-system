import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const bridge = await readFile(
  new URL("../src-tauri/src/transcription.js", import.meta.url),
  "utf8",
);

function fixture(url = "http://127.0.0.1:54321/", main = true) {
  const calls = [];
  const listeners = new Map();
  const received = [];
  let time = 1;
  const window = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    dispatchEvent: (event) => {
      assert.equal(event.type, "work-system-transcription");
      received.push(event.detail);
    },
    webkit: {
      messageHandlers: {
        workSystemTranscription: {
          postMessage(payload) {
            const job = Promise.withResolvers();
            calls.push({ ...job, ...payload });
            return job.promise;
          },
        },
      },
    },
  };
  window.top = main ? window : {};
  const document = {
    hidden: false,
    addEventListener: (name, handler) => listeners.set(name, handler),
  };
  vm.runInNewContext(bridge.replace("/* native nonce */", '"native"'), {
    window,
    location: new URL(url),
    performance: { now: () => time },
    document,
    CustomEvent,
  });
  const signIn = (memberId = "one", workspaceId = "workspace") =>
    listeners.get("work-system:workspace-unread-ready")({
      detail: { memberId, workspaceId },
    });
  const click = (isTrusted = true) =>
    listeners.get("click")({ type: "click", isTrusted });
  const next = (action) => {
    const pending = calls.shift();
    assert.equal(pending?.action, action);
    assert.equal(pending.nonce, "native");
    return pending;
  };
  return {
    api: window.workSystemTranscription,
    signIn,
    click,
    next,
    calls,
    received,
    document,
    expire: () => {
      time += 6000;
    },
    send: (event) => listeners.get(event)(),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const start = {
  id: "meeting",
  source: "call",
  microphoneId: "mic",
  appId: "zoom",
};
const mic = { type: "audio", track: "mic", startMs: 0, pcm: "AQI=" };
const app = { ...mic, track: "app", pcm: "AwQ=" };

test("the main workspace requires sign-in and a recent direct action", async () => {
  assert.equal(fixture(undefined, false).api, undefined);
  for (const url of [
    "https://other.test/",
    "about:blank",
    "http://127.0.0.1:54321/__desktop/plugin-proxy.html",
    "http://127.0.0.1:54321/plugin-embed.html",
  ])
    assert.equal(fixture(url).api, undefined);
  const f = fixture();
  await assert.rejects(f.api.devices(), /Sign in/);
  f.signIn();
  f.click(false);
  await assert.rejects(f.api.start(start), /open Mac/);
  f.click();
  f.expire();
  await assert.rejects(f.api.start(start), /open Mac/);
  f.click();
  f.document.hidden = true;
  await assert.rejects(f.api.start(start), /open Mac/);
  assert.equal(f.calls.length, 0);
  f.document.hidden = false;
  const job = f.api.devices();
  f.next("devices").resolve({
    permission: "unknown",
    microphones: [],
    apps: [],
  });
  assert.equal((await job).permission, "unknown");
  await assert.rejects(f.api.settings(), /open Mac/);
  assert.equal(f.calls.length, 0);
  f.click();
  const settings = f.api.settings();
  const request = f.next("settings");
  assert.deepEqual({ ...request.options }, { target: "microphone" });
  request.resolve();
  await settings;
  await assert.rejects(f.api.settings(), /open Mac/);
  await assert.rejects(f.api.start(start), /open Mac/);
});

test("system audio needs a fresh local action for each session and resume", async () => {
  const f = fixture();
  f.signIn();
  const only = { ...start, appId: "system-audio", microphoneId: "off" };
  const discovery = f.api.devices();
  f.next("devices").resolve({
    permission: "denied",
    microphones: [],
    apps: [],
    systemAudio: true,
  });
  const devices = await discovery;
  assert.equal(devices.systemAudio, true);
  assert.deepEqual(devices.apps, []);
  await assert.rejects(f.api.start(only), /open Mac/);
  f.click(false);
  await assert.rejects(f.api.start(only), /open Mac/);
  f.click();
  const started = f.api.start(only);
  const request = f.next("start");
  assert.deepEqual(
    { ...request.options },
    { source: "call", appId: "system-audio", microphoneId: "off" },
  );
  request.resolve();
  await started;
  f.click();
  f.next("read").resolve([app, { type: "interrupted" }]);
  await tick();
  await assert.rejects(f.api.resume(only.id), /open Mac/);
  f.click();
  const resumed = f.api.resume(only.id);
  const resume = f.next("resume");
  assert.equal(resume.options, undefined);
  resume.resolve();
  await resumed;
  f.click();
  const paused = f.api.pause(only.id);
  f.next("read").resolve([]);
  f.next("pause").resolve([]);
  await paused;
  await assert.rejects(f.api.resume(only.id), /open Mac/);
  f.click();
  const stopped = f.api.stop(only.id);
  f.next("stop").resolve([]);
  await stopped;
  await assert.rejects(f.api.start(only), /open Mac/);
  assert.equal(f.calls.length, 0);
});

test("paired reads and all pending tail samples precede pause and stop", async () => {
  const f = fixture();
  f.signIn();
  f.click();
  const started = f.api.start(start);
  const request = f.next("start");
  assert.equal(request.memberId, "one");
  assert.deepEqual(
    { ...request.options },
    { source: "call", microphoneId: "mic", appId: "zoom" },
  );
  request.resolve();
  await started;
  await assert.rejects(f.api.start(start), /Finish/);
  await assert.rejects(f.api.stop("other"), /no longer/);
  const read = f.next("read");
  let paused = false;
  const pause = f.api.pause("meeting").then(() => {
    paused = true;
  });
  f.next("pause").resolve([
    { ...mic, startMs: 500 },
    { ...app, startMs: 500 },
  ]);
  await tick();
  assert.equal(paused, false);
  read.resolve([mic, app]);
  await pause;
  assert.deepEqual(
    f.received.map((e) => [e.id, e.track, e.startMs]),
    [
      ["meeting", "mic", 0],
      ["meeting", "app", 0],
      ["meeting", "mic", 500],
      ["meeting", "app", 500],
    ],
  );
  await assert.rejects(f.api.resume("meeting"), /open Mac/);
  f.click();
  const resumed = f.api.resume("meeting");
  f.next("resume").resolve();
  await resumed;
  const resumedRead = f.next("read");
  f.document.hidden = true;
  const stopped = f.api.stop("meeting");
  resumedRead.resolve([]);
  f.next("stop").resolve([
    { ...mic, startMs: 630 },
    { ...app, startMs: 630 },
  ]);
  await stopped;
  assert.equal(f.received.at(-1).startMs, 630);
  assert.equal(f.calls.length, 0);
});

test("interruption suspends reads and closing the session discards late audio", async () => {
  for (const event of [
    "pagehide",
    "work-system:unauthenticated",
    "work-system:workspace-unread-stop",
    "switch",
  ]) {
    const f = fixture();
    f.signIn();
    f.click();
    const begun = f.api.start(start);
    f.next("start").resolve();
    await begun;
    f.next("read").resolve([
      mic,
      { type: "interrupted", message: "Check the mic" },
    ]);
    await tick();
    assert.equal(f.received.at(-1).type, "interrupted");
    assert.equal(f.calls.length, 0);
    f.click();
    const resumed = f.api.resume("meeting");
    f.next("resume").resolve();
    await resumed;
    const read = f.next("read");
    if (event === "switch") f.signIn("two");
    else f.send(event);
    f.next("release").resolve();
    read.resolve([app]);
    await tick();
    assert.equal(f.received.length, 2);
    assert.equal(f.calls.length, 0);
  }
});

test("local speech jobs use clip data without opening audio devices", async () => {
  const f = fixture();
  f.signIn();
  const available = f.api.prepareSpeech("ko-KR");
  const request = f.next("prepareSpeech");
  assert.equal(request.options.userAction, false);
  request.resolve(true);
  assert.equal(await available, true);
  const options = { language: "ko-KR", pcm: mic.pcm, final: true };
  const result = f.api.recognize(options);
  const job = f.next("recognize");
  assert.deepEqual({ ...job.options }, options);
  job.resolve([{ text: "hello", startMs: 10, endMs: 80 }]);
  assert.equal((await result)[0].endMs, 80);
  assert.equal(f.calls.length, 0);
});

test("virtual Core Audio input preserves timing, separation, gaps and tails", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system-audio-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const binary = join(dir, "test");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-fblocks",
    "-mmacosx-version-min=15.0",
    "-Wall",
    "-Wextra",
    "-Werror",
    fileURLToPath(new URL("transcription.m", import.meta.url)),
    ...["AVFoundation", "CoreAudio", "AppKit", "WebKit", "Speech"].flatMap(
      (framework) => ["-framework", framework],
    ),
    "-o",
    binary,
  ]);
  execFileSync(binary, { timeout: 15000 });
});

test("sign-out invalidates an in-flight recognition result and authorization", async () => {
  const f = fixture();
  f.signIn();
  f.click();
  const prepare = f.api.prepareSpeech("ko-KR");
  const asr = f.api.recognize({ language: "ko-KR", pcm: mic.pcm, final: true });
  const authorizing = f.next("prepareSpeech");
  const pending = f.next("recognize");
  f.signIn("two");
  authorizing.resolve(true);
  pending.resolve([{ text: "late" }]);
  await assert.rejects(prepare, /session changed/);
  await assert.rejects(asr, /session changed/);
  await assert.rejects(f.api.start(start), /open Mac/);
  assert.equal(f.calls.length, 0);
});

test("a cancelled permission prompt cannot restart capture", async () => {
  const f = fixture();
  f.signIn();
  f.click();
  const begun = f.api.start({ id: "mic", source: "room" });
  const prompt = f.next("start");
  assert.deepEqual({ ...prompt.options }, { source: "room" });
  const stop = f.api.stop("mic");
  f.next("stop").resolve([]);
  await stop;
  prompt.resolve();
  await assert.rejects(begun, /cancelled/);
  assert.equal(f.calls.length, 0);
});

test("Apple speech accepts silent clips and rejects malformed or oversized PCM before recognition", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system-speech-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const binary = join(dir, "test");
  const source = (name) => fileURLToPath(new URL(name, import.meta.url));
  execFileSync("/usr/bin/xcrun", [
    "swiftc",
    "-parse-as-library",
    "-target",
    process.arch === "arm64"
      ? "arm64-apple-macosx15.0"
      : "x86_64-apple-macosx15.0",
    source("../src-tauri/native/WorkSystemSpeech.swift"),
    source("../src-tauri/native/WorkspaceSpeech.swift"),
    source("local-speech.swift"),
    "-o",
    binary,
  ]);
  execFileSync(binary, { timeout: 15000 });
});

test("model preparation reserves one foreground start and never a resume", async () => {
  for (const available of [false, true]) {
    const f = fixture();
    f.signIn();
    f.click();
    const prepare = f.api.prepareSpeech("en-GB");
    const job = f.next("prepareSpeech");
    assert.equal(job.options.userAction, true);
    f.expire();
    job.resolve(available);
    assert.equal(await prepare, available);
    f.expire();
    const begun = f.api.start(start);
    f.next("start").resolve();
    await begun;
    f.next("read").resolve([{ type: "interrupted", message: "Disconnected" }]);
    await tick();
    await assert.rejects(f.api.resume("meeting"), /open Mac/);
    const stop = f.api.stop("meeting");
    f.next("stop").resolve([]);
    await stop;
    await assert.rejects(f.api.start(start), /open Mac/);
  }
});

test("focus loss or hidden document cancels delayed capture consent", async () => {
  for (const event of ["blur", "visibilitychange"]) {
    const f = fixture();
    f.signIn();
    f.click();
    const prepare = f.api.prepareSpeech("en-GB");
    f.document.hidden = event === "visibilitychange";
    f.send(event);
    f.document.hidden = false;
    f.next("prepareSpeech").resolve(true);
    await prepare;
    await assert.rejects(f.api.start(start), /open Mac/);
    assert.equal(f.calls.length, 0);
  }
});

test("vault rejects another workspace, another member and stale reads", async () => {
  const f = fixture();
  f.signIn();
  const input = { op: "list", workspaceId: "workspace", memberId: "one" };
  await assert.rejects(
    f.api.vault({ ...input, memberId: "two" }),
    /session changed/,
  );
  await assert.rejects(
    f.api.vault({ ...input, workspaceId: "other" }),
    /session changed/,
  );
  const rows = f.api.vault(input);
  const request = f.next("vault");
  assert.equal(request.workspaceId, "workspace");
  assert.deepEqual(request.options, input);
  f.signIn("one", "other");
  request.resolve({ rows: ["stale"] });
  await assert.rejects(rows, /session changed/);
  assert.equal(f.calls.length, 0);
});

test("vault passes retention and archived metadata only to the active registration", async () => {
  const f = fixture();
  f.signIn();
  const scope = { workspaceId: "workspace", memberId: "one" };
  const input = { ...scope, op: "retention", deleteAfterOrganizing: true };
  for (const mismatch of [{ memberId: "two" }, { workspaceId: "other" }]) {
    await assert.rejects(
      f.api.vault({ ...input, ...mismatch }),
      /session changed/,
    );
  }
  const change = f.api.vault(input);
  const write = f.next("vault");
  assert.deepEqual(write.options, input);
  write.resolve({ deleteAfterOrganizing: true });
  assert.equal((await change).deleteAfterOrganizing, true);
  const meta = JSON.stringify({ state: "archived", expires: 1600000000000 });
  const save = f.api.vault({ ...scope, op: "save", id: start.id, meta });
  const archive = f.next("vault");
  assert.equal(archive.options.meta, meta);
  archive.resolve({});
  await save;
  const snapshot = { rows: [meta], deleteAfterOrganizing: true };
  const list = f.api.vault({ ...scope, op: "list" });
  f.next("vault").resolve(snapshot);
  assert.deepEqual(await list, snapshot);
  const pending = f.api.vault({ ...input, deleteAfterOrganizing: false });
  const stale = f.next("vault");
  f.signIn("two");
  stale.resolve({ deleteAfterOrganizing: false });
  await assert.rejects(pending, /session changed/);
  assert.equal(f.calls.length, 0);
});

test("the encrypted Mac queue survives restart and isolates registrations", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system-vault-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const binary = join(dir, "test");
  const source = (name) => fileURLToPath(new URL(name, import.meta.url));
  execFileSync("/usr/bin/xcrun", [
    "swiftc",
    "-parse-as-library",
    "-target",
    process.arch === "arm64"
      ? "arm64-apple-macosx15.0"
      : "x86_64-apple-macosx15.0",
    source("../src-tauri/native/RecordingVault.swift"),
    source("recording-vault.swift"),
    "-o",
    binary,
  ]);
  for (const phase of ["write", "reload", "retained", "deleted"]) {
    try {
      const result = execFileSync(binary, [phase, join(dir, "vault")], {
        timeout: 15000,
        encoding: "utf8",
      });
      t.diagnostic(result.trim());
    } catch (error) {
      if (error.status === 77)
        return t.skip("Secure Enclave unavailable on this test host.");
      throw error;
    }
  }
});
