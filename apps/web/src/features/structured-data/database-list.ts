import { CommandError, refusedInput } from "../../api.ts";

export async function listVisibleDatabases<T>(
  list: (input: { includeExternal?: true }) => Promise<T>,
) {
  try {
    return await list({ includeExternal: true });
  } catch (error) {
    if (
      !(error instanceof CommandError) ||
      error.code !== "invalid_input" ||
      refusedInput(error) !== 'Unrecognized key: "includeExternal"'
    )
      throw error;
    return list({});
  }
}
