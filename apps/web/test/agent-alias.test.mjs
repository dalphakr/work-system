import assert from "node:assert/strict";
import test from "node:test";
import { modelSteps } from "../src/features/conversations/agent-options.ts";
import { agentLookupFailure } from "../src/features/conversations/composer-agent.ts";
import { LocalCommandError } from "../src/features/local/client.ts";
import {
  changeRegistration,
  getAgentComposerOptions,
  linkedModel,
  withModelList,
} from "../src/features/local/composer.ts";
import {
  availablePersonalCatalog,
  modelChoices,
} from "../src/features/local/model-list.ts";

const aiModelId = "33333333-3333-4333-8333-333333333333";
const goneId = "44444444-4444-4444-8444-444444444444";
const fast = {
  aiModelId,
  connectionId: "conn-1",
  harness: "codex",
  model: "gpt-5",
  alias: "GPT-5",
  prefix: "Codex",
  efforts: ["low", "high"],
  defaultEffort: "high",
};
const mini = { ...fast, model: "gpt-5-mini", alias: "GPT-5 mini" };
function subscription(models) {
  return {
    id: aiModelId,
    ownerId: "mem-1",
    provider: "chatgpt",
    method: "subscription",
    scope: "personal",
    models,
    baseUrl: null,
    keyLast4: "",
    monthlyLimit: null,
    defaultModelId: "gpt-5",
    workspaceDefault: false,
    status: "ready",
  };
}
const bothOn = subscription([
  { modelId: "gpt-5", alias: "Fast", enabled: true },
  { modelId: "gpt-5-mini", alias: "Mini", enabled: true },
]);
const fastOff = subscription([
  { modelId: "gpt-5", alias: "Fast", enabled: false },
  { modelId: "gpt-5-mini", alias: "Mini", enabled: true },
]);
const inspection = {
  account: { email: "jinsu@example.com" },
  boundModels: [
    { aiModelId, label: "ChatGPT", modelIds: ["gpt-5", "gpt-5-mini"] },
  ],
  planModeSupported: false,
  connectionId: "conn-1",
  state: "ready",
  path: "/usr/local/bin/codex",
  models: ["gpt-5", "gpt-5-mini", "o4"].map((model) => ({
    model,
    displayName: model.toUpperCase(),
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: [
      { reasoningEffort: "low" },
      { reasoningEffort: "high" },
    ],
  })),
};

test("an Agent takes the alias and on/off from the model list (04 rules 1-6, 12-9)", () => {
  assert.deepEqual(linkedModel([bothOn], fast), { alias: "Fast", off: false });
  assert.deepEqual(linkedModel([fastOff], fast), { alias: "Fast", off: true });
  assert.deepEqual(linkedModel([], fast), { alias: "GPT-5", off: true });
  // Offline the saved alias stays and the Agent can still run (rule 13-5).
  assert.deepEqual(linkedModel(undefined, fast), {
    alias: "GPT-5",
    off: false,
  });
});

const options = (selected, settings) => ({
  agents: [fast, mini].map((a) => ({
    ...a,
    disabled: false,
    planModeSupported: false,
  })),
  settings,
  selected,
});
const choiceOf = (a, effort = "high") => ({
  aiModelId: a.aiModelId,
  connectionId: a.connectionId,
  model: a.model,
  effort,
});

test("the composer turns off an Agent whose model is off and moves to one still on", () => {
  const next = withModelList(options(choiceOf(fast)), [fastOff]);
  assert.deepEqual(
    next.agents.map((a) => [a.alias, a.disabled]),
    [
      ["Fast", true],
      ["Mini", false],
    ],
  );
  assert.deepEqual(next.selected, choiceOf(mini));
});

test("a thread's saved Agent stays selected when its model is off", () => {
  const settings = { revision: 1, effort: "high" };
  const next = withModelList(options(choiceOf(fast), settings), [fastOff]);
  assert.deepEqual(next.selected, choiceOf(fast));
  assert.equal(next.agents[0].disabled, true);
});

