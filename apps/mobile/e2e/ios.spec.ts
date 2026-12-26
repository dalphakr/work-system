import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { test } from "../../web/browser/home-project-fixture";

const udid = process.env.MOBILE_SIMULATOR_ID;
test.skip(
  !udid,
  "Use scripts/simulator.sh with Xcode and an installed iPhone simulator runtime.",
);
test("iPhone navigates the system menus and posts to the workspace", async ({
  page,
  project,
  workspaceURL,
}) => {
  test.setTimeout(360000);
  const url = `${workspaceURL}/api/commands/`;
  async function post(name: string, data: object) {
    const res = await page.request.post(url + name, { data });
    expect(res.status(), name).toBe(200);
    return res.json();
  }
  const workspace = c.listChannels.output.parse(
    await post(c.listChannels.name, { joinedOnly: true }),
  );
  const publicChannel = workspace.find(
    (v) => v.type === "workspace" && v.isDefault,
  );
  if (!publicChannel) throw Error("No workspace channel");
  const thread = c.createThread.output.parse(
    await post(c.createThread.name, {
      id: randomUUID(),
      body: "Campaign review",
      channelId: publicChannel.id,
    }),
  );
  await post(c.createThread.name, {
    parentThreadId: thread.id,
    body: "Attached to this thread",
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      "python3",
      [fileURLToPath(new URL("../scripts/run-xctest.py", import.meta.url))],
      {
        env: {
          ...process.env,
          MOBILE_TEST_ORIGIN: workspaceURL,
          MOBILE_TEST_PASSWORD: project.ownerPassword,
        },
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", resolve);
  });
  expect(code).toBe(0);
  const replies = c.listReplies.output.parse(
    await post(c.listReplies.name, { threadId: thread.id }),
  );
  expect(
    replies.threads.filter((v) => v.body === "Sent from the iPhone simulator"),
  ).toHaveLength(1);
});
