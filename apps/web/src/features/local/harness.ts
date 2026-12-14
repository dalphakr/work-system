import { z } from "zod";

export const harness = z.enum(["codex", "claude", "work-system"]);
export const harnessNames = {
  codex: "Codex",
  claude: "Claude Code",
  "work-system": "Work System",
} satisfies Record<z.infer<typeof harness>, string>;
