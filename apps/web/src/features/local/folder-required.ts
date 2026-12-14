import { CommandError } from "../../api";
import { LocalCommandError } from "./client";

// 07 CF-09: the server answers this code instead of a file it does not serve to a device without a linked folder.
export const isLocalFolderRequired = (error: unknown) =>
  (error instanceof CommandError || error instanceof LocalCommandError) &&
  error.code === "local_folder_required";
