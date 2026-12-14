import { pluginFileType, pluginOpenInput } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";

const request = z
  .object({
    extension: pluginFileType.shape.extension,
    projectId: pluginOpenInput.shape.projectId,
    folder: relativeFilePath.or(z.literal("")).optional(),
  })
  .strict();

export type ShowCustomFile = (
  input: z.output<typeof request>,
  signal: AbortSignal,
) => Promise<{ uri: string } | null>;

export function customFileRequest(now: () => number) {
  let clicked: number | undefined;
  let pending = false;
  return {
    observeClick() {
      clicked = now();
    },
    async open(
      raw: unknown,
      focused: boolean,
      show: ShowCustomFile | undefined,
      signal: AbortSignal,
    ) {
      const at = clicked;
      clicked = undefined;
      signal.throwIfAborted();
      if (!show || !focused || pending || at === undefined || now() - at > 1500)
        throw new CommandError(
          "forbidden",
          "Choose New file in the current plugin view.",
          403,
        );
      const input = parseCommandInput(request, raw);
      pending = true;
      try {
        const created = await show(input, signal);
        signal.throwIfAborted();
        return created ?? {};
      } finally {
        pending = false;
        clicked = undefined;
      }
    },
  };
}
