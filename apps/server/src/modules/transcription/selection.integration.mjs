import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  models,
  modelUsage,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { transcriptPosts } from "@work-system/db/schema/conversations";
import { composeTranscript } from "@work-system/protocol/transcription-organizer";
import { recordingModel } from "@work-system/protocol/transcription-vault";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { commandContext } from "../../context.ts";
import { authSecret } from "../../secret-key.ts";
import { readWorkspaceDefault } from "../account/model.ts";
import { encrypt } from "../account/model-provider.ts";
import { requests } from "../account/request.ts";
import { interruptMissingDevices } from "./interrupted.ts";

const unavailable = { code: "model_unavailable" };
const confirm = { code: "confirmation_required" };
const forbidden = { code: "forbidden" };
const invalid = { code: "invalid_input" };
const changed = { code: "default_model_changed" };
const option = (modelId, alias = "Editor", enabled = true) => ({
  modelId,
  alias,
  enabled,
});
const workspace = { scope: "workspace" };
const sol = option("gpt-6.2-sol", "Luna");
const luna = option("gpt-6-luna", "Notes");
const haiku = option("claude-haiku-5-5", "Fast");
const opus = option("claude-opus-5-6", "Primary");
const api = "https://api.openai.com/v1";
const anthropic = "https://api.anthropic.com/v1";

