import type {
  AddModelValues,
  ModelAccount,
  ModelChoice,
} from "./add-model-form";

export const workspaceChatGPTValues: AddModelValues = {
  method: "subscription",
  provider: "chatgpt",
  apiKey: "",
  baseUrl: "",
  workspace: true,
};

export const openAIKeyValues: AddModelValues = {
  method: "api_key",
  provider: "openai",
  apiKey: "sk-proj-4f9a2c71b0e8",
  baseUrl: "",
  workspace: true,
};

export const ollamaValues: AddModelValues = {
  method: "local_llm",
  provider: "ollama",
  apiKey: "",
  baseUrl: "http://192.168.0.17:11434/v1",
  workspace: true,
};

export const chatGPTAccount: ModelAccount = {
  email: "jinsu@example.com",
  plan: "ChatGPT Pro",
};

export const deviceCode = {
  url: "https://auth.openai.com/codex/device",
  code: "K7QF-9WXM",
};

export const openAIModels: ModelChoice[] = [
  {
    modelId: "gpt-5.5",
    displayName: "GPT-5.5",
    alias: "GPT-5.5",
    selected: true,
  },
  {
    modelId: "gpt-5.5-mini",
    displayName: "GPT-5.5 mini",
    alias: "Fast",
    selected: true,
  },
  {
    modelId: "gpt-5.3-codex",
    displayName: "GPT-5.3 Codex",
    alias: "GPT-5.3 Codex",
    selected: false,
  },
  {
    modelId: "gpt-5.3-codex-spark",
    displayName: "GPT-5.3 Codex Spark",
    alias: "GPT-5.3 Codex Spark",
    selected: false,
  },
];

export const ollamaModels: ModelChoice[] = [
  {
    modelId: "qwen3:32b",
    displayName: "qwen3:32b",
    alias: "Qwen 3",
    selected: true,
  },
  {
    modelId: "llama3.3:70b",
    displayName: "llama3.3:70b",
    alias: "llama3.3:70b",
    selected: false,
  },
];
