import { agentRuns } from "@work-system/db/schema/agent-runs";
import { runHarnessHeader } from "@work-system/protocol/agent-run-read";
import { inArray } from "drizzle-orm";
import { requests } from "../account/request.ts";

export function readsWorkSystemRuns() {
  return requests.getStore()?.headers.get(runHarnessHeader) === "work-system";
}

// Apply before pagination so unsupported runs never consume an old client's limit.
export function readableRunHarnesses() {
  return readsWorkSystemRuns()
    ? undefined
    : inArray(agentRuns.harness, ["codex", "claude"]);
}
