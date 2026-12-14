// Example AI Models for the Models screen stories (vault docs/디자인/예시 데이터.md).
import type { AIModelEntry, AIModelModel } from "./models-screen";
import type { UsageByPurpose, UsageRecord } from "./usage-dialog";

const gptEfforts = ["Low", "Medium", "High", "Extra high"];

const registrantPermissions = {
  canEdit: true,
  canRemove: true,
  canChangeScope: true,
};

const gpt55: AIModelModel = {
  id: "gpt-5.5",
  alias: "GPT-5.5",
  modelId: "gpt-5.5",
  efforts: gptEfforts,
  enabled: true,
};

const gpt54: AIModelModel = {
  id: "gpt-5.4",
  alias: "GPT-5.4",
  modelId: "gpt-5.4",
  efforts: gptEfforts,
  enabled: true,
};

const gpt54Mini: AIModelModel = {
  id: "gpt-5.4-mini",
  alias: "Fast",
  modelId: "gpt-5.4-mini",
  efforts: ["Low", "Medium"],
  enabled: false,
};

export const personalChatGPT: AIModelEntry = {
  id: "personal-chatgpt",
  provider: "ChatGPT",
  method: "subscription",
  account: { email: "jinsu@teamname.com", plan: "ChatGPT Pro" },
  status: { state: "ok" },
  usagePercent: 42,
  models: [gpt55, gpt54, gpt54Mini],
  limits: [
    { label: "5-hour limit", value: "42% used · Resets 3:10 PM" },
    { label: "Weekly limit", value: "18% used · Resets Dec 1" },
  ],
};

export const personalOpenAI: AIModelEntry = {
  id: "personal-openai",
  provider: "OpenAI",
  method: "api_key",
  keyLast4: "4F2a",
  status: { state: "ok" },
  usagePercent: 85,
  models: [gpt55, gpt54],
  limits: [{ label: "This month", value: "1,700,000 of 2,000,000 tokens" }],
};

export const registeredWorkspaceOpenAI: AIModelEntry = {
  ...personalOpenAI,
  id: "workspace-openai",
  addedBy: "Jinsu Choi",
  permissions: registrantPermissions,
};

export const defaultWorkspaceOpenAI: AIModelEntry = {
  ...registeredWorkspaceOpenAI,
  models: [{ ...gpt55, isDefault: true }, gpt54],
};

/** Added on another device, so this device has no key for it. */
export const personalAnthropic: AIModelEntry = {
  id: "personal-anthropic",
  provider: "Anthropic",
  method: "api_key",
  keyLast4: "7Q2c",
  status: { state: "needs_credentials" },
  models: [
    {
      id: "claude-opus-4.5",
      alias: "Claude Opus 4.5",
      modelId: "claude-opus-4-5",
      efforts: ["Low", "Medium", "High"],
      enabled: true,
    },
  ],
  limits: [{ label: "This month", value: "0 tokens · No limit" }],
};

export const workspaceChatGPT: AIModelEntry = {
  id: "workspace-chatgpt",
  provider: "ChatGPT",
  method: "subscription",
  account: { email: "jinsu@teamname.com", plan: "ChatGPT Business" },
  addedBy: "Jinsu Choi",
  permissions: registrantPermissions,
  status: {
    state: "needs_attention",
    reason: "signed_out",
    message: "Signed out of ChatGPT on the server.",
  },
  models: [
    { ...gpt55, isDefault: true },
    { ...gpt54Mini, enabled: true },
  ],
  limits: [{ label: "5-hour limit", value: "Not available" }],
};

export const workspaceOllama: AIModelEntry = {
  id: "workspace-ollama",
  provider: "Ollama",
  method: "local_llm",
  baseUrl: "http://192.168.0.20:11434/v1",
  addedBy: "Anna",
  status: { state: "ok" },
  models: [
    {
      id: "qwen3-coder",
      alias: "Qwen3 Coder",
      modelId: "qwen3-coder:30b",
      efforts: [],
      enabled: true,
    },
  ],
  limits: [{ label: "This month", value: "120,400 tokens · No limit" }],
};

export const workspaceUsage: ReadonlyArray<UsageByPurpose> = [
  { purpose: "issue_title", calls: 14, inputTokens: 21300, outputTokens: 2100 },
  {
    purpose: "pr_description",
    calls: 6,
    inputTokens: 48200,
    outputTokens: 5900,
  },
  {
    purpose: "channel_context",
    calls: 3,
    inputTokens: 96400,
    outputTokens: 7800,
  },
  {
    purpose: "thread_context",
    calls: 9,
    inputTokens: 61000,
    outputTokens: 8100,
  },
];

export const workspaceUsageRecords: ReadonlyArray<UsageRecord> = [
  {
    id: "usage-1",
    time: "Nov 19, 3:42 PM",
    purpose: "issue_title",
    target: "PRA-004",
    member: "Jinsu Choi",
  },
  {
    id: "usage-2",
    time: "Nov 19, 2:10 PM",
    purpose: "pr_description",
    target: "PRA-001",
    member: "Anna",
  },
  {
    id: "usage-3",
    time: "Nov 19, 4:00 AM",
    purpose: "channel_context",
    target: "# 잡담",
  },
  {
    id: "usage-4",
    time: "Nov 18, 6:25 PM",
    purpose: "thread_context",
    target: "# 논의",
    member: "James",
  },
];

export const personalUsageRecords: ReadonlyArray<UsageRecord> = [
  {
    id: "personal-usage-1",
    time: "Nov 19, 3:42 PM",
    purpose: "agent_run",
    modelId: gpt55.modelId,
    target: "PRA-004",
    member: "Jinsu Choi",
  },
  {
    id: "personal-usage-2",
    time: "Nov 19, 2:10 PM",
    purpose: "agent_run",
    modelId: gpt54.modelId,
    member: "Jinsu Choi",
  },
  {
    id: "personal-usage-3",
    time: "Nov 18, 6:25 PM",
    purpose: "agent_run",
    target: "PRA-001",
    member: "Jinsu Choi",
  },
];
