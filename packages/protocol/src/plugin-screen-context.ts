import { z } from "zod";

export const pluginModelContext = z.object({
  content: z
    .array(z.object({ type: z.literal("text"), text: z.string() }))
    .optional(),
  structuredContent: z.record(z.string(), z.json()).optional(),
});
export type PluginModelContext = z.infer<typeof pluginModelContext>;

export const pluginScreenContext = pluginModelContext.extend({
  id: z.string().min(1),
  plugin: z.string().min(1),
  title: z.string().min(1),
  entrypoint: z.enum(["global", "thread", "file"]),
  resource: z.string().min(1),
  file: z.string().min(1).optional(),
});
export const pluginScreenContextsInput = z.array(pluginScreenContext);
export type PluginScreenContext = z.infer<typeof pluginScreenContext>;
