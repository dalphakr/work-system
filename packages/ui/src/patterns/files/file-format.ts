/**
 * Extension classification for file icons, size limits and loading skeletons
 * (06 FV-01, FV-07). The host resolves File views from installed plugins.
 * With no File candidate, an "other" file that decodes as UTF-8 and has no NUL
 * in its first 8 KB uses the read-only code view. Other binaries have no preview.
 */
export type FileFormat =
  | "markdown"
  | "image"
  | "pdf"
  | "audio"
  | "video"
  | "other";

const formatByExtension: Record<string, FileFormat> = {
  md: "markdown",
  markdown: "markdown",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  pdf: "pdf",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  ogg: "audio",
  flac: "audio",
  mp4: "video",
  mov: "video",
  webm: "video",
  m4v: "video",
};

/** The file name of a path from the project root. */
export function fileNameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Lower-case extension without the dot, or "" for none. */
export function fileExtensionOf(path: string) {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileFormatOf(path: string): FileFormat {
  return formatByExtension[fileExtensionOf(path)] ?? "other";
}

const sizeUnits = ["KB", "MB", "GB"];

/** "245 KB", "1.2 MB". Sizes under 10 of a unit keep one decimal. */
export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < sizeUnits.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${rounded} ${sizeUnits[unit]}`;
}
