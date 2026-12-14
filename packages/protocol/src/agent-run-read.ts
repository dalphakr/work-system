// Old clients reject an entire run list when it contains an unknown harness.
// Advertise support outside the strict command body so old servers can read it.
export const runHarnessHeader = "X-Work-System-Run-Harness";

export function runReadHeaders(command: string): Record<string, string> {
  switch (command) {
    case "agentRun.list":
    case "agentRun.get":
    case "agentRun.listQueued":
    case "aiThread.getPromptSettings":
      return { [runHarnessHeader]: "work-system" };
    default:
      return {};
  }
}
