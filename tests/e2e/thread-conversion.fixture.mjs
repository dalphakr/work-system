import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { startReadHarness } from "../../apps/local/test/fixtures/run-data-reader.mjs";

export async function withConversionHarness(run) {
  const dir = await mkdtemp(join(tmpdir(), "thread-convert-"));
  const cleanups = [];
  try {
    const start = await startReadHarness(
      { after: (fn) => cleanups.push(fn) },
      dir,
    );
    return await run(
      async ({
        runtime,
        member,
        invoke,
        channelId,
        parentThreadId,
        body,
        projectId = null,
      }) => {
        const { token } = await invoke(member, "auth.delegate", {
          agentId: runtime.agents.connection("codex"),
        });
        const agent = await start(
          runtime,
          channelId,
          projectId,
          "project",
          token,
          "QA Agent",
          {
            input: { parentThreadId, prompt: "Prepare the private proposal." },
          },
        );
        const { tools } = await agent.rpc("tools/list");
        for (const name of [
          "pullRequest_createFromThread",
          "review_createFromThread",
        ])
          assert.ok(
            tools.some((tool) => tool.name === name),
            name,
          );
        async function call(name, args) {
          const result = await agent.rpc("tools/call", {
            name,
            arguments: args,
          });
          assert.ok(!result.isError, JSON.stringify(result.content));
          return result;
        }
        const limit = Date.now() + 10000;
        for (;;) {
          const result = await invoke(member, "thread.listReplies", {
            threadId: agent.threadId,
          }).catch((e) => {
            if (e.code !== "not_found") throw e;
          });
          if (result?.threads.length === 2) break;
          if (Date.now() > limit)
            throw Error("Private prompt and answer did not sync");
          await setTimeout(50);
        }
        if (body)
          await call("thread_update", { threadId: agent.threadId, body });
        return { threadId: agent.threadId, call, finish: agent.finish };
      },
    );
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(dir, { recursive: true, force: true });
  }
}
