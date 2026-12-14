import assert from "node:assert/strict";
import { createServer } from "node:http";
import { context } from "../src/context.ts";
import {
  callWorkspaceModel,
  readWorkspaceDefault,
} from "../src/modules/account/model.ts";

// v0.1 04 rule 12-23 and completion condition 51 on the server side.
export async function exerciseModelFallback({ db, owner, member, get, fails }) {
  const me = await get(owner, "me.get");
  const actor = {
    workspaceId: me.workspace.id,
    memberId: me.member.id,
    role: "owner",
  };
  let denyFirst = false;
  const calls = [];
  const provider = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const key = req.headers.authorization;
    if (denyFirst && key === "Bearer first-key") {
      res.writeHead(401).end("{}");
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (req.url === "/v1/models") {
        res.end(
          JSON.stringify({
            data: [{ id: "fallback-a" }, { id: "fallback-b" }],
          }),
        );
        return;
      }
      calls.push({ key, model: JSON.parse(body).model });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 2, completion_tokens: 1 },
        }),
      );
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const prev = (await get(owner, "aiModel.list")).default;
  const first = await get(owner, "aiModel.create", {
    scope: "workspace",
    method: "api_key",
    provider: "compatible",
    apiKey: "first-key",
    baseUrl,
    models: [{ modelId: "fallback-a", alias: "Fallback first" }],
  });
  const second = await get(owner, "aiModel.create", {
    scope: "workspace",
    method: "api_key",
    provider: "compatible",
    apiKey: "second-key",
    baseUrl,
    models: [
      { modelId: "fallback-b", alias: "Fallback second" },
      { modelId: "fallback-a", alias: "Fallback off", enabled: false },
    ],
  });
  const fallback = { aiModelId: second.id, modelId: "fallback-b" };
  const read = () =>
    db.transaction((tx) => readWorkspaceDefault(context(tx, actor)));
  const issueTitle = (expectedDefault) =>
    db.transaction((tx) =>
      tx.transaction((nested) =>
        callWorkspaceModel(context(nested, actor), {
          purpose: "issue_title",
          prompt: "Fallback fixture",
          expectedDefault,
        }),
      ),
    );
  const usage = async (aiModelId) =>
    (await get(owner, "aiModel.listUsage", { aiModelId })).records;
  const order = async () => (await get(member, "aiModel.list")).fallbackOrder;
  try {
    await get(owner, "aiModel.setWorkspaceDefault", {
      aiModelId: first.id,
      modelId: "fallback-a",
    });
    await fails(
      member,
      "aiModel.setWorkspaceFallbackOrder",
      { order: [fallback] },
      "forbidden",
    );
    for (const invalid of [
      [{ aiModelId: first.id, modelId: "fallback-a" }],
      [fallback, fallback],
      [{ aiModelId: second.id, modelId: "fallback-a" }],
    ])
      await fails(
        owner,
        "aiModel.setWorkspaceFallbackOrder",
        { order: invalid },
        "invalid_input",
      );
    assert.deepEqual(
      await get(owner, "aiModel.setWorkspaceFallbackOrder", {
        order: [fallback],
      }),
      { order: [fallback] },
    );
    assert.deepEqual(await order(), [fallback]);

    // The default fails during the task, so the task runs again on the fallback.
    denyFirst = true;
    const started = await read();
    assert.equal(started.aiModelId, first.id);
    assert.equal(await issueTitle(started), "OK");
    assert.deepEqual(calls.at(-1), {
      key: "Bearer second-key",
      model: "fallback-b",
    });
    const recorded = await usage(second.id);
    assert.equal(recorded[0].purpose, "issue_title");
    assert.equal(recorded[0].modelId, "fallback-b");
    // New tasks start on the fallback without trying the default first.
    const next = await read();
    assert.deepEqual(
      { aiModelId: next.aiModelId, modelId: next.modelId, status: next.status },
      { ...fallback, status: "ready" },
    );
    const deadline = Date.now() + 5000;
    const firstStatus = async () =>
      (await get(owner, "aiModel.list")).models.find((m) => m.id === first.id)
        .status;
    while ((await firstStatus()) !== "needs_attention") {
      assert.ok(Date.now() < deadline, "The first model needs attention");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const before = calls.length;
    assert.equal(await issueTitle(next), "OK");
    assert.equal(calls.length, before + 1);

    // A repaired default takes the next task again.
    denyFirst = false;
    await get(owner, "aiModel.update", {
      aiModelId: first.id,
      apiKey: "first-key",
    });
    assert.equal((await read()).aiModelId, first.id);
    await issueTitle(await read());
    assert.equal((await usage(first.id))[0].purpose, "issue_title");

    // With an empty order the task waits for the default.
    await get(owner, "aiModel.setWorkspaceFallbackOrder", { order: [] });
    denyFirst = true;
    await assert.rejects(issueTitle(await read()), {
      code: "model_unavailable",
    });
    assert.equal((await read()).status, "needs_attention");
    denyFirst = false;
    await get(owner, "aiModel.update", {
      aiModelId: first.id,
      apiKey: "first-key",
    });

    // A model chosen as the default leaves the order.
    await get(owner, "aiModel.setWorkspaceFallbackOrder", {
      order: [fallback],
    });
    await get(owner, "aiModel.setWorkspaceDefault", fallback);
    assert.deepEqual(await order(), []);
  } finally {
    denyFirst = false;
    if (prev) await get(owner, "aiModel.setWorkspaceDefault", prev);
    await get(owner, "aiModel.remove", { aiModelId: first.id });
    await get(owner, "aiModel.remove", { aiModelId: second.id });
    await new Promise((resolve) => provider.close(resolve));
  }
}
