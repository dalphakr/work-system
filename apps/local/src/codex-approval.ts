import { z } from "zod";
import type { Fields } from "./codex.ts";

export type Decision = "allow" | "session" | "deny";

const special = z.union([
  z.strictObject({ kind: z.enum(["root", "minimal", "tmpdir", "slash_tmp"]) }),
  z.strictObject({
    kind: z.literal("project_roots"),
    subpath: z.string().nullish(),
  }),
  z.strictObject({
    kind: z.literal("unknown"),
    path: z.string(),
    subpath: z.string().nullish(),
  }),
]);
const path = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("path"), path: z.string() }),
  z.strictObject({ type: z.literal("glob_pattern"), pattern: z.string() }),
  z.strictObject({ type: z.literal("special"), value: special }),
]);
export const permissionProfile = z.strictObject({
  fileSystem: z
    .strictObject({
      read: z.array(z.string()).nullish(),
      write: z.array(z.string()).nullish(),
      entries: z
        .array(
          z.strictObject({ access: z.enum(["read", "write", "deny"]), path }),
        )
        .nullish(),
      globScanMaxDepth: z.number().int().positive().nullish(),
    })
    .nullish(),
  network: z.strictObject({ enabled: z.boolean().nullish() }).nullish(),
});
type Approval = {
  target: string;
  decisions: Decision[];
  turnScoped: boolean;
  response: (choice: Decision) => Fields;
};
const all: Decision[] = ["deny", "allow", "session"];
// A managed checkpoint (kind humanCommand) takes only a fresh one-time decision (04 5-3).
export const humanDecisions = ["accept", "decline", "cancel"];
function display(...parts: unknown[]) {
  return parts.filter((p) => typeof p === "string" && p.length > 0).join("\n");
}
export function codexApproval(
  method: string,
  params: Fields,
): Approval | undefined {
  if (method === "item/permissions/requestApproval") {
    const requested = permissionProfile.parse(params.permissions);
    return {
      target: display(
        params.reason,
        params.cwd,
        JSON.stringify(requested, null, 2),
      ),
      decisions: all,
      turnScoped: true,
      response: (choice) => ({
        permissions: choice === "deny" ? {} : requested,
        scope: choice === "session" ? "session" : "turn",
      }),
    };
  }
  if (
    method !== "item/commandExecution/requestApproval" &&
    method !== "item/fileChange/requestApproval"
  )
    return;
  const listed = z
    .array(z.unknown())
    .nullish()
    .parse(params.availableDecisions);
  const offered =
    params.kind === "humanCommand"
      ? (listed ?? humanDecisions).filter(
          (d) => typeof d === "string" && humanDecisions.includes(d),
        )
      : listed;
  const deny =
    offered && !offered.includes("decline") && offered.includes("cancel")
      ? "cancel"
      : "decline";
  const actions = { deny, allow: "accept", session: "acceptForSession" };
  const decisions = all.filter((d) => !offered || offered.includes(actions[d]));
  if (!decisions.length) throw new Error("No supported approval decision.");
  const details = [params.additionalPermissions, params.networkApprovalContext]
    .filter((v) => v != null)
    .map((v) => JSON.stringify(v, null, 2));
  return {
    target: display(
      params.command,
      params.cwd,
      params.grantRoot,
      params.reason,
      ...details,
      params.itemId,
    ),
    decisions,
    turnScoped: false,
    response: (choice) => ({ decision: actions[choice] }),
  };
}
