import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";

// This timeout covers workspace setup and XCTest. The simulator has already booted.
test.describe.configure({ timeout: 1_200_000 });
test.skip(
  !process.env.PAD_SIMULATOR_ID,
  "Run the iPad simulator script on an Xcode host.",
);
test("the iPad uses the workspace with no desktop runtime", async ({
  scenario,
}) => {
  const rowsBeforeLaunch = scenario.rowResponses.length;
  const child = spawn(
    "python3",
    [fileURLToPath(new URL("../scripts/run-tests.py", import.meta.url))],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        PAD_ORIGIN: scenario.origin,
        PAD_EMAIL: scenario.email,
        PAD_PASSWORD: scenario.password,
      },
    },
  );
  const [code] = await once(child, "exit");
  if (process.env.PAD_TEST_SUITE !== "conversations") {
    const statuses = scenario.rowResponses.slice(rowsBeforeLaunch);
    console.log("Table read status codes from the isolated server", statuses);
    expect.soft(statuses[0], "First shared table request").toBe(200);
  }
  expect(code).toBe(0);
  // The project suite has no conversation. Its Git and file assertions
  // run directly against the simulator's working copy in simulator.sh.
  if (process.env.PAD_TEST_SUITE === "project") return;
  const replies = async (read: typeof scenario.owner) => {
    const list = await read("thread.listReplies", {
      threadId: scenario.threadId,
    });
    return (list.threads as { body: string; isPrivate: boolean }[]).filter(
      (reply) => reply.body.includes("Keep the figures private"),
    );
  };
  await expect
    .poll(() => replies(scenario.owner))
    .toMatchObject([{ isPrivate: true }]);
  expect(await replies(scenario.guest)).toEqual([]);
});
