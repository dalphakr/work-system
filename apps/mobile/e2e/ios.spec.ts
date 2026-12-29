import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { startIssueRace } from "./issue-race";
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
  const seededSends = scenario.sendResponses.length;
  // The test sends one reply from the other account only after the
  // simulator has opened the thread. A cached first page cannot pass.
  const path = `/${randomUUID()}`;
  const confirmation = randomUUID();
  let posted = false;
  let interrupted = false;
  let firstAttempt = 0;
  let race: Awaited<ReturnType<typeof startIssueRace>> | undefined;
  let verifiedRefusal = false;
  const edit = { priority: "low" } as const;
  let startRows: number | undefined;
  let checkedRows = false;
  let checkedActions = false;
  const peer = createServer(async (request, response) => {
    if (
      request.method === "POST" &&
      request.url === `${path}/actions-complete`
    ) {
      checkedActions = true;
      response.writeHead(204).end();
      return;
    }
    // Wait for this visit's table response before querying the large
    // accessibility tree. The simulator must still find the actual first row.
    if (request.method === "POST" && request.url === `${path}/next-rows`) {
      startRows = scenario.rowResponses.length;
      console.log("iPhone reader awaiting fresh rows at index", startRows);
      // The AX transition can outlast the loopback server's idle socket.
      // Start the next checkpoint on its own connection, without replay.
      response.writeHead(204, { Connection: "close" }).end();
      return;
    }
    if (
      request.method === "POST" &&
      request.url === `${path}/rows` &&
      startRows !== undefined
    ) {
      const index = startRows;
      console.log("iPhone reader reached the native orders title");
      startRows = undefined;
      try {
        await expect
          .poll(() => scenario.rowResponses[index], { timeout: 75000 })
          .toBeDefined();
        checkedRows = scenario.rowResponses[index] === 200;
        console.log(
          "iPhone reader fresh rows status",
          scenario.rowResponses[index],
        );
        response.writeHead(checkedRows ? 204 : 500).end();
      } catch {
        console.log("iPhone reader missing fresh rows at index", index);
        response.writeHead(504).end();
      }
      return;
    }
    if (request.method === "POST" && request.url === `${path}/mixed` && !race) {
      try {
        race = await startIssueRace(scenario, "mixed");
        response.writeHead(204).end();
      } catch {
        response.writeHead(500).end();
      }
      return;
    }
    if (
      request.method === "POST" &&
      request.url === `${path}/rejected` &&
      race &&
      !verifiedRefusal
    ) {
      try {
        await race.verifyRefused(edit);
        verifiedRefusal = true;
        response.writeHead(204).end();
      } catch {
        response.writeHead(500).end();
      }
      return;
    }
    if (
      request.method === "POST" &&
      request.url === `${path}/interrupt` &&
      !interrupted
    ) {
      interrupted = true;
      try {
        firstAttempt = scenario.sendResponses.length;
        const armed = await scenario.rejectNextPost();
        response.writeHead(armed === "rejection-ready" ? 204 : 500).end();
      } catch {
        response.writeHead(500).end();
      }
      return;
    }
    if (request.method !== "POST" || request.url !== path || posted) {
      response.writeHead(404).end();
      return;
    }
    posted = true;
    try {
      await scenario.guest(c.createThread.name, {
        id: confirmation,
        parentThreadId: scenario.threadId,
        body: "The schedule is confirmed.",
      });
      response.writeHead(204).end();
    } catch {
      response.writeHead(500).end();
    }
  });
  peer.listen(0, "127.0.0.1");
  try {
    await once(peer, "listening");
    const address = peer.address();
    if (!address || typeof address === "string")
      throw Error("Missing test port");
    const child = spawn(
      "python3",
      [fileURLToPath(new URL("../scripts/run-xctest.py", import.meta.url))],
      {
        env: {
          ...process.env,
          MOBILE_TEST_PEER: `http://127.0.0.1:${address.port}${path}`,
          MOBILE_TEST_ORIGIN: scenario.origin,
          MOBILE_TEST_PASSWORD: scenario.password,
          MOBILE_OTHER_ORIGIN: workspaceURL,
          MOBILE_OTHER_PASSWORD: project.ownerPassword,
        },
        stdio: "inherit",
      },
    );
    const [code] = await once(child, "exit");
    expect.soft(code).toBe(0);
    const suite = process.env.MOBILE_IPHONE_SUITE;
    // Each suite must reach its own checkpoint, even when XCTest reports
    // success for an empty selection. Both reader paths load a real table.
    if (!suite || suite === "PhoneFlow") expect(checkedActions).toBe(true);
    if (suite !== "PhoneFlow") expect(checkedRows).toBe(true);
    if (suite === "PhoneFlow" || suite === "ReaderFlow") {
      expect(posted || interrupted || verifiedRefusal).toBe(false);
      expect(scenario.sendResponses).toHaveLength(seededSends);
      return;
    }
    expect.soft(posted).toBe(true);
    expect.soft(interrupted).toBe(true);
    // The pre-commit interruption and the user-initiated retry must be
    // separate HTTP requests. Check stored content independently below.
    expect
      .soft(scenario.sendResponses.slice(firstAttempt, firstAttempt + 2))
      .toEqual([503, 200]);
  } finally {
    peer.closeAllConnections();
    peer.close();
  }
  const replies = c.listReplies.output.parse(
    await scenario.owner(c.listReplies.name, { threadId: scenario.threadId }),
  );
  expect(
    replies.threads.filter((v) => v.body === "Please confirm the changes."),
  ).toHaveLength(1);
  expect(
    replies.threads.filter(
      (v) =>
        v.body === "The schedule is confirmed." &&
        v.authorId === scenario.peerId,
    ),
  ).toHaveLength(1);
  // The simulator replies to the newly arrived message rather than the
  // original thread. Verify the recipient and file from the peer account.
  const nested = c.listReplies.output.parse(
    await scenario.guest(c.listReplies.name, { threadId: confirmation }),
  ).threads;
  expect(nested).toHaveLength(1);
  expect(nested[0]?.authorId).toBe(scenario.memberId);
  expect(nested[0]?.body).toContain("Reference for");
  expect(nested[0]?.body).toContain(`member://${scenario.peerId}`);
  expect(nested[0]?.file_mentions?.map((file) => file.path)).toEqual([
    "README.md",
  ]);
  expect(replies.threads.some((t) => t.body.includes("Reference for"))).toBe(
    false,
  );
  const received = c.listReplies.output.parse(
    await scenario.guest(c.listReplies.name, { threadId: scenario.spacingId }),
  );
  expect(
    received.threads.filter(
      (t) =>
        t.authorId === scenario.memberId &&
        t.body === "Retry from the phone after a restart.",
    ),
  ).toHaveLength(1);
  expect(
    [...received.threads, ...replies.threads].some(
      (t) =>
        t.body?.includes("I’ll pair with") ||
        t.body?.includes("More to come tomorrow."),
    ),
  ).toBe(false);
  const privateReply = "Check this forecast privately.";
  const personal = c.listReplies.output.parse(
    await scenario.owner(c.listReplies.name, { threadId: scenario.timelineId }),
  );
  expect(
    personal.threads.filter((row) => row.body === privateReply),
  ).toMatchObject([
    { isPrivate: true, sendToChannel: false, authorId: scenario.memberId },
  ]);
  const publicTimeline = c.listReplies.output.parse(
    await scenario.guest(c.listReplies.name, { threadId: scenario.timelineId }),
  );
  expect(publicTimeline.threads).toHaveLength(0);
  expect(received.threads.some((row) => row.body === privateReply)).toBe(false);
  const feed = c.listThreads.output.parse(
    await scenario.owner(c.listThreads.name, { channelId: scenario.channelId }),
  );
  expect(feed.threads.some((row) => row.body === privateReply)).toBe(false);
  const other = c.listReplies.output.parse(
    await alternate(c.listReplies.name, { threadId: root.id }),
  );
  const sample = "Sent from the iPhone simulator";
  expect(other.threads.filter((v) => v.body === sample)).toHaveLength(1);
  expect(replies.threads.some((v) => v.body === sample)).toBe(false);
  expect(verifiedRefusal).toBe(true);
  if (!race)
    throw Error("The simulator did not exercise the late mixed pull request.");
  await race.verifyExplicitSave(edit);
  expect(scenario.issueAttempts[1]).toEqual({
    threadId: scenario.threadId,
    ...edit,
  });
});
