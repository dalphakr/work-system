import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { HostRequestHandler } from "./runtime.ts";

/** Where the form shows: over a view, or in the Agent reply of a call (07 PB-09). */
export type InputTarget = { viewId: string } | { callId: string };
export type InputPlugin = { pluginId: string; displayName: string };
export type InputAction = "accept" | "decline" | "cancel";
type Value = string | number | boolean | string[];
type Entry = InputPlugin & {
  requestId: string;
  memberId: string;
  target: InputTarget;
  call: symbol;
  message: string;
  requestedSchema: Record<string, unknown>;
  expiresAt: string;
  finish: (result: Record<string, unknown>) => void;
};

const elicitation = z.object({
  mode: z.literal("form").optional(),
  message: z.string(),
  requestedSchema: z.record(z.string(), z.unknown()),
});
const property = z.object({
  type: z.string().optional(),
  enum: z.array(z.unknown()).optional(),
  oneOf: z.array(z.object({ const: z.unknown() })).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});
const schema = z.object({
  properties: z.record(z.string(), property).default({}),
  required: z.array(z.string()).default([]),
});
// 10 minutes without an answer returns cancel (07 PB-09, PD-19).
export const inputWaitMs = 600000;

/** Why a value does not fit its field, in the words the Agent's card uses (04 5-8). */
function refusal(value: Value, field: z.output<typeof property>) {
  const choices = field.enum ?? field.oneOf?.map((option) => option.const);
  const allowed = (v: unknown) => !choices || choices.includes(v);
  if (Array.isArray(value))
    return field.type === "array" && value.every(allowed)
      ? undefined
      : "Select available options.";
  if (field.type === "boolean")
    return typeof value === "boolean" ? undefined : "Choose Yes or No.";
  if (field.type === "number" || field.type === "integer") {
    if (typeof value !== "number") return "Enter a valid number.";
    if (field.type === "integer" && !Number.isInteger(value))
      return "Enter a whole number.";
    if (field.minimum !== undefined && value < field.minimum)
      return `Enter ${field.minimum} or more.`;
    if (field.maximum !== undefined && value > field.maximum)
      return `Enter ${field.maximum} or less.`;
    return undefined;
  }
  if (typeof value !== "string") return "Enter text.";
  return allowed(value) ? undefined : "Select an available option.";
}

/**
 * The input plugin tools ask members for while they run, until the member
 * answers, the call ends, or 10 minutes pass (07 PB-09).
 */
export class MemberInputs {
  private readonly pending = new Map<string, Entry>();
  private readonly waitMs: number;
  constructor(waitMs = inputWaitMs) {
    this.waitMs = waitMs;
  }
  /**
   * The request handler of one call. `end` cancels what the call still asks
   * once it is over.
   */
  ask(memberId: string, target: InputTarget, plugin: InputPlugin) {
    const call = Symbol();
    const onRequest: HostRequestHandler = (method, params) => {
      if (method !== "elicitation/create") return undefined;
      const request = elicitation.safeParse(params);
      // A form is all the host shows. Any other request is cancelled.
      if (!request.success) return Promise.resolve({ action: "cancel" });
      return new Promise((resolve) => {
        const requestId = randomUUID();
        const timer = setTimeout(
          () => this.finish(requestId, { action: "cancel" }),
          this.waitMs,
        );
        timer.unref();
        this.pending.set(requestId, {
          ...plugin,
          requestId,
          memberId,
          target,
          call,
          message: request.data.message,
          requestedSchema: request.data.requestedSchema,
          expiresAt: new Date(Date.now() + this.waitMs).toISOString(),
          finish: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
        });
      });
    };
    const end = () => this.cancel((entry) => entry.call === call);
    return { onRequest, end };
  }
  list(memberId: string, target: InputTarget) {
    return [...this.pending.values()]
      .filter(
        (entry) =>
          entry.memberId === memberId &&
          JSON.stringify(entry.target) === JSON.stringify(target),
      )
      .map(
        ({
          requestId,
          pluginId,
          displayName,
          message,
          requestedSchema,
          expiresAt,
        }) => ({
          requestId,
          pluginId,
          displayName,
          message,
          requestedSchema,
          expiresAt,
        }),
      );
  }
  /**
   * Returns "missing" when the request is gone, or the first field whose
   * value does not fit the form and why.
   */
  answer(
    memberId: string,
    requestId: string,
    action: InputAction,
    content: Record<string, Value> = {},
  ) {
    const entry = this.pending.get(requestId);
    if (entry?.memberId !== memberId) return "missing" as const;
    if (action !== "accept") {
      this.finish(requestId, { action });
      return "answered" as const;
    }
    const form = schema.safeParse(entry.requestedSchema);
    const fields = form.success ? form.data : { properties: {}, required: [] };
    const missing = fields.required.find((key) => !Object.hasOwn(content, key));
    if (missing) return { field: missing, message: "This field is required." };
    for (const [key, value] of Object.entries(content)) {
      const field = fields.properties[key];
      const message = field
        ? refusal(value, field)
        : "This field isn't in the form.";
      if (message) return { field: key, message };
    }
    this.finish(requestId, { action, content });
    return "answered" as const;
  }
  /** Cancels the requests of a view or call that went away. */
  cancel(match: (entry: { target: InputTarget; call: symbol }) => boolean) {
    for (const entry of [...this.pending.values()])
      if (match(entry)) this.finish(entry.requestId, { action: "cancel" });
  }
  private finish(requestId: string, result: Record<string, unknown>) {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    entry.finish(result);
  }
}
