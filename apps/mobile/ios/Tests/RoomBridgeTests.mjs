import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../Bridge/RoomTranscription.js", import.meta.url), "utf8");

function view(apple, main = true) {
  const posted = [];
  const events = {};
  let now = 100;
  const host = { postMessage: (message) => posted.push(JSON.parse(message)) };
  const document = { hidden: false, addEventListener: (name, fn) => { events[name] = fn; } };
  const window = {
    ...(apple ? { webkit: { messageHandlers: { roomCapture: host } } } : { WorkSystemRoom: host }),
    addEventListener: document.addEventListener,
    dispatchEvent: (event) => events[event.type]?.(event),
  };
  window.top = main ? window : {};
  runInNewContext(script, { window, document, crypto, CustomEvent, performance: { now: () => now } });
  const receive = (packet) => apple
    ? window.__workSystemRoomReceive(packet)
    : host.onmessage({ data: JSON.stringify(packet) });
  return {
    posted, events, receive, document,
    api: window.workSystemTranscription,
    advance: (ms) => { now += ms; },
    click: () => events.click({ isTrusted: true }),
  };
}

for (const apple of [true, false]) {
  const platform = apple ? "WebKit" : "Android";
  test(platform + " denies frames, stale gestures and unsolicited capture", async () => {
    assert.equal(view(apple, false).api, undefined);
    const { api, document, click, advance, posted, events } = view(apple);
    const room = { id: "one", source: "room" };
    await assert.rejects(api.start({ ...room, source: "call" }), /Mac/);
    await assert.rejects(api.start(room), /Return/);
    events.click({ isTrusted: false });
    await assert.rejects(api.resume("one"), /Return/);
    click();
    advance(11000);
    await assert.rejects(api.start(room), /Return/);
    assert.equal(await api.prepareSpeech("ko-KR"), false);
    click();
    document.hidden = true;
    await assert.rejects(api.settings(), /Return/);
    assert.equal(posted.length, 0);
  });

  test(platform + " binds speech, audio and control responses to one document", async () => {
    const { api, posted, receive, events, click, advance } = view(apple);
    const actions = [];
    click();
    const preparing = api.prepareSpeech("ko-KR");
    const { page } = posted[0];
    assert.equal(posted[0].options.language, "ko-KR");
    receive({ page, seq: 1, value: apple });
    assert.equal(await preparing, apple);
    advance(20000);
    const start = api.start({ id: "one", source: "room" });
    receive({ page, seq: 2 });
    assert.equal(await start, undefined);
    await assert.rejects(api.resume("one"), /Return/);
    events["work-system-transcription"] = ({ detail }) => actions.push(detail.type);
    const stop = api.stop("one").then(() => actions.push("stop"));
    receive({ page: "old", seq: 3, error: "stale" });
    receive({ page: "old", detail: { type: "stale" } });
    receive({ page, delivery: 1, detail: { type: "audio", id: "one", startMs: 0, pcm: "AQI=" } });
    assert.equal(posted.at(-1).op, "received");
    receive({ page, seq: 3 });
    await stop;
    assert.deepEqual(actions, ["audio", "stop"]);
    const clip = api.recognize({ language: "en-US", pcm: "AQI=", final: true });
    assert.equal(posted.at(-1).options.final, true);
    const spans = [{ startMs: 0, endMs: 1, text: "Local" }];
    receive({ page, seq: 4, value: spans });
    assert.equal(JSON.stringify(await clip), JSON.stringify(spans));
    await assert.rejects(api.recognize({ pcm: "A".repeat(1_070_000) }), /too long/);
    const pending = api.devices();
    events.pagehide();
    await assert.rejects(pending, /closed/);
    assert.equal(posted.at(-1).op, "detach");
  });
}

test("Android reassembles an isolated 28-second local read before resolution", async () => {
  const { api, posted, receive } = view(false);
  const result = api.vault({ op: "read", from: 0, to: 28000, workspaceId: "ws", memberId: "me" });
  const { seq, page } = posted[0];
  const json = JSON.stringify({ chunks: Array.from({ length: 7 }, (_, i) =>
    ({ startMs: i * 4000, pcm: "AQI=".repeat(42666) })) });
  receive({ page: "another", seq, part: "unrelated", last: true });
  for (let offset = 0; offset < json.length; offset += 131072) {
    receive({ page, seq, part: json.slice(offset, offset + 131072), last: offset + 131072 >= json.length });
  }
  assert.equal(JSON.stringify(await result), json);
});
