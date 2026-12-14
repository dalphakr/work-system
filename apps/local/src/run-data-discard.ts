import { z } from "zod";
import { LocalError } from "./http.ts";
import { type listRunChanges, runDataScope } from "./run-data-read.ts";

const selection = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  z.strictObject({ kind: z.literal("table"), targetId: z.uuid() }),
  z.strictObject({ kind: z.literal("changes"), ids: z.array(z.uuid()).min(1) }),
]);
const input = runDataScope.extend({
  scope: selection,
  confirm_token: z.string().optional(),
  reason: z.string().optional(),
});
export const discardChangesTool = {
  name: "data_discard_local_changes",
  description:
    "Permanently discards only the owner's selected private edits on this device. Choose all changes, one table by targetId, or specific change IDs from data_list_local_changes. Omit branch for the current Issue or Original. Review the effect, then repeat with the same input, confirm_token and a reason.",
  inputSchema: z.toJSONSchema(input, { io: "input" }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  },
};
export function discardInput(raw: unknown) {
  const parsed = input.safeParse(raw);
  if (!parsed.success)
    throw new LocalError("invalid_input", z.prettifyError(parsed.error));
  return parsed.data;
}

export function selectedVersions(
  changes: Awaited<ReturnType<typeof listRunChanges>>["changes"],
  scope: z.infer<typeof selection>,
) {
  let selected = changes;
  if (scope.kind === "table")
    selected = changes.filter(
      (c) => c.targetKind === "table" && c.targetId === scope.targetId,
    );
  if (scope.kind === "changes") {
    const ids = new Set(scope.ids);
    if (ids.size !== scope.ids.length)
      throw new LocalError("invalid_input", "Choose each change only once.");
    selected = changes.filter((c) => ids.has(c.id));
    if (selected.length !== ids.size)
      throw new LocalError(
        "conflict",
        "Read the local changes and select again.",
        409,
      );
  }
  if (!selected.length)
    throw new LocalError(
      "not_found",
      "No local changes match this selection.",
      404,
    );
  return selected.map(({ id, version }) => ({ id, version }));
}
