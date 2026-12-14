import type { pluginBridge } from "@work-system/protocol/plugins";
import { z } from "zod";

const status = z.discriminatedUnion("state", [
  z.object({
    sameSource: z.literal(true),
    state: z.literal("present"),
    etag: z.string().min(1),
  }),
  z.object({ sameSource: z.literal(true), state: z.literal("deleted") }),
  z.object({ sameSource: z.literal(false), state: z.literal("sourceChanged") }),
]);
export type SourceStatus = z.output<typeof status>;

/** Observing a checkout never changes the sidecar's original source or the editor's save base. */
export function sourceObserver(
  inspect: () => Promise<unknown>,
  changed: (next: SourceStatus, previous: SourceStatus) => Promise<void>,
  signal: AbortSignal,
) {
  let last: SourceStatus | undefined;
  let externalEtag: string | undefined;
  let epoch = 0;
  let pending: Promise<SourceStatus | undefined> | undefined;
  function record(etag: string) {
    ++epoch;
    externalEtag = undefined;
    last = { sameSource: true, state: "present", etag };
  }
  function check() {
    if (!last) return Promise.resolve(undefined);
    if (!pending) {
      const sequence = epoch;
      pending = inspect()
        .then(async (value) => {
          signal.throwIfAborted();
          if (sequence !== epoch) return last;
          const next = status.parse(value);
          const previous = last;
          if (
            previous &&
            (previous.state !== next.state ||
              (previous.state === "present" &&
                next.state === "present" &&
                previous.etag !== next.etag))
          ) {
            last = next;
            externalEtag =
              next.state === "present" && previous.state !== "sourceChanged"
                ? next.etag
                : undefined;
            await changed(next, previous);
          }
          return next;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  // A clean view may become dirty while the guest is still reading an update.
  // Only a version observed on this checkout can authorize the banner's choice.
  function conflictEtag(
    edit: z.output<(typeof pluginBridge)["work-system/editing"]>,
  ) {
    const base = edit.pending;
    if (
      !signal.aborted &&
      edit.dirty &&
      base &&
      !Array.isArray(base) &&
      base.revision === edit.revision &&
      base.contentHash === edit.digest &&
      base.ifMatch !== null &&
      base.ifMatch !== externalEtag
    )
      return externalEtag;
  }
  return { record, check, get: () => last, conflictEtag };
}
