import type { HarnessConnection } from "@work-system/ui/screens/ai-models/agents-screen";
import type { z } from "zod";
import { LocalCommandError, msg } from "./client.ts";
import type { inspected } from "./composer.ts";

type Inspection = z.infer<typeof inspected>;
const installationGuide = {
  codex: "https://learn.chatgpt.com/docs/codex/cli",
  claude: "https://code.claude.com/docs/en/quickstart",
};

// The connection card states of rule 1-2. Undefined while the first read runs.
export function harnessConnection(
  query: { data?: Inspection; error?: unknown },
  harness?: keyof typeof installationGuide,
): HarnessConnection | undefined {
  if (query.error)
    return query.error instanceof LocalCommandError &&
      query.error.code === "not_found"
      ? {
          state: "not_found",
          ...(harness ? { installUrl: installationGuide[harness] } : {}),
        }
      : { state: "error", message: msg(query.error) };
  const data = query.data;
  if (!data) return undefined;
  if (data.state === "error" || data.versionUnsupported)
    return {
      state: "error",
      message: data.error ?? "Harness unavailable.",
    };
  if (data.state === "ready")
    return {
      state: "ready",
      email: data.account?.email ?? "",
      version: data.version ?? "",
      path: data.path,
    };
  if (data.state === "signing_in") return { state: "signing_in" };
  return data.signInError
    ? { state: "signed_out", signInError: data.signInError }
    : { state: "signed_out" };
}
