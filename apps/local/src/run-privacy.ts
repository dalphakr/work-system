import type { Fields } from "./codex.ts";
import { isSecretKey } from "./secret-names.ts";

// Model internals that are private without being credentials.
const privateContent = /^(?:encryptedcontent|rawresponse|rawreasoning)$/i;
const protectedKey = (key: string) =>
  key === "_meta" ||
  isSecretKey(key) ||
  privateContent.test(key.replace(/[_-]/g, ""));
function clean(value: unknown, schemaProperties = false): unknown {
  if (Array.isArray(value)) return value.map((v) => clean(v));
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const secret =
    ("isSecret" in value && value.isSecret === true) ||
    ("format" in value && value.format === "password");
  return Object.fromEntries(
    entries
      .filter(
        ([k]) =>
          (schemaProperties || !protectedKey(k)) &&
          !(
            secret &&
            [
              "answer",
              "answers",
              "value",
              "default",
              "defaultValue",
              "const",
              "enum",
              "examples",
            ].includes(k)
          ) &&
          !(k === "content" && "type" in value && value.type === "reasoning"),
      )
      .map(([k, v]) => {
        if (schemaProperties && protectedKey(k) && v && typeof v === "object")
          v = Object.fromEntries(
            Object.entries(v).filter(
              ([name]) =>
                !["default", "enum", "examples", "const", "value"].includes(
                  name,
                ),
            ),
          );
        return [k, clean(v, k === "properties")];
      }),
  );
}
export function journalFields(fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([k]) => !protectedKey(k))
      .map(([k, v]) => [k, clean(v)]),
  );
}
export function publicFormAnswer(schema: unknown, value: Fields) {
  if (
    !schema ||
    typeof schema !== "object" ||
    !("properties" in schema) ||
    !schema.properties ||
    typeof schema.properties !== "object"
  )
    return {};
  const properties = Object.entries(schema.properties);
  const privateField = (v: unknown): boolean =>
    !!v &&
    typeof v === "object" &&
    Object.entries(v).some(
      ([k, x]) =>
        (k === "isSecret" && x === true) ||
        (k === "format" && x === "password") ||
        privateField(x),
    );
  return Object.fromEntries(
    properties
      .filter(
        ([k, v]) =>
          !protectedKey(k) && !privateField(v) && Object.hasOwn(value, k),
      )
      .map(([k]) => [k, clean(value[k])]),
  );
}
export function requestJournal(method: string, params: Fields) {
  const out = journalFields(params);
  if (
    method === "mcpServer/elicitation/request" &&
    typeof out.url === "string"
  ) {
    try {
      const u = new URL(out.url);
      out.url = ["https:", "http:"].includes(u.protocol) ? u.origin : "";
    } catch {
      out.url = "";
    }
  }
  // A device verification challenge is single-use proof material.
  if (out.mode === "openai/userVerification") delete out.challenge;
  return out;
}
