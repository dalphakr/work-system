import {
  type AccountWindow,
  accountWindow,
} from "@work-system/protocol/account-windows";
import { z } from "zod";
import { hasLocalRuntime, LocalCommandError, localCommand } from "./client";

type HarnessDisplay = {
  installed: boolean;
  registrations?: string[];
  accountWindows?: AccountWindow[];
  account?: { email: string; plan?: string };
};
const display = z.object({
  state: z.string(),
  boundModels: z.array(z.object({ aiModelId: z.string() })).optional(),
  accountWindows: accountWindow.array().optional(),
  account: z
    .object({ email: z.string().nullish(), planType: z.string().nullish() })
    .nullish(),
});
async function inspect(harness: "codex" | "claude"): Promise<HarnessDisplay> {
  if (!hasLocalRuntime()) return { installed: false };
  try {
    const { state, account, accountWindows, boundModels } = display.parse(
      await localCommand("local.agent.inspect", {
        harness,
        includeLimits: true,
      }),
    );
    if (state === "ready" && account?.email)
      return {
        installed: true,
        registrations: boundModels?.map((b) => b.aiModelId),
        accountWindows,
        account: {
          email: account.email,
          ...(account.planType ? { plan: account.planType } : {}),
        },
      };
    return { installed: true, accountWindows };
  } catch (e) {
    if (e instanceof LocalCommandError && e.code === "not_found")
      return { installed: false };
    throw e;
  }
}
export async function getSubscriptionHarnesses() {
  const [chatgpt, claude] = await Promise.all([
    inspect("codex"),
    inspect("claude"),
  ]);
  return { chatgpt, claude };
}
