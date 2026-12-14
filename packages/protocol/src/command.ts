import { z } from "zod";

export const commandErrorDetails = z.object({
  sqlstate: z
    .string()
    .regex(/^[0-9A-Z]{5}$/)
    .optional(),
  statement_index: z.int().positive().optional(),
  line: z.int().positive().optional(),
  position: z.int().positive().optional(),
  byteSize: z.int().nonnegative().optional(),
  // Why a delegated Agent call was refused (04 9-14).
  reason: z.enum(["agent_action_off"]).optional(),
  // The first call of a two-step Agent action: its effect and the token to
  // repeat the call with (04 9-15).
  confirm_token: z.string().optional(),
  effect: z.record(z.string(), z.json()).optional(),
  // The people `channel.addMembers` turned away (01 C-08).
  memberIds: z.array(z.string()).optional(),
  validationErrors: z.array(z.string()).optional(),
  // A schema refusal: each input path and why it was refused (02 invalid_input).
  inputIssues: z
    .array(z.object({ path: z.string(), message: z.string() }))
    .optional(),
});
/** What screens show for a schema refusal; the issues stay in `inputIssues`. */
export const invalidInputMessage =
  "Some of the values you entered aren't valid.";
export const commandErrorResponse = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: commandErrorDetails.optional(),
  }),
});

export interface CommandDefinition<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> {
  name: string;
  description: string;
  input: Input;
  output: Output;
  agentReadable?: boolean;
}

export function defineCommand<const D extends CommandDefinition>(
  definition: D,
): D {
  return definition;
}
