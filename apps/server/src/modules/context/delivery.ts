import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { contextCursor } from "@work-system/protocol/context";
import type { z } from "zod";
import { fullRoot, render, type Section } from "./budget.ts";
import { deliveryCounts } from "./counts.ts";
import { attr, openingOf, type Piece } from "./representation.ts";

type Cursor = z.output<typeof contextCursor>;
const key = randomBytes(32);
const mac = (value: unknown) =>
  createHmac("sha256", key).update(JSON.stringify(value)).digest();
const width = 16;
const maxTokens = 1200;

// The client can only echo acknowledgements. The MAC binds the watermark and
// actor/anchor to a manifest of exact representations. Server restarts,
// routing to another replica and an oversized manifest fail closed to rebuild.
function seal(scope: unknown, mark: Cursor, tokens: Buffer[], start: number) {
  const payload =
    tokens.length > maxTokens
      ? Buffer.concat([Buffer.of(2), mac(tokens.map((t) => t.toString("hex")))])
      : Buffer.concat([Buffer.of(1), ...tokens]);
  const epoch = Buffer.alloc(8);
  epoch.writeDoubleBE(start);
  const body = Buffer.concat([epoch, payload]);
  const signature = mac([
    scope,
    mark.sequence,
    mark.asOf,
    mark.accessId,
    body.toString("base64url"),
  ]);
  return Buffer.concat([signature, body]).toString("base64url");
}

function verified(scope: unknown, cursor: Cursor) {
  const receipt = cursor.receipt;
  if (!receipt || receipt.length > 32768) return;
  const bytes = Buffer.from(receipt, "base64url");
  if (bytes.length < 41 || bytes.toString("base64url") !== receipt) return;
  const body = bytes.subarray(32);
  if (
    !timingSafeEqual(
      bytes.subarray(0, 32),
      mac([
        scope,
        cursor.sequence,
        cursor.asOf,
        cursor.accessId,
        body.toString("base64url"),
      ]),
    )
  )
    return;
  return { start: body.readDoubleBE(), payload: body.subarray(8) };
}

// This confirms only that this exact receipt was issued to this scope.
// The pending-delivery guard independently verifies live rights and versions.
export function isDeliveryCursor(scope: unknown, cursor: Cursor): boolean {
  return !!verified(scope, cursor);
}

// Legacy callers can supply an agent name without a list of AI roots. Keep
// the initial checkpoint stable across repeated incremental calls.
export function sessionStart(
  scope: unknown,
  input: { cursor?: Cursor; since?: string },
  fallback: string,
) {
  return (
    (input.cursor && verified(scope, input.cursor)?.start) ??
    Date.parse(input.since ?? input.cursor?.asOf ?? fallback)
  );
}

function additions(scope: unknown, cursor: Cursor, tokens: Buffer[]) {
  const body = verified(scope, cursor)?.payload;
  if (!body) return;
  if (body[0] === 2) {
    if (body.subarray(1).equals(mac(tokens.map((t) => t.toString("hex")))))
      return new Set<number>();
    return;
  }
  if (body[0] !== 1 || (body.length - 1) % width) return;
  const previous = new Set<string>();
  for (let offset = 1; offset < body.length; offset += width)
    previous.add(body.subarray(offset, offset + width).toString("hex"));
  const added = new Set<number>();
  tokens.forEach((token, index) => {
    if (!previous.delete(token.toString("hex"))) added.add(index);
  });
  // Even one lost source may have been quoted by a previous assistant turn.
  if (!previous.size) return added;
}

export function deliver(
  scope: unknown,
  mark: Cursor,
  input: { cursor?: Cursor; since?: string; requireFull?: boolean },
  snapshot: Section[],
  sensitive: boolean,
  omitted: string[],
  maxCharacters: number,
) {
  const tokens = snapshot.flatMap((section) =>
    section.items.map((p) =>
      mac([
        scope,
        section.tag,
        // Sign the actual wrapper on each row. A delta with only a later
        // reply still carries its verified relationship. Legacy ID-only
        // manifests rebuild on the first changed frame.
        openingOf(p),
        p.kind,
        p.ids,
        p.version,
        p.text,
      ]).subarray(0, width),
    ),
  );
  // Decide full vs delta before recording the retained source manifest.
  // Seal once, only after that transaction has resolved the actual ID.
  const finishCursor = (accessId?: string): Cursor => {
    const cursor = { ...mark, accessId };
    return {
      ...cursor,
      receipt: seal(
        scope,
        cursor,
        tokens,
        sessionStart(scope, input, mark.asOf),
      ),
    };
  };
  const added = input.cursor && additions(scope, input.cursor, tokens);
  let mode: "full" | "delta" | "rebuild" =
    input.cursor || input.since ? "rebuild" : "full";
  let sections = snapshot;
  let context = render(fullRoot, sections);
  if (added && input.requireFull) mode = "full";
  else if (added && input.cursor) {
    let index = 0;
    const changes = snapshot
      .map(({ tag, items }) => ({
        tag,
        items: items.filter(() => added.has(index++)),
      }))
      .filter((s) => s.items.length);
    const delta = changes.length
      ? render(
          `work_system_updates since="${attr(input.cursor.asOf)}"`,
          changes,
        )
      : "";
    if (delta.length <= maxCharacters) {
      sections = changes;
      mode = "delta";
      context = delta;
    }
  }
  if (context.length > maxCharacters)
    throw new Error("Context budget exceeded");
  const pieces = sections.flatMap((s) => s.items);
  const ids = (items: Piece[]) => [...new Set(items.flatMap((p) => p.ids))];
  return {
    delivered: pieces,
    context,
    finishCursor,
    asOf: mark.asOf,
    composition: {
      mode,
      sensitive,
      ...deliveryCounts(pieces),
      characters: context.length,
      threadIds: ids(pieces),
      leftOutCount: pieces.reduce((sum, p) => sum + (p.leftOutCount ?? 0), 0),
      omitted:
        mode === "delta" ? pieces.flatMap((p) => p.omission ?? []) : omitted,
      eventCount: pieces.filter((p) => p.kind === "event").length,
    },
  };
}
