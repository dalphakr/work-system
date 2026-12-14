import {
  pluginBridge,
  pluginCommands,
  pluginFileItem,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";
import { sameRefOrigin } from "../../pinned-file.ts";
import { resolveDefaultFileViews } from "./default-views.ts";
import { pluginLocation } from "./location.ts";

type RowLocation = z.output<typeof pluginFileItem.shape.location>;
function same(a: RowLocation, b: RowLocation) {
  return (
    a.projectId === b.projectId &&
    a.path === b.path &&
    a.source === b.source &&
    a.ref === b.ref &&
    sameRefOrigin(a.refOrigin, b.refOrigin)
  );
}
function forbidden(): never {
  throw new CommandError(
    "forbidden",
    "Select the file in the current view.",
    403,
  );
}

export function rowInput(now: () => number) {
  let last:
    | {
        at: number;
        gesture: string;
        location: RowLocation;
        x?: number;
        y?: number;
      }
    | undefined;
  const reference = z.object({
    element: z.enum(["chip", "link", "image", "button"]),
    target: z.string().min(1).max(12000),
  });
  let lastReference:
    | {
        at: number;
        gesture: string;
        element: string;
        target: string;
        x?: number;
        y?: number;
      }
    | undefined;
  let lastComment:
    | { ids: string[]; at: number; gesture: string; x: number; y: number }
    | undefined;
  let uses: number[] = [];
  function count(time: number) {
    uses = uses.filter((t) => time - t < 1000);
    if (uses.length >= 5) forbidden();
    uses.push(time);
  }
  return {
    recordOpen() {
      count(now());
    },
    observe(
      gesture: string,
      raw: unknown,
      observed?: unknown,
      x?: number,
      y?: number,
      commentIds?: unknown,
    ) {
      lastComment = undefined;
      // Chromium may release the button after contextmenu but before the
      // guest's request makes its second postMessage hop through the proxy.
      if (gesture === "release") {
        if (lastReference?.gesture !== "contextMenu") lastReference = undefined;
        if (last?.gesture !== "contextMenu") last = undefined;
        return;
      }
      last = undefined;
      lastReference = undefined;
      if (
        typeof commentIds === "string" &&
        commentIds.length <= 12000 &&
        x !== undefined &&
        y !== undefined &&
        gesture !== "cancel"
      ) {
        try {
          const ids = pluginBridge[
            "work-system/comments.open"
          ].shape.threadIds.parse(JSON.parse(commentIds));
          lastComment = { ids, at: now(), gesture, x, y };
          return;
        } catch {
          return;
        }
      }
      const link = gesture !== "cancel" && reference.safeParse(observed);
      if (link && link.success)
        lastReference = { ...link.data, at: now(), gesture, x, y };
      if (typeof raw !== "string" || raw.length > 12000 || gesture === "cancel")
        return;
      try {
        const location = pluginFileItem.shape.location.safeParse(
          JSON.parse(raw),
        );
        if (location.success)
          last = { at: now(), gesture, location: location.data, x, y };
      } catch {
        /* An unrecognized DOM target cannot authorize navigation. */
      }
    },
    consumeComments(params: unknown, focused: boolean) {
      const input = parseCommandInput(
        pluginBridge["work-system/comments.open"],
        params,
      );
      const event = lastComment;
      lastComment = undefined;
      const time = now();
      if (
        !focused ||
        !event ||
        input.threadIds.length !== event.ids.length ||
        !input.threadIds.every((id, i) => id === event.ids[i]) ||
        Math.abs(input.x - event.x) > 1 ||
        Math.abs(input.y - event.y) > 1
      )
        forbidden();
      const age = time - event.at;
      if (
        age < 0 ||
        age > 1500 ||
        (input.gesture === "longPress"
          ? event.gesture !== "hold" || age < 450
          : input.gesture !== event.gesture)
      )
        forbidden();
      count(time);
      return input;
    },
    consumeReference(
      method: "work-system/open" | "work-system/contextMenu",
      params: unknown,
      focused: boolean,
    ) {
      lastComment = undefined;
      const evidence = lastReference;
      lastReference = undefined;
      last = undefined;
      const input = parseCommandInput(pluginBridge[method], params);
      const gesture = "gesture" in input ? input.gesture : "contextMenu";
      const time = now();
      if (
        !focused ||
        !evidence ||
        input.element !== evidence.element ||
        typeof input.target !== "string" ||
        input.target !== evidence.target
      )
        forbidden();
      const age = time - evidence.at;
      if (
        age < 0 ||
        age > 1500 ||
        (gesture === "longPress"
          ? evidence.gesture !== "hold" || age < 450
          : evidence.gesture !== gesture)
      )
        forbidden();
      if ("x" in input && (input.x !== evidence.x || input.y !== evidence.y))
        forbidden();
      count(time);
      return {
        target: input.target,
        gesture,
        point: "x" in input ? { x: input.x, y: input.y } : undefined,
      };
    },
    consume(params: unknown, focused: boolean) {
      lastComment = undefined;
      lastReference = undefined;
      const evidence = last;
      last = undefined;
      const input = parseCommandInput(pluginBridge["work-system/open"], params);
      if (
        !focused ||
        !evidence ||
        input.element !== "fileRow" ||
        typeof input.target !== "object" ||
        !("type" in input.target) ||
        !same(evidence.location, input.target)
      )
        forbidden();
      const time = now(),
        age = time - evidence.at;
      const held = input.gesture === "longPress";
      if (
        age < 0 ||
        age > 1500 ||
        (held
          ? evidence.gesture !== "hold" || age < 450
          : input.gesture !== evidence.gesture)
      )
        forbidden();
      count(time);
      return { ...input, target: input.target };
    },
    consumeFileRowMenu(params: unknown, focused: boolean) {
      lastComment = undefined;
      lastReference = undefined;
      const evidence = last;
      last = undefined;
      const input = parseCommandInput(
        pluginBridge["work-system/contextMenu"],
        params,
      );
      if (
        !focused ||
        !evidence ||
        evidence.gesture !== "contextMenu" ||
        input.element !== "fileRow" ||
        typeof input.target !== "object" ||
        !("type" in input.target) ||
        !same(evidence.location, input.target) ||
        input.x !== evidence.x ||
        input.y !== evidence.y
      )
        forbidden();
      const time = now(),
        age = time - evidence.at;
      if (age < 0 || age > 1500) forbidden();
      count(time);
      return {
        target: input.target,
        point: { x: input.x, y: input.y },
      };
    },
  };
}

export async function openFileRow(
  target: RowLocation,
  command: (input: unknown) => Promise<unknown>,
  signal: AbortSignal,
  resolve = resolveDefaultFileViews,
) {
  const extension = /\.([a-z0-9]+)$/i.exec(target.path)?.[1]?.toLowerCase();
  if (!extension) forbidden();
  // The location doesn't say whether the row is a plain file or a custom
  // folder file. The view only lists the kinds it may read, so the row it
  // showed is in one of the two lists.
  const lists = await Promise.all(
    (["file", "folder"] as const).map(async (kind) =>
      pluginCommands.listFiles.output.parse(
        await command({
          name: pluginCommands.listFiles.name,
          input: { extension, kind },
        }),
      ),
    ),
  );
  signal.throwIfAborted();
  const row = lists
    .flatMap((list) => list.items)
    .find((item) => same(target, item.location));
  if (!row) forbidden();
  const views = await resolve(
    {
      kind: row.kind,
      projectId: target.projectId,
      filePath: target.path,
      fileSource: target.source,
      ref: row.location.ref,
      ...(row.location.refOrigin && { refOrigin: row.location.refOrigin }),
    },
    signal,
  );
  signal.throwIfAborted();
  if (!views)
    throw new CommandError(
      "not_found",
      "This file viewer is no longer available.",
      404,
    );
  return pluginLocation(views.file, row.name);
}
