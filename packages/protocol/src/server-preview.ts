// 06 FS-03, FV-01 and 07 CF-09, CF-26 (P-144, P-145). A device without a
// linked local folder reads project files through the server only inside this
// boundary. Other formats and oversize files fail with
// `local_folder_required` before the server reads any file bytes. A text
// candidate that turns out to be binary fails after the check, and its bytes
// are never returned.
export const localFolderRequired = "local_folder_required";

export const serverPreviewLimits = {
  // UTF-8 Markdown, text and code with no NUL byte in the first 8 KB.
  text: 2 * 1024 ** 2,
  image: 5 * 1024 ** 2,
} as const;

export type ServerPreviewFormat = keyof typeof serverPreviewLimits;

const image = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
const localOnly = /\.(?:pdf|mp3|wav|m4a|ogg|flac|mp4|mov|webm|m4v)$/i;

const markdown = /\.(?:md|markdown)$/i;

// CF-26, P-144: a `kind: "file"` custom file is read only from a linked local
// folder. The 06 FV-01 formats that the built-in Markdown, Media and PDF
// packages open stay ordinary files even when another plugin also views them
// (CF-05).
export function isCustomFilePath(
  types: readonly { kind: string; extension: string }[],
  path: string,
) {
  if (image.test(path) || localOnly.test(path) || markdown.test(path))
    return false;
  const lower = path.toLowerCase();
  return types.some(
    (type) => type.kind === "file" && lower.endsWith(`.${type.extension}`),
  );
}

// Returns null when the format always needs a local folder. A "text" result is
// only a candidate: the server still rejects bytes that are not UTF-8 or that
// contain NUL in the first 8 KB. Custom files need a local folder regardless of
// this result.
export function serverPreviewFormat(path: string): ServerPreviewFormat | null {
  if (image.test(path)) return "image";
  if (localOnly.test(path)) return null;
  return "text";
}
