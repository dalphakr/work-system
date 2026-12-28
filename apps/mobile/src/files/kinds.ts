export type FileKind =
  | "markdown"
  | "pdf"
  | "image"
  | "video"
  | "audio"
  | "text"
  | "binary";
const media: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
  ogv: "video/ogg",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
};
const decoder = new TextDecoder("utf-8", { fatal: true });

export function inspect(
  name: string,
  bytes?: Uint8Array,
): { kind: FileKind; mime?: string; text?: string } {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { kind: "pdf", mime: "application/pdf" };
  const mime = Object.hasOwn(media, ext) ? media[ext] : undefined;
  if (mime)
    return {
      kind: mime.startsWith("audio")
        ? "audio"
        : mime.startsWith("video")
          ? "video"
          : "image",
      mime,
    };
  // The bundled text reader owns MDX. Keep JSX and imports as literal source.
  const md = /^(?:md|markdown|mdown|mkdn|mdwn)$/.test(ext);
  try {
    if (bytes && (bytes.includes(0) || bytes.length > 8388608))
      return { kind: "binary" };
    return {
      kind: md ? "markdown" : "text",
      text: bytes ? decoder.decode(bytes) : undefined,
    };
  } catch {
    return { kind: "binary" };
  }
}

export function children(
  paths: readonly string[],
  folder: string,
  term: string,
) {
  const prefix = folder ? `${folder}/` : "";
  const items = new Map<
    string,
    { path: string; name: string; folder: boolean }
  >();
  const query = term.trim().toLowerCase();
  for (const path of paths) {
    if (query) {
      if (path.toLowerCase().includes(query))
        items.set(path, {
          name: path.split("/").at(-1) ?? path,
          path,
          folder: false,
        });
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    const relative = path.slice(prefix.length);
    const [name] = relative.split("/");
    if (!name) continue;
    const child = prefix + name;
    items.set(child, { name, path: child, folder: relative.includes("/") });
  }
  return [...items.values()].sort(
    (a, b) =>
      Number(b.folder) - Number(a.folder) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

export function nearestFolder(path: string, paths: readonly string[]) {
  const parts = path.split("/").slice(0, -1);
  while (parts.length) {
    const folder = parts.join("/");
    if (paths.some((entry) => entry.startsWith(`${folder}/`))) return folder;
    parts.pop();
  }
  return "";
}
