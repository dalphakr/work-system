import type { RunLogItem, runRequest } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import { CommandError } from "../../registry.ts";

export const invalid = (message: string) =>
  new CommandError("invalid_input", message);
const protectedFields =
  /^(?:accesstoken|refreshtoken|idtoken|authorization|cookie|setcookie|apikey|clientsecret|password|encryptedcontent|rawresponse|rawreasoning|_meta|signature|privatekey)$/i;
function checkFields(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if ("type" in value && value.type === "reasoning" && "content" in value)
    throw invalid("Only the public reasoning summary may be synchronized.");
  if (
    "isSecret" in value &&
    value.isSecret === true &&
    ["answer", "answers", "value", "default", "defaultValue"].some(
      (key) => key in value,
    )
  )
    throw invalid("A secret question may contain only its public prompt.");
  for (const [key, v] of Object.entries(value)) {
    if (key === "_meta")
      throw invalid("Private tool metadata cannot be synchronized.");
    if (protectedFields.test(key.replace(/[_-]/g, "")) && v !== null)
      throw invalid(
        "Credentials and private harness content cannot be synchronized.",
      );
    checkFields(v);
  }
}
export function sensitive(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([k, v]) =>
      (k === "isSecret" && v === true) ||
      (k === "format" && v === "password") ||
      sensitive(v),
  );
}
export function redactAccountLimits(entry: RunLogItem): RunLogItem {
  if (entry.kind !== "unknown" || entry.method !== "account/rateLimits/updated")
    return entry;
  const { truncation, ...envelope } = entry;
  return { ...envelope, detail: {} };
}
const legacySearch = z.object({
  item: z.object({ type: z.literal("webSearch"), id: z.string() }),
});

// An older device version may already have synchronized the start of this native item.
export function continuesLegacySearch(prior: RunLogItem, next: RunLogItem) {
  return (
    prior.kind === "unknown" &&
    next.kind === "web_search" &&
    next.revision > prior.revision &&
    prior.method === "item/started" &&
    !prior.finishedAt &&
    (next.method === "item/started" || next.method === "item/completed") &&
    next.nativeThreadId === prior.nativeThreadId &&
    next.nativeTurnId === prior.nativeTurnId &&
    next.at === prior.at &&
    prior.itemId !== null &&
    legacySearch.safeParse(prior.detail).data?.item.id === prior.itemId
  );
}

export function storedEntry(entry: RunLogItem): RunLogItem {
  entry = redactAccountLimits(entry);
  if (
    /^(?:rawResponse|codex\/event\/|account\/(?:chatgptAuthTokens|attestation)|attestation\/)/i.test(
      entry.method,
    ) ||
    (entry.method.startsWith("item/reasoning/") &&
      !entry.method.startsWith("item/reasoning/summary"))
  )
    throw invalid("This harness message is device-only.");
  if (entry.kind === "request" && entry.request.kind === "mcp_input") {
    const params = record.safeParse(entry.request.params).data ?? {};
    const { requestedSchema, ...publicParams } = params;
    if (publicParams.mode === "url" && typeof publicParams.url === "string") {
      let target: URL;
      try {
        target = new URL(publicParams.url);
      } catch {
        throw invalid("Invalid elicitation URL.");
      }
      if (!["http:", "https:"].includes(target.protocol))
        throw invalid("Invalid elicitation URL.");
      // Only the originating device opens the native authentication URL.
      entry = {
        ...entry,
        request: {
          ...entry.request,
          params: {
            ...(entry.request.params && typeof entry.request.params === "object"
              ? entry.request.params
              : {}),
            url: target.origin,
          },
        },
      };
    }
    checkFields({
      ...entry,
      request: { ...entry.request, params: publicParams },
    });
    const schema = record.safeParse(requestedSchema).data;
    if (schema) {
      const { properties, ...rest } = schema;
      checkFields(rest);
      for (const [name, field] of Object.entries(
        record.safeParse(properties).data ?? {},
      )) {
        const spec = record.safeParse(field).data;
        if (
          spec &&
          (sensitive(spec) || protectedFields.test(name)) &&
          ["default", "examples", "const", "enum", "value"].some(
            (key) => key in spec,
          )
        )
          throw invalid("Secret fields must omit stored values.");
        checkFields(field);
      }
    }
  } else checkFields(entry);
  if (entry.kind === "request") {
    if (
      entry.request.params &&
      typeof entry.request.params === "object" &&
      ("answers" in entry.request.params || "response" in entry.request.params)
    )
      throw invalid("Answers belong in the response receipt.");
    if (
      new Set(entry.request.choices.map((c) => c.id)).size !==
      entry.request.choices.length
    )
      throw invalid("Request choices must have distinct IDs.");
    if (entry.request.secret || sensitive(entry.request.params))
      return { ...entry, request: { ...entry.request, secret: true } };
  }
  return entry;
}
export function checkAnswer(value: unknown) {
  checkFields(value);
}

// Only disclosed fields of a mixed form may enter the shared response history.
const record = z.record(z.string(), z.unknown());
export function checkPublicAnswer(
  request: z.output<typeof runRequest>,
  answer: unknown,
) {
  checkFields(answer);
  if (!request.secret && request.kind !== "mcp_input") return;
  const params = record.safeParse(request.params).data;
  const value = record.safeParse(answer).data;
  if (
    params &&
    value &&
    request.kind === "question" &&
    Array.isArray(params.questions)
  ) {
    const allowed = new Set(
      params.questions.flatMap((q) => {
        const item = record.safeParse(q).data;
        return item && typeof item.id === "string" && item.isSecret !== true
          ? [item.id]
          : [];
      }),
    );
    const answers = record.safeParse(value.answers).data;
    if (
      params.questions.some((q) => sensitive(q)) &&
      answers &&
      Object.keys(value).length === 1 &&
      Object.keys(answers).every((k) => allowed.has(k))
    )
      return;
  }
  if (params && value && request.kind === "mcp_input") {
    const schema = record.safeParse(params.requestedSchema).data;
    const properties = record.safeParse(schema?.properties).data;
    if (
      properties &&
      (!request.secret || sensitive(properties)) &&
      Object.keys(value).every(
        (k) =>
          Object.hasOwn(properties, k) &&
          !protectedFields.test(k) &&
          !sensitive(properties[k]),
      )
    )
      return;
  }
  throw invalid("Send only public form answers or a receipt.");
}

export function containedGrant(requested: unknown, granted: unknown): boolean {
  if (granted === false || granted === null || granted === requested)
    return true;
  if (Array.isArray(granted))
    return (
      Array.isArray(requested) &&
      granted.every((value) =>
        requested.some((candidate) => containedGrant(candidate, value)),
      )
    );
  if (
    !granted ||
    typeof granted !== "object" ||
    !requested ||
    typeof requested !== "object"
  )
    return false;
  const fields = record.safeParse(requested).data;
  return (
    !!fields &&
    Object.entries(granted).every(
      ([key, value]) =>
        Object.hasOwn(fields, key) && containedGrant(fields[key], value),
    )
  );
}
