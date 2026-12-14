import { actionApprovals } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { LocalError } from "./http.ts";

export const reasoningEffort = z.enum([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export const permissionMode = z.enum(["ask", "full-access"]);
export const promptSettings = z.object({
  harness: z.enum(["codex", "claude", "work-system"]),
  model: z.string().min(1).max(150).nullable(),
  effort: reasoningEffort.nullable(),
  permissionMode,
  planMode: z.boolean(),
  actionApprovals: actionApprovals.optional(),
});
export type PromptSettings = z.infer<typeof promptSettings>;

export function threadPolicy(mode: PromptSettings["permissionMode"]) {
  return mode === "full-access"
    ? {
        sandbox: "danger-full-access",
        approvalPolicy: "never",
        approvalsReviewer: "user",
      }
    : {
        sandbox: "workspace-write",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      };
}

export function admittedSandbox(
  opened: Record<string, unknown>,
  mode: PromptSettings["permissionMode"],
) {
  const sandbox = z
    .object({ type: z.string() })
    .passthrough()
    .safeParse(opened.sandbox).data;
  const requiredType =
    mode === "full-access" ? "dangerFullAccess" : "workspaceWrite";
  if (
    !sandbox ||
    sandbox.type !== requiredType ||
    opened.approvalPolicy !== threadPolicy(mode).approvalPolicy ||
    (opened.approvalsReviewer && opened.approvalsReviewer !== "user")
  )
    throw new LocalError(
      "harness_policy",
      mode === "full-access"
        ? "Full access is unavailable on this device."
        : "Codex did not apply the requested approval settings.",
    );
  return sandbox;
}
