import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PersonalModels } from "../src/models/personal.ts";

test("a personal catalog uses its provider credential only on its owning device/account", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "personal catalog "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = randomUUID(),
    modelId = randomUUID();
  const calls = [];
  let refusesTest = true;
  const provider = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${key}`);
    calls.push([req.method, req.url]);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models") {
      res.end(
        JSON.stringify({
          data: [
            {
              id: "fixture-model",
              display_name: "Fixture model",
              efforts: ["high"],
            },
          ],
        }),
      );
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    let input = "";
    for await (const chunk of req) input += chunk;
    assert.equal(JSON.parse(input).max_tokens, 64);
    if (refusesTest) {
      res
        .writeHead(403)
        .end(JSON.stringify({ error: { message: `Test denied: ${key}` } }));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => {
    provider.closeAllConnections();
    provider.close();
  });
  const scope = new AbortController();
  const account = new PersonalModels(join(dir, "A"), scope.signal),
    other = new PersonalModels(join(dir, "B"), scope.signal);
  const args = {
    method: "api_key",
    provider: "compatible",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    apiKey: key,
  };
  await assert.rejects(account.command("local.models.connect", args), {
    code: "provider_error",
    message: "Test denied: [redacted]",
  });
  refusesTest = false;
  const preview = await account.command("local.models.connect", args);
  assert(!JSON.stringify(preview).includes(key));
  assert.deepEqual(preview.models[0], {
    id: "fixture-model",
    displayName: "Fixture model",
    efforts: ["high"],
  });
  await assert.rejects(
    other.command("local.models.save", {
      connectionId: preview.connectionId,
      modelId,
    }),
  );
  try {
    const save = { connectionId: preview.connectionId, modelId };
    await account.command("local.models.save", save);
    await account.command("local.models.save", save);
    const restarted = new PersonalModels(join(dir, "A"), scope.signal);
    assert.deepEqual(
      await restarted.command("local.models.catalog", { modelId }),
      { models: preview.models },
    );
    assert.deepEqual(calls, [
      ["GET", "/v1/models"],
      ["POST", "/v1/chat/completions"],
      ["GET", "/v1/models"],
      ["POST", "/v1/chat/completions"],
      ["GET", "/v1/models"],
    ]);
    await assert.rejects(
      other.command("local.models.catalog", { modelId }),
      /no credentials/,
    );
  } finally {
    await account.command("local.models.remove", { modelId });
    account.close();
    other.close();
  }
  await assert.rejects(
    account.command("local.models.catalog", { modelId }),
    /no credentials/,
  );
});
test("device login starts and cancels through the installed harness protocol", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "personal login "));
  const path = join(dir, "fixture-codex");
  const original = process.env.WORK_SYSTEM_CODEX_PATH;
  process.env.WORK_SYSTEM_CODEX_PATH = path;
  t.after(async () => {
    if (original) process.env.WORK_SYSTEM_CODEX_PATH = original;
    else delete process.env.WORK_SYSTEM_CODEX_PATH;
    await rm(dir, { force: true, recursive: true });
  });
  await writeFile(
    path,
    `#!/usr/bin/env node\nrequire("node:readline").createInterface({input:process.stdin}).on("line",line=>{const m=JSON.parse(line);if(!m.id)return;const result=m.method==="account/read"?{account:null}:m.method==="account/login/start"?{loginId:"attempt",verificationUrl:"https://auth.openai.com/codex/device",userCode:"TEST-CODE"}:{};console.log(JSON.stringify({id:m.id,result}));});\n`,
    { mode: 0o700 },
  );
  const models = new PersonalModels(dir, new AbortController().signal);
  try {
    const attempt = await models.command("local.codex.loginStart", {});
    assert.deepEqual(Object.keys(attempt).sort(), [
      "loginId",
      "userCode",
      "verificationUrl",
    ]);
    assert.equal(
      (
        await models.command("local.codex.loginStatus", {
          loginId: attempt.loginId,
        })
      ).state,
      "pending",
    );
    await models.command("local.codex.loginCancel", {
      loginId: attempt.loginId,
    });
    assert.equal(
      (
        await models.command("local.codex.loginStatus", {
          loginId: attempt.loginId,
        })
      ).state,
      "cancelled",
    );
  } finally {
    models.close();
  }
});

test("a local LLM catalog and a run use the same device model with tool support", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "personal-pi "));
  const models = new PersonalModels(dir, new AbortController().signal);
  const id = randomUUID();
  let supportsTools = true;
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models") {
      return res.end(
        JSON.stringify({ data: [{ id: "tools" }, { id: "text" }] }),
      );
    }
    if (req.url === "/api/show") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const capable = JSON.parse(body).model === "tools" && supportsTools;
      return res.end(
        JSON.stringify({ capabilities: capable ? ["tools"] : [] }),
      );
    }
    res.writeHead(404).end();
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(async () => {
    await models.command("local.models.remove", { modelId: id });
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await rm(dir, { force: true, recursive: true });
  });
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const { connectionId } = await models.command("local.models.connect", {
    method: "local_llm",
    provider: "ollama",
    baseUrl,
  });
  await models.command("local.models.save", { modelId: id, connectionId });
  assert.deepEqual(
    (await models.piCatalog(id)).map((m) => m.id),
    ["tools"],
  );
  const connection = await models.piConnection(id, "tools");
  assert.equal(connection.model.id, "tools");
  assert.equal(connection.model.baseUrl, baseUrl);
  assert.equal(connection.model.api, "openai-completions");
  await assert.rejects(models.piConnection(id, "text"), {
    code: "model_unavailable",
  });
  supportsTools = false;
  assert.deepEqual(await models.piCatalog(id), []);
  await assert.rejects(models.piConnection(id, "tools"), {
    code: "model_unavailable",
  });
  await models.command("local.models.remove", { modelId: id });
  await assert.rejects(models.piCatalog(id), { code: "not_connected" });
});
