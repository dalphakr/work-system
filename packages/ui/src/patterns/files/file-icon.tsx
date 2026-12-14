import { cn } from "@work-system/ui/lib/utils";
import { FileLanguageIcon } from "@work-system/ui/patterns/pr/changed-files";
import {
  FileAudioIcon,
  FileIcon as FileGenericIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  type LucideIcon,
} from "lucide-react";
import { type FileFormat, fileExtensionOf, fileFormatOf } from "./file-format";

// File icons by format (06 FV-07). Text and code use the language icon of the
// Changed Files rows, and any other file uses the plain file icon.
const formatIcons: Record<Exclude<FileFormat, "other">, LucideIcon> = {
  markdown: FileTextIcon,
  pdf: FileTextIcon,
  image: FileImageIcon,
  audio: FileAudioIcon,
  video: FileVideoIcon,
};

// Extensions read as text and code. The rule of FV-01 looks at the content,
// so a path alone can only guess.
const codeExtensions = new Set([
  "c",
  "cc",
  "cpp",
  "cs",
  "css",
  "go",
  "h",
  "hpp",
  "html",
  "java",
  "js",
  "json",
  "jsx",
  "kt",
  "lua",
  "mjs",
  "php",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "svelte",
  "swift",
  "toml",
  "ts",
  "tsx",
  "txt",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zsh",
]);

/** The 16px icon of a file by its format (06 FV-07). */
export function FileIcon({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  const format = fileFormatOf(path);
  if (format === "other" && codeExtensions.has(fileExtensionOf(path))) {
    return <FileLanguageIcon path={path} className={className} />;
  }
  const Icon = format === "other" ? FileGenericIcon : formatIcons[format];
  return <Icon aria-hidden className={cn("size-4", className)} />;
}
