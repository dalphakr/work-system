import { z } from "zod";
import { displayLength } from "./agent-run-projection.ts";
import { defineCommand } from "./command.ts";

const id = z.string().min(1).max(256);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .max(100_000)
  .refine(
    (s) => displayLength(s) <= 4000,
    "Display fields are limited to 4000 characters.",
  );
const session = z.strictObject({
  aiThreadId: id,
  deviceId: digest,
  sessionRef: z.uuid(),
});
const writer = session.extend({ deviceKey: digest });
const requestId = z.union([id, z.int()]);
export const sessionRequestRef = session.extend({ requestId });
const state = z.enum([
  "pending",
  "answered",
  "declined",
  "canceled",
  "expired",
]);
const revision = z.int().min(1).max(2147483647);
const cursor = z.int().nonnegative();
const scalar = z.union([text, z.number(), z.boolean(), z.null()]);
const formField = z.strictObject({
  id,
  label: text.optional(),
  description: text.optional(),
  type: id.optional(),
  required: z.boolean().optional(),
  secret: z.boolean().optional(),
  options: z.array(text).max(128).optional(),
});
const origin = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) && url.origin === value;
    } catch {
      return false;
    }
  }, "Send only the origin of the link.");
const secretField = (field: z.output<typeof formField>) =>
  field.secret ||
  field.type?.toLowerCase() === "password" ||
  /password|passphrase|credential|secret|token|authorization|cookie|signature|attestation|webauthn|^proof$|^_meta$|auth.?code|api.?key|private.?key|verification.?code|one.?time.?code|^otp$/i.test(
    field.id,
  );
export const sessionRequestDisplay = z
  .strictObject({
    serverName: id,
    mode: z.enum([
      "form",
      "openai/form",
      "openaiForm",
      "url",
      "openai/userVerification",
    ]),
    message: text,
    origin: origin.optional(),
    fields: z.array(formField).max(128).optional(),
    answers: z
      .record(id, z.union([scalar, z.array(scalar).max(128)]))
      .optional(),
  })
  .superRefine((value, ctx) => {
    const fields = value.fields ?? [];
    if (
      new Set(fields.map((f) => f.id)).size !== fields.length ||
      fields.some((f) => secretField(f) && f.options?.length)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Use distinct display fields and omit options for secret fields.",
      });
    }
    const form = ["form", "openai/form", "openaiForm"].includes(value.mode);
    if (!form && (fields.length || value.answers !== undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "This verification accepts a receipt only.",
      });
    }
    const publicIds = new Set(
      fields.filter((f) => !secretField(f)).map((f) => f.id),
    );
    if (Object.keys(value.answers ?? {}).some((k) => !publicIds.has(k)))
      ctx.addIssue({
        code: "custom",
        message: "Only declared public answers may be displayed.",
      });
  });
export const sessionRequestChanged = sessionRequestRef.extend({
  revision,
  state,
  cursor,
});
export const sessionRequestItem = sessionRequestChanged.extend({
  deviceName: id,
  display: sessionRequestDisplay,
});
const binding = session.extend({ ended: z.boolean() });
export const sessionRequestCommands = {
  bind: defineCommand({
    name: "aiThread.bindSession",
    description: "Register the originating device of a harness session",
    input: writer.extend({ deviceName: id }),
    output: binding,
  }),
  update: defineCommand({
    name: "aiThread.updateSessionRequest",
    description:
      "Synchronize a display receipt from a registered harness session",
    input: writer
      .extend({
        requestId,
        revision: revision.max(2147483646),
        state,
        display: sessionRequestDisplay,
      })
      .refine(
        (i) => i.state === "answered" || i.display.answers === undefined,
        "Only an answered form contains public answers.",
      ),
    output: sessionRequestChanged,
  }),
  list: defineCommand({
    name: "aiThread.listSessionRequests",
    description: "Read your session request cards changed since a cursor",
    input: z.strictObject({
      aiThreadId: id,
      after: cursor.default(0),
      limit: z.int().min(1).max(100).default(50),
    }),
    output: z.object({
      items: z.array(sessionRequestItem),
      nextCursor: cursor,
      hasMore: z.boolean(),
    }),
  }),
  end: defineCommand({
    name: "aiThread.endSession",
    description: "Close the harness session and expire its open cards",
    input: writer,
    output: binding,
  }),
};

export type SessionRequestItem = z.output<typeof sessionRequestItem>;
export type SessionRequestDisplay = z.output<typeof sessionRequestDisplay>;
