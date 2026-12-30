import { z } from "zod";
import { defineCommand } from "./command.ts";

const clock = z.string().regex(/^([01]\d|2[0-3]):(00|30)$/);

export const pushPreferences = z
  .strictObject({
    previews: z.boolean(),
    sound: z.boolean(),
    pauseUntil: z.int().min(0).max(8_640_000_000_000_000),
    quietHours: z.boolean(),
    quietStart: clock,
    quietEnd: clock,
    timeZone: z.string().min(1).max(128),
  })
  .refine(
    (p) => !p.quietHours || p.quietStart !== p.quietEnd,
    "Choose different start and end times.",
  );

const destination = z.strictObject({
  platform: z.enum(["iphone", "ipad", "android"]),
  environment: z.enum(["sandbox", "production"]),
});
const recipient = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.string().min(1).max(256),
  // A per-login nonce for correlating an OS tap. It never authorizes a request.
  binding: z.uuidv4(),
});

export const pushCommands = {
  status: defineCommand({
    name: "push.status",
    description:
      "Check whether this server can deliver notifications to this app",
    input: destination,
    output: z.object({
      available: z.boolean(),
      projectNumber: z.string().optional(),
    }),
  }),
  register: defineCommand({
    name: "push.register",
    description:
      "Register or refresh system notifications for this signed-in device",
    input: z.discriminatedUnion("platform", [
      z.strictObject({
        ...recipient.shape,
        platform: z.enum(["iphone", "ipad"]),
        environment: destination.shape.environment,
        token: z.string().regex(/^(?:[0-9a-f]{2}){8,512}$/),
        preferences: pushPreferences,
      }),
      z.strictObject({
        ...recipient.shape,
        platform: z.literal("android"),
        environment: z.literal("production"),
        fid: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
        preferences: pushPreferences,
      }),
    ]),
    output: z.object({ registered: z.literal(true) }),
  }),
  unregister: defineCommand({
    name: "push.unregister",
    description: "Stop system notifications for the current session",
    input: recipient,
    output: z.object({ removed: z.boolean() }),
  }),
};

export type PushPreferences = z.output<typeof pushPreferences>;
export type PushDestination = z.output<typeof destination>;
export type PushRegistration = z.output<typeof pushCommands.register.input>;
