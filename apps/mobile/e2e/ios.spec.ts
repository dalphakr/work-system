import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  project,
  page,
  workspaceURL,
}) => {
  test.setTimeout(2_400_000);
  // The final scenario signs out, connects to a different server and sends
  // a reply there. All members and both servers are local to the runner.
  expect(workspaceURL).not.toBe(scenario.origin);
  async function alternate(name: string, data: object) {
    const res = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(res.status(), name).toBe(200);
    return res.json();
  }
  const channels = c.listChannels.output.parse(
    await alternate(c.listChannels.name, { joinedOnly: true }),
  );
  const channel = channels.find(
    (row) => row.type === "workspace" && row.isDefault,
  );
  if (!channel) throw Error("No default workspace channel");
  const root = c.createThread.output.parse(
    await alternate(c.createThread.name, {
      id: randomUUID(),
      body: "Campaign review",
      channelId: channel.id,
    }),
  );
  await alternate(c.createThread.name, {
    parentThreadId: root.id,
    body: "Attached to this thread",
  });
  expect(await scenario.exerciseRecovery()).toBe("recovery-ready");
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      "python3",
      [fileURLToPath(new URL("../scripts/run-xctest.py", import.meta.url))],
      {
        env: {
          ...process.env,
          MOBILE_TEST_ORIGIN: scenario.origin,
          MOBILE_TEST_PASSWORD: scenario.password,
          MOBILE_OTHER_ORIGIN: workspaceURL,
          MOBILE_OTHER_PASSWORD: project.ownerPassword,
        },
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", resolve);
  });
  expect.soft(code).toBe(0);
  const replies = c.listReplies.output.parse(
    await scenario.owner(c.listReplies.name, { threadId: scenario.threadId }),
  );
  expect(
    replies.threads.filter((v) => v.body === "Please confirm the changes."),
  ).toHaveLength(1);
  const other = c.listReplies.output.parse(
    await alternate(c.listReplies.name, { threadId: root.id }),
  );
  const sample = "Sent from the iPhone simulator";
  expect(other.threads.filter((v) => v.body === sample)).toHaveLength(1);
  expect(replies.threads.some((v) => v.body === sample)).toBe(false);
});
