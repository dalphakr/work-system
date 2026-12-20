import { FileOutputDialog } from "@work-system/ui/patterns/plugin/file-output";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { CommandError } from "../../api.ts";
import { localCommand } from "../local/client.ts";
import type { PluginView } from "./gateway.ts";

const editors = new Map(
  [
    "GridCraft",
    "FigCraft",
    "PhotoCraft",
    "VectorCraft",
    "FilmCraft",
    "PdfCraft",
    "LightCraft",
    "EffectCraft",
    "WordCraft",
    "DeckCraft",
    "CADCraft",
  ].map((name) => [name.toLowerCase(), name]),
);
const maxBytes = 100 * 1024 * 1024;
export function validateOutputName(name: string) {
  const leaf = name.split("/").pop()?.trim();
  if (
    !leaf ||
    leaf === "." ||
    leaf === ".." ||
    /[\\/\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(leaf) ||
    new TextEncoder().encode(leaf).length > 255
  )
    throw new CommandError("invalid_input", "Enter a valid file name.", 400);
  return leaf;
}
async function base64(file: File) {
  if (file.size > maxBytes)
    throw new CommandError(
      "too_large",
      "Project exports cannot exceed 100 MB. Download this file instead.",
      413,
    );
  const bytes = new Uint8Array(await file.arrayBuffer());
  const toBase64 = Reflect.get(bytes, "toBase64");
  if (typeof toBase64 === "function")
    return String(Reflect.apply(toBase64, bytes, []));
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += 24576)
    parts.push(
      btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))),
    );
  return parts.join("");
}

type Request = {
  view: PluginView;
  file?: File;
  editor?: string;
  project: boolean;
  signal: AbortSignal;
  check: () => void;
  verify: () => Promise<void>;
  download?: (blob: Blob, name: string) => void;
  link: (url: URL) => void;
};
export async function presentOutput(request: Request) {
  const { view, file, signal, project } = request;
  const source = view.hostContext.file;
  const editor = request.editor && editors.get(request.editor);
  if (
    !source ||
    !("projectId" in source) ||
    source.ref ||
    (!file && (!editor || !project))
  )
    throw new CommandError(
      "forbidden",
      "Open a writable project file on this Mac.",
      403,
    );
  const name = file ? validateOutputName(file.name) : source.name;
  const folder = source.path.slice(0, source.path.lastIndexOf("/") + 1);
  const path = project ? folder + name : name;
  request.check();
  signal.throwIfAborted();
  const body = document.createElement("div");
  document.body.append(body);
  const root = createRoot(body);
  const lifetime = new AbortController();
  try {
    return await new Promise<{ accepted: boolean }>((resolve) => {
      const finish = (accepted: boolean) => resolve({ accepted });
      signal.addEventListener("abort", () => finish(false), {
        once: true,
        signal: lifetime.signal,
      });
      const base = {
        projectId: source.projectId,
        expectedMemberId: view.hostContext.member.id,
        expectedWorkspaceId: view.hostContext.workspace.id,
      };
      root.render(
        <FileOutputDialog
          source={source.path}
          destination={path}
          project={project}
          editor={editor || undefined}
          onClose={() => finish(false)}
          onGetEditor={
            editor
              ? () =>
                  request.link(
                    new URL(
                      `https://github.com/storytold/${editor.toLowerCase()}/releases/latest`,
                    ),
                  )
              : undefined
          }
          onDownload={
            file && request.download
              ? (value) => {
                  request.check();
                  signal.throwIfAborted();
                  request.download?.(file, validateOutputName(value));
                  finish(true);
                }
              : undefined
          }
          onSave={async (value) => {
            if (!project)
              throw new Error("Open a project on this device first.");
            const blob = file ? await base64(file) : undefined;
            await request.verify();
            request.check();
            signal.throwIfAborted();
            if (file) {
              const dest = value.trim();
              validateOutputName(dest);
              if (dest === source.path)
                throw Error("Choose a different name to keep the original.");
              const saved = await localCommand(
                "local.files.export",
                { ...base, sourcePath: source.path, path: dest, blob },
                signal,
              );
              z.object({ path: z.string() }).parse(saved);
            } else {
              const response = await localCommand(
                "local.files.openEditor",
                { ...base, path: source.path, editor: request.editor },
                signal,
              );
              if (!z.object({ opened: z.boolean() }).parse(response).opened)
                return false;
            }
            finish(true);
            return true;
          }}
        />,
      );
    });
  } finally {
    lifetime.abort();
    root.unmount();
    body.remove();
  }
}
