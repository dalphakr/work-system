import assert from "node:assert/strict";
import test from "node:test";
import { signInPosition } from "../src/auth-layout.ts";
import {
  activateHomeCounts,
  clearHomeCounts,
  homeCounts,
  placeholderRows,
  rememberHomeCounts,
} from "../src/home-counts.ts";
import {
  fileDescription,
  sentPreview,
  splitFileName,
  visibleFiles,
} from "../src/sent-files.ts";

test("SE taps, Next and Previous clear the host line without moving either label under the fade", () => {
  for (const top of [204, 298]) {
    for (const scroll of [0, 149, 160]) {
      const bounds = (start: number, height: number) => ({
        top: start - scroll,
        bottom: start + height - scroll,
      });
      const result = signInPosition(
        { top: 20, bottom: 307 },
        bounds(top, 74),
        bounds(396, 48),
        [bounds(92, 56), bounds(156, 24), bounds(204, 20), bounds(298, 20)],
        scroll,
      );
      assert.deepEqual(result, { offset: 160, extra: 11 });
      assert.equal(307 - (444 - result.offset), 23);
    }
  }
});

test("The extra scroll stops before clipping the focused label and resets with a full viewport", () => {
  const field = { top: 201, bottom: 275 };
  const submit = { top: 396, bottom: 444 };
  const lines = [{ top: 156, bottom: 180 }];
  assert.deepEqual(
    signInPosition({ top: 20, bottom: 307 }, field, submit, lines, 0),
    { offset: 149, extra: 0 },
  );
  assert.deepEqual(
    signInPosition({ top: 20, bottom: 667 }, field, submit, lines, 0),
    { offset: 0, extra: 0 },
  );
  assert.deepEqual(
    signInPosition(
      { top: 62, bottom: 471 },
      field,
      { top: 411, bottom: 459 },
      lines,
      0,
    ),
    { offset: 0, extra: 0 },
  );
});

test("First Home omits Projects and known rows restart child widths after each header", () => {
  const first = placeholderRows();
  assert.deepEqual(
    first.workspace.map((r) => r.width),
    [64, 118, 56],
  );
  assert.deepEqual(first.projects, []);
  const known = placeholderRows({ workspace: 4, projects: [3, null, 5] });
  assert.deepEqual(
    known.workspace.map((r) => r.width),
    [64, 118, 56, 92],
  );
  assert.deepEqual(
    known.projects.map((r) => r.width),
    [92, 52, 64, 86, 92, 92, 52, 64, 86, 70, 52],
  );
  assert.deepEqual(
    known.projects.filter((r) => !r.child).map((r) => r.position),
    [0, 4, 5],
  );
});

test("A known empty Home holds space for Browse and the Projects note without changing membership", () => {
  const counts = { workspace: 0, projects: [] };
  const single = placeholderRows({ workspace: 1, projects: [] });
  assert.deepEqual(placeholderRows(counts), single);
  assert.deepEqual(single.workspace, [
    { position: 0, width: 64, child: false },
  ]);
  assert.deepEqual(single.projects, [{ position: 0, width: 92, child: false }]);
  assert.deepEqual(counts, { workspace: 0, projects: [] });
  const team = placeholderRows({ workspace: 0, projects: [2] });
  assert.deepEqual(team.workspace, single.workspace);
  assert.deepEqual(
    team.projects.map((row) => row.width),
    [92, 52, 64],
  );
});

