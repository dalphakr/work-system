import { z } from "zod";
import { defineCommand } from "./command.ts";

export const setWebhookSecret = defineCommand({
  name: "projects.github.setWebhookSecret",
  description:
    "Set or rotate the installed GitHub App's webhook signing secret",
  input: z.object({
    secret: z
      .string()
      .min(1)
      .max(64 * 1024),
  }),
  output: z.object({ configured: z.literal(true) }),
});

export const disableWebhook = defineCommand({
  name: "projects.github.disableWebhook",
  description: "Disable webhook reception for the installed GitHub App",
  input: z.object({}),
  output: z.object({ configured: z.literal(false) }),
});
