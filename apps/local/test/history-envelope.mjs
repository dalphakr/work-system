import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  cachedHistory,
  referenceItem,
  referenceText,
  sideInjectionHistory,
  truncateHistoryForInjection,
} from "../src/side-conversation.ts";
import { memoryPolicy } from "../src/thread-memory.ts";

const messages = [
  "출하 전 최종 확인",
  "최종 검사는 누가 맡나요?",
  "유진이 확인합니다. 아직 출하하지 마세요.",
].map((text, i) => ({
  type: "message",
  role: i === 2 ? "assistant" : "user",
  content: [{ type: i === 2 ? "output_text" : "input_text", text }],
  metadata: {
    thread_id: randomUUID(),
    author: randomUUID(),
    posted_at: "2026-12-28T00:00:00.000Z",
  },
}));
const source = cachedHistory(messages);
const plain = source.map(({ postId, role, text }) => ({ postId, role, text }));

async function projections(bytes) {
  const id = source[0].postId;
  const options = { maxBytes: bytes, maxCharacters: Math.floor(bytes / 3) };
  const { child } = await sideInjectionHistory(
    [],
    source,
    id,
    id,
    undefined,
    options,
  );
  const { compact } = truncateHistoryForInjection(
    messages,
    id,
    null,
    options.maxCharacters,
    "",
    bytes,
  );
  return [child, compact];
}

test("a narrow import fits complete ordered posts and every ID in both encodings", async () => {
  const bytes = 539;
  assert.ok(Buffer.byteLength(referenceText(plain)) + 2 > bytes);
  for (const rows of await projections(bytes)) {
    assert.deepEqual(JSON.parse(JSON.stringify(rows)), plain);
    const history = referenceText(rows);
    const items = rows.map(referenceItem);
    assert.ok(Buffer.byteLength(history) + 2 <= bytes);
    assert.ok(Buffer.byteLength(JSON.stringify(items)) <= bytes);
    assert.deepEqual(
      history
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map(JSON.parse),
      plain,
    );
    assert.deepEqual(
      items.map((m) => [m.role, m.content[0].text]),
      plain.map((p) => [p.role, `[${p.postId}]\n${p.text}`]),
    );
  }
});

test("a fitting ordinary envelope stays identical and a tighter one cannot overrun", async () => {
  const full = referenceText(plain);
  assert.ok(full.startsWith(memoryPolicy));
  for (const rows of await projections(Buffer.byteLength(full) + 2))
    assert.equal(referenceText(rows), full);
  for (const rows of await projections(420)) {
    assert.ok(Buffer.byteLength(referenceText(rows)) + 2 <= 420);
    assert.ok(
      Buffer.byteLength(JSON.stringify(rows.map(referenceItem))) <= 420,
    );
    assert.ok(!rows.some((row) => row.postId === source.at(-1).postId));
  }
});