test("Add agent leaves out models turned off or no longer linked (rules 1-5, 12-9)", () => {
  const groups = modelChoices("codex", inspection, [], [fastOff]);
  assert.deepEqual(
    groups.map((g) => [g.id, g.choices.map((c) => c.alias)]),
    [
      [aiModelId, ["Mini"]],
      ["account", ["O4"]],
    ],
  );
  // The off model dropped out of the binding: it isn't offered as unlinked.
  const dropped = {
    ...inspection,
    boundModels: [{ aiModelId, modelIds: ["gpt-5-mini"] }],
  };
  assert.deepEqual(
    modelChoices("codex", dropped, [], [fastOff]).flatMap((g) =>
      g.choices.map((c) => c.model.model),
    ),
    ["gpt-5-mini", "o4"],
  );
  // A removed AI Model links nothing, and an empty group isn't drawn.
  const gone = {
    ...inspection,
    boundModels: [{ aiModelId: goneId, modelIds: ["gpt-5"] }],
  };
  assert.deepEqual(
    modelChoices("codex", gone, [], [subscription([])]).map((g) => g.id),
    ["account"],
  );
  // Before the list is read the bindings are kept as they are.
  assert.deepEqual(
    modelChoices("codex", inspection, [], undefined).map(
      (g) => g.choices.length,
    ),
    [2, 1],
  );
});

test("the menu shows an Agent whose model is off as turned off", () => {
  const chosen = [];
  const steps = modelSteps(
    [{ ...fast, disabled: true }, mini],
    choiceOf(mini),
    (c) => chosen.push(c),
  );
  assert.deepEqual(
    steps.model.options.map((o) => [o.label, o.disabled]),
    [
      ["GPT-5", true],
      ["GPT-5 mini", false],
    ],
  );
  steps.model.onValueChange(steps.model.options[0].value);
  assert.deepEqual(chosen, []);
});

function runtime(t, boundModels, options = {}) {
  const saved = ["window", "location", "localStorage"].map((k) =>
    Object.getOwnPropertyDescriptor(globalThis, k),
  );
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
    },
  };
  globalThis.location = new URL("https://workspace.example.test");
  globalThis.localStorage = { getItem: () => null };
  t.after(() => {
    ["window", "location", "localStorage"].forEach((k, i) => {
      if (saved[i]) Object.defineProperty(globalThis, k, saved[i]);
      else delete globalThis[k];
    });
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const name = String(url).split("/api/commands/").at(-1);
    const override = options.respond?.(name, JSON.parse(init.body));
    if (override) return Response.json(override);
    if (name === "local.agent.registrations.get")
      return Response.json(
        options.prefs ?? { agents: [fast, mini], selected: choiceOf(fast) },
      );
    if (name === "local.agent.inspect")
      return Response.json(
        options.inspect?.(JSON.parse(init.body)) ?? {
          ...inspection,
          boundModels,
        },
      );
    return new Response(
      JSON.stringify({ error: { code: "not_found", message: "none" } }),
      {
        status: 404,
        headers: { "content-type": "application/json" },
      },
    );
  });
}
const session = { workspace: { id: "ws-1" }, member: { id: "mem-1" } };

test("an empty registry, a missing harness and a failed read need different remedies", async (t) => {
  const prefs = { agents: [], selected: null };
  let failure;
  runtime(t, [], {
    prefs,
    inspect() {
      if (failure) throw failure;
      return { ...inspection, state: "missing", models: [] };
    },
  });
  const empty = await getAgentComposerOptions(session);
  assert.equal(empty.registrationCount, 0);
  assert.equal(empty.unavailableHarness, undefined);
  prefs.agents.push(fast);
  prefs.selected = choiceOf(fast);
  const missing = await getAgentComposerOptions(session);
  assert.equal(missing.registrationCount, 1);
  assert.equal(missing.unavailableHarness, "Codex");
  assert.equal(missing.selected, null);
  failure = new LocalCommandError("timeout", "The device did not answer.");
  await assert.rejects(getAgentComposerOptions(session), failure);
  const retry = t.mock.fn();
  const timeout = agentLookupFailure(failure, retry);
  assert.equal(timeout.reason, failure.message);
  timeout.onRetry();
  assert.equal(retry.mock.callCount(), 1);
  const refused = agentLookupFailure(
    new LocalCommandError("not_available", "Access denied."),
    retry,
  );
  assert.equal(refused.reason, "Access denied.");
  assert.equal(refused.onRetry, undefined);
});

test("a second harness stays selectable when the saved harness cannot be read", async (t) => {
  const other = {
    ...mini,
    connectionId: "other",
    harness: "claude",
    prefix: "Claude",
  };
  runtime(t, [], {
    prefs: { agents: [fast, other], selected: choiceOf(fast) },
    inspect({ harness }) {
      if (harness === "codex")
        throw new LocalCommandError("timeout", "Offline");
      return { ...inspection, connectionId: other.connectionId };
    },
  });
  const result = await getAgentComposerOptions(session);
  assert.equal(result.unavailableHarness, "Codex");
  assert.equal(result.selected, null);
  assert.deepEqual(
    result.agents.map((a) => a.harness),
    ["claude"],
  );
  const choose = t.mock.fn();
  const picker = modelSteps(result.agents, result.selected, choose);
  picker.model.onValueChange(picker.model.options[0].value);
  assert.equal(choose.mock.calls[0].arguments[0].model, other.model);
});

