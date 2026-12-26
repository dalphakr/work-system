import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { test } from "./samples";

test.skip(
  !process.env.MOBILE_SIMULATOR_ID,
  "Run scripts/simulator.sh on an Xcode host.",
);
test("the native iPhone app talks to the same workspace as Android", async ({
  scenario,
}) => {
  test.setTimeout(1_300_000);
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      "python3",
      [fileURLToPath(new URL("../scripts/run-xctest.py", import.meta.url))],
      {
        env: {
          ...process.env,
          MOBILE_TEST_ORIGIN: scenario.origin,
          MOBILE_TEST_PASSWORD: scenario.password,
        },
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", resolve);
  });
  expect(code).toBe(0);
  const replies = c.listReplies.output.parse(
    await scenario.owner(c.listReplies.name, { threadId: scenario.threadId }),
  );
  expect(
    replies.threads.filter((v) => v.body === "Please confirm the changes."),
  ).toHaveLength(1);
});