test("recording model selection and consent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-recording-selection-"));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const secret = await authSecret(dir);
  const registry = makeRegistry();
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Selection" });
  async function account(role) {
    const memberId = randomUUID();
    const sessionId = randomUUID();
    const actor = { workspaceId, memberId, role };
    await db.insert(user).values({
      id: memberId,
      email: `${memberId}@example.test`,
      name: role,
    });
    await db.insert(members).values({ id: memberId, workspaceId, role });
    await db.insert(session).values({
      id: sessionId,
      userId: memberId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 600000),
    });
    const run = (name, input, extra = {}) =>
      requests.run({ sessionId, secret }, () =>
        db.transaction((tx) =>
          registry.commands.get(name).run(input, {
            ...commandContext(db, tx, actor, []),
            ...extra,
          }),
        ),
      );
    return { run, actor, memberId };
  }
  const owner = await account("owner");
  const member = await account("member");
  const { run } = member;
  const { id: channelId } = await owner.run("channel.create", {
    name: "Reviews",
  });
  const who = { workspaceId, memberId: member.memberId };
  const channel = { ...who, channelId };
  const list = () => run("transcription.models", channel);
  const selected = async () => (await list()).workspace;
  const receipt = (model, isPrivate = false) => ({
    ...channel,
    rootId: randomUUID(),
    source: "room",
    durationMs: 4200,
    model,
    isPrivate,
  });
  const create = (input) => run("transcription.create", input);
  const binding = async (rootId) =>
    (
      await db
        .select()
        .from(transcriptPosts)
        .where(eq(transcriptPosts.rootId, rootId))
    )[0];
  const legacy = (rootId) =>
    db
      .update(transcriptPosts)
      .set({ selectionKey: null, confirmedCost: false })
      .where(eq(transcriptPosts.rootId, rootId));
  const credential = (baseUrl, apiKey = "fixture-only") =>
    encrypt(JSON.stringify({ baseUrl, apiKey }), secret);
  const primary = randomUUID();
  const fallback = randomUUID();
  const personal = randomUUID();
  const row = (id, item) => ({
    id,
    workspaceId,
    creatorId: owner.memberId,
    modelId: item.modelId,
    alias: item.alias,
    choices: [item],
    scope: "workspace",
    provider: "openai",
    method: "api_key",
    baseUrl: "",
    secret: credential(api),
    keyLast4: "",
  });
  const set = (values, id = primary) =>
    db.update(models).set(values).where(eq(models.id, id));
  const configure = (first, ...rest) =>
    set({
      modelId: first.modelId,
      alias: first.alias,
      choices: [first, ...rest],
    });
  const choice = async () => ({
    ...workspace,
    selectionKey: (await selected()).selectionKey,
  });
  const answer = JSON.stringify({
    title: "Review",
    topics: [[0, "Review", [0]]],
    edits: [],
  });
  let batch;
  const result = await composeTranscript(
    {
      turns: [
        {
          speaker: "s1",
          startMs: 0,
          endMs: 500,
          text: "I will review the draft.",
        },
      ],
    },
    async (prompt) => {
      batch = prompt;
      return answer;
    },
  );
  const send = (rootId) =>
    run("transcription.organize", { ...who, rootId, batch });
  const calls = [];
  // Stub every HTTP request, including discovery and first-party URLs.
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { model, messages } = JSON.parse(init.body);
    calls.push(model);
    assert.equal(messages[0].content, batch);
    if (url === `${anthropic}/messages`)
      return Response.json({
        content: [{ type: "text", text: answer }],
        stop_reason: "end_turn",
      });
    assert.equal(url, `${api}/chat/completions`);
    return Response.json({
      choices: [{ message: { content: answer }, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 5 },
    });
  });

  await t.test(
    "only joined members can select models and missing choices fail closed",
    async () => {
      await assert.rejects(list(), forbidden);
      await run("channel.join", { channelId });
      await assert.rejects(
        run("transcription.models", channel, { pluginPosts: sql`true` }),
        forbidden,
      );
      await assert.rejects(
        owner.run("transcription.models", channel),
        forbidden,
      );
      assert.deepEqual(await list(), { personal: [] });
      const stopped = receipt(null, true);
      const { rootId } = stopped;
      assert.deepEqual(await create(stopped), { rootId, status: "selecting" });
      const saved = await binding(rootId);
      for (const field of [
        "modelScope",
        "aiModelId",
        "modelId",
        "selectionKey",
        "personalPending",
      ])
        assert.equal(saved[field], null);
      assert.equal(saved.confirmedCost, false);
      assert.equal(saved.allowPrivate, false);
      const conflict = { code: "conflict" };
      await assert.rejects(send(rootId), conflict);
      await assert.rejects(
        run("transcription.personal", {
          ...who,
          rootId,
          callId: randomUUID(),
          aiModelId: personal,
          modelId: luna.modelId,
        }),
        conflict,
      );
      await assert.rejects(run("transcription.retry", { rootId }), conflict);
      await assert.rejects(
        run("transcription.advance", { ...who, rootId, status: "organizing" }),
        conflict,
      );
      await assert.rejects(
        run("transcription.complete", { ...who, rootId, result }),
        conflict,
      );
      assert.equal((await create(stopped)).status, "selecting");
      assert.deepEqual(await binding(rootId), saved);
      assert.deepEqual(calls, []);
      await assert.rejects(create(receipt(workspace)), unavailable);
      await db
        .insert(models)
        .values({ ...row(primary, sol), workspaceDefault: true });
    },
  );

  await t.test(
    "only enabled first-party text IDs can replace a costly default",
    async () => {
      await configure(
        sol,
        option("text-embedding-3-small"),
        option("gpt-image-1"),
        luna,
      );
      const shown = await selected();
      assert.deepEqual(shown, {
        name: luna.alias,
        selectionKey: shown.selectionKey,
      });
      assert.match(shown.selectionKey, /^[a-zA-Z0-9_-]{43}$/);
      assert.doesNotMatch(JSON.stringify(shown), /fixture-only|gpt-6|openai/);
      assert.equal((await selected()).selectionKey, shown.selectionKey);
      await assert.rejects(create(receipt(workspace)), confirm);
      await assert.rejects(
        create(receipt({ ...workspace, modelId: sol.modelId })),
        invalid,
      );
      await assert.rejects(
        create(receipt({ ...workspace, selectionKey: "stale" })),
        unavailable,
      );
      const input = receipt(await choice());
      await create(input);
      assert.equal((await binding(input.rootId)).modelId, luna.modelId);
      const original = await db.transaction((tx) =>
        readWorkspaceDefault(commandContext(db, tx, member.actor, [])),
      );
      assert.equal(original.modelId, sol.modelId);
      assert.deepEqual(calls, []);
      assert.deepEqual(await send(input.rootId), { text: answer });
      assert.deepEqual(calls, [luna.modelId]);
      const [charge] = await db
        .select()
        .from(modelUsage)
        .where(eq(modelUsage.targetId, input.rootId));
      assert.equal(charge.aiModelId, primary);
      assert.equal(charge.modelId, luna.modelId);
      await set({ choices: [{ ...luna, enabled: false }, sol] });
      await assert.rejects(create(input), unavailable);
      await assert.rejects(send(input.rootId), unavailable);
      await set({
        choices: [option("gpt-5-mini"), luna, sol],
        modelId: luna.modelId,
      });
      assert.equal((await selected()).name, luna.alias);
      await configure(
        option("whisper-1"),
        option("gpt-4o-mini-tts"),
        option("nomic-embed-text"),
      );
      assert.equal(await selected(), undefined);
      assert.deepEqual(calls, [luna.modelId]);
    },
  );

  await t.test(
    "the picker shows every enabled text choice on one registration and honors an explicit premium option",
    async () => {
      await configure(
        sol,
        option("gpt-image-1"),
        luna,
        option("gpt-5-mini", "Off", false),
        option("internal-text", "Custom"),
      );
      const { workspace: first, workspaceChoices: items } = await list();
      assert.deepEqual(first, items[0]);
      assert.deepEqual(
        items.map(({ name, costNotice }) => [name, costNotice]),
        [
          [luna.alias, undefined],
          [sol.alias, "premium"],
          ["Custom", "unpriced"],
        ],
      );
      assert.equal(new Set(items.map((item) => item.selectionKey)).size, 3);
      assert.doesNotMatch(
        JSON.stringify(items),
        /fixture-only|gpt-6|openai|modelId|aiModelId|internal-text/,
      );
      const before = calls.length;
      const selected = {
        ...workspace,
        selectionKey: items[1].selectionKey,
        allowPrivate: true,
      };
      const stopped = receipt(null, true);
      assert.equal((await create(stopped)).status, "selecting");
      await assert.rejects(create({ ...stopped, model: selected }), confirm);
      await assert.rejects(
        create({
          ...stopped,
          model: {
            scope: "workspace",
            selectionKey: selected.selectionKey,
            confirmedCost: true,
          },
        }),
        confirm,
      );
      assert.equal((await binding(stopped.rootId)).modelId, null);
      const explicit = {
        ...stopped,
        model: { ...selected, confirmedCost: true },
      };
      assert.equal((await create(explicit)).status, "receiving");
      assert.equal((await create(stopped)).status, "receiving");
      assert.equal((await binding(stopped.rootId)).modelId, sol.modelId);
      await create(explicit);
      assert.equal(calls.length, before);
      await send(explicit.rootId);
      assert.equal(calls.length, before + 1);
      assert.equal(calls.at(-1), sol.modelId);
      await assert.rejects(
        create({
          ...explicit,
          model: { ...selected, selectionKey: first.selectionKey },
        }),
        unavailable,
      );
      const custom = { ...workspace, selectionKey: items[2].selectionKey };
      await assert.rejects(create(receipt(custom)), confirm);
      const chosen = receipt({ ...custom, confirmedCost: true });
      await create(chosen);
      await send(chosen.rootId);
      assert.equal(calls.at(-1), "internal-text");
      assert.equal((await binding(chosen.rootId)).modelId, "internal-text");
    },
  );

  await t.test(
    "versioned model families are exact and compatible prices remain unknown",
    async () => {
      for (const [provider, expensive, economical] of [
        ["openai", "gpt-6-sol", "gpt-6-luna"],
        ["openai", "gpt-5.6-sol", "gpt-5.6-luna"],
        ["openai", "gpt-6.2-sol", "gpt-6.1-luna"],
        ["openai", "gpt-6.3-astra", "gpt-6-luna-2026-12-01"],
        ["anthropic", opus.modelId, haiku.modelId],
        ["anthropic", "claude-opus-4-5", "claude-haiku-4-5-20251001"],
      ]) {
        await set({
          provider,
          secret: credential(provider === "openai" ? api : anthropic),
        });
        await configure(option(expensive), option(economical, "Fast", false));
        assert.equal((await selected()).costNotice, "premium", expensive);
        await configure(option(expensive), option(economical, "Fast"));
        const shown = await selected();
        assert.equal(shown.name, "Fast", economical);
        assert.equal(shown.costNotice, undefined);
      }
      await configure(opus, haiku);
      const fast = receipt(await choice());
      await create(fast);
      await send(fast.rootId);
      assert.equal(calls.at(-1), haiku.modelId);
      const count = calls.length;
      for (const [provider, base, id] of [
        ["openai", api, "custom-gpt-6-luna"],
        ["openai", api, "gpt-6-luna-pro"],
        ["openai", api, "gpt-7-luna"],
        ["openai", api, haiku.modelId],
        ["openai", "https://proxy.example.test/v1", luna.modelId],
        ["compatible", api, luna.modelId],
        ["compatible", anthropic, opus.modelId],
        ["anthropic", anthropic, "unknown-haiku-5-5"],
      ]) {
        await set({ provider, secret: credential(base) });
        await configure(option(id, "Cheap"));
        const shown = await selected();
        assert.equal(shown.costNotice, "unpriced", id);
        const unpriced = receipt(await choice());
        await assert.rejects(create(unpriced), confirm);
        assert.equal(await binding(unpriced.rootId), undefined);
        await create({
          ...unpriced,
          model: { ...unpriced.model, confirmedCost: true },
        });
      }
      assert.equal(calls.length, count);
    },
  );

  await t.test(
    "cost and private permission are independent and bound to one receipt",
    async () => {
      await set({ provider: "openai", secret: credential(api) });
      await configure(sol, { ...luna, enabled: false });
      const model = await choice();
      const before = calls.length;
      await assert.rejects(create(receipt(model)), confirm);
      await assert.rejects(
        create(receipt({ ...model, allowPrivate: true }, true)),
        confirm,
      );
      await assert.rejects(
        create(receipt({ ...model, confirmedCost: true }, true)),
        confirm,
      );
      await assert.rejects(
        create(receipt({ ...model, confirmedCost: false })),
        invalid,
      );
      await assert.rejects(
        create(receipt({ ...workspace, confirmedCost: true })),
        unavailable,
      );
      const paid = { ...model, confirmedCost: true, allowPrivate: true };
      const input = receipt(paid, true);
      assert.deepEqual(recordingModel(paid, false), {
        ...model,
        confirmedCost: true,
      });
      assert.deepEqual(recordingModel(paid, true), paid);
      await create(input);
      await create(input);
      const saved = await binding(input.rootId);
      assert.equal(saved.confirmedCost, true);
      assert.equal(saved.allowPrivate, true);
      assert.equal(saved.selectionKey, model.selectionKey);
      await assert.rejects(
        create({ ...input, model: { ...paid, selectionKey: "wrong" } }),
        unavailable,
      );
      await assert.rejects(
        create({ ...input, model: { ...model, allowPrivate: true } }),
        unavailable,
      );
      await assert.rejects(create(receipt(model)), confirm);
      assert.equal(calls.length, before);
      await send(input.rootId);
      assert.equal(calls.at(-1), sol.modelId);
      await set({ secret: credential(api, "replacement") });
      assert.notEqual((await selected()).selectionKey, model.selectionKey);
      await assert.rejects(create(receipt(paid, true)), unavailable);
      await assert.rejects(send(input.rootId), unavailable);
      await set({ secret: credential(api) });
      assert.equal((await selected()).selectionKey, model.selectionKey);
      await send(input.rootId);
      assert.equal(calls.length, before + 1);
    },
  );

  await t.test(
    "a callable fallback chooses within its own registration and never redirects a receipt",
    async () => {
      const before = calls.length;
      await db.insert(models).values({
        ...row(fallback, opus),
        provider: "anthropic",
        secret: credential(anthropic),
        choices: [opus, haiku],
      });
      await owner.run("aiModel.setWorkspaceFallbackOrder", {
        order: [{ aiModelId: fallback, modelId: opus.modelId }],
      });
      await configure(sol);
      const original = await selected();
      assert.equal(original.name, sol.alias);
      assert.equal(original.hasFallback, true);
      assert.equal(original.costNotice, "premium");
      assert.deepEqual((await list()).workspaceChoices, [original]);
      const initial = receipt({
        ...workspace,
        selectionKey: original.selectionKey,
        confirmedCost: true,
      });
      await create(initial);
      await set({ attentionReason: "unreachable" });
      const alternate = await selected();
      assert.equal(alternate.name, haiku.alias);
      assert.equal(alternate.hasFallback, undefined);
      assert.deepEqual(
        (await list()).workspaceChoices.map((item) => item.name),
        [haiku.alias, opus.alias],
      );
      await assert.rejects(create(receipt(initial.model)), unavailable);
      await assert.rejects(create(initial), unavailable);
      await assert.rejects(send(initial.rootId), changed);
      const input = receipt(await choice());
      await create(input);
      const saved = await binding(input.rootId);
      assert.equal(saved.aiModelId, fallback);
      assert.equal(saved.modelId, haiku.modelId);
      await set({ attentionReason: null });
      await assert.rejects(create(input), unavailable);
      await assert.rejects(send(input.rootId), changed);
      await set({ attentionReason: "unreachable" });
      await set({ scope: "personal" }, fallback);
      await assert.rejects(send(input.rootId), unavailable);
      assert.equal(await selected(), undefined);
      await set({ scope: "workspace" }, fallback);
      await set({ attentionReason: null });
      await owner.run("aiModel.setWorkspaceFallbackOrder", { order: [] });
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "method mismatches are unavailable and local and subscription choices require their own key",
    async () => {
      const before = calls.length;
      await configure(sol);
      await set({ provider: "openai", method: "local_llm" });
      assert.equal(await selected(), undefined);
      await assert.rejects(create(receipt(workspace)), unavailable);
      await set({ provider: "anthropic" });
      assert.equal(await selected(), undefined);
      await set({ provider: "compatible" });
      assert.equal((await selected()).costNotice, "unpriced");
      await set({
        provider: "lmstudio",
        secret: credential("http://localhost:1234/v1", ""),
      });
      assert.equal((await selected()).costNotice, "premium");
      await configure(opus);
      assert.equal((await selected()).costNotice, "premium");
      await configure(luna);
      assert.equal((await selected()).costNotice, undefined);
      await set({
        provider: "ollama",
        method: "local_llm",
        secret: credential("http://localhost:11434/v1", ""),
      });
      assert.equal((await selected()).costNotice, undefined);
      const local = receipt({ ...(await choice()), allowPrivate: true }, true);
      assert.ok(local.model.selectionKey);
      await assert.rejects(create(receipt(workspace)), confirm);
      await create(local);
      await create(local);
      const queued = receipt(local.model, true);
      await configure(sol);
      await assert.rejects(create(queued), unavailable);
      await assert.rejects(send(local.rootId), unavailable);
      await set({
        provider: "chatgpt",
        method: "subscription",
        serverCodex: true,
        subscriptionBound: true,
      });
      assert.equal((await selected()).costNotice, "premium");
      await assert.rejects(create(receipt(await choice())), confirm);
      const paid = receipt({ ...(await choice()), confirmedCost: true });
      await create(paid);
      assert.equal((await binding(paid.rootId)).confirmedCost, true);
      await configure(sol, luna);
      assert.equal((await selected()).name, luna.alias);
      assert.equal((await selected()).costNotice, undefined);
      const subscribed = receipt(await choice());
      assert.ok(subscribed.model.selectionKey);
      await assert.rejects(create(receipt(workspace)), confirm);
      await create(subscribed);
      await set({
        provider: "openai",
        method: "api_key",
        serverCodex: false,
        subscriptionBound: false,
        secret: credential(api),
      });
      await assert.rejects(create(receipt(workspace)), confirm);
      for (const input of [local, subscribed]) {
        await assert.rejects(create(input), unavailable);
        await assert.rejects(send(input.rootId), unavailable);
      }
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "personal picks stay on the recorder's connection and require current ownership",
    async () => {
      const before = calls.length;
      const mine = {
        scope: "personal",
        aiModelId: personal,
        modelId: sol.modelId,
      };
      await db.insert(models).values({
        ...row(personal, sol),
        scope: "personal",
        creatorId: member.memberId,
        secret: "",
        choices: [
          sol,
          option("whisper-1"),
          luna,
          option("gpt-6-luna-plus", "Other"),
          option("gpt-5-mini", "Off", false),
        ],
      });
      const options = (await list()).personal;
      assert.deepEqual(
        options.map((item) => [item.modelId, item.costNotice]),
        [
          [luna.modelId, undefined],
          [sol.modelId, "premium"],
          ["gpt-6-luna-plus", "unpriced"],
        ],
      );
      assert.ok(options.every((item) => !("selectionKey" in item)));
      assert.deepEqual(
        (
          await owner.run("transcription.models", {
            ...channel,
            memberId: owner.memberId,
          })
        ).personal,
        [],
      );
      await assert.rejects(
        owner.run("transcription.create", {
          ...receipt({ ...mine, confirmedCost: true }),
          memberId: owner.memberId,
        }),
        unavailable,
      );
      await assert.rejects(
        create(receipt({ ...mine, selectionKey: "wrong" })),
        invalid,
      );
      await assert.rejects(
        create(receipt({ ...mine, allowPrivate: true })),
        invalid,
      );
      await assert.rejects(
        create(receipt({ ...mine, modelId: "whisper-1" })),
        unavailable,
      );
      await assert.rejects(
        create(receipt({ ...mine, modelId: "gpt-5-mini" })),
        unavailable,
      );
      await assert.rejects(create(receipt(mine, true)), confirm);
      await assert.rejects(
        create(receipt({ ...mine, modelId: "gpt-6-luna-plus" })),
        confirm,
      );
      const stopped = receipt(null, true);
      assert.equal((await create(stopped)).status, "selecting");
      await assert.rejects(create({ ...stopped, model: mine }), confirm);
      const input = { ...stopped, model: { ...mine, confirmedCost: true } };
      await create(input);
      const post = await binding(input.rootId);
      assert.equal(post.modelId, sol.modelId);
      assert.equal(post.allowPrivate, false);
      assert.equal(post.confirmedCost, true);
      const grant = {
        ...who,
        rootId: input.rootId,
        modelId: sol.modelId,
        aiModelId: personal,
        callId: randomUUID(),
      };
      await assert.rejects(send(input.rootId), forbidden);
      await assert.rejects(
        run("transcription.personal", { ...grant, modelId: luna.modelId }),
        forbidden,
      );
      await set({ provider: "compatible" }, personal);
      await assert.rejects(run("transcription.personal", grant), unavailable);
      await set({ provider: "openai", creatorId: owner.memberId }, personal);
      await assert.rejects(run("transcription.personal", grant), unavailable);
      await set({ creatorId: member.memberId }, personal);
      assert.deepEqual(await run("transcription.personal", grant), {
        allowed: true,
      });
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "one capped personal grant survives a race and interruption releases the reservation",
    async () => {
      const id = randomUUID();
      await db.insert(models).values({
        ...row(id, luna),
        scope: "personal",
        creatorId: member.memberId,
        secret: "",
        monthlyLimit: 10,
      });
      const pick = { scope: "personal", aiModelId: id, modelId: luna.modelId };
      async function request() {
        const input = receipt(pick);
        await create(input);
        return {
          ...who,
          aiModelId: id,
          modelId: luna.modelId,
          callId: randomUUID(),
          rootId: input.rootId,
        };
      }
      const first = await request(),
        second = await request();
      const start = (input) => run("transcription.personal", input);
      const settle = (input) =>
        run("transcription.personalUsage", {
          ...input,
          inputTokens: 8,
          outputTokens: 2,
        });
      const jobs = [first, second];
      const responses = await Promise.allSettled(jobs.map(start));
      assert.equal(
        responses.filter((item) => item.status === "fulfilled").length,
        1,
      );
      const admitted = responses.findIndex(
        (item) => item.status === "fulfilled",
      );
      const held = jobs[admitted],
        waiting = jobs[1 - admitted];
      assert.equal(responses[1 - admitted].reason.code, "model_quota_pending");
      assert.equal((await binding(waiting.rootId)).personalPending, null);
      await assert.rejects(start(waiting), { code: "model_quota_pending" });
      await db
        .update(transcriptPosts)
        .set({ progressAt: sql`now() - interval '6 minutes'` })
        .where(eq(transcriptPosts.rootId, held.rootId));
      await interruptMissingDevices(db);
      assert.equal((await binding(held.rootId)).personalPending, null);
      await start(waiting);
      await assert.rejects(settle(held), { code: "conflict" });
      await settle(waiting);
      await settle(waiting);
      await run("transcription.retry", { rootId: held.rootId });
      await assert.rejects(start({ ...held, callId: randomUUID() }), {
        code: "model_limit_reached",
      });
      assert.equal(
        (await db.select().from(modelUsage).where(eq(modelUsage.aiModelId, id)))
          .length,
        1,
      );
    },
  );

  await t.test(
    "only a verified loopback text route is exempt on a local provider",
    async (t) => {
      t.after(() =>
        set({
          provider: "openai",
          method: "api_key",
          secret: credential(api),
        }),
      );
      await set({ provider: "ollama", method: "local_llm" });
      await configure(sol, opus, luna, option("local-text", "Device"));
      for (const host of ["localhost", "[::1]", "127.0.0.1"]) {
        await set({ secret: credential(`http://${host}:11434/v1`, "") });
        const { workspaceChoices } = await list();
        assert.deepEqual(
          workspaceChoices.map(({ name, costNotice }) => [name, costNotice]),
          [
            [luna.alias, undefined],
            ["Device", undefined],
            [sol.alias, "premium"],
            [opus.alias, "premium"],
          ],
        );
      }
      const before = calls.length;
      const local = receipt(await choice());
      await create(local);
      for (const [url, apiKey] of [
        ["https://inference.example.test/v1", ""],
        ["http://localhost.example.test/v1", ""],
        ["http://127.0.0.1.example.test/v1", ""],
        ["http://127.0.0.1:11434/gateway/v1", ""],
        ["http://127.0.0.1:11434/v1", "synthetic-token"],
      ]) {
        await set({ secret: credential(url, apiKey) });
        const { workspaceChoices } = await list();
        const remote = workspaceChoices.find(
          (item) => item.name === luna.alias,
        );
        assert.equal(remote.costNotice, "unpriced", url);
        assert.notEqual(remote.selectionKey, local.model.selectionKey);
        await assert.rejects(create(receipt(local.model)), unavailable);
        await assert.rejects(
          create(receipt({ ...workspace, selectionKey: remote.selectionKey })),
          confirm,
        );
        await assert.rejects(send(local.rootId), confirm);
      }
      assert.equal(calls.length, before);
    },
  );

  await t.test(
    "direct personal APIs keep the economical choice without extra consent",
    async () => {
      for (const [provider, item] of [
        ["openai", luna],
        ["anthropic", haiku],
      ]) {
        const { id: aiModelId } = await run("aiModel.create", {
          scope: "personal",
          method: "api_key",
          provider,
          models: [option(item.modelId, `${provider} direct`)],
        });
        const choice = (await list()).personal.find(
          (entry) => entry.aiModelId === aiModelId,
        );
        assert.equal(choice.costNotice, undefined);
        const stop = receipt(null, true);
        await create(stop);
        await create({
          ...stop,
          model: { scope: "personal", aiModelId, modelId: item.modelId },
        });
        assert.equal((await binding(stop.rootId)).confirmedCost, false);
      }
    },
  );

  for (const provider of ["ollama", "lmstudio"]) {
    await t.test(
      `${provider} cannot exempt a hosted workspace route`,
      async (t) => {
        const key = "synthetic-test-only";
        const requests = [];
        const items = [sol, opus, luna].map(({ modelId }, i) =>
          option(modelId, `${provider} text ${i}`),
        );
        t.mock.method(globalThis, "fetch", async (url, init) => {
          requests.push(url);
          assert.equal(init.headers.authorization, `Bearer ${key}`);
          if (url === `${api}/models`)
            return Response.json({
              data: items.map(({ modelId: id }) => ({ id })),
            });
          assert.equal(url, `${api}/chat/completions`);
          assert.equal(JSON.parse(init.body).model, sol.modelId);
          return Response.json({
            choices: [{ message: { content: answer }, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 5 },
          });
        });
        const row = await owner.run("aiModel.create", {
          scope: "workspace",
          provider,
          method: "local_llm",
          models: items,
          baseUrl: api,
          apiKey: key,
        });
        const choose = (aiModelId) =>
          owner.run("aiModel.setWorkspaceDefault", {
            aiModelId,
            modelId: sol.modelId,
          });
        await choose(row.id);
        t.after(() => choose(primary));
        const stop = receipt(null, true);
        assert.equal((await create(stop)).status, "selecting");
        const { workspaceChoices: choices } = await list();
        assert.deepEqual(
          choices.map((item) => item.costNotice),
          ["premium", "premium", "unpriced"],
        );
        assert.doesNotMatch(
          JSON.stringify(choices),
          /synthetic|api\.openai|gpt-6|claude-opus/,
        );
        for (const { selectionKey } of choices)
          await assert.rejects(
            create({
              ...stop,
              model: { ...workspace, selectionKey, allowPrivate: true },
            }),
            confirm,
          );
        assert.equal((await binding(stop.rootId)).status, "selecting");
        await assert.rejects(send(stop.rootId), { code: "conflict" });
        assert.deepEqual(requests, [`${api}/models`]);
        const model = {
          ...workspace,
          selectionKey: choices[0].selectionKey,
          allowPrivate: true,
          confirmedCost: true,
        };
        assert.equal((await create({ ...stop, model })).status, "receiving");
        await send(stop.rootId);
        await legacy(stop.rootId);
        await assert.rejects(send(stop.rootId), confirm);
        assert.deepEqual(requests, [
          `${api}/models`,
          `${api}/chat/completions`,
        ]);
      },
    );

    await t.test(
      `personal ${provider} needs consent without revealing its endpoint`,
      async () => {
        const items = [sol, opus, luna, option("device-text")].map(
          ({ modelId }, i) => option(modelId, `${provider} personal ${i}`),
        );
        const { id: aiModelId } = await run("aiModel.create", {
          scope: "personal",
          provider,
          method: "local_llm",
          models: items,
        });
        const entries = (await list()).personal.filter(
          (item) => item.aiModelId === aiModelId,
        );
        assert.deepEqual(
          entries,
          items.map(({ modelId, alias }, i) => ({
            aiModelId,
            modelId,
            name: alias,
            costNotice: i < 2 ? "premium" : "unpriced",
          })),
        );
        for (const { modelId } of entries) {
          const stop = receipt(null, true);
          await create(stop);
          const model = { scope: "personal", aiModelId, modelId };
          const grant = {
            ...who,
            rootId: stop.rootId,
            aiModelId,
            modelId,
            callId: randomUUID(),
          };
          await assert.rejects(create({ ...stop, model }), confirm);
          await assert.rejects(run("transcription.personal", grant), {
            code: "conflict",
          });
          assert.equal((await binding(stop.rootId)).status, "selecting");
          const accepted = {
            ...stop,
            model: { ...model, confirmedCost: true },
          };
          await create(accepted);
          await legacy(stop.rootId);
          await assert.rejects(run("transcription.personal", grant), confirm);
          await create(accepted);
          assert.deepEqual(await run("transcription.personal", grant), {
            allowed: true,
          });
          await run("transcription.personalUsage", {
            ...grant,
            inputTokens: 5,
            outputTokens: 2,
          });
        }
      },
    );
  }

  await t.test(
    "an old queued workspace job cannot acquire an API route before its first post",
    async () => {
      await configure(luna);
      const input = receipt(workspace);
      await assert.rejects(create(input), confirm);
      assert.equal(await binding(input.rootId), undefined);
      const fresh = { ...input, model: await choice() };
      await create(fresh);
      assert.equal((await binding(input.rootId)).confirmedCost, false);
      await legacy(input.rootId);
      await create(input);
      await set({ provider: "compatible" });
      const count = calls.length;
      await assert.rejects(send(input.rootId), confirm);
      assert.equal(calls.length, count);
      await set({ provider: "openai" });
      await send(input.rootId);
      assert.equal(calls.at(-1), luna.modelId);
    },
  );

  await t.test(
    "legacy receipts can resume only their pinned model and ready posts need no model",
    async () => {
      const before = calls.length;
      await configure(sol);
      const paid = receipt({ ...(await choice()), confirmedCost: true });
      await create(paid);
      await legacy(paid.rootId);
      await assert.rejects(send(paid.rootId), confirm);
      await assert.rejects(create({ ...paid, model: workspace }), confirm);
      await configure(luna, sol);
      await assert.rejects(
        create({ ...paid, model: await choice() }),
        unavailable,
      );
      assert.equal(calls.length, before);
      await configure(sol);
      await create(paid);
      await send(paid.rootId);
      assert.equal(calls.length, before + 1);
      await run("transcription.complete", {
        ...who,
        rootId: paid.rootId,
        result,
      });
      await legacy(paid.rootId);
      await set({ scope: "personal" });
      const historical = await create({ ...paid, model: workspace });
      assert.equal(historical.status, "ready");
      const reader = await account("member");
      await assert.rejects(
        reader.run("transcription.models", {
          ...channel,
          memberId: reader.memberId,
        }),
        forbidden,
      );
      for (const caller of [member, owner, reader]) {
        const detail = await caller.run("thread.get", {
          threadId: paid.rootId,
        });
        assert.equal(detail.thread.transcription.status, "ready");
        assert.doesNotMatch(
          JSON.stringify(detail),
          /selectionKey|confirmedCost|gpt-6|fixture-only/,
        );
      }
      assert.equal(calls.length, before + 1);
    },
  );
});