test("Only counts survive restart, and registration changes, expiry and removal discard them", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map([["appearance", "dark"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return data.size;
      },
      key: (i: number) => [...data.keys()][i] ?? null,
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  t.after(() => {
    clearHomeCounts();
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const registration = (origin = "https://team.example.test") => ({
    platform: "android" as const,
    origin,
    lifetime: new AbortController(),
  });
  const me = {
    member: { id: "owner-one" },
    workspace: { id: "workspace-one" },
  };
  const counts = { workspace: 4, projects: [3, null] };
  const first = registration();
  await activateHomeCounts(first, me);
  rememberHomeCounts(first, counts);
  assert.deepEqual([...data.values()], ["dark", JSON.stringify(counts)]);
  assert.doesNotMatch(
    [...data.keys()].join(""),
    /owner-one|workspace-one|example\.test/,
  );
  const restored = registration();
  await activateHomeCounts(restored, me);
  assert.deepEqual(homeCounts(restored), counts);
  const empty = { workspace: 0, projects: [] };
  rememberHomeCounts(restored, empty);
  rememberHomeCounts(restored, { workspace: 0, projects: [] });
  assert.equal(homeCounts(restored), empty);
  const returning = registration();
  await activateHomeCounts(returning, me);
  assert.deepEqual(homeCounts(returning), empty);
  assert.equal(placeholderRows(homeCounts(returning)).workspace.length, 1);
  assert.deepEqual([...data.values()], ["dark", JSON.stringify(empty)]);
  const other = registration();
  await activateHomeCounts(other, { ...me, member: { id: "owner-two" } });
  assert.equal(homeCounts(other), undefined);
  assert.equal(homeCounts(restored), undefined);
  rememberHomeCounts(restored, counts);
  assert.equal(data.size, 1);
  rememberHomeCounts(other, counts);
  restored.lifetime.abort();
  assert.deepEqual(homeCounts(other), counts);
  other.lifetime.abort();
  assert.equal(homeCounts(other), undefined);
  assert.equal(data.size, 1);
  const next = registration();
  await activateHomeCounts(next, me);
  rememberHomeCounts(next, counts);
  const switched = registration();
  await activateHomeCounts(switched, {
    ...me,
    workspace: { id: "workspace-two" },
  });
  assert.equal(homeCounts(switched), undefined);
  rememberHomeCounts(switched, counts);
  const pending = registration();
  const activation = activateHomeCounts(pending, me);
  pending.lifetime.abort();
  await activation;
  assert.equal(homeCounts(pending), undefined);
  assert.equal(homeCounts(switched), undefined);
  await activateHomeCounts(next, me);
  rememberHomeCounts(next, counts);
  clearHomeCounts();
  assert.equal(homeCounts(next), undefined);
  assert.deepEqual([...data.entries()], [["appearance", "dark"]]);
  // The iPhone app uses its registered native namespace, even if WebKit
  // does not expose crypto.subtle on the bundled document scheme.
  const iphone = () => ({ ...registration(), platform: "ios" as const });
  const a = iphone(),
    b = iphone(),
    c = iphone();
  await activateHomeCounts(a, me, async () => "a".repeat(64));
  rememberHomeCounts(a, counts);
  await activateHomeCounts(b, me, async () => "a".repeat(64));
  assert.deepEqual(homeCounts(b), counts);
  await activateHomeCounts(c, me, async () => "b".repeat(64));
  assert.equal(homeCounts(c), undefined);
  assert.deepEqual([...data.entries()], [["appearance", "dark"]]);
});

const first = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const second = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const third = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const ready = [second, third, first].map((id) => ({
  id,
  status: "ready" as const,
}));

test("Sent retains Markdown order and speaks every file, including the hidden suffix", () => {
  const message = [
    "Assets for the June campaign",
    `[Campaign.pdf](attachment://${first}#page=2)`,
    `[Outline.wav](attachment://${second})`,
    `[Campaign notes.md](attachment://${third})`,
    `[Same PDF](attachment://${first})`,
  ].join("\n\n");
  const preview = sentPreview(message, ready);
  assert.equal(preview.body, "Assets for the June campaign");
  assert.deepEqual(
    preview.files.map((f) => f.id),
    [first, second, third],
  );
  assert.equal(
    fileDescription(preview.files),
    "3 files: Campaign.pdf, Outline.wav, Campaign notes.md",
  );
  assert.equal(visibleFiles(370, 6, [134, 120, 176], [36, 35]), 2);
  assert.equal(visibleFiles(380, 6, [134, 120, 176], [36, 35]), 2);
  assert.equal(visibleFiles(288, 6, [134, 120, 176], [36, 35]), 1);
  assert.equal(visibleFiles(288, 6, [110, 124], [36]), 2);
  assert.equal(visibleFiles(288, 6, [370, 197, 225], [55, 54]), 1);
  assert.deepEqual(splitFileName("Campaign.final.pdf"), [
    "Campaign.final",
    ".pdf",
  ]);
  assert.deepEqual(splitFileName(".notes"), [".notes", ""]);
});

test("File-only messages have no duplicate preview and omit deleted or unavailable files", () => {
  const message = `![Cover \\[2\\].png](attachment://${first})\n\n[Launch.mp4](attachment://${second})\n\n[Private.pdf](attachment://${third})`;
  const preview = sentPreview(message, [
    { id: third, status: "unavailable" },
    { id: second, status: "deleted" },
    { id: first, status: "ready" },
  ]);
  assert.equal(preview.body, "");
  assert.equal(fileDescription(preview.files), "1 file: Cover [2].png");
  assert.deepEqual(
    sentPreview(message, undefined).files.map((f) => f.name),
    ["", "", ""],
  );
  assert.equal(
    sentPreview(`\`[example](attachment://${first})\``, ready).files.length,
    0,
  );
});
