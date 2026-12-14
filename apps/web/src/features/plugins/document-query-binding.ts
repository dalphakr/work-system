import {
  fileDropdownOptionsInput,
  localFileDocumentMetricInput,
} from "@work-system/protocol/doc-query";
import { pluginFileRevision } from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";
import { LocalCommandError } from "../local/client.ts";

const queryInput = z.strictObject({
  query_id: z.string().min(1).max(200),
  revision: pluginFileRevision.strict(),
  variables: z.record(z.string(), z.json()).optional(),
  documentText: z.string().optional(),
  fresh: z.boolean().optional(),
});
const dropdownInput = fileDropdownOptionsInput.extend({
  documentText: queryInput.shape.documentText,
});
const readInputs = {
  query: queryInput,
  dropdown: dropdownInput,
  metric: localFileDocumentMetricInput,
};
type Send = (name: string, input: Record<string, unknown>) => Promise<unknown>;
const changed = () =>
  new CommandError(
    "conflict",
    "The document changed. Run the query again.",
    409,
  );

export function documentQueryBinding(
  viewId: string,
  uri: string,
  send: Send,
  assertAllowed: (edit?: { dirty: boolean }) => void,
  sameCheckout: () => boolean = () => true,
  recheckCheckout?: () => Promise<void>,
) {
  let version: z.output<typeof pluginFileRevision> | undefined;
  let latestEdit = -1;
  let editEpoch = 0;
  let cleanRevision = -1;
  let unboundEdit = false;
  let epoch = 0;
  let ordered = Promise.resolve();
  let observedRead = ordered;
  let recordedEdit = ordered;
  function order<T>(work: () => Promise<T>): Promise<T> {
    const result = ordered.then(work);
    ordered = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function read(
    name: keyof typeof readInputs,
    raw: unknown,
    signal: AbortSignal,
  ) {
    const input = parseCommandInput(readInputs[name], raw);
    const requested = epoch;
    const check = () => {
      signal.throwIfAborted();
      assertAllowed();
      if (!sameCheckout() || requested !== epoch) throw changed();
    };
    // An in-progress save still exposes the last observed etag and recorded edit.
    // A read or edit must be recorded before the Runtime can verify that pair.
    await Promise.all([observedRead, recordedEdit]);
    check();
    if (
      !version ||
      unboundEdit ||
      input.revision.etag !== version.etag ||
      input.revision.revision !== Math.max(version.revision, latestEdit)
    )
      throw changed();
    const observed = version;
    const frame = {
      viewId,
      uri,
      etag: version.etag,
      revision: input.revision.revision,
    };
    const value =
      "query_id" in input
        ? await send("local.plugin.runDocumentQuery", {
            ...frame,
            block: input.query_id,
            variables: input.variables,
            documentText: input.documentText,
            fresh: input.fresh,
          })
        : "metric" in input
          ? await send("local.plugin.runDocumentMetric", {
              ...frame,
              metric: input.metric,
              documentText: input.documentText,
              fresh: input.fresh,
            })
          : await send("local.plugin.listDocumentDropdownOptions", {
              ...frame,
              inputId: input.inputId,
              query: input.query,
              documentText: input.documentText,
            });
    check();
    // Starting autosave doesn't change the observed version. Its ACK does.
    if (
      version?.etag !== observed.etag ||
      version.revision !== observed.revision
    )
      throw changed();
    return value;
  }
  return {
    invalidate() {
      epoch++;
    },
    fileIO<T>(
      kind: "read" | "write",
      work: (record: (meta: unknown) => void) => Promise<T>,
    ) {
      if (kind === "read") epoch++;
      const editAtStart = editEpoch;
      const result = order(() =>
        work((meta) => {
          version = pluginFileRevision.safeParse(meta).data;
          if (version && editAtStart === editEpoch && kind === "read") {
            latestEdit = version.revision;
            cleanRevision = -1;
            unboundEdit = false;
          }
        }),
      );
      if (kind === "read") observedRead = ordered;
      return result;
    },
    async edit(edit: {
      dirty: boolean;
      revision: number;
      digest?: string;
      conflictEtag?: string;
    }) {
      if (
        edit.revision < latestEdit ||
        (edit.revision === cleanRevision && edit.dirty)
      )
        return;
      latestEdit = edit.revision;
      if (!edit.dirty) cleanRevision = edit.revision;
      // A checkout switch or pending external reload can advance the host
      // past the text being edited. Never register that draft on the new bytes.
      unboundEdit =
        !sameCheckout() ||
        (edit.dirty && (!edit.digest || edit.conflictEtag !== undefined));
      editEpoch++;
      epoch++;
      if (unboundEdit) return;
      const result = order(async () => {
        if (!version) return;
        assertAllowed(edit);
        if (!sameCheckout()) {
          unboundEdit = true;
          return;
        }
        try {
          await send("local.plugin.noteDocumentEdit", {
            viewId,
            uri,
            etag: version.etag,
            revision: edit.revision,
            ...(edit.dirty && edit.digest && { digest: edit.digest }),
          });
        } catch (error) {
          if (
            error instanceof LocalCommandError &&
            error.code === "forbidden" &&
            recheckCheckout
          ) {
            // An external git switch can beat the first file watcher event.
            // Only a confirmed source change detaches the draft. A refused
            // command on the same checkout must still reach the editor.
            await recheckCheckout();
            assertAllowed(edit);
            if (!sameCheckout()) {
              unboundEdit = true;
              return;
            }
          }
          if (
            error instanceof LocalCommandError &&
            ["method_not_found", "not_found"].includes(error.code)
          )
            return;
          throw error;
        }
      });
      recordedEdit = ordered;
      await result;
    },
    run: (input: unknown, signal: AbortSignal) => read("query", input, signal),
    dropdown: (input: unknown, signal: AbortSignal) =>
      read("dropdown", input, signal),
    metric: (input: unknown, signal: AbortSignal) =>
      read("metric", input, signal),
  };
}
