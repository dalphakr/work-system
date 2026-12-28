import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { waveDuration } from "../src/files/wave-duration.ts";

function wav(bytes = 32000, metadata = false) {
  const preface = metadata ? 12 : 0;
  const b = Buffer.alloc(44 + preface + bytes);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  if (metadata) {
    b.write("JUNK", 36);
    b.writeUInt32LE(3, 40);
    b.write("abc", 44);
  }
  b.write("data", 36 + preface);
  b.writeUInt32LE(bytes, 40 + preface);
  return b;
}

test("PCM duration does not require playback or an extra copy of the audio", () => {
  assert.equal(waveDuration(wav()), 2);
  const buf = Buffer.concat([
    Buffer.alloc(17),
    wav(20000, true),
    Buffer.alloc(5),
  ]);
  assert.equal(waveDuration(buf.subarray(17, -5)), 1.25);
  const stereo = wav(64000, true);
  stereo.writeUInt16LE(2, 22);
  stereo.writeUInt32LE(32000, 28);
  stereo.writeUInt16LE(4, 32);
  assert.equal(waveDuration(stereo), 2);
});

test("truncated, inconsistent and encoded audio defers to the system player", () => {
  const valid = wav(32000, true);
  for (let end = 0; end < 56; end++)
    assert.equal(waveDuration(valid.subarray(0, end)), undefined);
  assert.equal(waveDuration(valid.subarray(0, -1)), undefined);
  for (const [pos, value] of [
    [0, 0],
    [8, 0],
    [16, 30],
    [20, 85],
    [24, 0],
    [28, 0],
    [32, 1],
    [40, 0xffffffff],
  ] as const) {
    const bad = Buffer.from(valid);
    bad.writeUInt32LE(value, pos);
    assert.equal(waveDuration(bad), undefined);
  }
  assert.equal(waveDuration(wav(25)), undefined);
  assert.equal(waveDuration(wav(0)), undefined);
});