test("an Agent stays in the composer turned off after its model leaves the binding", async (t) => {
  runtime(t, [{ aiModelId, modelIds: ["gpt-5-mini"] }]);
  const result = await getAgentComposerOptions(session);
  assert.deepEqual(
    result.agents.map((a) => [a.model, a.disabled]),
    [
      ["gpt-5", true],
      ["gpt-5-mini", false],
    ],
  );
});

test("Work System keeps registrations with the same model ID separate by device AI Model", async (t) => {
  const first = {
    ...fast,
    harness: "work-system",
    prefix: "Work System",
    alias: "First",
    model: "provider-model",
    efforts: [],
  };
  const second = { ...first, aiModelId: goneId, alias: "Second" };
  const calls = [];
  runtime(t, [], {
    prefs: {
      agents: [first, second],
      selected: { ...choiceOf(second), effort: "" },
    },
    inspect: (input) => {
      calls.push(input.aiModelId);
      return {
        ...inspection,
        boundModels: [
          { aiModelId: input.aiModelId, modelIds: ["provider-model"] },
        ],
        models: [
          {
            model: "provider-model",
            displayName: "Provider model",
            supportedReasoningEfforts: [],
            defaultReasoningEffort: null,
          },
        ],
      };
    },
  });
  const result = await getAgentComposerOptions(session);
  assert.deepEqual(calls.sort(), [aiModelId, goneId]);
  assert.deepEqual(
    result.agents.map((a) => a.alias),
    ["First", "Second"],
  );
  assert.equal(result.selected.aiModelId, goneId);
  await assert.rejects(
    changeRegistration(
      session,
      "add",
      { ...first, aiModelId: undefined },
      null,
    ),
    /Choose a model registered on this device/,
  );
});

test("Work System binds a discovered ChatGPT subscription model before registering the server alias", async (t) => {
  const calls = [];
  runtime(t, [], {
    respond(name, input) {
      calls.push([name, input]);
      if (name === "aiModel.ensureAgentSubscription") return { model: bothOn };
      if (name === "local.agent.registrations.bindModels") return {};
      if (name === "local.agent.registrations.add")
        return { agents: [input.agent], selected: null };
    },
  });
  const unbound = { ...inspection, boundModels: [] };
  const [group] = modelChoices("work-system", unbound, [], []);
  assert.equal(group.label, "ChatGPT · jinsu@example.com");
  const [model] = group.choices;
  await changeRegistration(
    session,
    "add",
    {
      ...fast,
      aiModelId: undefined,
      harness: "work-system",
      prefix: "Work System",
      model: model.model.model,
      alias: model.alias,
      efforts: [],
    },
    unbound.account.email,
  );
  assert.deepEqual(
    calls.map(([name]) => name),
    [
      "aiModel.ensureAgentSubscription",
      "local.agent.registrations.bindModels",
      "local.agent.registrations.add",
    ],
  );
  assert.equal(calls[0][1].provider, "chatgpt");
  assert.equal(calls[1][1].expectedAccountEmail, unbound.account.email);
  assert.equal(calls[1][1].aiModelId, aiModelId);
  assert.equal(calls[2][1].agent.alias, "Fast");
  assert.equal(calls[2][1].agent.harness, "work-system");
  assert.equal(calls[2][1].agent.model, "gpt-5");
});

test("personal registration needs a usable device inspection and an enabled model still owned by this member", () => {
  const row = { ...bothOn, provider: "compatible", method: "api_key" };
  const current = { ...inspection, state: "ready" };
  const available = (catalogs, rows) =>
    availablePersonalCatalog(catalogs, rows, "mem-1");
  assert.equal(available([current], [row]), current);
  assert.equal(available([], [row]), undefined);
  assert.equal(available([{ ...current, state: "error" }], [row]), undefined);
  assert.equal(available([{ ...current, models: [] }], [row]), undefined);
  assert.equal(available([current], []), undefined);
  assert.equal(available([current], [{ ...row, ownerId: "other" }]), undefined);
  assert.equal(
    available(
      [current],
      [{ ...row, models: row.models.map((m) => ({ ...m, enabled: false })) }],
    ),
    undefined,
  );
  assert.equal(available([current], [bothOn]), undefined);
});
